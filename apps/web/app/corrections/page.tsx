'use client'
// PURPOSE: Let employees request attendance date corrections and authorized reviewers decide each date.
import { useEffect, useState, type FormEvent } from 'react'
import { ApiError, api, useAuth, useLive } from '../AppShell'
import { dayText, timeText } from '../dates'
import { useOnRefresh } from '../PullToRefresh'
import { toast } from '../Toast'

type Day = {dayId:string,requestId:string,employeeId:string,employeeName:string,date:string,proposedIn:string|null,proposedOut:string|null,
  reason:string,status:'PENDING'|'APPROVED'|'REJECTED',revision:number,overrideReason:string|null,decidedAt:string|null}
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
  override_reason_required:'Enter a reason for the decision.'}
function explain(error:unknown) {const code=error instanceof Error?error.message:'request_failed';return errors[code]||'The request could not be completed. Please retry.'}

export default function CorrectionsPage() {
  const {token,requireMfa}=useAuth()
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
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date())
  useOnRefresh(()=>setReload(n=>n+1))
  useLive(['correction'],()=>setReload(n=>n+1))
  useEffect(()=>{setMine([]);setReview([]);setNeedMfa(false)},[token])
  useEffect(()=>{
    if (!token) return
    let active=true
    Promise.all([call<{days:Day[],limit:number}>('/api/corrections/requests?scope=mine',token),
      call<{days:Day[]}>('/api/corrections/requests?scope=review',token)]).then(([owned,queue])=>{
        if (active) {setMine(owned.days);setLimit(owned.limit);setReview(queue.days);setMessage('')}
      }).catch(error=>{if (active) {setNeedMfa(error instanceof Error && error.message==='mfa_required');setMessage(explain(error))}})
    return ()=>{active=false}
  },[token,reload])
  async function submit(event:FormEvent) {
    event.preventDefault()
    if (!token || busy) return
    setBusy(true)
    try {
      await call('/api/corrections/requests',token,'POST',{reason,days:drafts.map(day=>({date:day.date,
        proposedIn:toUtc(day.date,day.proposedIn),proposedOut:toUtc(day.date,day.proposedOut)}))})
      setReason('');setDrafts([empty()]);toast('Correction request submitted.');setMessage('');setReload(value=>value+1)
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
  const change=(index:number,field:keyof Draft,value:string)=>setDrafts(current=>current.map((item,i)=>i===index?{...item,[field]:value}:item))
  useEffect(()=>{if (needMfa) requireMfa()},[needMfa])
  return <section><h1>Attendance corrections</h1>
    <p>Correct today or any past date, up to {limit??'…'} dates per calendar month. Pending and approved dates use a slot; rejected dates release it.</p>
    <form className="wide-form" onSubmit={submit}><h2>Request a correction</h2>
      {drafts.map((day,index)=><div className="date-row" key={index}>
        <label>IST date<input type="date" required max={today} value={day.date} onChange={event=>change(index,'date',event.target.value)}/></label>
        <label>Proposed in (IST)<input type="time" value={day.proposedIn} onChange={event=>change(index,'proposedIn',event.target.value)}/></label>
        <label>Proposed out (IST)<input type="time" value={day.proposedOut} onChange={event=>change(index,'proposedOut',event.target.value)}/></label>
        {drafts.length>1&&<button className="secondary" type="button" onClick={()=>setDrafts(current=>current.filter((_,i)=>i!==index))}>Remove</button>}
      </div>)}
      <button type="button" className="secondary" disabled={drafts.length>=31} onClick={()=>setDrafts(current=>[...current,empty()])}>Add date</button>
      <label>Reason<textarea required maxLength={1000} value={reason} onChange={event=>setReason(event.target.value)}/></label>
      <button disabled={busy||drafts.some(day=>!day.proposedIn&&!day.proposedOut)}>Submit correction</button>
    </form>
    <p role="status">{message}</p>
    <h2>Your requested dates</h2>{mine.length?mine.map(day=><article className="status-card" key={day.dayId}>
      <strong>{dayText(day.date)} · {statusLabel[day.status]??day.status}</strong><p>{day.reason}</p>
      <p>In {day.proposedIn?timeText(day.proposedIn):'no change'} · Out {day.proposedOut?timeText(day.proposedOut):'no change'}</p>
      {day.overrideReason&&<p>Decision reason: {day.overrideReason}</p>}
    </article>):<p>No correction dates requested.</p>}
    <h2>Dates awaiting your review</h2>{review.length?review.map(day=><article className="status-card" key={day.dayId}>
      <strong>{day.employeeName} · {dayText(day.date)}</strong><p>Request: {day.reason}</p>
      <p>Proposed in {day.proposedIn?timeText(day.proposedIn):'no change'} · out {day.proposedOut?timeText(day.proposedOut):'no change'}</p>
      <label>Decision reason<input maxLength={1000} value={decisionReasons[day.dayId]||''} onChange={event=>setDecisionReasons(current=>({...current,[day.dayId]:event.target.value}))}/></label>
      <div className="controls"><button disabled={busy||!decisionReasons[day.dayId]?.trim()} onClick={()=>void decide(day,'APPROVE')}>Approve</button><button className="secondary" disabled={busy||!decisionReasons[day.dayId]?.trim()} onClick={()=>void decide(day,'REJECT')}>Reject</button></div>
    </article>):<p>No dates await your review.</p>}
  </section>
}
