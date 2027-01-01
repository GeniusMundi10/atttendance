'use client'
// PURPOSE: Apply for leave under the policy (paid, unpaid, short leave, optional holiday; full or half days) with a plain form: type, duration, one date or more (each with an
// optional end date), reason; more than one day lists each with its own length. An Admin or reporting manager can pick someone else at the top (approved at once) and change that person's requests below.
// "Add another date" puts separate dates or ranges in the same request. MyLeave lists one's own requests by month, with cancelling day by day; LeaveRequests is the reporting manager's list (Admin Home, or "Team requests" here).
// Each month's paid leave goes to the first days and the rest turn unpaid (autoType.ts). They arrive as one batch (one card, one decision);
// an optional attachment (pdf/jpg/png, 5 MB) goes to Storage through a signed URL after the request is created.
import { Suspense, useEffect, useState, type CSSProperties, type FormEvent } from 'react'
import { useSearchParams } from 'next/navigation'
import { ApiError, Icon, api, cached, useAuth, useLive } from '../AppShell'
import { dayLabel } from '../Home'
import { useOnRefresh } from '../PullToRefresh'
import { toast } from '../Toast'
import { FieldTag, useFieldMarks } from '../field/marks'
import { ChangeList } from '../admin/Override'
import { PersonPicker, useActing } from '../PersonPicker'
import { datesText, hoursText, timeText } from '../dates'
import { MyRequests } from '../MyRequests'
import '../field/field.css'
import { autoTypes, units, type DayType } from './autoType'

type Balance={month:string,credit:number,available:number,reserved:number,used:number,shortHoursLeft:number,optionalHolidayLeft:number,optionalHolidayFrom:string|null}
type Dates={id:number,from:string,to:string|null}
type LeaveType='PAID'|'UNPAID'|'OPTIONAL'|'SHORT'
type Portion='FULL'|'FIRST_HALF'|'SECOND_HALF'
type Calendar={days:{date:string,state:'open'|'off'|'holiday'|'requested',taken?:'FIRST_HALF'|'SECOND_HALF',name?:string}[],paidLeft:Record<string,number>}

export type LeaveRequest={id:string,employeeId:string,employeeName:string,workDate:string,leaveType:LeaveType,portion:Portion,shortHours:number|null,status:'PENDING'|'APPROVED'|'REJECTED'|'CANCELLED',note:string,decisionReason:string,createdAt:string,canDecide:boolean,canOverride:boolean,batchId:string|null,shortStart:string|null,hasAttachment:boolean}
const labels:Record<string,string>={
  date_out_of_window:'Pick a date from the 1st of last month up to 60 days ahead.',
  admin_only:'You can only do this for people in your team.',
  range_only_unpaid:'A date range is only for leave without pay, in full days.',
  range_too_long:'A range can be at most 31 days.',
  no_working_days_in_range:'Every day in that range is already off. Pick other dates.',
  invalid_short_start:'Enter a start time for the short leave.',
  short_outside_shift:'Short leave must fall within your shift hours.',
  short_before_check_in:'Short leave can’t cover a late arrival. It can start only from your check-in time.',
  attachment_not_allowed:'Attachments cannot be added to this request.',
  attachment_not_found:'That attachment is no longer available.',
  invalid_file:'Attach a PDF, JPG or PNG up to 5 MB.',
  storage_unavailable:'File storage is not available right now. Try again later.',
  not_scheduled_work_date:'That day is already off (Sunday or a holiday). Pick a working day.',
  no_paid_day_available:'Not enough paid leave left in that month.',
  invalid_days:'Those days are not in this request any more. The list now shows its latest status.',
  leave_already_taken:'That leave is in the past, so it cannot be cancelled. Ask your manager to change it.',
  paid_leave_available:'Use your paid leave first. Leave without pay is only for after it is used.',
  short_leave_limit:'That would go over the 8 hours of short leave this month.',
  invalid_short_hours:'Short leave is 2 hours at most.',
  not_restricted_holiday:'An optional holiday can only be taken on a restricted holiday.',
  optional_holiday_not_yet:'The optional holiday is available after three months of service.',
  optional_holiday_used:'You have already used your optional holiday this year.',
  invalid_portion:'Half days are only for paid or unpaid leave.',
  date_already_requested:'There is already leave on that date. Only the first and the second half of a day can be asked for separately.',
  note_required:'Add a reason for your leave.',
  reason_required:'Enter a reason.',
  self_decision_forbidden:'You cannot decide your own request, or apply for yourself this way.',
  manager_cannot_override:'Only HR or an administrator can override a decision.',
  already_decided:'This request was already decided, so it cannot be changed here. The list now shows its latest status.',
  request_cancelled:'This request was already cancelled. The list now shows its latest status.',
  access_denied:'You do not have access to this request.',
  sign_in_required:'Sign in to continue.',
}
const statusText={PENDING:'Pending',APPROVED:'Approved',REJECTED:'Rejected',CANCELLED:'Cancelled'}
const typeText:Record<LeaveType,string>={PAID:'Paid leave',UNPAID:'Leave without pay',OPTIONAL:'Optional holiday',SHORT:'Short leave'}
const portionText:Record<Portion,string>={FULL:'',FIRST_HALF:' · first half',SECOND_HALF:' · second half'}
const addHours=(t:string,h:number)=>{const [a,b]=t.split(':').map(Number),m=Math.min(a*60+b+Math.round(h*60),1440)%1440;return String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0')}
const ist=(days:number)=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date(Date.now()+days*864e5))
const toMinutes=(t:string)=>Number(t.slice(0,2))*60+Number(t.slice(3,5))
const MAX_FILE=5*1024*1024
const dayOf=(d:string)=>dayLabel.format(new Date(d+'T12:00:00+05:30'))
const tagText=(r:LeaveRequest)=>(r.leaveType==='SHORT'?`Short · ${hoursText(r.shortHours??0)}`:({PAID:'Paid',UNPAID:'Unpaid',OPTIONAL:'Optional'} as const)[r.leaveType])+HALF[r.portion]
/** "1 paid · 3.5 unpaid" for days of more than one type or length. */
const split=(days:{leaveType:string,portion:Portion}[])=>(['PAID','UNPAID'] as const).map(t=>[days.reduce((n,d)=>d.leaveType===t?n+units(d.portion):n,0),t.toLowerCase()] as const).filter(x=>x[0]>0).map(x=>x.join(' ')).join(' · ')
const mixed=(g:LeaveRequest[])=>g.some(r=>r.leaveType!==g[0].leaveType||r.portion!==g[0].portion)
/** Days missing in the middle (a Sunday between two days does not count): the first and last date alone would mislead. */
const gaps=(g:LeaveRequest[])=>g.some((r,i)=>{if (!i) return false;const from=Date.parse(g[i-1].workDate),n=(Date.parse(r.workDate)-from)/864e5;return n>2||(n===2&&new Date(from+864e5).getUTCDay()!==0)})
/** Two separate days are named one by one ("22 Dec & 26 Dec"), never as a range. */
const pair=(g:LeaveRequest[])=>g.length===2&&gaps(g)
const HALF:Record<Portion,string>={FULL:'',FIRST_HALF:' · 1st half',SECOND_HALF:' · 2nd half'}
const monthText=(m:string)=>new Intl.DateTimeFormat('en-IN',{month:'long',timeZone:'UTC'}).format(new Date(m+'-01T00:00:00Z'))
const appliedAt=new Intl.DateTimeFormat('en-IN',{day:'numeric',month:'short',hour:'numeric',minute:'2-digit',timeZone:'Asia/Kolkata'})
const done=['Request submitted for approval.','Decision recorded.']
// Through the shared api(): reads are remembered and dropped on a leave signal or any write. Errors keep their code as the message.
async function call<T>(path:string,token:string,init?:RequestInit):Promise<T> {
  try { return await api<T>(path,token,init) }
  catch (e) { if (e instanceof DOMException) throw e; throw Error(e instanceof ApiError?e.code:'service_unavailable') }
}
/** One day of a request: an orange (paid) or dark (unpaid) dot, half filled for a half day, then the date. Screen readers get it in words. */
const DayDot=({r}:{r:LeaveRequest})=><><i className={'wfh-dot '+r.portion}/>{dayOf(r.workDate)}<span className="sr-only"> {tagText(r)}</span></>
function Message({message}:{message:string}) {
  const {requireMfa}=useAuth()
  useEffect(()=>{if (message==='mfa_required') requireMfa()},[message])
  const friendly=labels[message]??(message==='mfa_required'?'Verify your authenticator to continue.':message==='service_unavailable'?'Leave is temporarily unavailable. Pull down to try again.':message)
  return friendly?<p role="status" className={done.includes(message)?'notice':'form-error'}>{friendly}</p>:null
}

/** The requests this reader may see (own and their people's), kept fresh, with sending an answer and opening an attachment. `refresh` reloads when it changes. */
function useRequests(refresh=0,onLoaded?:(requests:LeaveRequest[])=>void) {
  const {token}=useAuth()
  const [requests,setRequests]=useState<LeaveRequest[]|null>(()=>cached<{requests:LeaveRequest[]}>('/api/leave/requests')?.requests??null)
  const [message,setMessage]=useState('')
  const [busy,setBusy]=useState(false)
  const [reload,setReload]=useState(0)
  useOnRefresh(()=>setReload(n=>n+1))
  useLive(['leave'],()=>setReload(n=>n+1))
  useEffect(()=>{
    if (!token) return
    const controller=new AbortController()
    call<{requests:LeaveRequest[]}>('/api/leave/requests',token,{signal:controller.signal})
      .then(data=>{if (!controller.signal.aborted) {setRequests(data.requests);onLoaded?.(data.requests)}})
      .catch(e=>{if (!controller.signal.aborted) setMessage(e instanceof Error?e.message:'service_unavailable')})
    return ()=>controller.abort()
  },[token,reload,refresh])
  // The server checks the current status, so a screen left open can fail here; either way the list is read again.
  async function send(path:string,body:object,ok:string) {
    if (!token || busy) return
    setBusy(true)
    try {
      await call('/api/leave/requests/'+path,token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
      toast(ok);setMessage('')
    } catch(e) {setMessage(e instanceof Error?e.message:'service_unavailable')} finally {setReload(x=>x+1);setBusy(false)}
  }
  async function view(id:string) {
    if (!token) return
    const tab=window.open('','_blank')
    if (tab) tab.opener=null
    try {
      const {url}=await call<{url:string}>('/api/leave/requests/'+id+'/attachment',token)
      if (tab) tab.location.href=url; else toast('Allow pop-ups to view the attachment.')
    } catch(e) {tab?.close();setMessage(e instanceof Error?e.message:'service_unavailable')}
  }
  return {requests,message,busy,send,view}
}
/** One card per batch (rows sharing a batchId), its days in order; a row without one stands alone. Decisions use the first row's id. */
function batched(rows:LeaveRequest[]) {
  const batches=new Map<string,LeaveRequest[]>()
  for (const r of rows) { const k=r.batchId??r.id; batches.set(k,[...(batches.get(k)??[]),r]) }
  return [...batches.values()].map(g=>g.sort((a,b)=>a.workDate.localeCompare(b.workDate)))
}

/** One's own requests, by month. */
function MyLeave({refresh,month,onMonth,onLoaded}:{refresh:number,month:string,onMonth:(month:string)=>void,onLoaded:()=>void}) {
  const {me}=useAuth(), {requests,message,busy,send,view}=useRequests(refresh,onLoaded)
  // The request being cancelled, and which of its days are ticked (none to start with; a single day needs no tick).
  const [undo,setUndo]=useState('')
  const [going,setGoing]=useState<Set<string>>(new Set())
  const at=(t:string)=>timeText('2000-01-01T'+t+':00+05:30')
  // "5:45 to 6:30 pm": am or pm is said once when both share it.
  const between=(a:string,b:string)=>(a.slice(-2)===b.slice(-2)?a.slice(0,-3):a)+' to '+b
  const what=(g:LeaveRequest[])=>{const r=g[0]!
    if (mixed(g)) return split(g).replaceAll(' · ',', ')
    if (r.leaveType==='SHORT') return 'Short leave'+(r.shortStart&&r.shortHours?', '+between(at(r.shortStart),at(addHours(r.shortStart,r.shortHours))):', '+hoursText(r.shortHours??0))
    return typeText[r.leaveType]+portionText[r.portion].replace(' · ',', ')+(g.length>1?`, ${g.length} days`:'')}
  const groups=batched((requests??[]).filter(r=>!!me&&r.employeeId===me.employeeId))
  if (requests===null||!me) return <><Message message={message}/><p className="muted">Loading…</p></>
  return <><Message message={message}/><MyRequests month={month} onMonth={onMonth} rows={groups.map(group=>{const request=group[0]!
    return {id:request.batchId??request.id,date:request.workDate,when:datesText(group.map(r=>r.workDate)),what:what(group),status:request.status,body:<>
      {/* Hidden while cancelling: the tick list below shows the same days. */}
      {mixed(group)&&undo!==request.id&&<ul className="lv-days" aria-label="Days">{group.map(r=><li key={r.id} className={'lv-'+r.leaveType.toLowerCase()}><DayDot r={r}/></li>)}</ul>}
      {request.note&&<p className="leave-note"><b>Reason</b>{request.note}</p>}
      {request.decisionReason&&<p className={'leave-note '+request.status.toLowerCase()}><b>{request.status==='REJECTED'?'Rejection reason':'Decision note'}</b>{request.decisionReason}</p>}
      {request.hasAttachment&&<button type="button" className="hide" onClick={()=>void view(request.id)}><Icon name="file" size={14}/> View attachment</button>}
      {(()=>{
        // Waiting: any day. Approved: today and later; days already taken stay.
        const can=request.status==='PENDING'?group:request.status==='APPROVED'?group.filter(r=>r.workDate>=ist(0)):[]
        if (!can.length) return null
        if (undo!==request.id) return <div className="undo"><button type="button" className="secondary" onClick={()=>{setUndo(request.id);setGoing(new Set(can.length>1?[]:[can[0]!.workDate]))}}>Cancel leave</button></div>
        const days=[...new Set(can.map(r=>r.workDate))].filter(d=>going.has(d))
        return <div className="undo asking">
          {can.length>1?<fieldset><legend>Tick the days to cancel</legend>{can.map(r=><label key={r.id} className={'lv-'+r.leaveType.toLowerCase()}><input type="checkbox" checked={going.has(r.workDate)}
            onChange={e=>setGoing(old=>{const next=new Set(old);if (e.target.checked) next.add(r.workDate); else next.delete(r.workDate);return next})}/><DayDot r={r}/></label>)}</fieldset>:<span>Cancel this leave?</span>}
          {request.status==='APPROVED'&&days.length>0&&<p>Check in and out on {days.length>1?'these days':'that day'}, or you will be marked absent.</p>}
          <button type="button" className="secondary" disabled={busy} onClick={()=>setUndo('')}>{can.length>1?'Back':'No'}</button>
          <button type="button" disabled={busy||!days.length} onClick={()=>void send(request.id+'/cancel',{dates:days},days.length>1?`${days.length} days cancelled.`:'Leave cancelled.').then(()=>setUndo(''))}>{can.length===1?'Yes, cancel':days.length?`Cancel ${days.length} ${days.length===1?'day':'days'}`:'Cancel days'}</button>
        </div>
      })()}</>}})}/></>
}

/** Requests of the people who report to this reader. With a `title` the list hides while empty. */
export function LeaveRequests({title,onLoaded}:{title?:string,onLoaded?:(requests:LeaveRequest[])=>void}) {
  const {me}=useAuth(), {requests,message,busy,send,view}=useRequests(0,onLoaded)
  const [reasons,setReasons]=useState<Record<string,string>>({})
  const {marks,halves}=useFieldMarks(ist(0),ist(60),true)
  const [history,setHistory]=useState(false)
  const decide=(id:string,decision:'APPROVE'|'REJECT')=>send(id+'/decision',{decision,reason:reasons[id]??''},'Decision recorded.')
  const groups=batched((requests??[]).filter(r=>!!me&&r.employeeId!==me.employeeId))
  const open=(g:LeaveRequest[])=>g[0]!.status==='PENDING'
  const old=groups.filter(g=>!open(g)),past=history&&old.length>0,shown=past?old:groups.filter(open)
  // A titled section with nothing in it is not shown; with only past requests, just the link to them is.
  if (title&&!groups.length) return message?<Message message={message}/>:null
  const quiet=!!title&&!shown.length
  return <div className="rq-slim">
    <div className={title&&!quiet?'section-head':'leave-tools'}>{title&&!quiet&&<h2>{title}</h2>}{old.length>0&&<button type="button" className="hide" aria-pressed={past} onClick={()=>setHistory(!past)}><Icon name="history" size={14}/> {past?'Back to open':quiet?'Leave history':'History'}</button>}</div>
    <Message message={message}/>
    {requests===null||!me?<p className="muted">Loading…</p>:shown.length?<ul className="rq-list">{shown.map((group,index)=>{const request=group[0],last=group[group.length-1];return <li key={request.batchId??request.id} className="rq" style={{'--i':index} as CSSProperties}>
      <div className="rq-head">
        <span className="tile"><Icon name="leave" size={18}/></span>
        {/* A reviewer reads: who and when they applied, then what they ask for (days and type), then why. */}
        {(()=>{const dates=group.length>1?dayOf(request.workDate)+(pair(group)?' & ':' – ')+dayOf(last.workDate):dayOf(request.workDate)
          // Left: name, and the days asked for under it. Right: the type. When they applied goes under the reason.
          const extra=request.leaveType==='SHORT'?(request.shortStart&&request.shortHours?` · ${request.shortStart}–${addHours(request.shortStart,request.shortHours)}`:''):group.length>1&&!mixed(group)?` · ${group.length} working days`:''
          return <><span className="who"><b>{request.employeeName}<FieldTag kind={marks[request.employeeId]?.[request.workDate]} half={halves[request.employeeId]?.[request.workDate]}/></b>
              <small className="asked wrap">{dates}{extra}</small></span>
            <span className="rq-meta"><span className={'kind '+(mixed(group)?'':request.leaveType.toLowerCase())}>{mixed(group)?split(group):tagText(request)}</span></span></>})()}
        <span className={'status '+request.status.toLowerCase()}>{statusText[request.status]}</span>
      </div>
      <div className="rq-body">
      {group.length>1&&(mixed(group)||(gaps(group)&&!pair(group)))&&<ul className="lv-days" aria-label="Days">{group.map(r=><li key={r.id} className={'lv-'+r.leaveType.toLowerCase()}><DayDot r={r}/></li>)}</ul>}
      {request.hasAttachment&&<button type="button" className="secondary" onClick={()=>void view(request.id)}>View attachment</button>}
      {request.note && <p className="leave-note"><b>Reason</b>{request.note}</p>}
      {(()=>{const old=request.status==='PENDING'&&Date.now()-new Date(request.createdAt).getTime()>2*864e5
        return <p className={'applied-on'+(old?' old':'')}>Applied on {appliedAt.format(new Date(request.createdAt))}{old&&' · waiting over 2 days'}</p>})()}
      {request.decisionReason && <p className={'leave-note '+request.status.toLowerCase()}><b>{request.status==='REJECTED'?'Rejection reason':'Decision note'}</b>{request.decisionReason}</p>}
      {(request.canDecide||request.canOverride)&&(()=>{
        // Rejections and HR overrides must carry a message; a manager approving a pending request need not.
        const reason=(reasons[request.id]??'').trim()
        return <div className="decide">
          <label><span className="sr-only">Message to employee</span><input value={reasons[request.id]??''} maxLength={1000} placeholder="Message" onChange={e=>setReasons(old=>({...old,[request.id]:e.target.value}))}/></label>
          <div className="decide-buttons">{request.status==='PENDING'?<><button disabled={busy||(request.canOverride&&!reason)} onClick={()=>void decide(request.id,'APPROVE')}>Approve</button><button className="secondary" disabled={busy||!reason} onClick={()=>void decide(request.id,'REJECT')}>Reject</button></>
            :request.canOverride?<button className="secondary" disabled={busy||!reason} onClick={()=>void decide(request.id,request.status==='APPROVED'?'REJECT':'APPROVE')}>Override to {request.status==='APPROVED'?'reject':'approve'}</button>:null}</div>
        </div>
      })()}
      </div>
    </li>})}</ul>:!quiet&&<p className="muted">No leave requests from your team.</p>}
  </div>
}

const TYPES=['PAID','UNPAID','SHORT','OPTIONAL'] as LeaveType[]
const isDate=(v:string|null)=>/^\d{4}-\d{2}-\d{2}$/.test(v??'')?v!:''
const isTime=(v:string|null)=>/^([01]\d|2[0-3]):[0-5]\d$/.test(v??'')?v!:''
const OFF={off:'Weekly off',holiday:'Holiday',requested:'Already requested'}

function Portal() {
  const {token,operator,manager}=useAuth()
  const params=useSearchParams(), acting=useActing()
  // Who the leave is for: ?for= comes from the person page; empty means yourself.
  const [who,setWho]=useState(()=>params.get('for')??'')
  const forId=who&&who!==acting?.me.employeeId?who:'', forName=acting?.people.find(p=>p.employeeId===forId)?.displayName.split(' ')[0]??'them'
  // ?date=, ?type=, ?portion=, ?start= and ?end= come from a day in History (absent, half day, late or left early).
  const [leaveType,setLeaveType]=useState<LeaveType>(()=>TYPES.find(t=>t===params.get('type'))??'PAID')
  // One row per date. `to` is null for a single date and a string once "End date" was tapped ('' until it is picked).
  const [dates,setDates]=useState<Dates[]>(()=>[{id:0,from:isDate(params.get('date')),to:null}])
  const from=dates[0]!.from, setDate=(i:number,change:Partial<Dates>)=>setDates(all=>all.map((d,j)=>j===i?{...d,...change}:d)), clearDates=()=>setDates([{id:0,from:'',to:null}])
  // "Leave duration" is asked for one day; with more, each day has its own length and those not chosen by hand keep this one.
  const [length,setLength]=useState<Portion>(()=>(['FIRST_HALF','SECOND_HALF'] as Portion[]).find(x=>x===params.get('portion'))??'FULL')
  const [portions,setPortions]=useState<Record<string,Portion>>({})
  const [listMonth,setListMonth]=useState('')
  const [note,setNote]=useState('')
  const [shortStart,setShortStart]=useState(()=>isTime(params.get('start')))
  const [shortEnd,setShortEnd]=useState(()=>isTime(params.get('end')))
  const [file,setFile]=useState<File|null>(null)
  const [calendar,setCalendar]=useState<Calendar>()
  const [balance,setBalance]=useState<Balance>()
  const [message,setMessage]=useState('')
  const [busy,setBusy]=useState(false)
  const [reload,setReload]=useState(0)
  useOnRefresh(()=>setReload(n=>n+1))
  const [live,setLive]=useState(0)
  useLive(['leave'],()=>setLive(n=>n+1)) // the list below reloads itself
  useEffect(()=>{setBalance(undefined);setCalendar(undefined)},[token,forId])
  useEffect(()=>{
    if (!token) return
    const controller=new AbortController()
    call<{balance:Balance,calendar:Calendar}>('/api/leave/balance'+(forId?'?employeeId='+encodeURIComponent(forId):''),token,{signal:controller.signal})
      .then(a=>{if (!controller.signal.aborted) {setBalance(a.balance);setCalendar(a.calendar)}})
      .catch(e=>{if (!controller.signal.aborted) setMessage(e instanceof Error?e.message:'service_unavailable')})
    return ()=>controller.abort()
  },[token,reload,live,forId])
  const daily=leaveType==='PAID'||leaveType==='UNPAID'
  const min=calendar?.days[0]?.date, max=calendar?.days.at(-1)?.date, spans=(daily?dates:dates.slice(0,1)).filter(s=>s.from)
  const range=daily&&from?(calendar?.days??[]).filter(d=>spans.some(s=>d.date>=s.from&&d.date<=(s.to||s.from))):[]
  // Days off and days already asked for are shown but not sent. A day with one half taken offers the other half only.
  const lengths=(d:Calendar['days'][number]):Portion[]=>d.taken?[d.taken==='FIRST_HALF'?'SECOND_HALF':'FIRST_HALF']:['FULL','FIRST_HALF','SECOND_HALF']
  const picks:Record<string,Portion>=Object.fromEntries(range.filter(d=>d.state==='open').map(d=>{const can=lengths(d),p=portions[d.date]??length;return [d.date,can.includes(p)?p:can[0]!]}))
  const many=daily&&(dates.length>1||dates[0]!.to!==null), single=!many&&range[0]?.state==='open'?lengths(range[0]):null
  const types=autoTypes(picks,calendar?.paidLeft??{}), days=Object.keys(picks).map(date=>({date,leaveType:types[date]!,portion:picks[date]!}))
  const left=(m:string)=>calendar?.paidLeft[m]??0, after=(m:string)=>days.reduce((n,d)=>d.leaveType==='PAID'&&d.date.startsWith(m)?n-units(d.portion):n,left(m))
  const months=[...new Set(days.map(d=>d.date.slice(0,7)))]
  // Nobody has to choose paid or unpaid: the month's paid leave always goes first, so the list offers whichever applies.
  const month=(from||ist(0)).slice(0,7), next:DayType=!calendar||left(month)>0?'PAID':'UNPAID'
  // Short leave: length is To - From, to the minute.
  const minutes=shortStart&&shortEnd?toMinutes(shortEnd)-toMinutes(shortStart):0, hoursLeft=balance?.shortHoursLeft??0
  const optionalFrom=!forId&&balance?.optionalHolidayFrom&&balance.optionalHolidayFrom>ist(0)?balance.optionalHolidayFrom:''
  const outside=(d:string|null)=>!!d&&!!min&&!!max&&(d<min||d>max)
  const problem=spans.some(s=>outside(s.from)||(daily&&outside(s.to)))?`Pick dates from ${dayOf(min!)} to ${dayOf(max!)}.`
    :leaveType==='SHORT'?!shortStart||!shortEnd?'':minutes<=0?'To must be after From.':minutes>120?'Short leave is 2 hours at most.':from.slice(0,7)===ist(0).slice(0,7)&&minutes>Math.round(hoursLeft*60)?`Only ${hoursText(hoursLeft)} of short leave left this month.`:''
    :!daily||!from||!calendar?'':spans.some(s=>s.to&&s.to<s.from)?'To must be on or after From.':days.length>31?'At most 31 days in one request.':!days.length?range.length>1?'All of those days are off or already requested.':`${dayOf(from)}: ${OFF[range[0]?.state as keyof typeof OFF]?.toLowerCase()??'not available'}${range[0]?.name?` (${range[0].name})`:''}. Pick another day.`
    // The one thing the split cannot settle: half a paid day is left and only full days are picked (the server refuses it too).
    :months.filter(m=>after(m)>0&&days.some(d=>d.date.startsWith(m)&&d.leaveType==='UNPAID')).map(m=>`Half a paid day is left in ${monthText(m)}. Make one of the days a half day to use it first.`)[0]??''
  const ready=!!from&&!problem&&!!note.trim()&&!!calendar&&(leaveType!=='SHORT'||minutes>0)
  async function apply(event:FormEvent) {
    event.preventDefault()
    if (!token || busy || !ready) return
    setBusy(true)
    const form=event.currentTarget as HTMLFormElement
    try {
      const body={...(forId?{forEmployeeId:forId,reason:note}:{note}),...(daily?{days}:{workDate:from,leaveType}),...(leaveType==='SHORT'?{shortHours:minutes/60,shortStart}:{})}
      const created=await call<{id:string}>('/api/leave/requests',token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
      let upFailed=false
      if (file) try {
        const {uploadUrl}=await call<{uploadUrl:string}>('/api/leave/requests/'+created.id+'/attachment',token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({contentType:file.type,size:file.size,name:file.name})})
        const put=await fetch(uploadUrl,{method:'PUT',headers:{'Content-Type':file.type},body:file})
        if (!put.ok) throw Error('upload_failed')
        await call('/api/leave/requests/'+created.id+'/attachment/confirm',token,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
      } catch { upFailed=true }
      if (!forId) setListMonth((days[0]?.date??from).slice(0,7))
      clearDates();setPortions({});setLength('FULL');setShortStart('');setShortEnd('');setNote('');setFile(null);form.reset()
      toast(upFailed?'Leave saved, but the attachment could not be uploaded.':forId?`Leave approved for ${forName}.`:'Request submitted for approval.');setMessage('');setReload(x=>x+1)
    } catch(e) {setMessage(e instanceof Error?e.message:'service_unavailable')} finally {setBusy(false)}
  }
  const PORTIONS={FULL:'Full day',FIRST_HALF:'1st half',SECOND_HALF:'2nd half'}, DURATIONS={FULL:'Full day',FIRST_HALF:'First half',SECOND_HALF:'Second half'}
  return <section className="leave">
    <h1>Leave</h1>
    <form onSubmit={apply} className="card leave-form">
      {!!acting?.people.length&&<PersonPicker label="Employee" people={[acting.me,...acting.people]} me={acting.me.employeeId} value={who||acting.me.employeeId} disabled={busy}
        onPick={id=>{setWho(id);clearDates();setPortions({});setLength('FULL');setMessage('')}}/>}
      {forId&&<p className="muted small">Approved straight away. Your name and reason are recorded.</p>}
      <label>Leave type<select value={daily?next:leaveType} onChange={e=>{setLeaveType(e.target.value as LeaveType);setDates([{id:0,from,to:null}])}}>
        <option value="PAID" disabled={next!=='PAID'}>Paid leave{next==='PAID'?'':` (used in ${monthText(month)})`}</option>
        <option value="UNPAID" disabled={next!=='UNPAID'}>Leave without pay{next==='UNPAID'?'':' (after paid leave)'}</option>
        <option value="SHORT">Short leave (up to 2 hours)</option>
        <option value="OPTIONAL" disabled={(balance?.optionalHolidayLeft??1)<1||!!optionalFrom}>Optional holiday{balance&&balance.optionalHolidayLeft<1?' (used this year)':optionalFrom?` (from ${dayOf(optionalFrom)})`:''}</option>
      </select></label>
      {/* A day with one half taken offers the other half only. */}
      {daily&&!many&&<label>Leave duration<select value={single&&!single.includes(length)?single[0]:length} onChange={e=>setLength(e.target.value as Portion)}>
        {(single??(['FULL','FIRST_HALF','SECOND_HALF'] as Portion[])).map(p=><option key={p} value={p}>{DURATIONS[p]}</option>)}</select></label>}
      {daily?<div className="lf-dates">
        {dates.map((d,i)=>{const open=d.to!==null, nth=i?`, date ${i+1}`:''
          return <div key={d.id} className="lf-date"><div className="pair">
            <label>{!i&&(open?'From':'Date')}<input type="date" required={!i} aria-label={(open?'From':'Date')+nth} min={min} max={max} value={d.from} onChange={e=>setDate(i,{from:e.target.value,...(d.to&&d.to<e.target.value?{to:''}:{})})}/></label>
            <div className={'end'+(open?' open':'')}>{open
              ?<label>{!i&&'To'}<input type="date" autoFocus aria-label={'To'+nth} min={d.from||min} max={max} value={d.to!} onChange={e=>setDate(i,{to:e.target.value})}/></label>
              :<button type="button" className="hide" aria-label={'Add an end date'+nth} onClick={()=>setDate(i,{to:''})}><Icon name="plus" size={14}/> End date</button>}</div></div>
            {/* The bin takes the whole row; a row on its own only loses its end date. */}
            {(dates.length>1||open)&&<button type="button" className="cx-del" aria-label={dates.length>1?`Remove date ${i+1}`:'Remove the end date'} onClick={()=>dates.length>1?setDates(all=>all.filter((_,j)=>j!==i)):setDate(i,{to:null})}><Icon name="trash" size={16}/></button>}</div>})}
      </div>:<label>Date<input type="date" required min={min} max={max} value={from} onChange={e=>setDate(0,{from:e.target.value})}/></label>}
      {leaveType==='SHORT'&&<div className="lf-two">
        <label>From time<input type="time" required value={shortStart} onChange={e=>setShortStart(e.target.value)}/></label>
        <label>To time<input type="time" required value={shortEnd} onChange={e=>setShortEnd(e.target.value)}/></label>
      </div>}
      {daily&&dates.every(d=>d.from)&&<button type="button" className="hide cx-add" onClick={()=>setDates(all=>[...all,{id:all.at(-1)!.id+1,from:'',to:null}])}><Icon name="plus" size={14}/> Add another date</button>}
      {/* More than one day: each one's type and length (chosen here), then the total. */}
      {many&&days.length>0&&<ul className="lf-days">{range.map(d=>{const type=types[d.date],portion=picks[d.date]!
        return d.state==='open'?<li key={d.date}><b>{dayOf(d.date)}</b><span className={'lv-'+type!.toLowerCase()}><i className={'wfh-dot '+portion}/>{type==='PAID'?'Paid':'Unpaid'}</span>
            <select aria-label={'Length on '+dayOf(d.date)} value={portion} onChange={e=>setPortions(p=>({...p,[d.date]:e.target.value as Portion}))}>{lengths(d).map(p=><option key={p} value={p}>{PORTIONS[p]}</option>)}</select></li>
          :<li key={d.date} className="off"><b>{dayOf(d.date)}</b><span>{OFF[d.state]}{d.name&&` · ${d.name}`}</span></li>})}
        <li className="sum" aria-live="polite">{split(days)} {days.reduce((n,d)=>n+units(d.portion),0)===1?'day':'days'}</li></ul>}
      <label>Reason<textarea required maxLength={forId?500:1000} rows={2} placeholder={forId?'Why you are applying for them':'e.g. Family function'} value={note} onChange={e=>setNote(e.target.value)}/></label>
      <label className="attach"><Icon name="file" size={16}/>{file?file.name:'Attach a file (optional)'}<input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={e=>{const f=e.target.files?.[0]??null;if (f&&f.size>MAX_FILE) {setMessage('That file is over 5 MB. Choose a smaller PDF, JPG or PNG.');e.target.value='';setFile(null)} else setFile(f)}}/></label>
      {problem&&<p role="status" className="form-error">{problem}</p>}
      <button disabled={busy||!ready}>{busy?'Submitting…':'Submit'}</button>
      <Message message={message}/>
    </form>
    {forId?<><div className="section-head"><h2>{forName==='them'?'Their':forName+'’s'} requests</h2></div><ChangeList key={forId} area="leave" employeeId={forId} refresh={reload} onChanged={()=>setLive(n=>n+1)}/></>:<>
      {!operator&&!manager&&<LeaveRequests title="Team requests"/>}
      <MyLeave refresh={reload} month={listMonth} onMonth={setListMonth} onLoaded={()=>setLive(n=>n+1)}/>
    </>}
  </section>
}
export function LeavePortal() { return <Suspense fallback={<p className="muted">Loading…</p>}><Portal/></Suspense> }
