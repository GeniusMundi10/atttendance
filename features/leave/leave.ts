// PURPOSE: Apply for and decide leave under the Attendance & Leave Policy: one paid day a month (full or half),
// unpaid leave only once it is used, short leave (8 h a month, one a day, to the minute, up to 2 h at a time) and one optional holiday a year.
import { randomUUID } from 'node:crypto'
import { AccessDeniedError, actsFor, resolveAuthenticatedSubject, type Actor, type QueryClient } from '../access/access.ts'
import { confirmUpload, signDownload, signUpload } from '../../platform/storage.ts'
import { listEffectiveDaysByEmployee } from '../corrections/corrections.ts'
import { isWorkingDay, scheduleDay, scheduleDays } from '../schedule/schedule.ts'

export class LeaveError extends Error {
  code:string
  status:number
  constructor(code:string,status = 400) { super(code); this.name='LeaveError'; this.code=code; this.status=status }
}

export type LeaveStatus = 'PENDING'|'APPROVED'|'REJECTED'|'CANCELLED'
export type LeaveType = 'PAID'|'UNPAID'|'OPTIONAL'|'SHORT'
export type LeavePortion = 'FULL'|'FIRST_HALF'|'SECOND_HALF'
export type LeaveBalance = {month:string,credit:number,available:number,reserved:number,used:number,
  shortHoursLeft:number,optionalHolidayLeft:number,optionalHolidayFrom:string|null}
/** Short leave allowance per calendar month and the most one request may take. */
export const SHORT_LEAVE_MONTH_HOURS=8, SHORT_LEAVE_MAX_HOURS=2
export type LeaveRequest = {
  id:string,employeeId:string,employeeName:string,workDate:string,leaveType:LeaveType,portion:LeavePortion,shortHours:number|null,status:LeaveStatus,
  batchId:string|null,shortStart:string|null,hasAttachment:boolean,note:string,decisionReason:string,decidedBy:string,createdAt:string,updatedAt:string,canDecide:boolean,canOverride:boolean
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
/** Minutes in stored or sent hours: 80 min travels as 1.33333 h. */
const toMinutes=(hours:number)=>Math.round(hours*60)
/** Short-leave minutes already requested (pending or approved) in the month of `day`. */
async function shortMinutesTaken(client:QueryClient,employeeId:string,day:string):Promise<number> {
  const r=await client.query<{h:number}>(`SELECT COALESCE(sum(round(short_hours*60)),0)::float8 AS h FROM leave_requests
    WHERE employee_id=$1 AND leave_type='SHORT' AND status IN ('PENDING','APPROVED') AND month_start=date_trunc('month',$2::date)::date`,[employeeId,day])
  return r.rows[0]!.h
}
/** Optional-holiday use in the calendar year of `day`, and the first date it is allowed (three months after joining). */
async function optionalHoliday(client:QueryClient,employeeId:string,day:string):Promise<{used:number,from:string|null}> {
  const r=await client.query<{used:number,from:string|null}>(`SELECT
      (SELECT count(*)::int FROM leave_requests WHERE employee_id=$1 AND leave_type='OPTIONAL' AND status IN ('PENDING','APPROVED')
        AND date_part('year',work_date)=date_part('year',$2::date)) AS used,
      (SELECT to_char(joined_on+interval '3 months','YYYY-MM-DD') FROM access_employees WHERE id=$1) AS from`,[employeeId,day])
  return r.rows[0]!
}

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
/** `employeeId` when the actor acts for them (`actsFor`) or holds one of `roles` in their company; else 403 `admin_only`, or access denied across companies. */
async function operatorFor(client:QueryClient,actorId:string,employeeId:string,roles:string[]):Promise<string> {
  if (!uuid.test(employeeId)) throw new LeaveError('invalid_id')
  if (await actsFor(client,actorId,employeeId)) return employeeId
  const held=await client.query<{same:boolean}>(`SELECT access_company_of($1)=access_company_of($2) AS same FROM access_operator_roles
    WHERE employee_id=$1 AND active AND role=ANY($3::text[]) ORDER BY same DESC LIMIT 1 FOR SHARE`,[actorId,employeeId,roles])
  if (!held.rows.length) throw new LeaveError('admin_only',403)
  if (!held.rows[0]!.same) throw new AccessDeniedError()
  return employeeId
}
type Slot={day:string,portion:LeavePortion}
/** Refuses days that already hold leave: only the first and the second half of a day fit together (short and optional leave are stored as FULL). */
async function assertFree(client:QueryClient,employeeId:string,slots:Slot[]):Promise<void> {
  const taken=await client.query(`SELECT 1 FROM leave_requests q JOIN unnest($2::date[],$3::text[]) AS w(day,portion) ON q.work_date=w.day
    WHERE q.employee_id=$1 AND q.status IN ('PENDING','APPROVED') AND (q.portion='FULL' OR w.portion='FULL' OR q.portion=w.portion) LIMIT 1`,
    [employeeId,slots.map(s=>s.day),slots.map(s=>s.portion)])
  if (taken.rows.length) throw new LeaveError('date_already_requested',409)
}

/** The caller supplies a pg transaction for every write. */
export async function getLeaveBalance(client:QueryClient,actor:Actor,forEmployeeId?:string):Promise<LeaveBalance> {
  const actorId=await verified(client,actor)
  const employeeId=forEmployeeId&&forEmployeeId!==actorId?await operatorFor(client,actorId,forEmployeeId,['ADMIN']):actorId
  const monthStart=month(await businessDay(client))
  const result=await client.query<{credit:unknown,reserved:unknown,used:unknown}>(
    'SELECT credit,reserved,used FROM leave_balances WHERE employee_id=$1 AND month_start=$2',
    [employeeId,monthStart])
  const optional=await optionalHoliday(client,employeeId,monthStart)
  return {...balance(monthStart,result.rows[0]),shortHoursLeft:(SHORT_LEAVE_MONTH_HOURS*60-await shortMinutesTaken(client,employeeId,monthStart))/60,
    optionalHolidayLeft:Math.max(0,1-optional.used),optionalHolidayFrom:optional.from}
}

/** Longest unpaid range (calendar days, inclusive), most days picked in one request, and how far ahead any leave may be requested. */
export const LEAVE_RANGE_MAX_DAYS=31, LEAVE_WINDOW_DAYS=60
const addDays=(day:string,n:number)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10)
const monthOf=(day:string)=>day.slice(0,7)+'-01'
/** One day of the apply calendar (`taken`: the half already requested on an open day; `name`: which holiday), and the paid leave left in each month it covers. */
export type LeaveDay={date:string,state:'open'|'off'|'holiday'|'requested',taken?:'FIRST_HALF'|'SECOND_HALF',name?:string}
export type LeaveCalendar={days:LeaveDay[],paidLeft:Record<string,number>}
/** The apply calendar: the 1st of last month to 60 days ahead; someone acting for another person reaches at least seven months back. */
export async function leaveCalendar(client:QueryClient,actor:Actor,forEmployeeId?:string):Promise<LeaveCalendar> {
  const actorId=await verified(client,actor)
  const other=!!forEmployeeId&&forEmployeeId!==actorId
  const employeeId=other?await operatorFor(client,actorId,forEmployeeId,['ADMIN']):actorId
  const today=await businessDay(client), to=addDays(today,LEAVE_WINDOW_DAYS)
  const start=monthOf(addDays(monthOf(today),other?-210:-1)) // scheduleDays reads at most a year at a time
  const schedule=await scheduleDays(client,employeeId,start,to)
  // Two halves of one day make it a full one.
  const taken=new Map((await client.query<{d:string,portion:LeavePortion}>(`SELECT to_char(work_date,'YYYY-MM-DD') AS d,CASE WHEN count(*)>1 THEN 'FULL' ELSE min(portion) END AS portion FROM leave_requests
    WHERE employee_id=$1 AND work_date BETWEEN $2 AND $3 AND status IN ('PENDING','APPROVED') GROUP BY work_date`,[employeeId,start,to])).rows.map(r=>[r.d,r.portion]))
  const balances=await client.query<{m:string,credit:unknown,reserved:unknown,used:unknown}>(
    `SELECT to_char(month_start,'YYYY-MM') AS m,credit,reserved,used FROM leave_balances WHERE employee_id=$1 AND month_start BETWEEN $2 AND $3`,[employeeId,start,to])
  const paidLeft:Record<string,number>=Object.fromEntries(schedule.map(d=>[d.date.slice(0,7),1]))
  for (const r of balances.rows) paidLeft[r.m]=balance(r.m,r).available
  return {paidLeft,days:schedule.map((d):LeaveDay=>{
    const held=taken.get(d.date), state=held==='FULL'?'requested':d.kind==='HOLIDAY'?'holiday':d.kind==='WORKING'?'open':'off'
    return state==='open'&&held&&held!=='FULL'?{date:d.date,state,taken:held}:state==='holiday'&&d.holidayName?{date:d.date,state,name:d.holidayName}:{date:d.date,state}
  })}
}

type Pick=Slot&{leaveType:LeaveType}
/** `days` of a multi-day request: up to 31 distinct dates, each paid or unpaid, full or half. Sorted by date. */
function pickedDays(value:unknown):Pick[] {
  if (!Array.isArray(value) || !value.length) throw new LeaveError('invalid_days')
  if (value.length>LEAVE_RANGE_MAX_DAYS) throw new LeaveError('range_too_long')
  const picks=value.map((raw:unknown):Pick=>{
    if (!raw || typeof raw!=='object') throw new LeaveError('invalid_days')
    const {date:day,leaveType,portion='FULL'}=raw as Record<string,unknown>
    if (leaveType!=='PAID' && leaveType!=='UNPAID') throw new LeaveError('invalid_leave_type')
    if (portion!=='FULL' && portion!=='FIRST_HALF' && portion!=='SECOND_HALF') throw new LeaveError('invalid_portion')
    return {day:date(day),leaveType,portion}
  }).sort((a,b)=>a.day.localeCompare(b.day))
  if (new Set(picks.map(p=>p.day)).size!==picks.length) throw new LeaveError('invalid_days')
  return picks
}
const minutes=(hhmm:string)=>Number(hhmm.slice(0,2))*60+Number(hhmm.slice(3,5))

/**
 * Every kind follows the same date window (the 1st of last month … 60 days ahead) and approval flow. Whoever acts for someone (an ADMIN, or their reporting manager) may pass
 * `forEmployeeId` and a `reason`: the request is created APPROVED and logged as an override, outside the window and the optional-holiday wait. Only PAID touches the balance
 * (a half day reserves 0.5, in the work date's month); UNPAID needs that month's paid day used or reserved and may
 * span a range of working days (one row per day, sharing a batch_id). `days` instead of `workDate` picks any working days,
 * each PAID or UNPAID, full or half, as one batch; paid days picked in the same request count towards "paid first".
 * SHORT takes 1 minute to 2 hours (whole minutes, sent as hours) of the month's 8 inside
 * the shift from `shortStart`, and the person's own request cannot start before that day's check-in (`short_before_check_in`); OPTIONAL needs a restricted holiday, three months of service and is once a calendar year.
 */
export async function applyForPaidLeave(client:QueryClient,actor:Actor,input:{workDate?:unknown,days?:unknown,toDate?:unknown,note?:unknown,leaveType?:unknown,portion?:unknown,shortHours?:unknown,shortStart?:unknown,forEmployeeId?:unknown,reason?:unknown}):Promise<{id:string,batchId:string|null,days:string[]}> {
  const actorId=await verified(client,actor)
  const override=input.forEmployeeId!==undefined&&input.forEmployeeId!==null&&input.forEmployeeId!==''
  let employeeId=actorId, reason=''
  if (override) {
    if (typeof input.forEmployeeId!=='string') throw new LeaveError('invalid_id')
    if (input.forEmployeeId===actorId) throw new LeaveError('self_decision_forbidden',403)
    employeeId=await operatorFor(client,actorId,input.forEmployeeId,['ADMIN'])
    if (typeof input.reason!=='string' || !input.reason.trim()) throw new LeaveError('reason_required')
    if (input.reason.length>500) throw new LeaveError('invalid_note')
    reason=input.reason.trim()
  }
  const picks=input.days===undefined||input.days===null?null:pickedDays(input.days)
  const workDate=picks?picks[0]!.day:date(input.workDate), requestNote=note(input.note)||reason
  const toDate=picks?picks.at(-1)!.day:input.toDate===undefined||input.toDate===null||input.toDate===''?workDate:date(input.toDate)
  const leaveType=picks?picks[0]!.leaveType:input.leaveType===undefined?'PAID':input.leaveType
  if (leaveType!=='PAID' && leaveType!=='UNPAID' && leaveType!=='OPTIONAL' && leaveType!=='SHORT') throw new LeaveError('invalid_leave_type')
  const portion=picks?picks[0]!.portion:input.portion===undefined?'FULL':input.portion
  if (portion!=='FULL' && portion!=='FIRST_HALF' && portion!=='SECOND_HALF') throw new LeaveError('invalid_portion')
  if (portion!=='FULL' && leaveType!=='PAID' && leaveType!=='UNPAID') throw new LeaveError('invalid_portion')
  const ranged=!picks&&toDate!==workDate
  if (ranged) {
    if (leaveType!=='UNPAID') throw new LeaveError('range_only_unpaid')
    if (portion!=='FULL') throw new LeaveError('invalid_portion')
    if (toDate<workDate) throw new LeaveError('invalid_date')
    if (Math.round((Date.parse(toDate)-Date.parse(workDate))/86400000)+1>LEAVE_RANGE_MAX_DAYS) throw new LeaveError('range_too_long')
  }
  const shortHours=leaveType==='SHORT'?input.shortHours:null
  if (leaveType==='SHORT' && (typeof shortHours!=='number' || !(shortHours<=SHORT_LEAVE_MAX_HOURS) || toMinutes(shortHours)<1 || Math.abs(shortHours*60-toMinutes(shortHours))>0.001)) throw new LeaveError('invalid_short_hours')
  const shortStart=leaveType==='SHORT'?input.shortStart:null
  if (leaveType==='SHORT' && (typeof shortStart!=='string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(shortStart))) throw new LeaveError('invalid_short_start')
  if (!requestNote) throw new LeaveError('note_required')
  const today=await businessDay(client), first=monthOf(addDays(monthOf(today),-1)), last=addDays(today,LEAVE_WINDOW_DAYS)
  if (!override && (workDate<first || toDate>last)) throw new LeaveError('date_out_of_window')
  if (leaveType==='SHORT') {
    const shift=await scheduleDay(client,employeeId,workDate)
    if (shift.kind==='WORKING' && shift.startTime && shift.requiredMinutes) {
      const from=minutes(shortStart as string), open=minutes(shift.startTime)
      if (from<open || from+toMinutes(shortHours as number)>open+shift.requiredMinutes) throw new LeaveError('short_outside_shift')
    }
    // Short leave never covers a late arrival: once the person has checked in that day (an approved correction counts), their own
    // request cannot start before the minute they checked in. Whoever applies for them (an Admin, or their reporting manager) is not held to this.
    if (!override) {
      const checkIn=(await listEffectiveDaysByEmployee(client,[employeeId],{from:workDate,to:workDate})).get(employeeId)?.[0]?.in?.recordedAt
      if (checkIn && Date.parse(`${workDate}T${shortStart}:00+05:30`)<Math.floor(Date.parse(checkIn)/60000)*60000) throw new LeaveError('short_before_check_in',409)
    }
  }
  // Working days only; a range skips offs and holidays silently, a single or picked date must be one.
  const asked=picks?picks.map(p=>p.day):[], workDays:string[]=[]
  if (!picks) for (let day=workDate; day<=toDate; day=addDays(day,1)) asked.push(day)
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
  const items:Pick[]=picks??workDays.map(day=>({day,leaveType,portion}))
  await assertFree(client,employeeId,items)
  for (const m of months) {
    const inMonth=items.filter(i=>monthOf(i.day)===m)
    const amount=inMonth.reduce((n,i)=>i.leaveType==='PAID'?n+days(i.portion):n,0)
    if (amount>avail.get(m)!) throw new LeaveError('no_paid_day_available',409)
    // Leave without pay only once the paid day is used or reserved (paid days in this same request count), in every month touched.
    if (inMonth.some(i=>i.leaveType==='UNPAID') && avail.get(m)!>amount) throw new LeaveError('paid_leave_available',409)
    if (amount) await client.query(`UPDATE leave_balances SET ${override?'used=used':'reserved=reserved'}+$3 WHERE employee_id=$1 AND month_start=$2`,[employeeId,m,amount])
  }
  if (leaveType==='SHORT' && await shortMinutesTaken(client,employeeId,workDate)+toMinutes(shortHours as number)>SHORT_LEAVE_MONTH_HOURS*60) throw new LeaveError('short_leave_limit',409)
  if (leaveType==='OPTIONAL') {
    if (!(await scheduleDay(client,employeeId,workDate)).restrictedHoliday) throw new LeaveError('not_restricted_holiday')
    const optional=await optionalHoliday(client,employeeId,workDate)
    if (!override && optional.from && workDate<optional.from) throw new LeaveError('optional_holiday_not_yet',409)
    if (optional.used>0) throw new LeaveError('optional_holiday_used',409)
  }
  const batchId=workDays.length>1?randomUUID():null, ids:string[]=[]
  for (const {day,leaveType:kind,portion:part} of items) {
    const id=randomUUID(); ids.push(id)
    await client.query(`INSERT INTO leave_requests(id,employee_id,month_start,work_date,status,note,leave_type,portion,short_hours,short_start,batch_id)
      VALUES ($1,$2,$3,$4,$11,$5,$6,$7,$8,$9,$10)`,[id,employeeId,monthOf(day),day,requestNote,kind,part,shortHours,shortStart,batchId,override?'APPROVED':'PENDING'])
    if (override) await client.query(`INSERT INTO leave_decisions(id,request_id,actor_employee_id,from_status,to_status,reason,is_override)
      VALUES ($1,$2,$3,'PENDING','APPROVED',$4,true)`,[randomUUID(),id,actorId,reason])
  }
  return {id:ids[0]!,batchId,days:workDays}
}

type Row={id:string,month_start:string,status:LeaveStatus,leave_type:LeaveType,work_date:string,portion:LeavePortion}
/**
 * Locks the request (its whole batch: a batch is decided as one) for a status change. All writers lock balances (ascending month)
 * first, then requests, so submissions, decisions and cancellations serialize. The status is re-read under the lock:
 * `already_decided` when someone changed it in between.
 */
async function lockRequest(client:QueryClient,id:string) {
  if (!uuid.test(id)) throw new LeaveError('invalid_id')
  const initial=await client.query<{employee_id:string,batch_id:string|null,status:LeaveStatus}>(
    'SELECT employee_id,batch_id,status FROM leave_requests WHERE id=$1',[id])
  if (!initial.rows.length) throw new LeaveError('request_not_found',404)
  const {employee_id:employeeId,batch_id:batchId,status:from}=initial.rows[0]!
  const scope="(id=$1 OR (batch_id IS NOT NULL AND batch_id=$2)) AND status=$3"
  const months=await client.query<{m:string}>(
    `SELECT DISTINCT to_char(month_start,'YYYY-MM-DD') AS m FROM leave_requests WHERE ${scope} ORDER BY m`,[id,batchId,from])
  const balances=new Map<string,{credit:unknown,reserved:unknown,used:unknown}>()
  for (const {m} of months.rows) {
    const row=await client.query<{credit:unknown,reserved:unknown,used:unknown}>(
      'SELECT credit,reserved,used FROM leave_balances WHERE employee_id=$1 AND month_start=$2 FOR UPDATE',[employeeId,m])
    if (!row.rows.length) throw new LeaveError('request_not_found',404)
    balances.set(m,row.rows[0]!)
  }
  const locked=await client.query<Row>(
    `SELECT id,status,leave_type,portion,to_char(month_start,'YYYY-MM-DD') AS month_start,to_char(work_date,'YYYY-MM-DD') AS work_date
     FROM leave_requests WHERE ${scope} ORDER BY work_date,id FOR UPDATE`,[id,batchId,from])
  if (!locked.rows.length) throw new LeaveError('already_decided',409)
  return {employeeId,from,balances,rows:locked.rows}
}

/**
 * The employee cancels their own leave: a PENDING request on any date, an APPROVED one from today on (past days are already taken).
 * `dates` names some days of the request; without it every day that can still be cancelled goes. The paid day comes back. When other
 * days stay, the cancelled ones become a request of their own, so each request keeps one status.
 */
export async function cancelLeave(client:QueryClient,actor:Actor,id:string,dates?:unknown):Promise<void> {
  const wanted=dates===undefined||dates===null?null:Array.isArray(dates)&&dates.length?new Set(dates.map(date)):undefined
  if (wanted===undefined) throw new LeaveError('invalid_days')
  const actorId=await verified(client,actor)
  const {employeeId,from,rows}=await lockRequest(client,id)
  if (employeeId!==actorId) throw new AccessDeniedError()
  if (from==='CANCELLED') throw new LeaveError('request_cancelled',409)
  if (from==='REJECTED') throw new LeaveError('already_decided',409)
  const today=await businessDay(client), open=(row:Row)=>from==='PENDING'||row.work_date>=today
  const going=wanted?rows.filter(r=>wanted.has(r.work_date)):rows.filter(open)
  if (wanted && going.length!==wanted.size) throw new LeaveError('invalid_days')
  if (!going.length || !going.every(open)) throw new LeaveError('leave_already_taken',409)
  const apart=going.length<rows.length, batchId=apart&&going.length>1?randomUUID():null
  for (const row of going) {
    if (row.leave_type==='PAID') await client.query(`UPDATE leave_balances SET ${from==='PENDING'?'reserved=reserved':'used=used'}-$3 WHERE employee_id=$1 AND month_start=$2`,
      [employeeId,row.month_start,days(row.portion)])
    await client.query("UPDATE leave_requests SET status='CANCELLED',batch_id=CASE WHEN $2 THEN $3::uuid ELSE batch_id END,updated_at=now() WHERE id=$1",[row.id,apart,batchId])
    await client.query(`INSERT INTO leave_decisions(id,request_id,actor_employee_id,from_status,to_status,reason,is_override)
      VALUES ($1,$2,$3,$4,'CANCELLED','',false)`,[randomUUID(),row.id,actorId,from])
  }
}

export async function decidePaidLeave(client:QueryClient,actor:Actor,input:{id:string,decision:unknown,reason?:unknown}):Promise<void> {
  const actorId=await verified(client,actor)
  if (input.decision!=='APPROVE' && input.decision!=='REJECT') throw new LeaveError('invalid_decision')
  const reason=note(input.reason)
  const {employeeId,from,balances,rows}=await lockRequest(client,input.id)
  if (actorId===employeeId) throw new LeaveError('self_decision_forbidden',403)
  if (!(await client.query<{ok:boolean}>('SELECT access_reviews($1,$2) AS ok',[actorId,employeeId])).rows[0]!.ok) throw new AccessDeniedError()
  if (from==='CANCELLED') throw new LeaveError('request_cancelled',409)
  const to=input.decision==='APPROVE'?'APPROVED':'REJECTED'
  if (from===to) throw new LeaveError('already_decided',409)
  const operator=await client.query<{role:string}>(
    "SELECT role FROM access_operator_roles WHERE employee_id=$1 AND active AND role IN ('HR','ADMIN') AND access_company_of($1)=access_company_of($2) FOR SHARE",[actorId,employeeId])
  const override=operator.rows.length>0
  if (override && operator.rows[0]?.role!=='ADMIN' && actor.aal!=='aal2') throw new AccessDeniedError()
  if (!override && from!=='PENDING') throw new LeaveError('manager_cannot_override',403)
  if ((to==='REJECTED' || override) && !reason) throw new LeaveError('reason_required')
  for (const {id,month_start:monthStart,leave_type:leaveType,work_date:workDate,portion} of rows) {
    // Reviving a rejected request must not double-book a date that was requested again since.
    if (from==='REJECTED') await assertFree(client,employeeId,[{day:workDate,portion}])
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

/**
 * An ADMIN or the reporting manager settles ONE day of someone they act for, whatever was decided before: approve or reject it,
 * or (paid / unpaid leave) switch its type. The day leaves its batch, so the other days keep their own status. The month's single paid day
 * still holds: a paid approval beyond it is refused. Logged in leave_decisions and in the person's change history.
 */
export async function overrideLeave(client:QueryClient,actor:Actor,input:{id:string,decision:unknown,leaveType?:unknown,reason?:unknown}):Promise<void> {
  const actorId=await verified(client,actor)
  if (input.decision!=='APPROVE' && input.decision!=='REJECT') throw new LeaveError('invalid_decision')
  const reason=note(input.reason)
  if (!reason) throw new LeaveError('reason_required')
  const {employeeId,from,balances,rows}=await lockRequest(client,input.id)
  await operatorFor(client,actorId,employeeId,['ADMIN'])
  if (actorId===employeeId) throw new LeaveError('self_decision_forbidden',403)
  if (from==='CANCELLED') throw new LeaveError('request_cancelled',409)
  const row=rows.find(r=>r.id===input.id), to=input.decision==='APPROVE'?'APPROVED':'REJECTED'
  if (!row) throw new LeaveError('already_decided',409)
  const switchable=(t:unknown)=>t==='PAID'||t==='UNPAID'
  const type=(input.leaveType===undefined||to==='REJECTED'?row.leave_type:input.leaveType) as LeaveType
  if (type!==row.leave_type && !(switchable(type)&&switchable(row.leave_type))) throw new LeaveError('invalid_leave_type')
  if (from===to && type===row.leave_type) throw new LeaveError('already_decided',409)
  if (from==='REJECTED') await assertFree(client,employeeId,[{day:row.work_date,portion:row.portion}])
  const held=balances.get(row.month_start)!, amount=days(row.portion)
  const reserved=number(held.reserved)-(row.leave_type==='PAID'&&from==='PENDING'?amount:0)
  const used=number(held.used)-(row.leave_type==='PAID'&&from==='APPROVED'?amount:0)+(type==='PAID'&&to==='APPROVED'?amount:0)
  if (reserved+used>number(held.credit)) throw new LeaveError('no_paid_day_available',409)
  await client.query('UPDATE leave_balances SET reserved=$3,used=$4 WHERE employee_id=$1 AND month_start=$2',[employeeId,row.month_start,reserved,used])
  await client.query('UPDATE leave_requests SET status=$2,leave_type=$3,batch_id=NULL,updated_at=now() WHERE id=$1',[row.id,to,type])
  await client.query(`INSERT INTO leave_decisions(id,request_id,actor_employee_id,from_status,to_status,reason,is_override)
    VALUES ($1,$2,$3,$4,$5,$6,true)`,[randomUUID(),row.id,actorId,from,to,reason])
  await client.query('INSERT INTO access_employee_audit(employee_id,actor_employee_id,action,detail) VALUES ($1,$2,$3,$4::jsonb)',
    [employeeId,actorId,'override.leave',JSON.stringify({date:row.work_date,from,to,fromType:row.leave_type,toType:type,reason})])
}

/** Reads (no lock) the request an attachment call names and checks the caller may touch its attachment. */
async function attachmentTarget(client:QueryClient,actor:Actor,id:string,view:boolean) {
  const actorId=await verified(client,actor)
  if (!uuid.test(id)) throw new LeaveError('invalid_id')
  const r=await client.query<{employee_id:string,batch_id:string|null,status:LeaveStatus,attachment_path:string|null}>(
    'SELECT employee_id,batch_id,status,attachment_path FROM leave_requests WHERE id=$1',[id])
  if (!r.rows.length) throw new LeaveError('request_not_found',404)
  const row=r.rows[0]!, owner=row.employee_id===actorId
  if (!owner || (!view && row.status!=='PENDING')) {
    const ok=view && !owner && (await client.query<{ok:boolean}>('SELECT access_reviews($1,$2) AS ok',[actorId,row.employee_id])).rows[0]!.ok
    // Whoever filed this leave for someone else (already approved) may attach the document.
    const filed=!view && !owner && await actsFor(client,actorId,row.employee_id) && (await client.query<{mine:boolean}>(`SELECT d.is_override AND d.actor_employee_id=$1 AS mine
      FROM leave_decisions d WHERE d.request_id=$2 ORDER BY d.decided_at DESC,d.id DESC LIMIT 1`,[actorId,id])).rows[0]?.mine===true
    if (!ok && !filed) throw new LeaveError('attachment_not_allowed',403)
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

/**
 * The actor's own requests and those they review (access_reviews: reports only, unless a person has no manager at all).
 * With `employeeId` (ADMIN or HR of that company, or their reporting manager) only that person's, every status.
 */
export async function listLeaveRequests(client:QueryClient,actor:Actor,employeeId?:string):Promise<LeaveRequest[]> {
  const actorId=await verified(client,actor)
  if (employeeId) await operatorFor(client,actorId,employeeId,['ADMIN','HR'])
  const result=await client.query<{
    id:string,employee_id:string,display_name:string,work_date:string,leave_type:LeaveType,portion:LeavePortion,short_hours:number|null,status:LeaveStatus,
    batch_id:string|null,short_start:string|null,has_attachment:boolean,note:string,decision_reason:string|null,decided_by:string|null,created_at:string,updated_at:string,can_decide:boolean,can_override:boolean
  }>(`SELECT q.id,q.employee_id,e.display_name,
      to_char(q.work_date,'YYYY-MM-DD') AS work_date,q.leave_type,q.portion,q.short_hours::float8 AS short_hours,q.status,q.batch_id,to_char(q.short_start,'HH24:MI') AS short_start,(q.attachment_path IS NOT NULL) AS has_attachment,q.note,d.reason AS decision_reason,d.decided_by,
      to_char(q.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
      to_char(q.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at,
      (q.status='PENDING' AND v.reviews) AS can_decide,
      (q.status<>'CANCELLED' AND v.reviews AND op.employee_id IS NOT NULL) AS can_override
     FROM leave_requests q JOIN access_employees e ON e.id=q.employee_id
     LEFT JOIN LATERAL (SELECT x.reason,a.display_name AS decided_by FROM leave_decisions x JOIN access_employees a ON a.id=x.actor_employee_id WHERE x.request_id=q.id ORDER BY x.decided_at DESC,x.id DESC LIMIT 1) d ON true
     LEFT JOIN access_operator_roles op ON op.employee_id=$1 AND op.active AND op.role IN ('HR','ADMIN') AND access_company_of($1)=e.company
     JOIN (SELECT p.id,access_reviews($1,p.id) AS reviews FROM access_employees p) v ON v.id=q.employee_id
    WHERE CASE WHEN $2::uuid IS NULL THEN q.employee_id=$1 OR v.reviews ELSE q.employee_id=$2 END
    ORDER BY q.created_at DESC,q.id DESC LIMIT 300`,[actorId,employeeId??null])
  return result.rows.map(row=>({id:row.id,employeeId:row.employee_id,employeeName:row.display_name,
    workDate:row.work_date,leaveType:row.leave_type,portion:row.portion,shortHours:row.short_hours,status:row.status,batchId:row.batch_id,shortStart:row.short_start,hasAttachment:row.has_attachment,note:row.note,decisionReason:row.decision_reason??'',decidedBy:row.decided_by??'',createdAt:row.created_at,
    updatedAt:row.updated_at,canDecide:row.can_decide,canOverride:row.can_override}))
}
