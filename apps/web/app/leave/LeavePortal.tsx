'use client'
// PURPOSE: Let a signed-in employee apply for leave under the policy (several full days at once, each paid, unpaid or an optional holiday; a half day; or short leave)
// and see their requests; LeaveRequests also serves the reporting manager (Admin Home, or "Team requests" here). Several days arrive as one batch (one card, one decision);
// an optional attachment (pdf/jpg/png, 5 MB) goes to Storage through a signed URL after the request is created.
import { useEffect, useState, type CSSProperties, type FormEvent } from 'react'
import { ApiError, Icon, api, cached, useAuth, useLive } from '../AppShell'
import { dayLabel } from '../Home'
import { minutesText } from '../dates'
import { useOnRefresh } from '../PullToRefresh'
import { toast } from '../Toast'
import { FieldTag, useFieldMarks } from '../field/marks'
import { DayPicker } from '../field/DayPicker'
import '../field/field.css'
import type { LeaveDay } from '../../../../features/leave/leave.ts'

type Balance={month:string,credit:number,available:number,reserved:number,used:number,shortHoursLeft:number,optionalHolidayLeft:number,optionalHolidayFrom:string|null}
type LeaveType='PAID'|'UNPAID'|'OPTIONAL'|'SHORT'
type Portion='FULL'|'FIRST_HALF'|'SECOND_HALF'
type FullType='PAID'|'UNPAID'|'OPTIONAL'
export type LeaveRequest={id:string,employeeId:string,employeeName:string,workDate:string,leaveType:LeaveType,portion:Portion,shortHours:number|null,status:'PENDING'|'APPROVED'|'REJECTED',note:string,decisionReason:string,createdAt:string,mine:boolean,canDecide:boolean,canOverride:boolean,batchId:string|null,shortStart:string|null,hasAttachment:boolean}
const labels:Record<string,string>={
  date_out_of_window:'Pick a date from the 1st of last month up to 60 days ahead.',
  range_only_unpaid:'A date range is only for leave without pay, in full days.',
  range_too_long:'One request can have at most 31 days.',
  no_working_days_in_range:'Every day in that range is already off. Pick other dates.',
  invalid_short_start:'Enter a start time for the short leave.',
  short_outside_shift:'Short leave must fall within your shift hours.',
  attachment_not_allowed:'Attachments cannot be added to this request.',
  attachment_not_found:'That attachment is no longer available.',
  invalid_file:'Attach a PDF, JPG or PNG up to 5 MB.',
  storage_unavailable:'File storage is not available right now. Try again later.',
  not_scheduled_work_date:'That day is already off (weekly off or a holiday). Pick a working day.',
  no_paid_day_available:'Not enough paid leave left in that month.',
  paid_leave_available:'Use your paid leave first. Leave without pay is only for after it is used.',
  short_leave_limit:'That would go over the 8 hours of short leave in that month.',
  invalid_short_hours:'Short leave can be at most 3 hours at a time.',
  not_restricted_holiday:'An optional holiday can only be taken on a restricted holiday.',
  optional_holiday_not_yet:'The optional holiday is available after three months of service.',
  optional_holiday_used:'You have already used your optional holiday this year.',
  invalid_portion:'Half days are only for paid or unpaid leave.',
  date_already_requested:'You already have a leave request for that date.',
  note_required:'Add a reason for your leave.',
  reason_required:'Enter a reason for this decision.',
  self_decision_forbidden:'You cannot decide your own request.',
  manager_cannot_override:'Only HR or an administrator can override a decision.',
  already_decided:'This request has already been decided. Pull down to see it.',
  access_denied:'You do not have access to this request.',
  sign_in_required:'Sign in to continue.',
}
const statusText={PENDING:'Pending',APPROVED:'Approved',REJECTED:'Rejected'}
const SHORT_MAX=3
const typeText:Record<LeaveType,string>={PAID:'Paid leave',UNPAID:'Leave without pay',OPTIONAL:'Optional holiday',SHORT:'Short leave'}
const portionText:Record<Portion,string>={FULL:'',FIRST_HALF:' · first half',SECOND_HALF:' · second half'}
const addHours=(t:string,h:number)=>{const [a,b]=t.split(':').map(Number),m=Math.min(a*60+b+Math.round(h*60),1440)%1440;return String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0')}
const kindText=(r:{leaveType:LeaveType,portion?:Portion,shortHours?:number|null,shortStart?:string|null})=>typeText[r.leaveType]+(r.leaveType==='SHORT'?` · ${minutesText(Math.round((r.shortHours??0)*60))}`+(r.shortStart&&r.shortHours?` · ${r.shortStart}–${addHours(r.shortStart,r.shortHours)}`:''):portionText[r.portion??'FULL'])
const ist=(days:number)=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date(Date.now()+days*864e5))
/** The earliest date leave can be applied for: the 1st of last month. */
const lastMonthFirst=()=>{const [y,m]=ist(0).split('-').map(Number);return new Date(Date.UTC(y,m-2,1)).toISOString().slice(0,10)}
const monthName=(day:string)=>new Intl.DateTimeFormat('en-IN',{month:'short',timeZone:'UTC'}).format(new Date(day.slice(0,7)+'-01T00:00:00Z'))
const toMinutes=(t:string)=>Number(t.slice(0,2))*60+Number(t.slice(3,5))
const MAX_FILE=5*1024*1024
const dayOf=(d:string)=>dayLabel.format(new Date(d+'T12:00:00+05:30'))
/** A batch's dates under each leave type, in the order the types first appear. */
function byType(group:LeaveRequest[]):[LeaveType,string[]][] {
  const out=new Map<LeaveType,string[]>()
  for (const r of group) out.set(r.leaveType,[...(out.get(r.leaveType)??[]),r.workDate])
  return [...out]
}
const done=['Request submitted for approval.','Decision recorded.']
// Through the shared api(): reads are remembered and dropped on a leave signal or any write. Errors keep their code as the message.
async function call<T>(path:string,token:string,init?:RequestInit):Promise<T> {
  try { return await api<T>(path,token,init) }
  catch (e) { if (e instanceof DOMException) throw e; throw Error(e instanceof ApiError?e.code:'service_unavailable') }
}
function Message({message}:{message:string}) {
  const {requireMfa}=useAuth()
  useEffect(()=>{if (message==='mfa_required') requireMfa()},[message])
  const friendly=labels[message]??(message==='mfa_required'?'Verify your authenticator to continue.':message==='service_unavailable'?'Leave is temporarily unavailable. Pull down to try again.':message)
  return friendly?<p role="status" className={done.includes(message)?'notice':'form-error'}>{friendly}</p>:null
}

/** Own requests (`mine`), or those of the people who report to this reader. With a `title` the second kind hides while empty. `refresh` reloads when it changes. */
export function LeaveRequests({mine,title,refresh=0,onLoaded}:{mine:boolean,title?:string,refresh?:number,onLoaded?:(requests:LeaveRequest[])=>void}) {
  const {token}=useAuth()
  const [requests,setRequests]=useState<LeaveRequest[]|null>(()=>cached<{requests:LeaveRequest[]}>('/api/leave/requests')?.requests??null)
  const [reasons,setReasons]=useState<Record<string,string>>({})
  const {marks,halves}=useFieldMarks(ist(0),ist(60),!mine)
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
  async function decide(id:string,decision:'APPROVE'|'REJECT') {
    if (!token || busy) return
    setBusy(true)
    try {
      await call('/api/leave/requests/'+id+'/decision',token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({decision,reason:reasons[id]??''})})
      toast('Decision recorded.');setMessage('');setReload(x=>x+1)
    } catch(e) {setMessage(e instanceof Error?e.message:'service_unavailable')} finally {setBusy(false)}
  }
  const rows=(requests??[]).filter(r=>r.mine===mine)
    .sort((a,b)=>Number(b.status==='PENDING')-Number(a.status==='PENDING'))
  // One card per batch (rows sharing a batchId); a row without one stands alone. Decisions use the first row's id.
  const batches=new Map<string,LeaveRequest[]>()
  for (const r of rows) { const k=r.batchId??r.id; batches.set(k,[...(batches.get(k)??[]),r]) }
  const shown=[...batches.values()].map(g=>g.sort((a,b)=>a.workDate.localeCompare(b.workDate)))
  async function view(id:string) {
    if (!token) return
    const tab=window.open('','_blank')
    if (tab) tab.opener=null
    try {
      const {url}=await call<{url:string}>('/api/leave/requests/'+id+'/attachment',token)
      if (tab) tab.location.href=url; else toast('Allow pop-ups to view the attachment.')
    } catch(e) {tab?.close();setMessage(e instanceof Error?e.message:'service_unavailable')}
  }
  if (title&&!rows.length) return null
  return <>
    {title&&<h2>{title}</h2>}
    <Message message={message}/>
    {requests===null?<p className="muted">Loading…</p>:shown.length?<ul className="rq-list">{shown.map((group,index)=>{const request=group[0],last=group[group.length-1];return <li key={request.batchId??request.id} className="rq" style={{'--i':index} as CSSProperties}>
      <div className="rq-head">
        <span className="tile"><Icon name="leave" size={18}/></span>
        <span className="who"><b>{mine?'':<>{request.employeeName}<FieldTag kind={marks[request.employeeId]?.[request.workDate]} half={halves[request.employeeId]?.[request.workDate]}/> · </>}{group.length>1?`${dayOf(request.workDate)} – ${dayOf(last.workDate)}`:dayOf(request.workDate)}</b><small>{group.length>1?(byType(group).length>1?'':typeText[request.leaveType]+' · ')+`${group.length} working days`:kindText(request)}</small></span>
        <span className={'status '+request.status.toLowerCase()}>{statusText[request.status]}</span>
        {!mine&&request.status==='PENDING'&&Date.now()-new Date(request.createdAt).getTime()>2*24*60*60*1000&&<><span className="stale-dot" aria-hidden="true"/><span className="sr-only">waiting over 2 days</span></>}
      </div>
      <div className="rq-body">
      {group.length>1&&byType(group).map(([type,days])=><p key={type} className="leave-note"><b>{typeText[type]}</b>{days.map(dayOf).join(' · ')}</p>)}
      {request.hasAttachment&&<button type="button" className="secondary" onClick={()=>void view(request.id)}>View attachment</button>}
      {request.note && <p className="leave-note"><b>Reason</b>{request.note}</p>}
      {request.decisionReason && <p className={'leave-note '+request.status.toLowerCase()}><b>{request.status==='REJECTED'?'Rejection reason':'Decision note'}</b>{request.decisionReason}</p>}
      {(request.canDecide||request.canOverride)&&!mine&&(()=>{
        // Rejections and HR overrides must carry a message; a manager approving a pending request need not.
        const reason=(reasons[request.id]??'').trim()
        return <div className="decide">
          <label>Message to employee<input value={reasons[request.id]??''} maxLength={1000} placeholder="Required to reject" onChange={e=>setReasons(old=>({...old,[request.id]:e.target.value}))}/></label>
          <div className="decide-buttons">{request.status==='PENDING'?<><button disabled={busy||(request.canOverride&&!reason)} onClick={()=>void decide(request.id,'APPROVE')}>Approve</button><button className="secondary" disabled={busy||!reason} onClick={()=>void decide(request.id,'REJECT')}>Reject</button></>
            :request.canOverride?<button className="secondary" disabled={busy||!reason} onClick={()=>void decide(request.id,request.status==='APPROVED'?'REJECT':'APPROVE')}>Override to {request.status==='APPROVED'?'reject':'approve'}</button>:null}</div>
        </div>
      })()}
      </div>
    </li>})}</ul>:<p className="muted">{mine?'No leave requests yet.':'No leave requests from your team.'}</p>}
  </>
}

export function LeavePortal() {
  const {token,operator}=useAuth()
  const [length,setLength]=useState<Portion|'SHORT'>('FULL')
  // Full days: the dates picked on the calendar, and the types chosen by hand (the rest follow the paid balance).
  const [calendar,setCalendar]=useState<{days:LeaveDay[],paidLeft:Record<string,number>}>()
  const [dates,setDates]=useState<string[]>([])
  const [chosen,setChosen]=useState<Record<string,FullType>>({})
  const [halfType,setHalfType]=useState<'PAID'|'UNPAID'>('PAID')
  const [workDate,setWorkDate]=useState('')
  const [note,setNote]=useState('')
  const [loaded,setBalance]=useState<Balance>()
  // The balance is the chosen date's month, so a past date is checked against its own month. Half-typed dates count as today.
  const balanceDay=workDate>=lastMonthFirst()&&workDate<=ist(60)?workDate.slice(0,7)+'-01':ist(0).slice(0,7)+'-01'
  const balance=loaded?.month===balanceDay.slice(0,7)?loaded:undefined, monthText=monthName(balanceDay)
  const [message,setMessage]=useState('')
  const [busy,setBusy]=useState(false)
  const [reload,setReload]=useState(0)
  useOnRefresh(()=>setReload(n=>n+1))
  const [live,setLive]=useState(0)
  useLive(['leave'],()=>setLive(n=>n+1)) // the list below reloads itself
  useEffect(()=>{setBalance(undefined);setCalendar(undefined)},[token])
  useEffect(()=>{
    if (!token) return
    const controller=new AbortController()
    call<{balance:Balance}>('/api/leave/balance?date='+balanceDay,token,{signal:controller.signal})
      .then(a=>{if (!controller.signal.aborted) setBalance(a.balance)})
      .catch(e=>{if (!controller.signal.aborted) setMessage(e instanceof Error?e.message:'service_unavailable')})
    return ()=>controller.abort()
  },[token,reload,live,balanceDay])
  useEffect(()=>{
    if (!token) return
    const controller=new AbortController()
    call<{days:LeaveDay[],paidLeft:Record<string,number>}>('/api/leave/days',token,{signal:controller.signal})
      .then(a=>{if (!controller.signal.aborted) setCalendar(a)})
      .catch(e=>{if (!controller.signal.aborted) setMessage(e instanceof Error?e.message:'service_unavailable')})
    return ()=>controller.abort()
  },[token,reload,live])
  // Paid leave first, then leave without pay: follow the month's balance so the form stays usable.
  useEffect(()=>{if (balance) setHalfType(balance.available>0?'PAID':'UNPAID')},[balance?.month,balance?.available])
  const [shortStart,setShortStart]=useState('')
  const [shortEnd,setShortEnd]=useState('')
  const [file,setFile]=useState<File|null>(null)
  // Hand-picked paid days take the month's balance first, then the other dates in order; what is left over is without pay.
  const paidLeft:Record<string,number>={...calendar?.paidLeft}
  for (const d of dates) if (chosen[d]==='PAID') paidLeft[d.slice(0,7)]-=1
  const full=dates.map(date=>{
    const month=date.slice(0,7)
    if (chosen[date]) return {date,leaveType:chosen[date]}
    if (paidLeft[month]<1) return {date,leaveType:'UNPAID' as FullType}
    paidLeft[month]-=1
    return {date,leaveType:'PAID' as FullType}
  })
  const optionalDays=new Set(calendar?.days.filter(d=>d.optional).map(d=>d.date))
  const optionalYears=full.filter(d=>d.leaveType==='OPTIONAL').map(d=>d.date.slice(0,4))
  const over=full.find(d=>paidLeft[d.date.slice(0,7)]<0), early=full.find(d=>d.leaveType==='UNPAID'&&paidLeft[d.date.slice(0,7)]>0)
  const fullError=over?`You do not have that many paid days left in ${monthName(over.date)}. Change one to leave without pay.`
    :early?`You still have ${paidLeft[early.date.slice(0,7)]} paid day left in ${monthName(early.date)}. ${paidLeft[early.date.slice(0,7)]<1?'Apply for a half day first':'Use it'} before leave without pay.`
    :new Set(optionalYears).size<optionalYears.length?'Only one optional holiday a year.':''
  async function apply(event:FormEvent) {
    event.preventDefault()
    if (!token || busy) return
    if (file&&file.size>MAX_FILE) {setMessage('That file is over 5 MB. Choose a smaller PDF, JPG or PNG.');return}
    setBusy(true)
    const form=event.currentTarget as HTMLFormElement
    try {
      const body={note,...(length==='FULL'?{days:full}:length==='SHORT'?{workDate,leaveType:'SHORT',shortHours:minutes/60,shortStart}:{workDate,leaveType:halfType,portion:length})}
      const created=await call<{id:string}>('/api/leave/requests',token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
      let upFailed=false
      if (file) try {
        const {uploadUrl}=await call<{uploadUrl:string}>('/api/leave/requests/'+created.id+'/attachment',token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({contentType:file.type,size:file.size,name:file.name})})
        const put=await fetch(uploadUrl,{method:'PUT',headers:{'Content-Type':file.type},body:file})
        if (!put.ok) throw Error('upload_failed')
        await call('/api/leave/requests/'+created.id+'/attachment/confirm',token,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
      } catch { upFailed=true }
      setDates([]);setChosen({});setWorkDate('');setShortStart('');setShortEnd('');setNote('');setFile(null);form.reset()
      toast(upFailed?'Leave requested, but the attachment could not be uploaded.':'Request submitted for approval.');setMessage('');setReload(x=>x+1)
    } catch(e) {setMessage(e instanceof Error?e.message:'service_unavailable')} finally {setBusy(false)}
  }
  const minutesLeft=Math.round((balance?.shortHoursLeft??0)*60)
  // Any From and Until can be picked; this says whether they fit the policy and the month's balance.
  const minutes=shortStart&&shortEnd?toMinutes(shortEnd)-toMinutes(shortStart):0
  const shortError=!shortStart||!shortEnd?'':minutes<=0?'Until must be later than From. Check AM and PM.'
    :minutes>SHORT_MAX*60?`That is ${minutesText(minutes)}. Short leave is at most ${SHORT_MAX} h at a time.`
    :balance&&minutes>minutesLeft?`That is ${minutesText(minutes)}, but only ${minutesText(minutesLeft)} of short leave is left in ${monthText}.`:''
  const bad=length==='FULL'?!full.length||fullError!=='':!balance||(length==='SHORT'&&(!shortStart||!shortEnd||shortError!==''))
  return <section className="leave">
    <h1>Leave</h1>
    <p className="page-lead">Apply for a working day, from the 1st of last month up to 60 days ahead. Sundays and holidays are already off.</p>

    <form onSubmit={apply} className="card leave-form">
      <label>How much leave<select value={length} onChange={e=>setLength(e.target.value as Portion|'SHORT')}>
        <option value="FULL">Full days · one or more</option><option value="FIRST_HALF">First half (morning)</option><option value="SECOND_HALF">Second half (afternoon)</option>
        <option value="SHORT">Short leave · a few hours</option>
      </select></label>
      {length==='FULL'?<>
        {calendar?<DayPicker days={calendar.days} picked={dates} today={ist(0)} onChange={setDates} legend="Tap every day you need, in any month shown. Grey days are weekly offs, holidays, or already requested."/>:<p className="muted">Loading the calendar…</p>}
        {full.length>0&&<ul className="lv-days">{full.map(d=><li key={d.date}><span>{dayOf(d.date)}</span>
          <select aria-label={`Leave type for ${dayOf(d.date)}`} value={d.leaveType} onChange={e=>setChosen(old=>({...old,[d.date]:e.target.value as FullType}))}>
            <option value="PAID">Paid</option><option value="UNPAID">Without pay</option>{(optionalDays.has(d.date)||d.leaveType==='OPTIONAL')&&<option value="OPTIONAL">Optional holiday</option>}
          </select>
          <button type="button" aria-label={`Remove ${dayOf(d.date)}`} onClick={()=>setDates(old=>old.filter(x=>x!==d.date))}>×</button></li>)}</ul>}
        {fullError&&<p role="status" className="form-error">{fullError}</p>}
      </>:<label>Date<input type="date" required min={lastMonthFirst()} max={ist(60)} value={workDate} onChange={e=>setWorkDate(e.target.value)}/></label>}
      {(length==='FIRST_HALF'||length==='SECOND_HALF')&&<p className="muted small">{!balance?'Loading your balance…':balance.available>0?`Taken from your paid leave · ${balance.available} of ${balance.credit} day left in ${monthText}`:`Leave without pay · your paid leave in ${monthText} is used`}</p>}
      {length==='SHORT'&&<>
        <p className="muted small">{balance?`${minutesText(minutesLeft)} of 8 h left in ${monthText}`:'Loading your balance…'}</p>
        <div className="sl-times">
          <label>From<input type="time" required value={shortStart} onChange={e=>setShortStart(e.target.value)}/></label>
          <label>Until<input type="time" required value={shortEnd} onChange={e=>setShortEnd(e.target.value)}/></label>
        </div>
        {shortError&&<p role="status" className="form-error">{shortError}</p>}
        {balance&&minutes>0&&!shortError&&<div><div className="sl-meter" role="img" aria-label={`${minutesText(480-minutesLeft)} of 8 hours used, this request ${minutesText(minutes)}`}><i className="used" style={{width:(480-minutesLeft)/480*100+'%'}}/><i className="this" style={{width:minutes/480*100+'%'}}/></div>
          <p className="sl-note"><span>This request <b>{minutesText(minutes)}</b></span><span>{minutesLeft===minutes?`Uses all that is left in ${monthText}`:<><b>{minutesText(minutesLeft-minutes)}</b> left in {monthText} after</>}</span></p></div>}
      </>}
      <label>Reason for leave<textarea required maxLength={1000} rows={3} placeholder="e.g. Family function, medical appointment" value={note} onChange={e=>setNote(e.target.value)}/></label>
      <label>Attachment (optional)<input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={e=>{const f=e.target.files?.[0]??null;if (f&&f.size>MAX_FILE) {setMessage('That file is over 5 MB. Choose a smaller PDF, JPG or PNG.');e.target.value='';setFile(null)} else setFile(f)}}/></label>
      <button disabled={busy||bad}>{busy?'Submitting…':length==='FULL'?full.length>1?`Apply for ${full.length} days`:'Apply for leave':length==='SHORT'?'Apply for short leave':'Apply for a half day'}</button>
      <Message message={message}/>
    </form>
    <p className="muted small">One paid day is credited each month; unused paid leave is encashed and does not carry forward. Short leave: 8 hours a month, up to 3 hours at a time.</p>

    {!operator&&<LeaveRequests mine={false} title="Team requests"/>}
    <h2>My requests</h2>
    <LeaveRequests mine refresh={reload}/>
  </section>
}
