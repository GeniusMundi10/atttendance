'use client'
// PURPOSE: Let a signed-in employee apply for leave under the policy (paid, unpaid, short leave, optional holiday; full or half days)
// and see their requests; LeaveRequests also serves Admin for decisions. Multi-day leave without pay arrives as one batch (one card, one decision);
// an optional attachment (pdf/jpg/png, 5 MB) goes to Storage through a signed URL after the request is created.
import { Suspense, useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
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
  date_out_of_window:'Pick a date from the 1st of last month up to 60 days ahead.',
  admin_only:'Only an administrator can apply for someone else.',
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
const typeText:Record<LeaveType,string>={PAID:'Paid leave',UNPAID:'Leave without pay',OPTIONAL:'Optional holiday',SHORT:'Short leave'}
const portionText:Record<Portion,string>={FULL:'',FIRST_HALF:' · first half',SECOND_HALF:' · second half'}
const addHours=(t:string,h:number)=>{const [a,b]=t.split(':').map(Number),m=Math.min(a*60+b+h*60,1440)%1440;return String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0')}
const kindText=(r:{leaveType:LeaveType,portion?:Portion,shortHours?:number|null,shortStart?:string|null})=>typeText[r.leaveType]+(r.leaveType==='SHORT'?` · ${r.shortHours} h`+(r.shortStart&&r.shortHours?` · ${r.shortStart}–${addHours(r.shortStart,r.shortHours)}`:''):portionText[r.portion??'FULL'])
const ist=(days:number)=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date(Date.now()+days*864e5))
/** The earliest date leave can be applied for: the 1st of last month. */
const lastMonthFirst=()=>{const [y,m]=ist(0).split('-').map(Number);return new Date(Date.UTC(y,m-2,1)).toISOString().slice(0,10)}
const toMinutes=(t:string)=>Number(t.slice(0,2))*60+Number(t.slice(3,5))
// Short leave times in half hours, 7:00 AM to 10:00 PM.
const SLOTS=Array.from({length:31},(_,i)=>String(7+Math.floor(i/2)).padStart(2,'0')+(i%2?':30':':00'))
const ampm=(t:string)=>{const h=Number(t.slice(0,2));return `${h%12||12}:${t.slice(3)} ${h<12?'AM':'PM'}`}
/** A time list that opens right under its field (a native select's popup can't be placed). */
/** A round clock: pick AM or PM, tap the hour on the dial, then :00 or :30. Only times in `options` can be chosen. */
function TimePick({label,value,options,disabled,onPick}:{label:string,value:string,options:[string,string][],disabled?:boolean,onPick:(v:string)=>void}) {
  const [open,setOpen]=useState(false)
  const box=useRef<HTMLDivElement>(null)
  const allowed=new Set(options.map(o=>o[0]))
  const first=value||options[0]?.[0]||'09:00'
  const [pm,setPm]=useState(Number(first.slice(0,2))>=12)
  const [hour,setHour]=useState<number|null>(value?Number(value.slice(0,2)):null)
  useEffect(()=>{if (open) {setPm(Number(first.slice(0,2))>=12);setHour(value?Number(value.slice(0,2)):null)}},[open])
  useEffect(()=>{
    if (!open) return
    const away=(e:Event)=>{if (!box.current?.contains(e.target as Node)) setOpen(false)}
    const esc=(e:KeyboardEvent)=>{if (e.key==='Escape') setOpen(false)}
    document.addEventListener('pointerdown',away);document.addEventListener('keydown',esc)
    return ()=>{document.removeEventListener('pointerdown',away);document.removeEventListener('keydown',esc)}
  },[open])
  const h24=(h12:number)=>(h12%12)+(pm?12:0)
  const at=(h:number,m:string)=>String(h).padStart(2,'0')+':'+m
  const hourOn=(h12:number)=>allowed.has(at(h24(h12),'00'))||allowed.has(at(h24(h12),'30'))
  const pickHour=(h12:number)=>{const h=h24(h12);setHour(h);const ms=['00','30'].filter(m=>allowed.has(at(h,m)));if (ms.length===1) {onPick(at(h,ms[0]!));setOpen(false)}}
  const shown=hour!==null&&(hour>=12)===pm?hour:null
  return <div className="tpick" ref={box}><span>{label}</span>
    <button type="button" className="tpick-field" disabled={disabled} aria-haspopup="dialog" aria-expanded={open} onClick={()=>setOpen(o=>!o)}>{options.find(o=>o[0]===value)?.[1]??'Choose'}<Icon name="clock" size={16}/></button>
    {open&&<div className="clock" role="dialog" aria-label={label}>
      <div className="segmented" role="radiogroup" aria-label="Morning or afternoon">
        {[false,true].map(p=><button type="button" key={String(p)} role="radio" aria-checked={pm===p} className={pm===p?'on':undefined} onClick={()=>setPm(p)}>{p?'PM':'AM'}</button>)}
      </div>
      <div className="clock-face">
        {shown!==null&&<i className="clock-hand" style={{transform:`rotate(${(shown%12)*30}deg)`}}/>}
        {Array.from({length:12},(_,i)=>i+1).map(h12=>{const a=h12*Math.PI/6
          return <button type="button" key={h12} disabled={!hourOn(h12)} aria-pressed={shown!==null&&shown%12===h12%12}
            aria-label={`${h12} ${pm?'PM':'AM'}`} style={{left:`calc(50% + ${Math.sin(a)*39}% - 20px)`,top:`calc(50% - ${Math.cos(a)*39}% - 20px)`}} onClick={()=>pickHour(h12)}>{h12}</button>})}
      </div>
      <div className="clock-min">{['00','30'].map(m=>{const v=hour===null?'':at(hour,m)
        return <button type="button" key={m} disabled={!v||!allowed.has(v)} aria-pressed={v===value} onClick={()=>{onPick(v);setOpen(false)}}>{hour===null?':'+m:ampm(v)}</button>})}</div>
    </div>}
  </div>
}
const MAX_FILE=5*1024*1024
const dayOf=(d:string)=>dayLabel.format(new Date(d+'T12:00:00+05:30'))
const tagText=(r:LeaveRequest)=>({PAID:'Paid',UNPAID:'Unpaid',OPTIONAL:'Optional',SHORT:'Short leave'} as const)[r.leaveType]+({FULL:'',FIRST_HALF:' · 1st half',SECOND_HALF:' · 2nd half'} as const)[r.portion]
const appliedAt=new Intl.DateTimeFormat('en-IN',{day:'numeric',month:'short',hour:'numeric',minute:'2-digit',timeZone:'Asia/Kolkata'})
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
export function LeaveRequests({mine,title,refresh=0,onLoaded}:{mine:boolean,title?:string,refresh?:number,onLoaded?:(requests:LeaveRequest[])=>void}) {
  const {token}=useAuth()
  const [requests,setRequests]=useState<LeaveRequest[]|null>(()=>cached<{requests:LeaveRequest[]}>('/api/leave/requests')?.requests??null)
  const [reasons,setReasons]=useState<Record<string,string>>({})
  const {marks,halves}=useFieldMarks(ist(0),ist(60),!mine)
  const [message,setMessage]=useState('')
  const [busy,setBusy]=useState(false)
  const [reload,setReload]=useState(0)
  const [history,setHistory]=useState(false)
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
  // Open: waiting for a decision, or (own list) approved and still ahead. History: everything else.
  const open=(g:LeaveRequest[])=>g[0].status==='PENDING'||(mine&&g[0].status==='APPROVED'&&g[g.length-1].workDate>=ist(0))
  const shown=[...batches.values()].map(g=>g.sort((a,b)=>a.workDate.localeCompare(b.workDate))).filter(g=>open(g)!==history)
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
    <div className={title?'section-head':'leave-tools'}>{title&&<h2>{title}</h2>}<button type="button" className="hide" aria-pressed={history} onClick={()=>setHistory(h=>!h)}><Icon name="history" size={14}/> {history?'Back to open':'History'}</button></div>
    {requests===null?<p className="muted">Loading…</p>:shown.length?<ul className="rq-list">{shown.map((group,index)=>{const request=group[0],last=group[group.length-1];return <li key={request.batchId??request.id} className="rq" style={{'--i':index} as CSSProperties}>
      <div className="rq-head">
        <span className="tile"><Icon name="leave" size={18}/></span>
        {/* A reviewer reads: who and when they applied, then what they ask for (days and type), then why. */}
        {(()=>{const dates=group.length>1?`${dayOf(request.workDate)} – ${dayOf(last.workDate)}`:dayOf(request.workDate),kind=kindText(request)+(group.length>1?` · ${group.length} working days`:'')
          if(mine) return <span className="who"><b>{dates}</b><small>{kind}</small></span>
          const old=request.status==='PENDING'&&Date.now()-new Date(request.createdAt).getTime()>2*864e5
          // Name on the left; the type and when they applied sit top right.
          return <><span className="who"><b>{request.employeeName}<FieldTag kind={marks[request.employeeId]?.[request.workDate]} half={halves[request.employeeId]?.[request.workDate]}/></b></span>
            <span className="rq-meta"><span className={'kind '+request.leaveType.toLowerCase()}>{tagText(request)}</span>
              <small className={'applied'+(old?' old':'')}><span className="sr-only">Applied </span>{appliedAt.format(new Date(request.createdAt))}{old&&<span className="sr-only">, waiting over 2 days</span>}</small></span></>})()}
        <span className={'status '+request.status.toLowerCase()}>{statusText[request.status]}</span>
      </div>
      <div className="rq-body">
      {!mine&&<p className="rq-ask"><b>{group.length>1?`${dayOf(request.workDate)} – ${dayOf(last.workDate)}`:dayOf(request.workDate)}</b>{request.leaveType==='SHORT'&&<span className="n">{request.shortHours} h{request.shortStart&&request.shortHours?` · ${request.shortStart}–${addHours(request.shortStart,request.shortHours)}`:''}</span>}{group.length>1&&<span className="n">{group.length} working days</span>}</p>}
      {request.hasAttachment&&<button type="button" className="secondary" onClick={()=>void view(request.id)}>View attachment</button>}
      {request.note && <p className="leave-note"><b>Reason</b>{request.note}</p>}
      {request.decisionReason && <p className={'leave-note '+request.status.toLowerCase()}><b>{request.status==='REJECTED'?'Rejection reason':'Decision note'}</b>{request.decisionReason}</p>}
      {!mine&&!(request.canDecide||request.canOverride)&&<p className="muted small own-note">Your request · needs another HR or admin to decide</p>}
      {(request.canDecide||request.canOverride)&&!mine&&(()=>{
        // Rejections and HR overrides must carry a message; a manager approving a pending request need not.
        const reason=(reasons[request.id]??'').trim()
        return <div className="decide">
          <label><span className="sr-only">Message to employee</span><input value={reasons[request.id]??''} maxLength={1000} placeholder="Message" onChange={e=>setReasons(old=>({...old,[request.id]:e.target.value}))}/></label>
          <div className="decide-buttons">{request.status==='PENDING'?<><button disabled={busy||(request.canOverride&&!reason)} onClick={()=>void decide(request.id,'APPROVE')}>Approve</button><button className="secondary" disabled={busy||!reason} onClick={()=>void decide(request.id,'REJECT')}>Reject</button></>
            :request.canOverride?<button className="secondary" disabled={busy||!reason} onClick={()=>void decide(request.id,request.status==='APPROVED'?'REJECT':'APPROVE')}>Override to {request.status==='APPROVED'?'reject':'approve'}</button>:null}</div>
        </div>
      })()}
      </div>
    </li>})}</ul>:<p className="muted">{history?'Nothing decided yet.':mine?'No open leave requests.':'No leave requests to handle.'}</p>}
  </>
}

function Portal() {
  const {token}=useAuth()
  const router=useRouter()
  const params=useSearchParams(), forId=params.get('for')
  const [forName,setForName]=useState('')
  const [reason,setReason]=useState('')
  // ?type= and ?portion= come from History's Breakdown (short-hours day → Short; half day → a half-day leave).
  const [leaveType,setLeaveType]=useState<LeaveType>(()=>(['PAID','UNPAID','OPTIONAL','SHORT'] as LeaveType[]).find(t=>t===params.get('type'))??'PAID')
  const [portion,setPortion]=useState<Portion>(()=>(['FULL','FIRST_HALF','SECOND_HALF'] as Portion[]).find(p=>p===params.get('portion'))??'FULL')
  const [shortEnd,setShortEnd]=useState('')
  // ?date= comes from History's Breakdown ("Apply leave" on an absent day).
  const [workDate,setWorkDate]=useState(()=>/^\d{4}-\d{2}-\d{2}$/.test(params.get('date')??'')?params.get('date')!:'')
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
    call<{balance:Balance}>('/api/leave/balance'+(forId?'?employeeId='+encodeURIComponent(forId):''),token,{signal:controller.signal})
      .then(a=>{if (!controller.signal.aborted) setBalance(a.balance)})
      .catch(e=>{if (!controller.signal.aborted) setMessage(e instanceof Error?e.message:'service_unavailable')})
    return ()=>controller.abort()
  },[token,reload,live,forId])
  useEffect(()=>{
    if (!token||!forId) return
    api<{displayName:string}>('/api/employees-admin/'+encodeURIComponent(forId),token).then(e=>setForName(e.displayName)).catch(()=>setForName(''))
  },[token,forId])
  // No paid leave left: default to leave without pay so the form stays usable.
  useEffect(()=>{if (balance?.available===0 && leaveType==='PAID') setLeaveType('UNPAID')},[balance?.available])
  const [toDate,setToDate]=useState('')
  const [shortStart,setShortStart]=useState('')
  const [file,setFile]=useState<File|null>(null)
  // A half day is always one date: picking a half hides To date and ignores any range.
  const range=leaveType==='UNPAID'&&portion==='FULL'&&toDate!==''&&toDate!==workDate
  const paidLeft=balance?.available??0, hoursLeft=balance?.shortHoursLeft??0
  // Custom length is Until - From; a preset chip is its own length.
  const hours=shortStart&&shortEnd?(toMinutes(shortEnd)-toMinutes(shortStart))/60:0
  const customError=shortStart&&shortEnd?hours<0.5||hours>3||!Number.isInteger(hours*2)?'Until must be half an hour to 3 hours after From, in half-hour steps.':hours>hoursLeft?`Only ${hoursLeft} h of short leave left this month.`:'':''
  const customBad=leaveType==='SHORT'&&(!shortStart||!shortEnd||customError!=='')
  async function apply(event:FormEvent) {
    event.preventDefault()
    if (!token || busy) return
    if (file&&file.size>MAX_FILE) {setMessage('That file is over 5 MB. Choose a smaller PDF, JPG or PNG.');return}
    setBusy(true)
    const form=event.currentTarget as HTMLFormElement
    try {
      const body={workDate,note:forId?'':note,leaveType,...(forId?{forEmployeeId:forId,reason}:{}),...(leaveType==='SHORT'?{shortHours:hours,shortStart}:leaveType==='OPTIONAL'?{}:{portion:range?'FULL':portion}),...(range?{toDate}:{})}
      const created=await call<{id:string}>('/api/leave/requests',token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
      let upFailed=false
      if (file) try {
        const {uploadUrl}=await call<{uploadUrl:string}>('/api/leave/requests/'+created.id+'/attachment',token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({contentType:file.type,size:file.size,name:file.name})})
        const put=await fetch(uploadUrl,{method:'PUT',headers:{'Content-Type':file.type},body:file})
        if (!put.ok) throw Error('upload_failed')
        await call('/api/leave/requests/'+created.id+'/attachment/confirm',token,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
      } catch { upFailed=true }
      setWorkDate('');setToDate('');setShortStart('');setShortEnd('');setNote('');setReason('');setFile(null);form.reset()
      toast(upFailed?'Leave requested, but the attachment could not be uploaded.':forId?'Leave recorded.':'Request submitted for approval.');setMessage('');setReload(x=>x+1)
      if (forId) router.push('/admin/employee?id='+encodeURIComponent(forId))
    } catch(e) {setMessage(e instanceof Error?e.message:'service_unavailable')} finally {setBusy(false)}
  }
  return <section className="leave">
    <h1>Leave</h1>
    <p className="page-lead">{forId?`Applying for ${forName||'this employee'}. It is approved straight away and logged.`:'From the 1st of last month up to 60 days ahead.'}</p>

    <form onSubmit={apply} className="card leave-form">
      {(()=>{
        const types:[LeaveType,string,boolean,string][]=[
          ['PAID','Paid',paidLeft===0,balance?`${paidLeft} of ${balance.credit} paid ${balance.credit===1?'day':'days'} left this month`:''],
          ['SHORT','Short',(balance?.shortHoursLeft??0)<0.5,balance?`${balance.shortHoursLeft} of 8 h short leave left this month`:''],
          ['OPTIONAL','Optional',(balance?.optionalHolidayLeft??0)<1||(!forId&&!!balance?.optionalHolidayFrom&&balance.optionalHolidayFrom>ist(0)),!balance?'':balance.optionalHolidayLeft<1?'Optional holiday used this year':balance.optionalHolidayFrom&&balance.optionalHolidayFrom>ist(0)?`Optional holiday from ${dayOf(balance.optionalHolidayFrom)}`:'1 optional holiday a year'],
          ['UNPAID','Unpaid',paidLeft>0,'Without pay, any length'],
        ]
        return <div>
          <div className="segmented four" role="radiogroup" aria-label="Leave type">
            {types.map(([type,name,off])=><button type="button" key={type} role="radio" aria-checked={leaveType===type} className={leaveType===type?'on':undefined} disabled={off} onClick={()=>setLeaveType(type)}>{name}</button>)}
          </div>
          <p className="muted small type-left">{types.find(t=>t[0]===leaveType)?.[3]}</p>
        </div>
      })()}
      {(leaveType==='PAID'||leaveType==='UNPAID')&&!range&&<div className="segmented" role="radiogroup" aria-label="Length">
        {([['FULL','Full day'],['FIRST_HALF','1st half'],['SECOND_HALF','2nd half']] as [Portion,string][]).map(([p,t])=><button type="button" key={p} role="radio" aria-checked={portion===p} className={portion===p?'on':undefined} onClick={()=>setPortion(p)}>{t}</button>)}
      </div>}
      {leaveType==='SHORT'&&<>
        <div className="sl-times">
          <TimePick label="From" value={shortStart} options={SLOTS.slice(0,-1).map(t=>[t,ampm(t)])} onPick={v=>{setShortStart(v);if (shortEnd&&(toMinutes(shortEnd)<=toMinutes(v)||toMinutes(shortEnd)-toMinutes(v)>Math.min(3,hoursLeft)*60)) setShortEnd('')}}/>
          <TimePick label="Until" value={shortEnd} disabled={!shortStart} options={SLOTS.filter(t=>{const d=(toMinutes(t)-toMinutes(shortStart))/60;return d>=0.5&&d<=Math.min(3,hoursLeft)}).map(t=>[t,`${ampm(t)} · ${(toMinutes(t)-toMinutes(shortStart))/60} h`])} onPick={setShortEnd}/>
        </div>
        {shortStart&&shortEnd&&(customError?<p role="status" className="form-error">{customError}</p>:<p className="muted small">{hours} h · {hoursLeft-hours<=0?'uses all that is left':`${hoursLeft-hours} h left this month`}</p>)}
      </>}
      <label>{leaveType==='UNPAID'&&portion==='FULL'?'From date':'Date'}<input type="date" required min={forId?undefined:lastMonthFirst()} max={forId?undefined:ist(60)} value={workDate} onChange={e=>setWorkDate(e.target.value)}/></label>
      {leaveType==='UNPAID'&&portion==='FULL'&&<label>To date (optional)<input type="date" min={workDate||(forId?undefined:lastMonthFirst())} max={forId?undefined:ist(60)} value={toDate} onChange={e=>setToDate(e.target.value)}/></label>}
      {forId?<label>Reason<textarea required maxLength={500} rows={2} placeholder="Why you are applying for them" value={reason} onChange={e=>setReason(e.target.value)}/></label>
        :<label>Reason<textarea required maxLength={1000} rows={2} placeholder="e.g. Family function" value={note} onChange={e=>setNote(e.target.value)}/></label>}
      <label className="attach"><Icon name="file" size={16}/>{file?file.name:'Attach a file (optional)'}<input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={e=>{const f=e.target.files?.[0]??null;if (f&&f.size>MAX_FILE) {setMessage('That file is over 5 MB. Choose a smaller PDF, JPG or PNG.');e.target.value='';setFile(null)} else setFile(f)}}/></label>
      <button disabled={busy||customBad||(leaveType==='PAID'&&paidLeft===0)}>{busy?'Submitting…':`Apply for ${typeText[leaveType].toLowerCase()}`}</button>
      <Message message={message}/>
    </form>
    <p className="muted small">One paid day a month; unused paid leave is encashed, not carried forward.</p>

    {!forId&&<LeaveRequests mine title="My requests" refresh={reload}/>}
  </section>
}
export function LeavePortal() { return <Suspense fallback={<p className="muted">Loading…</p>}><Portal/></Suspense> }
