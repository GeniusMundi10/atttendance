'use client'
// PURPOSE: Ask for attendance corrections: a date fills in the times already recorded that day, and only changed times are sent. An Admin or
// reporting manager can pick someone else (approved at once, no monthly limit) and change that person's corrections. Reviewers decide each date.
import { Suspense, useEffect, useRef, useState, type FormEvent } from 'react'
import { useSearchParams } from 'next/navigation'
import { ApiError, Icon, api, useAuth, useLive } from '../AppShell'
import { dayText, timeText } from '../dates'
import { useOnRefresh } from '../PullToRefresh'
import { toast } from '../Toast'
import { ChangeList } from '../admin/Override'
import { PersonPicker, useActing } from '../PersonPicker'
import type { EffectiveDay } from '../../../../features/corrections/corrections.ts'

type Day = {dayId:string,requestId:string,employeeId:string,employeeName:string,date:string,proposedIn:string|null,proposedOut:string|null,
  reason:string,status:'PENDING'|'APPROVED'|'REJECTED',revision:number,overrideReason:string|null,decidedAt:string|null,decidedBy:string|null,
  original:{action:'IN'|'OUT',at:string}[],corrected:{action:'IN'|'OUT',at:string}[]}
/** `was`: the times on record for that date (null until they are read), so only what was changed is sent. */
type Draft = {date:string,proposedIn:string,proposedOut:string,was:{in:string,out:string}|null}
const empty = ():Draft => ({date:'',proposedIn:'',proposedOut:'',was:null})
const hhmm=(iso?:string|null)=>iso?new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Kolkata'}).format(new Date(iso)):''
const istMonth=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date()).slice(0,7)
const monthText=(m:string)=>new Intl.DateTimeFormat('en-IN',{month:'long',timeZone:'UTC'}).format(new Date(m+'-01T00:00:00Z'))
const newIn=(d:Draft)=>!!d.was&&!!d.proposedIn&&d.proposedIn!==d.was.in, newOut=(d:Draft)=>!!d.was&&!!d.proposedOut&&d.proposedOut!==d.was.out
/** Why a date cannot be sent yet, or '' when it can (or is still empty). */
const wrong=(d:Draft)=>!d.was?'':d.proposedIn&&d.proposedOut&&d.proposedIn>=d.proposedOut?'Out must be after In.':''
const statusLabel={PENDING:'Pending',APPROVED:'Approved',REJECTED:'Rejected'} as Record<string,string>
function toUtc(date:string,time:string) {return time?new Date(`${date}T${time}:00+05:30`).toISOString():null}
// Through the shared api(): remembered reads, busy buttons. Errors keep their code as the message.
async function call<T>(path:string,token:string,method='GET',value?:unknown):Promise<T> {
  try { return await api<T>(path,token,{method,body:value?JSON.stringify(value):undefined}) }
  catch (e) { throw Error(e instanceof ApiError?e.code:'request_failed') }
}
const errors:Record<string,string>={monthly_correction_limit:"You have used all of this month's correction dates.",
  correction_date_unavailable:'This date already has a pending or approved correction.',
  stale_correction_revision:'This date was already decided. Pull down to see its latest status.',
  mfa_required:'mfa_required',access_denied:'You cannot review this date.',
  proposed_time_wrong_date:'Proposed times must fall on the selected IST date.',
  self_decision_forbidden: 'You cannot approve your own request. Apply as yourself instead.',
  reason_required:'Enter a reason for the correction.',admin_only:'You can only do this for people in your team.',
  invalid_proposed_order:'Out must be after In.',
  override_reason_required:'Enter a reason for the decision.'}
// "In 09:42 → 09:30": the first punch in and last punch out as recorded, then as corrected.
function change(day:Day,action:'IN'|'OUT') {
  const at=(list:Day['original'])=>{const t=list.filter(p=>p.action===action).map(p=>p.at).sort();return t.length?timeText(action==='IN'?t[0]!:t[t.length-1]!):'none'}
  const was=at(day.original),now=at(day.corrected)
  return now==='none'?null:`${action==='IN'?'In':'Out'} ${was} → ${now}`
}
function Decided({day}:{day:Day}) {
  return <article className="status-card"><strong>{dayText(day.date)} · {statusLabel[day.status]??day.status}</strong>
    <p>{[change(day,'IN'),change(day,'OUT')].filter(Boolean).join(' · ')}</p><p>{day.reason}</p>
    {day.overrideReason&&<p>{day.overrideReason}</p>}
    <p>{day.decidedBy??'Unknown'}{day.decidedAt&&` · ${dayText(new Date(Date.parse(day.decidedAt)+19800000).toISOString())}, ${timeText(day.decidedAt)}`}</p></article>
}
function explain(error:unknown) {const code=error instanceof Error?error.message:'request_failed';return errors[code]||'The request could not be completed. Please retry.'}

export default function CorrectionsPage() {return <Suspense fallback={<p>Loading…</p>}><Corrections/></Suspense>}

function Corrections() {
  const {token,requireMfa,operator,me}=useAuth()
  const params=useSearchParams(), acting=useActing()
  // Who it is for: ?for= comes from the person page; empty means yourself.
  const [who,setWho]=useState(()=>params.get('for')??'')
  const forId=who&&who!==acting?.me.employeeId?who:'', forName=acting?.people.find(p=>p.employeeId===forId)?.displayName.split(' ')[0]??'them'
  // From History's Regularize: the day comes filled in; a missing time is taken from the shift, so only the reason is left.
  const fill=params.get('date')
  const reasonRef=useRef<HTMLTextAreaElement>(null)
  const [history,setHistory]=useState({mine:false,review:false})
  const [old,setOld]=useState<{mine:Day[],review:Day[]}>({mine:[],review:[]})
  const [owned,setOwned]=useState<Day[]>([])
  const mine=owned.filter(d=>d.status==='PENDING')
  const [review,setReview]=useState<Day[]>([])
  const [reason,setReason]=useState('')
  const [drafts,setDrafts]=useState<Draft[]>([empty()])
  const [decisionReasons,setDecisionReasons]=useState<Record<string,string>>({})
  const [message,setMessage]=useState('')
  const [busy,setBusy]=useState(false)
  const [needMfa,setNeedMfa]=useState(false)
  const [reload,setReload]=useState(0)
  const [limit,setLimit]=useState<number|null>(null)
  useOnRefresh(()=>setReload(n=>n+1))
  useLive(['correction'],()=>setReload(n=>n+1))
  useEffect(()=>{setOwned([]);setReview([]);setNeedMfa(false)},[token])
  /** The date of one row: read what is on record and show it in In and Out. */
  async function choose(index:number,date:string,given?:{in:string,out:string}) {
    const put=(change:(d:Draft)=>Draft)=>setDrafts(current=>current.map((d,i)=>i===index&&d.date===date?change(d):d))
    setDrafts(current=>current.map((d,i)=>i===index?{...empty(),date}:d))
    setMessage('')
    if (!date||!token) return
    const day=await call<{day:EffectiveDay}>(`/api/corrections/day?date=${date}`+(forId?'&employeeId='+encodeURIComponent(forId):''),token).then(r=>r.day,()=>null)
    const was={in:hhmm(day?.in?.recordedAt),out:hhmm(day?.out?.recordedAt)}
    put(d=>({...d,was,proposedIn:was.in||given?.in||'',proposedOut:was.out||given?.out||''}))
  }
  useEffect(()=>{
    if (!fill||forId||!token||!me?.employeeId) return
    reasonRef.current?.focus()
    const id=me.employeeId
    void call<{days:{startTime:string|null,requiredMinutes:number|null}[]}>(`/api/schedule/days/${encodeURIComponent(id)}?from=${fill}&to=${fill}`,token).then(({days})=>{
      const d=days[0]; if (!d?.startTime) return undefined
      const start=d.startTime.slice(0,5), m=Number(start.slice(0,2))*60+Number(start.slice(3))+(d.requiredMinutes??0)
      return {in:start,out:String(Math.floor(m/60)%24).padStart(2,'0')+':'+String(m%60).padStart(2,'0')}
    }).catch(()=>undefined).then(shift=>choose(0,fill,shift))
    // Once per link: a renewed token must not wipe what was typed since.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[fill,!token,me?.employeeId])
  useEffect(()=>{
    if (!token) return
    for (const key of ['mine','review'] as const) if (history[key])
      call<{days:Day[]}>(key==='mine'?'/api/corrections/requests?scope=decided':'/api/corrections/requests?scope=review&decided=1',token)
        .then(r=>setOld(o=>({...o,[key]:r.days}))).catch(()=>{})
  },[token,history,reload])
  useEffect(()=>{
    if (!token) return
    let active=true
    Promise.all([call<{days:Day[],limit:number}>('/api/corrections/requests?scope=mine',token),
      call<{days:Day[]}>('/api/corrections/requests?scope=review',token)]).then(([owned,queue])=>{
        if (active) {setOwned(owned.days);setLimit(owned.limit);setReview(queue.days);setMessage('')}
      }).catch(error=>{if (active) {setNeedMfa(error instanceof Error && error.message==='mfa_required');setMessage(explain(error))}})
    return ()=>{active=false}
  },[token,reload])
  async function submit(event:FormEvent) {
    event.preventDefault()
    if (!token || busy || !ready) return
    setBusy(true)
    try {
      await call('/api/corrections/requests',token,'POST',{reason,...(forId?{forEmployeeId:forId}:{}),days:drafts.map(day=>({date:day.date,
        proposedIn:newIn(day)?toUtc(day.date,day.proposedIn):null,proposedOut:newOut(day)?toUtc(day.date,day.proposedOut):null}))})
      setReason('');setDrafts([empty()]);setMessage('');setReload(value=>value+1)
      toast(forId?`Correction approved for ${forName}.`:'Correction request submitted.')
    } catch(error) {setMessage(explain(error))} finally {setBusy(false)}
  }
  async function decide(day:Day,decision:'APPROVE'|'REJECT') {
    if (!token || busy) return
    setBusy(true)
    try {
      await call(`/api/corrections/days/${day.dayId}/decision`,token,'POST',
        {decision,expectedRevision:day.revision,overrideReason:decisionReasons[day.dayId]||''})
      toast(`${dayText(day.date)} ${decision==='APPROVE'?'approved':'rejected'}.`);setMessage('');setReload(value=>value+1)
    } catch(error) {setMessage(explain(error));setReload(value=>value+1)} finally {setBusy(false)}
  }
  const edit=(index:number,field:keyof Draft,value:string)=>setDrafts(current=>current.map((item,i)=>i===index?{...item,[field]:value}:item))
  useEffect(()=>{if (needMfa) requireMfa()},[needMfa])
  // Own monthly limit: pending and approved dates count, and so do the ones being filled in here. None when acting for someone.
  const used=(m:string)=>new Set(owned.filter(d=>d.status!=='REJECTED'&&d.date.startsWith(m)).map(d=>d.date)).size
  const monthOf=(d:Draft)=>(d.date||istMonth()).slice(0,7), here=(m:string)=>drafts.filter(d=>monthOf(d)===m).length
  const months=[...new Set(drafts.map(monthOf))], capped=!forId&&limit!==null
  const over=capped?months.find(m=>used(m)+here(m)>limit):undefined, full=capped&&months.some(m=>used(m)+here(m)>=limit)
  const twice=new Set(drafts.map(d=>d.date)).size!==drafts.length
  const issue=(d:Draft)=>!forId&&owned.some(o=>o.date===d.date&&o.status!=='REJECTED')?errors.correction_date_unavailable!:wrong(d)
  const ready=!over&&!twice&&!!reason.trim()&&drafts.every(d=>!!d.date&&(newIn(d)||newOut(d))&&!issue(d))
  return <section><h1>Attendance corrections</h1>
    <form className="card cx-form" onSubmit={submit}>
      {!!acting?.people.length&&<PersonPicker label="Employee" people={[acting.me,...acting.people]} me={acting.me.employeeId} value={who||acting.me.employeeId} disabled={busy}
        onPick={id=>{setWho(id);setDrafts([empty()]);setMessage('')}}/>}
      <p className="muted small">{forId?'Approved straight away, with no monthly limit. Your name and reason are recorded.':limit===null?'':months.map(m=>`${used(m)} of ${limit} used in ${monthText(m)}`).join(' · ')}</p>
      <div className="cx-days">
        {drafts.map((day,index)=><div className={'cx-day'+(index?' more':'')} key={index}>
          <div className="cx-top"><div className="cx-head"><span id={`cx-d${index}`}>{drafts.length>1?`Date ${index+1}`:'Date'}</span>
            {drafts.length>1&&<button type="button" className="cx-del" aria-label={`Remove date ${index+1}`} onClick={()=>setDrafts(current=>current.filter((_,i)=>i!==index))}><Icon name="trash" size={16}/></button>}</div>
            <input type="date" required aria-labelledby={`cx-d${index}`} value={day.date} onChange={event=>void choose(index,event.target.value)}/></div>
          <label><span>In</span><input type="time" aria-label={`In time ${index+1}`} disabled={!day.was} value={day.proposedIn} onChange={event=>edit(index,'proposedIn',event.target.value)}/></label>
          <label><span>Out</span><input type="time" aria-label={`Out time ${index+1}`} disabled={!day.was} value={day.proposedOut} onChange={event=>edit(index,'proposedOut',event.target.value)}/></label>
          {issue(day)&&<p className="form-error" role="status">{issue(day)}</p>}
        </div>)}
      </div>
      <button type="button" className="hide cx-add" disabled={drafts.length>=31||full} onClick={()=>setDrafts(current=>[...current,empty()])}><Icon name="plus" size={14}/> Add another date</button>
      <label>Reason<textarea ref={reasonRef} required maxLength={1000} rows={2} placeholder="e.g. Forgot to check out" value={reason} onChange={event=>setReason(event.target.value)}/></label>
      {(over||twice)&&!drafts.some(issue)&&<p className="form-error" role="status">{over?`All ${limit} corrections for ${monthText(over)} are used. Ask your manager to correct this date.`:'The same date is there twice.'}</p>}
      <button disabled={busy||!ready}>Submit correction</button>
    </form>
    <p role="status">{message}</p>
    {forId?<><div className="section-head"><h2>{forName==='them'?'Their':forName+'’s'} corrections</h2></div><ChangeList key={forId} area="fix" employeeId={forId} refresh={reload}/></>:<>
    {/* Empty sections show only the link to their past requests. */}
    <div className="section-head">{mine.length>0&&<h2>My requests</h2>}<button type="button" className="hide" style={{marginLeft:'auto'}} aria-pressed={history.mine} onClick={()=>setHistory(h=>({...h,mine:!h.mine}))}><Icon name="history" size={14}/> {mine.length?'History':'Past requests'}</button></div>
    {mine.length?mine.map(day=><article className="status-card" key={day.dayId}>
      <strong>{dayText(day.date)} · {statusLabel[day.status]??day.status}</strong><p>{day.reason}</p>
      <p>In {day.proposedIn?timeText(day.proposedIn):'no change'} · Out {day.proposedOut?timeText(day.proposedOut):'no change'}</p>
    </article>):null}
    {history.mine&&(old.mine.length?old.mine.map(day=><Decided key={day.dayId} day={day}/>):<p>Nothing decided yet.</p>)}
    {(operator||review.length>0)&&<>
    <div className="section-head">{review.length>0&&<h2>To review</h2>}<button type="button" className="hide" style={{marginLeft:'auto'}} aria-pressed={history.review} onClick={()=>setHistory(h=>({...h,review:!h.review}))}><Icon name="history" size={14}/> {review.length?'History':'Past reviews'}</button></div>
    {review.length?review.map(day=><article className="status-card" key={day.dayId}>
      <strong>{day.employeeName||'Employee'} · {dayText(day.date)}</strong><p>{day.reason}</p>
      <p>Proposed in {day.proposedIn?timeText(day.proposedIn):'no change'} · out {day.proposedOut?timeText(day.proposedOut):'no change'}</p>
      <label>Decision reason<input maxLength={1000} value={decisionReasons[day.dayId]||''} onChange={event=>setDecisionReasons(current=>({...current,[day.dayId]:event.target.value}))}/></label>
      <div className="controls"><button disabled={busy||!decisionReasons[day.dayId]?.trim()} onClick={()=>void decide(day,'APPROVE')}>Approve</button><button className="secondary" disabled={busy||!decisionReasons[day.dayId]?.trim()} onClick={()=>void decide(day,'REJECT')}>Reject</button></div>
    </article>):null}
    {history.review&&(old.review.length?old.review.map(day=><Decided key={day.dayId} day={day}/>):<p>Nothing decided yet.</p>)}
    </>}
    </>}
  </section>
}
