// PURPOSE: Apply for and decide leave under the Attendance & Leave Policy: one paid day a month (full or half),
// unpaid leave only once it is used, short leave (8 h a month, any minutes up to 3 h at a time) and one optional holiday a year.
import { randomUUID } from 'node:crypto'
import { AccessDeniedError, resolveAuthenticatedSubject, type Actor, type QueryClient } from '../access/access.ts'
import { confirmUpload, signDownload, signUpload } from '../../platform/storage.ts'
import { isWorkingDay, scheduleDay, scheduleDays } from '../schedule/schedule.ts'

export class LeaveError extends Error {
  code:string
  status:number
  constructor(code:string,status = 400) { super(code); this.name='LeaveError'; this.code=code; this.status=status }
}

export type LeaveStatus = 'PENDING'|'APPROVED'|'REJECTED'
export type LeaveType = 'PAID'|'UNPAID'|'OPTIONAL'|'SHORT'
export type LeavePortion = 'FULL'|'FIRST_HALF'|'SECOND_HALF'
export type LeaveBalance = {month:string,credit:number,available:number,reserved:number,used:number,
  shortHoursLeft:number,optionalHolidayLeft:number,optionalHolidayFrom:string|null}
/** Short leave allowance per calendar month and the most one request may take. */
export const SHORT_LEAVE_MONTH_HOURS=8, SHORT_LEAVE_MAX_HOURS=3
export type LeaveRequest = {
  id:string,employeeId:string,employeeName:string,workDate:string,leaveType:LeaveType,portion:LeavePortion,shortHours:number|null,status:LeaveStatus,
  batchId:string|null,shortStart:string|null,hasAttachment:boolean,note:string,decisionReason:string,createdAt:string,updatedAt:string,mine:boolean,canDecide:boolean,canOverride:boolean
}

function date(value:unknown):string {
  if (typeof value!=='string' || !/^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)) throw new LeaveError('invalid_date')
  const parsed=new Date(value+'T00:00:00.000Z')
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0,10)!==value) throw new LeaveError('invalid_date')
  return value
}
function note(value:unknown):string {
  if (value === undefined) return ''
  if (typeof value!=='string' || value.length>1000) throw new LeaveError('invalid_note')
  return value.trim()
}
async function verified(client:QueryClient, actor:Actor):Promise<string> {
  const current=await resolveAuthenticatedSubject(client,actor)
  if (current.employeeId!==actor.employeeId) throw new AccessDeniedError()
  return current.employeeId
}
async function businessDay(client:QueryClient):Promise<string> {
  const result=await client.query<{today:string}>("SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS today")
  return result.rows[0]!.today
}
function month(today:string):string { return today.slice(0,7)+'-01' }
function number(value:unknown):number { return Number(value) }
function balance(monthStart:string, row?:{credit:unknown,reserved:unknown,used:unknown}) {
  const credit=row?number(row.credit):1, reserved=row?number(row.reserved):0, used=row?number(row.used):0
  return {month:monthStart.slice(0,7),credit,available:credit-reserved-used,reserved,used}
}
const days=(portion:LeavePortion)=>portion==='FULL'?1:0.5
/** Short-leave minutes already requested (pending or approved) in the month of `day`. */
async function shortMinutesTaken(client:QueryClient,employeeId:string,day:string):Promise<number> {
  const r=await client.query<{m:number}>(`SELECT COALESCE(sum(round(short_hours*60)),0)::int AS m FROM leave_requests
    WHERE employee_id=$1 AND leave_type='SHORT' AND status<>'REJECTED' AND month_start=date_trunc('month',$2::date)::date`,[employeeId,day])
  return r.rows[0]!.m
}
/** Optional-holiday use in the calendar year of `day`, and the first date it is allowed (three months after joining). */
async function optionalHoliday(client:QueryClient,employeeId:string,day:string):Promise<{used:number,from:string|null}> {
  const r=await client.query<{used:number,from:string|null}>(`SELECT
      (SELECT count(*)::int FROM leave_requests WHERE employee_id=$1 AND leave_type='OPTIONAL' AND status<>'REJECTED'
        AND date_part('year',work_date)=date_part('year',$2::date)) AS used,
      (SELECT to_char(joined_on+interval '3 months','YYYY-MM-DD') FROM access_employees WHERE id=$1) AS from`,[employeeId,day])
  return r.rows[0]!
}

/** The balance of the month holding `day` (default: this month). The caller supplies a pg transaction for every write. */
export async function getLeaveBalance(client:QueryClient,actor:Actor,day?:string|null):Promise<LeaveBalance> {
  const employeeId=await verified(client,actor)
  const monthStart=month(day?date(day):await businessDay(client))
  const result=await client.query<{credit:unknown,reserved:unknown,used:unknown}>(
    'SELECT credit,reserved,used FROM leave_balances WHERE employee_id=$1 AND month_start=$2',
    [employeeId,monthStart])
  const optional=await optionalHoliday(client,employeeId,monthStart)
  return {...balance(monthStart,result.rows[0]),shortHoursLeft:(SHORT_LEAVE_MONTH_HOURS*60-await shortMinutesTaken(client,employeeId,monthStart))/60,
    optionalHolidayLeft:Math.max(0,1-optional.used),optionalHolidayFrom:optional.from}
}

/** Longest unpaid range (calendar days, inclusive) and how far ahead any leave may be requested. */
export const LEAVE_RANGE_MAX_DAYS=31, LEAVE_WINDOW_DAYS=60
const addDays=(day:string,n:number)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10)
const monthOf=(day:string)=>day.slice(0,7)+'-01'
/** Leave may be requested from the 1st of last month up to 60 days ahead. */
const leaveWindow=(today:string)=>({first:monthOf(addDays(monthOf(today),-1)),last:addDays(today,LEAVE_WINDOW_DAYS)})

/** One date of the apply calendar. `optional`: this person can take it as their optional holiday. */
export type LeaveDay = {date:string,state:'open'|'off'|'holiday'|'leave',optional:boolean}
/** Every date in the leave window with what can be asked for, and the paid days left in each month touched. */
export async function getLeaveDays(client:QueryClient,actor:Actor):Promise<{days:LeaveDay[],paidLeft:Record<string,number>}> {
  const employeeId=await verified(client,actor)
  const {first,last}=leaveWindow(await businessDay(client))
  const schedule=await scheduleDays(client,employeeId,first,last)
  const set=async (sql:string)=>new Set((await client.query<{d:string}>(sql,[employeeId,first,last])).rows.map(r=>r.d))
  const taken=await set("SELECT to_char(work_date,'YYYY-MM-DD') AS d FROM leave_requests WHERE employee_id=$1 AND work_date BETWEEN $2 AND $3 AND status<>'REJECTED'")
  const explicit=await set("SELECT to_char(work_date,'YYYY-MM-DD') AS d FROM leave_work_dates WHERE employee_id=$1 AND work_date BETWEEN $2 AND $3")
  const paidLeft:Record<string,number>={}
  for (const m of new Set(schedule.map(s=>monthOf(s.date)))) paidLeft[m.slice(0,7)]=1
  const saved=await client.query<{m:string,available:number}>(`SELECT to_char(month_start,'YYYY-MM') AS m,(credit-reserved-used)::float8 AS available
    FROM leave_balances WHERE employee_id=$1 AND month_start BETWEEN $2 AND $3`,[employeeId,first,last])
  for (const r of saved.rows) paidLeft[r.m]=r.available
  const optional=new Map<string,{used:number,from:string|null}>()
  for (const y of new Set(schedule.map(s=>s.date.slice(0,4)))) optional.set(y,await optionalHoliday(client,employeeId,y+'-01-01'))
  return {paidLeft,days:schedule.map(s=>{
    const o=optional.get(s.date.slice(0,4))!
    return {date:s.date,state:taken.has(s.date)?'leave':s.kind==='WORKING'||explicit.has(s.date)?'open':s.kind==='HOLIDAY'?'holiday':'off',
      optional:!!s.restrictedHoliday&&o.used===0&&(!o.from||s.date>=o.from)}
  })}
}
/** The dates of one request that each carry their own full-day type, sorted. */
function dayList(value:unknown):{date:string,type:LeaveType}[] {
  if (!Array.isArray(value) || !value.length) throw new LeaveError('invalid_date')
  if (value.length>LEAVE_RANGE_MAX_DAYS) throw new LeaveError('range_too_long')
  const list=value.map((item:{date?:unknown,leaveType?:unknown}|null)=>{
    const type=item?.leaveType
    if (type!=='PAID' && type!=='UNPAID' && type!=='OPTIONAL') throw new LeaveError('invalid_leave_type')
    return {date:date(item?.date),type:type as LeaveType}
  }).sort((a,b)=>a.date.localeCompare(b.date))
  if (new Set(list.map(d=>d.date)).size!==list.length) throw new LeaveError('invalid_date')
  return list
}
const minutes=(hhmm:string)=>Number(hhmm.slice(0,2))*60+Number(hhmm.slice(3,5))

/**
 * Every kind follows the same date window (the 1st of last month … 60 days ahead) and approval flow. Only PAID touches the balance
 * (a half day reserves 0.5, in the work date's month); UNPAID needs that month's paid day used or reserved and may
 * span a range of working days (one row per day, sharing a batch_id); SHORT takes 1 minute to 3 hours (whole minutes) of the month's 8 hours inside
 * the shift from `shortStart`; OPTIONAL needs a restricted holiday, three months of service and is once a calendar year.
 * `days` ([{date,leaveType}], full days, up to 31) asks for several dates at once, each with its own type; it replaces workDate, toDate and leaveType.
 * All of them are accepted or none, and they are decided together.
 */
export async function applyForPaidLeave(client:QueryClient,actor:Actor,input:{workDate?:unknown,days?:unknown,toDate?:unknown,note?:unknown,leaveType?:unknown,portion?:unknown,shortHours?:unknown,shortStart?:unknown}):Promise<{id:string,batchId:string|null,days:string[]}> {
  const employeeId=await verified(client,actor)
  const listed=input.days===undefined?null:dayList(input.days), requestNote=note(input.note)
  const workDate=listed?listed[0]!.date:date(input.workDate)
  const toDate=listed?listed[listed.length-1]!.date:input.toDate===undefined||input.toDate===null||input.toDate===''?workDate:date(input.toDate)
  const leaveType=listed?listed[0]!.type:input.leaveType===undefined?'PAID':input.leaveType
  if (leaveType!=='PAID' && leaveType!=='UNPAID' && leaveType!=='OPTIONAL' && leaveType!=='SHORT') throw new LeaveError('invalid_leave_type')
  const portion=input.portion===undefined?'FULL':input.portion
  if (portion!=='FULL' && portion!=='FIRST_HALF' && portion!=='SECOND_HALF') throw new LeaveError('invalid_portion')
  if (portion!=='FULL' && leaveType!=='PAID' && leaveType!=='UNPAID') throw new LeaveError('invalid_portion')
  if (listed && portion!=='FULL') throw new LeaveError('invalid_portion')
  const ranged=!listed && toDate!==workDate
  if (ranged) {
    if (leaveType!=='UNPAID') throw new LeaveError('range_only_unpaid')
    if (portion!=='FULL') throw new LeaveError('invalid_portion')
    if (toDate<workDate) throw new LeaveError('invalid_date')
    if (Math.round((Date.parse(toDate)-Date.parse(workDate))/86400000)+1>LEAVE_RANGE_MAX_DAYS) throw new LeaveError('range_too_long')
  }
  // Hours arrive as minutes/60, so allow for rounding but nothing between two minutes.
  const shortMinutes=leaveType==='SHORT'&&typeof input.shortHours==='number'?Math.round(input.shortHours*60):0
  if (leaveType==='SHORT' && (typeof input.shortHours!=='number' || !(Math.abs(input.shortHours*60-shortMinutes)<0.001) || shortMinutes<1 || shortMinutes>SHORT_LEAVE_MAX_HOURS*60)) throw new LeaveError('invalid_short_hours')
  const shortHours=leaveType==='SHORT'?shortMinutes/60:null
  const shortStart=leaveType==='SHORT'?input.shortStart:null
  if (leaveType==='SHORT' && (typeof shortStart!=='string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(shortStart))) throw new LeaveError('invalid_short_start')
  if (!requestNote) throw new LeaveError('note_required')
  const {first,last}=leaveWindow(await businessDay(client))
  if (workDate<first || toDate>last) throw new LeaveError('date_out_of_window')
  if (leaveType==='SHORT') {
    const shift=await scheduleDay(client,employeeId,workDate)
    if (shift.kind==='WORKING' && shift.startTime && shift.requiredMinutes) {
      const from=minutes(shortStart as string), open=minutes(shift.startTime)
      if (from<open || from+shortMinutes>open+shift.requiredMinutes) throw new LeaveError('short_outside_shift')
    }
  }
  // Working days only; a range skips offs and holidays silently, a date picked by itself must be one.
  const asked=listed?listed.map(d=>d.date):[]
  if (!listed) for (let day=workDate; day<=toDate; day=addDays(day,1)) asked.push(day)
  const workDays:string[]=[]
  for (const day of asked) {
    const scheduled=await client.query('SELECT 1 FROM leave_work_dates WHERE employee_id=$1 AND work_date=$2 FOR SHARE',[employeeId,day])
    if (!scheduled.rows.length) {
      // No explicit date: fall back to the employee's assigned shift, which excludes weekly offs and holidays.
      if (!await isWorkingDay(client,employeeId,day)) { if (ranged) continue; throw new LeaveError('not_scheduled_work_date') }
      await client.query('INSERT INTO leave_work_dates(employee_id,work_date) VALUES ($1,$2) ON CONFLICT DO NOTHING',[employeeId,day])
    }
    workDays.push(day)
  }
  if (!workDays.length) throw new LeaveError('no_working_days_in_range')
  const months=[...new Set(workDays.map(monthOf))]  // ascending, as workDays is
  for (const m of months) await client.query('INSERT INTO leave_balances(employee_id,month_start) VALUES ($1,$2) ON CONFLICT DO NOTHING',[employeeId,m])
  // Balance rows are locked in ascending month order (deadlock safety). The locks serialize this employee's writers,
  // so the duplicate-date and balance checks below cannot race.
  const avail=new Map<string,number>()
  for (const m of months) {
    const locked=await client.query<{credit:unknown,reserved:unknown,used:unknown}>(
      'SELECT credit,reserved,used FROM leave_balances WHERE employee_id=$1 AND month_start=$2 FOR UPDATE',[employeeId,m])
    avail.set(m,balance(m,locked.rows[0]).available)
  }
  const taken=await client.query("SELECT 1 FROM leave_requests WHERE employee_id=$1 AND work_date=ANY($2::date[]) AND status<>'REJECTED'",[employeeId,workDays])
  if (taken.rows.length) throw new LeaveError('date_already_requested',409)
  const amount=days(portion), entries=listed??workDays.map(day=>({date:day,type:leaveType}))
  for (const m of months) {
    const mine=entries.filter(e=>monthOf(e.date)===m), paid=mine.filter(e=>e.type==='PAID').length*amount
    if (paid>avail.get(m)!) throw new LeaveError('no_paid_day_available',409)
    if (paid) await client.query('UPDATE leave_balances SET reserved=reserved+$3 WHERE employee_id=$1 AND month_start=$2',[employeeId,m,paid])
    // Leave without pay only once the paid day is used or reserved (by this request too), in every month touched.
    if (avail.get(m)!-paid>0 && mine.some(e=>e.type==='UNPAID')) throw new LeaveError('paid_leave_available',409)
  }
  if (leaveType==='SHORT' && await shortMinutesTaken(client,employeeId,workDate)+shortMinutes>SHORT_LEAVE_MONTH_HOURS*60) throw new LeaveError('short_leave_limit',409)
  const optionalYears=new Set<string>()
  for (const {date:day} of entries.filter(e=>e.type==='OPTIONAL')) {
    if (!(await scheduleDay(client,employeeId,day)).restrictedHoliday) throw new LeaveError('not_restricted_holiday')
    const optional=await optionalHoliday(client,employeeId,day)
    if (optional.from && day<optional.from) throw new LeaveError('optional_holiday_not_yet',409)
    if (optional.used>0 || optionalYears.has(day.slice(0,4))) throw new LeaveError('optional_holiday_used',409)
    optionalYears.add(day.slice(0,4))
  }
  const batchId=workDays.length>1?randomUUID():null, ids:string[]=[]
  for (const {date:day,type} of entries) {
    const id=randomUUID(); ids.push(id)
    await client.query(`INSERT INTO leave_requests(id,employee_id,month_start,work_date,status,note,leave_type,portion,short_hours,short_start,batch_id)
      VALUES ($1,$2,$3,$4,'PENDING',$5,$6,$7,$8,$9,$10)`,[id,employeeId,monthOf(day),day,requestNote,type,portion,shortHours,shortStart,batchId])
  }
  return {id:ids[0]!,batchId,days:workDays}
}

type Row={id:string,month_start:string,status:LeaveStatus,leave_type:LeaveType,work_date:string,portion:LeavePortion}
/** Only the employee's reporting manager (or the company default) handles their leave; see access_reviews. */
async function reviews(client:QueryClient,actorId:string,employeeId:string):Promise<boolean> {
  return (await client.query<{ok:boolean}>('SELECT access_reviews($1,$2) AS ok',[actorId,employeeId])).rows[0]!.ok
}
export async function decidePaidLeave(client:QueryClient,actor:Actor,input:{id:string,decision:unknown,reason?:unknown}):Promise<void> {
  const actorId=await verified(client,actor)
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(input.id)) throw new LeaveError('invalid_id')
  if (input.decision!=='APPROVE' && input.decision!=='REJECT') throw new LeaveError('invalid_decision')
  const reason=note(input.reason)
  const initial=await client.query<{employee_id:string,batch_id:string|null,status:LeaveStatus}>(
    'SELECT employee_id,batch_id,status FROM leave_requests WHERE id=$1',[input.id])
  if (!initial.rows.length) throw new LeaveError('request_not_found',404)
  const {employee_id:employeeId,batch_id:batchId,status:from}=initial.rows[0]!
  if (actorId===employeeId) throw new LeaveError('self_decision_forbidden',403)
  if (!await reviews(client,actorId,employeeId)) throw new AccessDeniedError()
  // A batch is decided as one: every row of it still in the same status as the one named.
  const scope="(id=$1 OR (batch_id IS NOT NULL AND batch_id=$2)) AND status=$3"
  const months=await client.query<{m:string}>(
    `SELECT DISTINCT to_char(month_start,'YYYY-MM-DD') AS m FROM leave_requests WHERE ${scope} ORDER BY m`,[input.id,batchId,from])
  // All writers lock balances (ascending month) first, then requests, so submissions and decisions serialize.
  const balances=new Map<string,{credit:unknown,reserved:unknown,used:unknown}>()
  for (const {m} of months.rows) {
    const row=await client.query<{credit:unknown,reserved:unknown,used:unknown}>(
      'SELECT credit,reserved,used FROM leave_balances WHERE employee_id=$1 AND month_start=$2 FOR UPDATE',[employeeId,m])
    if (!row.rows.length) throw new LeaveError('request_not_found',404)
    balances.set(m,row.rows[0]!)
  }
  const locked=await client.query<Row>(
    `SELECT id,status,leave_type,portion,to_char(month_start,'YYYY-MM-DD') AS month_start,to_char(work_date,'YYYY-MM-DD') AS work_date
     FROM leave_requests WHERE ${scope} ORDER BY work_date,id FOR UPDATE`,[input.id,batchId,from])
  if (!locked.rows.length) throw new LeaveError('request_not_found',404)
  const to=input.decision==='APPROVE'?'APPROVED':'REJECTED'
  if (from===to) throw new LeaveError('already_decided',409)
  const operator=await client.query<{role:string}>(
    "SELECT role FROM access_operator_roles WHERE employee_id=$1 AND active AND role IN ('HR','ADMIN') AND access_company_of($1)=access_company_of($2) FOR SHARE",[actorId,employeeId])
  const override=operator.rows.length>0
  if (override && operator.rows[0]?.role!=='ADMIN' && actor.aal!=='aal2') throw new AccessDeniedError()
  if (!override && from!=='PENDING') throw new LeaveError('manager_cannot_override',403)
  if ((to==='REJECTED' || override) && !reason) throw new LeaveError('reason_required')
  for (const {id,month_start:monthStart,leave_type:leaveType,work_date:workDate,portion} of locked.rows) {
    if (from==='REJECTED') {
      // Reviving a rejected request must not double-book a date that was requested again since.
      const taken=await client.query("SELECT 1 FROM leave_requests WHERE employee_id=$1 AND work_date=$2 AND status<>'REJECTED' AND id<>$3",[employeeId,workDate,id])
      if (taken.rows.length) throw new LeaveError('date_already_requested',409)
    }
    if (leaveType==='PAID') {
      const before=balance(monthStart,balances.get(monthStart))
      let reserved=before.reserved, used=before.used
      const amount=days(portion)
      if (from==='PENDING') reserved-=amount
      else if (from==='APPROVED') used-=amount
      if (to==='APPROVED') used+=amount
      if (reserved<0 || used<0 || reserved+used>before.credit) throw new LeaveError('no_paid_day_available',409)
      await client.query('UPDATE leave_balances SET reserved=$3,used=$4 WHERE employee_id=$1 AND month_start=$2',
        [employeeId,monthStart,reserved,used])
      balances.set(monthStart,{credit:before.credit,reserved,used})
    }
    await client.query('UPDATE leave_requests SET status=$2,updated_at=now() WHERE id=$1',[id,to])
    await client.query(`INSERT INTO leave_decisions(id,request_id,actor_employee_id,from_status,to_status,reason,is_override)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`,[randomUUID(),id,actorId,from,to,reason,override])
  }
}

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
/** Reads (no lock) the request an attachment call names and checks the caller may touch its attachment. */
async function attachmentTarget(client:QueryClient,actor:Actor,id:string,view:boolean) {
  const actorId=await verified(client,actor)
  if (!uuid.test(id)) throw new LeaveError('invalid_id')
  const r=await client.query<{employee_id:string,batch_id:string|null,status:LeaveStatus,attachment_path:string|null}>(
    'SELECT employee_id,batch_id,status,attachment_path FROM leave_requests WHERE id=$1',[id])
  if (!r.rows.length) throw new LeaveError('request_not_found',404)
  const row=r.rows[0]!, owner=row.employee_id===actorId
  if (!owner || (!view && row.status!=='PENDING')) {
    const ok=view && !owner && await reviews(client,actorId,row.employee_id)
    if (!ok) throw new LeaveError('attachment_not_allowed',403)
  }
  return {...row,path:`${row.employee_id}/${row.batch_id??id}`}
}
export async function attachmentUploadUrl(client:QueryClient,actor:Actor,id:string):Promise<{uploadUrl:string}> {
  const t=await attachmentTarget(client,actor,id,false)
  return {uploadUrl:await signUpload('leave-attachments',t.path)}
}
export async function confirmAttachment(client:QueryClient,actor:Actor,id:string):Promise<void> {
  const t=await attachmentTarget(client,actor,id,false)
  await confirmUpload('leave-attachments',t.path)  // before any row lock: Storage must not hold one
  await client.query('UPDATE leave_requests SET attachment_path=$3 WHERE employee_id=$1 AND (id=$2 OR (batch_id IS NOT NULL AND batch_id=$4))',[t.employee_id,id,t.path,t.batch_id])
}
export async function attachmentDownloadUrl(client:QueryClient,actor:Actor,id:string):Promise<{url:string}> {
  const t=await attachmentTarget(client,actor,id,true)
  if (!t.attachment_path) throw new LeaveError('attachment_not_found',404)
  return {url:await signDownload('leave-attachments',t.attachment_path,60)}
}

/** The actor's own requests and those they review (their reports; HR and Admins only for people with no manager at all). */
export async function listLeaveRequests(client:QueryClient,actor:Actor):Promise<LeaveRequest[]> {
  const actorId=await verified(client,actor)
  const result=await client.query<{
    id:string,employee_id:string,display_name:string,work_date:string,leave_type:LeaveType,portion:LeavePortion,short_hours:number|null,status:LeaveStatus,
    batch_id:string|null,short_start:string|null,has_attachment:boolean,note:string,decision_reason:string|null,created_at:string,updated_at:string,mine:boolean,can_decide:boolean,can_override:boolean
  }>(`SELECT q.id,q.employee_id,e.display_name,
      to_char(q.work_date,'YYYY-MM-DD') AS work_date,q.leave_type,q.portion,q.short_hours::float8 AS short_hours,q.status,q.batch_id,to_char(q.short_start,'HH24:MI') AS short_start,(q.attachment_path IS NOT NULL) AS has_attachment,q.note,d.reason AS decision_reason,
      to_char(q.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
      to_char(q.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at,
      (q.employee_id=$1) AS mine,
      (q.status='PENDING' AND v.reviews) AS can_decide,
      (v.reviews AND op.employee_id IS NOT NULL) AS can_override
     FROM leave_requests q JOIN access_employees e ON e.id=q.employee_id
     LEFT JOIN LATERAL (SELECT reason FROM leave_decisions WHERE request_id=q.id ORDER BY decided_at DESC,id DESC LIMIT 1) d ON true
     LEFT JOIN access_operator_roles op ON op.employee_id=$1 AND op.active AND op.role IN ('HR','ADMIN') AND access_company_of($1)=e.company
     JOIN (SELECT p.id,access_reviews($1,p.id) AS reviews FROM access_employees p) v ON v.id=q.employee_id
    WHERE q.employee_id=$1 OR v.reviews
    ORDER BY q.created_at DESC,q.id DESC LIMIT 300`,[actorId])
  return result.rows.map(row=>({id:row.id,employeeId:row.employee_id,employeeName:row.display_name,
    workDate:row.work_date,leaveType:row.leave_type,portion:row.portion,shortHours:row.short_hours,status:row.status,batchId:row.batch_id,shortStart:row.short_start,hasAttachment:row.has_attachment,note:row.note,decisionReason:row.decision_reason??'',createdAt:row.created_at,
    updatedAt:row.updated_at,mine:row.mine,canDecide:row.can_decide,canOverride:row.can_override}))
}
