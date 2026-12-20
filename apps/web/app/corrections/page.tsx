'use client'
// PURPOSE: Let employees request attendance date corrections and authorized reviewers decide each date.
import { Suspense, useEffect, useState, type FormEvent } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { ApiError, Icon, api, useAuth, useLive } from '../AppShell'
import { dayText, timeText } from '../dates'
import { useOnRefresh } from '../PullToRefresh'
import { toast } from '../Toast'

type Day = {dayId:string,requestId:string,employeeId:string,date:string,proposedIn:string|null,proposedOut:string|null,
  reason:string,status:'PENDING'|'APPROVED'|'REJECTED',revision:number,overrideReason:string|null,decidedAt:string|null,decidedBy:string|null,
  original:{action:'IN'|'OUT',at:string}[],corrected:{action:'IN'|'OUT',at:string}[]}
type Draft = {date:string,proposedIn:string,proposedOut:string}
const empty = ():Draft => ({date:'',proposedIn:'',proposedOut:''})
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
  const {token,requireMfa}=useAuth()
  const router=useRouter()
  const forId=useSearchParams().get('for')
  const [forName,setForName]=useState('')
  const [history,setHistory]=useState({mine:false,review:false})
  const [old,setOld]=useState<{mine:Day[],review:Day[]}>({mine:[],review:[]})
  const [mine,setMine]=useState<Day[]>([])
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
  useEffect(()=>{setMine([]);setReview([]);setNeedMfa(false)},[token])
  useEffect(()=>{
    if (!token||!forId) return
    call<{displayName:string}>('/api/employees-admin/'+encodeURIComponent(forId),token).then(e=>setForName(e.displayName)).catch(()=>setForName(''))
  },[token,forId])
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
        if (active) {setMine(owned.days.filter(d=>d.status==='PENDING'));setLimit(owned.limit);setReview(queue.days);setMessage('')}
      }).catch(error=>{if (active) {setNeedMfa(error instanceof Error && error.message==='mfa_required');setMessage(explain(error))}})
    return ()=>{active=false}
  },[token,reload])
  async function submit(event:FormEvent) {
    event.preventDefault()
    if (!token || busy) return
    setBusy(true)
    try {
      await call('/api/corrections/requests',token,'POST',{reason,...(forId?{forEmployeeId:forId}:{}),days:drafts.map(day=>({date:day.date,
        proposedIn:toUtc(day.date,day.proposedIn),proposedOut:toUtc(day.date,day.proposedOut)}))})
      setReason('');setDrafts([empty()]);setMessage('');setReload(value=>value+1)
      if (forId) {toast('Correction recorded.');router.push('/admin/employee?id='+encodeURIComponent(forId));return}
      toast('Correction request submitted.')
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
  return <section><h1>Attendance corrections</h1>
    {forId?<p>Applying for {forName||'…'}</p>:<p>Select up to {limit??'…'} distinct IST dates per calendar month. Pending and approved dates use a slot; rejected dates release it.</p>}
    <form className="wide-form" onSubmit={submit}><h2>{forId?'Record a correction':'Request a correction'}</h2>
      {drafts.map((day,index)=><div className="date-row" key={index}>
        <label>IST date<input type="date" required value={day.date} onChange={event=>edit(index,'date',event.target.value)}/></label>
        <label>Proposed in (IST)<input type="time" value={day.proposedIn} onChange={event=>edit(index,'proposedIn',event.target.value)}/></label>
        <label>Proposed out (IST)<input type="time" value={day.proposedOut} onChange={event=>edit(index,'proposedOut',event.target.value)}/></label>
        {drafts.length>1&&<button className="secondary" type="button" onClick={()=>setDrafts(current=>current.filter((_,i)=>i!==index))}>Remove</button>}
      </div>)}
      <button type="button" className="secondary" disabled={drafts.length>=31} onClick={()=>setDrafts(current=>[...current,empty()])}>Add date</button>
      <label>Reason<textarea required maxLength={1000} value={reason} onChange={event=>setReason(event.target.value)}/></label>
      <button disabled={busy||drafts.some(day=>!day.proposedIn&&!day.proposedOut)}>{forId?'Save correction':'Submit correction'}</button>
    </form>
    <p role="status">{message}</p>
    {!forId&&<>
    <h2>Your requested dates</h2>{mine.length?mine.map(day=><article className="status-card" key={day.dayId}>
      <strong>{dayText(day.date)} · {statusLabel[day.status]??day.status}</strong><p>{day.reason}</p>
      <p>In {day.proposedIn?timeText(day.proposedIn):'no change'} · Out {day.proposedOut?timeText(day.proposedOut):'no change'}</p>
    </article>):<p>No correction dates pending.</p>}
    <button type="button" className="hide" onClick={()=>setHistory(h=>({...h,mine:!h.mine}))}><Icon name="history" size={14}/> History</button>
    {history.mine&&(old.mine.length?old.mine.map(day=><Decided key={day.dayId} day={day}/>):<p>Nothing decided yet.</p>)}
    <h2>Dates awaiting your review</h2>{review.length?review.map(day=><article className="status-card" key={day.dayId}>
      <strong>{dayText(day.date)}</strong><p>Employee: <span className="ref">{day.employeeId}</span></p><p>Request: {day.reason}</p>
      <p>Proposed in {day.proposedIn?timeText(day.proposedIn):'no change'} · out {day.proposedOut?timeText(day.proposedOut):'no change'}</p>
      <label>Decision reason<input maxLength={1000} value={decisionReasons[day.dayId]||''} onChange={event=>setDecisionReasons(current=>({...current,[day.dayId]:event.target.value}))}/></label>
      <div className="controls"><button disabled={busy||!decisionReasons[day.dayId]?.trim()} onClick={()=>void decide(day,'APPROVE')}>Approve</button><button className="secondary" disabled={busy||!decisionReasons[day.dayId]?.trim()} onClick={()=>void decide(day,'REJECT')}>Reject</button></div>
    </article>):<p>No dates await your review.</p>}
    <button type="button" className="hide" onClick={()=>setHistory(h=>({...h,review:!h.review}))}><Icon name="history" size={14}/> History</button>
    {history.review&&(old.review.length?old.review.map(day=><Decided key={day.dayId} day={day}/>):<p>Nothing decided yet.</p>)}
    </>}
  </section>
}
