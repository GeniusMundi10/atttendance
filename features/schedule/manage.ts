// PURPOSE: Let HR/admin create shifts, assign employees, and maintain site holiday calendars with audit.
import { randomUUID } from 'node:crypto'
import { AccessDeniedError, authorizeAdminFor, type Actor, type QueryClient } from '../access/access.ts'
import { isoDate, operator, ScheduleError, STANDARD_SHIFT_ID, verifiedActor } from './schedule.ts'
const UUID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
function id(value:unknown):string { if (typeof value!=='string' || !UUID.test(value)) throw new ScheduleError('invalid_id'); return value }
function text(value:unknown,max:number,code:string):string {
  if (typeof value!=='string' || !value.trim() || value.trim().length>max) throw new ScheduleError(code)
  return value.trim()
}
function minutes(value:unknown,code:string):number {
  if (typeof value!=='number' || !Number.isInteger(value) || value<1 || value>1440) throw new ScheduleError(code)
  return value
}
async function audit(client:QueryClient,actorId:string|null,action:string,subject:string,detail:object) {
  await client.query('INSERT INTO schedule_audit(id,actor_employee_id,action,subject,detail) VALUES ($1,$2,$3,$4,$5)',
    [randomUUID(),actorId,action,subject,JSON.stringify(detail)])
}
export type ShiftInput = {id?:unknown,name:unknown,startTime:unknown,requiredMinutes:unknown,halfDayMinutes:unknown,weeklyOffDays:unknown}
/** A shift referenced by any assignment cannot change; create a new shift and assign it from a date instead. */
export async function saveShift(client:QueryClient,actor:Actor,input:ShiftInput):Promise<{id:string}> {
  const actorId=await operator(client,actor)
  const name=text(input.name,80,'invalid_name')
  if (typeof input.startTime!=='string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.startTime)) throw new ScheduleError('invalid_start_time')
  const required=minutes(input.requiredMinutes,'invalid_minutes'), half=minutes(input.halfDayMinutes,'invalid_minutes')
  if (half>required) throw new ScheduleError('invalid_minutes')
  const off=input.weeklyOffDays
  if (!Array.isArray(off) || off.length>7 || new Set(off).size!==off.length || off.some(d=>!Number.isInteger(d) || d<1 || d>7)) throw new ScheduleError('invalid_weekly_off')
  const shiftId=input.id===undefined?randomUUID():id(input.id)
  const values=[shiftId,name,input.startTime,required,half,off]
  try {
    if (input.id===undefined) {
      await client.query('INSERT INTO schedule_shifts(id,name,start_time,required_minutes,half_day_minutes,weekly_off_days) VALUES ($1,$2,$3,$4,$5,$6)',values)
    } else {
      const existing=await client.query('SELECT 1 FROM schedule_shifts WHERE id=$1 FOR UPDATE',[shiftId])
      if (!existing.rows.length) throw new ScheduleError('shift_not_found',404)
      const used=await client.query('SELECT 1 FROM schedule_assignments WHERE shift_id=$1 LIMIT 1',[shiftId])
      if (used.rows.length) throw new ScheduleError('shift_in_use',409)
      await client.query('UPDATE schedule_shifts SET name=$2,start_time=$3,required_minutes=$4,half_day_minutes=$5,weekly_off_days=$6 WHERE id=$1',values)
    }
  } catch (error) {
    if ((error as {code?:string}).code==='23505') throw new ScheduleError('shift_name_exists',409)
    throw error
  }
  await audit(client,actorId,input.id===undefined?'SHIFT_CREATED':'SHIFT_UPDATED',shiftId,{name,startTime:input.startTime,required,half,off})
  return {id:shiftId}
}
/** Append a dated assignment. Past dates are allowed so HR can load joining history; history is never rewritten. */
export async function assignShift(client:QueryClient,actor:Actor,input:{employeeId:unknown,siteId:unknown,shiftId:unknown,effectiveFrom:unknown,reason:unknown}):Promise<{id:string}> {
  const actorId=await operator(client,actor)
  const employeeId=id(input.employeeId), siteId=id(input.siteId), shiftId=id(input.shiftId)
  const effectiveFrom=isoDate(input.effectiveFrom), reason=text(input.reason,1000,'reason_required')
  const refs=await client.query(`SELECT (SELECT active FROM access_employees WHERE id=$1 AND company=access_company_of($4)) AS e,
      (SELECT active FROM access_sites WHERE id=$2) AS s, (SELECT true FROM schedule_shifts WHERE id=$3) AS h`,[employeeId,siteId,shiftId,actorId])
  const r=refs.rows[0] as {e:boolean|null,s:boolean|null,h:boolean|null}
  if (!r.e) throw new ScheduleError('employee_not_found',404)
  if (!r.s) throw new ScheduleError('site_not_found',404)
  if (!r.h) throw new ScheduleError('shift_not_found',404)
  const assignmentId=randomUUID()
  try {
    await client.query(`INSERT INTO schedule_assignments(id,employee_id,site_id,shift_id,effective_from,actor_employee_id,source,reason)
      VALUES ($1,$2,$3,$4,$5,$6,'portal',$7)`,[assignmentId,employeeId,siteId,shiftId,effectiveFrom,actorId,reason])
  } catch (error) {
    if ((error as {code?:string}).code==='23505') throw new ScheduleError('assignment_exists',409)
    throw error
  }
  await audit(client,actorId,'SHIFT_ASSIGNED',employeeId,{siteId,shiftId,effectiveFrom,reason})
  return {id:assignmentId}
}
export type HolidayInput = {siteId:unknown,shiftId:unknown,date:unknown,name:unknown,classification:unknown,source?:unknown}
/** Add or reclassify one holiday for a site and shift. A prior row for the date is retained in the audit detail. */
export async function saveHoliday(client:QueryClient,actor:Actor,input:HolidayInput):Promise<{id:string,changed:boolean}> {
  return writeHoliday(client,await operator(client,actor),input)
}
/** Shared by the HR route and the provisioning importer, which supplies a null actor. */
export async function writeHoliday(client:QueryClient,actorId:string|null,input:HolidayInput):Promise<{id:string,changed:boolean}> {
  const siteId=id(input.siteId), shiftId=id(input.shiftId), date=isoDate(input.date)
  const name=text(input.name,120,'invalid_name')
  if (input.classification!=='HOLIDAY' && input.classification!=='RESTRICTED') throw new ScheduleError('invalid_classification')
  const source=input.source===undefined?'':text(input.source,200,'invalid_source')
  const refs=await client.query('SELECT (SELECT active FROM access_sites WHERE id=$1) AS s,(SELECT true FROM schedule_shifts WHERE id=$2) AS h',[siteId,shiftId])
  const r=refs.rows[0] as {s:boolean|null,h:boolean|null}
  if (!r.s) throw new ScheduleError('site_not_found',404)
  if (!r.h) throw new ScheduleError('shift_not_found',404)
  const prior=await client.query<{id:string,name:string,classification:string}>(
    'SELECT id,name,classification FROM schedule_holidays WHERE site_id=$1 AND shift_id=$2 AND holiday_date=$3 AND removed_at IS NULL FOR UPDATE',[siteId,shiftId,date])
  const before=prior.rows[0]
  if (before && before.name===name && before.classification===input.classification) return {id:before.id,changed:false}
  if (before) await client.query('UPDATE schedule_holidays SET removed_at=now() WHERE id=$1',[before.id])
  const holidayId=randomUUID()
  try {
    await client.query('INSERT INTO schedule_holidays(id,site_id,shift_id,holiday_date,name,classification,source) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [holidayId,siteId,shiftId,date,name,input.classification,source])
  } catch (error) {
    if ((error as {code?:string}).code==='23505') throw new ScheduleError('holiday_conflict',409)
    throw error
  }
  await audit(client,actorId,before?'HOLIDAY_REPLACED':'HOLIDAY_ADDED',holidayId,{siteId,shiftId,date,name,classification:input.classification,previous:before??null})
  return {id:holidayId,changed:true}
}
export async function removeHoliday(client:QueryClient,actor:Actor,input:{id:unknown,reason:unknown}):Promise<void> {
  const actorId=await operator(client,actor)
  const holidayId=id(input.id), reason=text(input.reason,1000,'reason_required')
  const done=await client.query('UPDATE schedule_holidays SET removed_at=now() WHERE id=$1 AND removed_at IS NULL RETURNING holiday_date',[holidayId])
  if (!done.rows.length) throw new ScheduleError('holiday_not_found',404)
  await audit(client,actorId,'HOLIDAY_REMOVED',holidayId,{reason})
}
export async function listSites(client:QueryClient,actor:Actor):Promise<{id:string,name:string}[]> {
  const current=await verifiedActor(client,actor)
  const role=await client.query("SELECT 1 FROM access_operator_roles WHERE employee_id=$1 AND active AND role IN ('HR','ADMIN')",[current.employeeId])
  if (!role.rows.length) return []
  const result=await client.query<{id:string,name:string}>('SELECT id,name FROM access_sites WHERE active ORDER BY name')
  return result.rows
}
/** One person's own timings: what applies today, and every change (newest date first) including ones dated ahead. */
export type EmployeeTiming = {
  shift:{name:string,startTime:string},
  current:{startTime:string,endTime:string,effectiveFrom:string}|null,
  entries:{effectiveFrom:string,startTime:string|null,endTime:string|null,by:string,at:string}[]
}
async function companyEmployee(client:QueryClient,adminId:string,employeeId:string) {
  const found=await client.query('SELECT 1 FROM access_employees WHERE id=$1 AND company=access_company_of($2)',[employeeId,adminId])
  if (!found.rows.length) throw new ScheduleError('employee_not_found',404)
}
/** An Admin, or the person's reporting manager. */
export async function readEmployeeTiming(client:QueryClient,actor:Actor,employeeIdInput:unknown):Promise<EmployeeTiming> {
  const employeeId=id(employeeIdInput)
  const admin=await authorizeAdminFor(client,actor,employeeId)
  await companyEmployee(client,admin.employeeId,employeeId)
  return employeeTiming(client,employeeId)
}
async function employeeTiming(client:QueryClient,employeeId:string):Promise<EmployeeTiming> {
  const shift=await client.query<{name:string,start_time:string,today:string}>(
    `SELECT s.name,to_char(s.start_time,'HH24:MI') AS start_time,to_char((now() AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') AS today
       FROM schedule_shifts s WHERE s.id=COALESCE((SELECT a.shift_id FROM schedule_assignments a
         WHERE a.employee_id=$1 AND a.effective_from<=(now() AT TIME ZONE 'Asia/Kolkata')::date ORDER BY a.effective_from DESC LIMIT 1),$2::uuid)`,[employeeId,STANDARD_SHIFT_ID])
  const rows=await client.query<{effective_from:string,start_time:string|null,end_time:string|null,by:string,at:string}>(
    `SELECT to_char(t.effective_from,'YYYY-MM-DD') AS effective_from,to_char(t.start_time,'HH24:MI') AS start_time,to_char(t.end_time,'HH24:MI') AS end_time,
        e.display_name AS by,t.created_at AS at
       FROM schedule_employee_timings t JOIN access_employees e ON e.id=t.actor_employee_id
      WHERE t.employee_id=$1 ORDER BY t.effective_from DESC LIMIT 20`,[employeeId])
  const entries=rows.rows.map(r=>({effectiveFrom:r.effective_from,startTime:r.start_time,endTime:r.end_time,by:r.by,at:new Date(r.at).toISOString()}))
  const now=entries.find(e=>e.effectiveFrom<=shift.rows[0]!.today)
  return {shift:{name:shift.rows[0]!.name,startTime:shift.rows[0]!.start_time},
    current:now && now.startTime && now.endTime?{startTime:now.startTime,endTime:now.endTime,effectiveFrom:now.effectiveFrom}:null,entries}
}
/**
 * An Admin, or the person's reporting manager. Gives one person their own start and end time from a date (past dates re-work earlier reports, so the screen says so),
 * or, with both times null, returns them to their shift's timings from that date. Saving a date again replaces that date's row.
 */
export async function setEmployeeTiming(client:QueryClient,actor:Actor,input:{employeeId:unknown,startTime:unknown,endTime:unknown,effectiveFrom:unknown}):Promise<EmployeeTiming> {
  const employeeId=id(input.employeeId)
  const admin=await authorizeAdminFor(client,actor,employeeId), effectiveFrom=isoDate(input.effectiveFrom)
  await companyEmployee(client,admin.employeeId,employeeId)
  const clear=input.startTime===null && input.endTime===null
  const clock=(value:unknown)=>{ if (typeof value!=='string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new ScheduleError('invalid_timing'); return value }
  const start=clear?null:clock(input.startTime), end=clear?null:clock(input.endTime)
  // A working day is at least an hour, so a half day (half of it) is never zero minutes.
  if (start!==null && end!==null && (Number(end.slice(0,2))*60+Number(end.slice(3)))-(Number(start.slice(0,2))*60+Number(start.slice(3)))<60) throw new ScheduleError('invalid_timing')
  const before=await client.query(`SELECT to_char(start_time,'HH24:MI') AS start_time,to_char(end_time,'HH24:MI') AS end_time FROM schedule_employee_timings WHERE employee_id=$1 AND effective_from=$2 FOR UPDATE`,[employeeId,effectiveFrom])
  await client.query(`INSERT INTO schedule_employee_timings(id,employee_id,effective_from,start_time,end_time,actor_employee_id) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (employee_id,effective_from) DO UPDATE SET start_time=EXCLUDED.start_time,end_time=EXCLUDED.end_time,actor_employee_id=EXCLUDED.actor_employee_id,created_at=now()`,
    [randomUUID(),employeeId,effectiveFrom,start,end,admin.employeeId])
  await audit(client,admin.employeeId,'timing.set',employeeId,{effectiveFrom,startTime:start,endTime:end,previous:before.rows[0]??null})
  return employeeTiming(client,employeeId)
}
export async function listShiftGrace(client:QueryClient,actor:Actor):Promise<{shiftId:string,name:string,startTime:string,graceMinutes:number}[]> {
  await operator(client,actor)
  const r=await client.query<{id:string,name:string,start_time:string,grace_minutes:number}>("SELECT id,name,to_char(start_time,'HH24:MI') AS start_time,grace_minutes FROM schedule_shifts ORDER BY name")
  return r.rows.map(x=>({shiftId:x.id,name:x.name,startTime:x.start_time,graceMinutes:x.grace_minutes}))
}
export async function setShiftGrace(client:QueryClient,actor:Actor,input:{shiftId:unknown,graceMinutes:unknown}):Promise<{shiftId:string,graceMinutes:number}> {
  const actorId=await operator(client,actor)
  const shiftId=id(input.shiftId), to=input.graceMinutes
  if (typeof to!=='number' || !Number.isInteger(to) || to<0 || to>120) throw new ScheduleError('invalid_grace')
  const old=await client.query<{grace_minutes:number}>('SELECT grace_minutes FROM schedule_shifts WHERE id=$1 FOR UPDATE',[shiftId])
  if (!old.rows.length) throw new ScheduleError('unknown_shift',404)
  await client.query('UPDATE schedule_shifts SET grace_minutes=$2 WHERE id=$1',[shiftId,to])
  await audit(client,actorId,'shift.grace',shiftId,{from:old.rows[0]!.grace_minutes,to})
  return {shiftId,graceMinutes:to}
}
