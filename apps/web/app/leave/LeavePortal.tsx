'use client'
// PURPOSE: Let a signed-in employee apply for leave under the policy (paid, unpaid, short leave, optional holiday; full or half days)
// and see their requests; LeaveRequests also serves Admin for decisions. Multi-day leave without pay arrives as one batch (one card, one decision);
// an optional attachment (pdf/jpg/png, 5 MB) goes to Storage through a signed URL after the request is created.
import { useEffect, useState, type CSSProperties, type FormEvent } from 'react'
import { ApiError, Icon, api, cached, useAuth, useLive } from '../AppShell'
import { dayLabel } from '../Home'
import { useOnRefresh } from '../PullToRefresh'
import { toast } from '../Toast'
import { FieldTag, useFieldMarks } from '../field/marks'

type Balance={month:string,credit:number,available:number,reserved:number,used:number,shortHoursLeft:number,optionalHolidayLeft:number,optionalHolidayFrom:string|null}
type LeaveType='PAID'|'UNPAID'|'OPTIONAL'|'SHORT'
type Portion='FULL'|'FIRST_HALF'|'SECOND_HALF'
export type LeaveRequest={id:string,employeeId:string,employeeName:string,workDate:string,leaveType:LeaveType,portion:Portion,shortHours:number|null,status:'PENDING'|'APPROVED'|'REJECTED',note:string,decisionReason:string,createdAt:string,canDecide:boolean,canOverride:boolean,batchId:string|null,shortStart:string|null,hasAttachment:boolean}
const labels:Record<string,string>={
  date_out_of_window:'Choose a date from tomorrow up to 60 days ahead.',
  range_only_unpaid:'A date range is only for leave without pay, in full days.',
  range_too_long:'A range can be at most 31 days.',
  no_working_days_in_range:'Every day in that range is already off. Pick other dates.',
  invalid_short_start:'Enter a start time for the short leave.',
  short_outside_shift:'Short leave must fall within your shift hours.',
  attachment_not_allowed:'Attachments cannot be added to this request.',
  attachment_not_found:'That attachment is no longer available.',
  invalid_file:'Attach a PDF, JPG or PNG up to 5 MB.',
  storage_unavailable:'File storage is not available right now. Try again later.',
  not_scheduled_work_date:'That day is already off (Sunday or a holiday). Pick a working day.',
  no_paid_day_available:'Not enough paid leave left this month for that.',
  paid_leave_available:'Use your paid leave first. Leave without pay is only for after it is used.',
  short_leave_limit:'That would go over the 8 hours of short leave this month.',
  invalid_short_hours:'Short leave is half an hour to 3 hours, in half-hour steps.',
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
const addHours=(t:string,h:number)=>{const [a,b]=t.split(':').map(Number),m=Math.min(a*60+b+h*60,1440)%1440;return String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0')}
const kindText=(r:{leaveType:LeaveType,portion?:Portion,shortHours?:number|null,shortStart?:string|null})=>typeText[r.leaveType]+(r.leaveType==='SHORT'?` · ${r.shortHours} h`+(r.shortStart&&r.shortHours?` · ${r.shortStart}–${addHours(r.shortStart,r.shortHours)}`:''):portionText[r.portion??'FULL'])
const ist=(days:number)=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date(Date.now()+days*864e5))
const MAX_FILE=5*1024*1024
const dayOf=(d:string)=>dayLabel.format(new Date(d+'T12:00:00+05:30'))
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

/** Own requests (`mine`), or requests this reader may decide (Admin). `refresh` reloads when it changes. */
export function LeaveRequests({mine,refresh=0,onLoaded}:{mine:boolean,refresh?:number,onLoaded?:(requests:LeaveRequest[])=>void}) {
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
  // Admin lists everything it can see, own requests included (read-only: nobody decides their own leave).
  const rows=(requests??[]).filter(r=>!mine||!(r.canDecide||r.canOverride))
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
  return <>
    <Message message={message}/>
    {requests===null?<p className="muted">Loading…</p>:shown.length?<ul className="rq-list">{shown.map((group,index)=>{const request=group[0],last=group[group.length-1];return <li key={request.batchId??request.id} className="rq" style={{'--i':index} as CSSProperties}>
      <div className="rq-head">
        <span className="tile"><Icon name="leave" size={18}/></span>
        <span className="who"><b>{mine?'':<>{request.employeeName}<FieldTag kind={marks[request.employeeId]?.[request.workDate]} half={halves[request.employeeId]?.[request.workDate]}/> · </>}{group.length>1?`${dayOf(request.workDate)} – ${dayOf(last.workDate)}`:dayOf(request.workDate)}</b><small>{kindText(request)}{group.length>1?` · ${group.length} working days`:''}</small></span>
        <span className={'status '+request.status.toLowerCase()}>{statusText[request.status]}</span>
        {!mine&&request.status==='PENDING'&&Date.now()-new Date(request.createdAt).getTime()>2*24*60*60*1000&&<><span className="stale-dot" aria-hidden="true"/><span className="sr-only">waiting over 2 days</span></>}
      </div>
      <div className="rq-body">
      {request.hasAttachment&&<button type="button" className="secondary" onClick={()=>void view(request.id)}>View attachment</button>}
      {request.note && <p className="leave-note"><b>Reason</b>{request.note}</p>}
      {request.decisionReason && <p className={'leave-note '+request.status.toLowerCase()}><b>{request.status==='REJECTED'?'Rejection reason':'Decision note'}</b>{request.decisionReason}</p>}
      {!mine&&!(request.canDecide||request.canOverride)&&<p className="muted small own-note">Your request · needs another HR or admin to decide</p>}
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
    </li>})}</ul>:<p className="muted">{mine?'No leave requests yet.':'No leave requests to handle.'}</p>}
  </>
}

export function LeavePortal() {
  const {token}=useAuth()
  const [leaveType,setLeaveType]=useState<LeaveType>('PAID')
  const [portion,setPortion]=useState<Portion>('FULL')
  const [shortHours,setShortHours]=useState(1)
  const [custom,setCustom]=useState(false)
  const [workDate,setWorkDate]=useState('')
  const [note,setNote]=useState('')
  const [balance,setBalance]=useState<Balance>()
  const [message,setMessage]=useState('')
  const [busy,setBusy]=useState(false)
  const [reload,setReload]=useState(0)
  useOnRefresh(()=>setReload(n=>n+1))
  const [live,setLive]=useState(0)
  useLive(['leave'],()=>setLive(n=>n+1)) // the list below reloads itself
  useEffect(()=>{setBalance(undefined)},[token])
  useEffect(()=>{
    if (!token) return
    const controller=new AbortController()
    call<{balance:Balance}>('/api/leave/balance',token,{signal:controller.signal})
      .then(a=>{if (!controller.signal.aborted) setBalance(a.balance)})
      .catch(e=>{if (!controller.signal.aborted) setMessage(e instanceof Error?e.message:'service_unavailable')})
    return ()=>controller.abort()
  },[token,reload,live])
  // No paid leave left: default to leave without pay so the form stays usable.
  useEffect(()=>{if (balance?.available===0 && leaveType==='PAID') setLeaveType('UNPAID')},[balance?.available])
  const [toDate,setToDate]=useState('')
  const [shortStart,setShortStart]=useState('')
  const [file,setFile]=useState<File|null>(null)
  const range=leaveType==='UNPAID'&&toDate!==''&&toDate!==workDate
  async function apply(event:FormEvent) {
    event.preventDefault()
    if (!token || busy) return
    if (file&&file.size>MAX_FILE) {setMessage('That file is over 5 MB. Choose a smaller PDF, JPG or PNG.');return}
    setBusy(true)
    const form=event.currentTarget as HTMLFormElement
    try {
      const body={workDate,note,leaveType,...(leaveType==='SHORT'?{shortHours,shortStart}:leaveType==='OPTIONAL'?{}:{portion:range?'FULL':portion}),...(range?{toDate}:{})}
      const created=await call<{id:string}>('/api/leave/requests',token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
      let upFailed=false
      if (file) try {
        const {uploadUrl}=await call<{uploadUrl:string}>('/api/leave/requests/'+created.id+'/attachment',token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({contentType:file.type,size:file.size,name:file.name})})
        const put=await fetch(uploadUrl,{method:'PUT',headers:{'Content-Type':file.type},body:file})
        if (!put.ok) throw Error('upload_failed')
        await call('/api/leave/requests/'+created.id+'/attachment/confirm',token,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
      } catch { upFailed=true }
      setWorkDate('');setToDate('');setShortStart('');setNote('');setFile(null);form.reset()
      toast(upFailed?'Leave requested, but the attachment could not be uploaded.':'Request submitted for approval.');setMessage('');setReload(x=>x+1)
    } catch(e) {setMessage(e instanceof Error?e.message:'service_unavailable')} finally {setBusy(false)}
  }
  const paidLeft=balance?.available??0, hoursLeft=balance?.shortHoursLeft??0
  useEffect(()=>{if (hoursLeft>=0.5&&shortHours>hoursLeft) setShortHours(hoursLeft)},[hoursLeft,shortHours])
  return <section className="leave">
    <h1>Leave</h1>
    <p className="page-lead">Apply in advance for a working day, from tomorrow up to 60 days ahead. Sundays and holidays are already off.</p>

    <form onSubmit={apply} className="card leave-form">
      <label>Leave type<select value={leaveType} onChange={e=>setLeaveType(e.target.value as LeaveType)}>
        <option value="PAID" disabled={paidLeft===0}>Paid leave · {balance?`${paidLeft} of ${balance.credit} left this month`:'loading…'}</option>
        <option value="UNPAID" disabled={paidLeft>0}>Leave without pay{paidLeft>0?' · after your paid leave is used':''}</option>
        <option value="SHORT" disabled={(balance?.shortHoursLeft??0)<0.5}>Short leave · {balance?`${balance.shortHoursLeft} of 8 h left`:'loading…'}</option>
        <option value="OPTIONAL" disabled={(balance?.optionalHolidayLeft??0)<1}>Optional holiday · {!balance?'loading…':balance.optionalHolidayLeft<1?'used this year':balance.optionalHolidayFrom&&balance.optionalHolidayFrom>ist(0)?`from ${dayOf(balance.optionalHolidayFrom)}`:'1 a year'}</option>
      </select></label>
      {(leaveType==='PAID'||leaveType==='UNPAID')&&!range&&<label>Length<select value={portion} onChange={e=>setPortion(e.target.value as Portion)}>
        <option value="FULL">Full day</option><option value="FIRST_HALF">First half (morning)</option><option value="SECOND_HALF">Second half (afternoon)</option>
      </select></label>}
      {leaveType==='SHORT'&&<>
        <div className="sl-grp"><span>How long</span>
          <div className="sl-hours" role="group" aria-label="How long">
            {[1,1.5,2,3].map(o=><button type="button" key={o} className={!custom&&shortHours===o?'on':undefined} aria-pressed={!custom&&shortHours===o} disabled={o>hoursLeft} onClick={()=>{setCustom(false);setShortHours(o)}}>{o} h</button>)}
            <button type="button" className={custom?'on':undefined} aria-pressed={custom} disabled={hoursLeft<0.5} onClick={()=>setCustom(true)}>Custom</button>
          </div>
          {custom&&<div className="sl-custom"><span>Any length, in half hours</span><span className="sl-step">
            <button type="button" aria-label="Half an hour less" disabled={shortHours<=0.5} onClick={()=>setShortHours(h=>Math.max(0.5,h-0.5))}>−</button><output>{shortHours} h</output>
            <button type="button" aria-label="Half an hour more" disabled={shortHours>=Math.min(SHORT_MAX,hoursLeft)} onClick={()=>setShortHours(h=>h+0.5)}>+</button></span></div>}
        </div>
        <label>From<input type="time" required value={shortStart} onChange={e=>setShortStart(e.target.value)}/></label>
        {shortStart&&<p className="muted small">Until {addHours(shortStart,shortHours)}</p>}
        <div><div className="sl-meter" role="img" aria-label={`${8-hoursLeft} of 8 hours used, this request ${shortHours} hours`}><i className="used" style={{width:(8-hoursLeft)/8*100+'%'}}/><i className="this" style={{width:Math.min(shortHours,hoursLeft)/8*100+'%'}}/></div>
          <p className="sl-note"><span>This request <b>{shortHours} h</b></span><span>{hoursLeft-shortHours<=0?'Uses all that is left':<><b>{hoursLeft-shortHours} h</b> left after</>}</span></p></div>
      </>}
      <label>{leaveType==='UNPAID'?'From date':'Date'}<input type="date" required min={ist(1)} max={ist(60)} value={workDate} onChange={e=>setWorkDate(e.target.value)}/></label>
      {leaveType==='UNPAID'&&<label>To date (optional)<input type="date" min={workDate||ist(1)} max={ist(60)} value={toDate} onChange={e=>setToDate(e.target.value)}/></label>}
      <label>Reason for leave<textarea required maxLength={1000} rows={3} placeholder="e.g. Family function, medical appointment" value={note} onChange={e=>setNote(e.target.value)}/></label>
      <label>Attachment (optional)<input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={e=>{const f=e.target.files?.[0]??null;if (f&&f.size>MAX_FILE) {setMessage('That file is over 5 MB. Choose a smaller PDF, JPG or PNG.');e.target.value='';setFile(null)} else setFile(f)}}/></label>
      <button disabled={busy||(leaveType==='PAID'&&paidLeft===0)}>{busy?'Submitting…':`Apply for ${typeText[leaveType].toLowerCase()}`}</button>
      <Message message={message}/>
    </form>
    <p className="muted small">One paid day is credited each month; unused paid leave is encashed and does not carry forward. Short leave: 8 hours a month, from half an hour up to 3 hours at a time.</p>

    <h2>My requests</h2>
    <LeaveRequests mine refresh={reload}/>
  </section>
}
