'use client'
// PURPOSE: Ask for attendance corrections: a date fills in the times already recorded that day, and only changed times are sent. An Admin or
// reporting manager can pick someone else (approved at once, no monthly limit) and change that person's corrections. Requests from others are decided on Home.
import { Suspense, useEffect, useRef, useState, type FormEvent } from 'react'
import { useSearchParams } from 'next/navigation'
import { ApiError, Icon, api, useAuth, useLive } from '../AppShell'
import { dayText, timeText } from '../dates'
import { useOnRefresh } from '../PullToRefresh'
import { toast } from '../Toast'
import { ChangeList } from '../admin/Override'
import { PersonPicker, useActing } from '../PersonPicker'
import type { EffectiveDay } from '../../../../features/corrections/corrections.ts'

type Day = {dayId:string,date:string,
  reason:string,status:'PENDING'|'APPROVED'|'REJECTED',overrideReason:string|null,decidedAt:string|null,decidedBy:string|null,
  original:{action:'IN'|'OUT',at:string}[],corrected:{action:'IN'|'OUT',at:string}[]}
type Times = {in:string,out:string}
/** `was`: the times on record for that date (null until they are read), so only what was changed is sent. `failed`: they could not be read.
 * `id` ties a slow answer to its own row: rows can be removed, or the person changed, while it is on its way. */
type Draft = {id:number,date:string,proposedIn:string,proposedOut:string,was:Times|null,failed:boolean,given?:Times}
let nextId=0
const empty = ():Draft => ({id:nextId++,date:'',proposedIn:'',proposedOut:'',was:null,failed:false})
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
const errors:Record<string,string>={monthly_correction_limit:"You have used all of this month's regularization dates.",
  correction_date_unavailable:'This date already has a pending or approved regularization.',
  proposed_time_wrong_date:'Proposed times must fall on the selected IST date.',
  self_decision_forbidden:'You cannot approve your own request. Apply as yourself instead.',
  reason_required:'Enter a reason for the regularization.',admin_only:'You can only do this for people in your team.',
  invalid_proposed_order:'Out must be after In.'}
// "In 09:42 → 09:30": the first punch in and last punch out as recorded, then as corrected.
function change(day:Day,action:'IN'|'OUT') {
  const at=(list:Day['original'])=>{const t=list.filter(p=>p.action===action).map(p=>p.at).sort();return t.length?timeText(action==='IN'?t[0]!:t[t.length-1]!):'none'}
  const was=at(day.original),now=at(day.corrected)
  return now==='none'?null:`${action==='IN'?'In':'Out'} ${was==='none'?'':was+' → '}${now}`
}
function Row({day}:{day:Day}) {
  return <li className="rq"><div className="rq-head"><span className="tile"><Icon name="fix" size={18}/></span>
      <span className="who"><b>{dayText(day.date)}</b><small className="wrap">{[change(day,'IN'),change(day,'OUT')].filter(Boolean).join(' · ')}</small></span>
      <span className={'status '+day.status.toLowerCase()}>{statusLabel[day.status]}</span></div>
    <div className="rq-body"><p className="leave-note"><b>Reason</b>{day.reason}</p>
      {day.overrideReason&&<p className={'leave-note '+day.status.toLowerCase()}><b>{day.status==='REJECTED'?'Rejection reason':'Decision note'}</b>{day.overrideReason}</p>}
      {day.decidedAt&&<p className="applied-on">{statusLabel[day.status]} by {day.decidedBy??'Unknown'} · {dayText(new Date(Date.parse(day.decidedAt)+19800000).toISOString())}, {timeText(day.decidedAt)}</p>}</div></li>
}
function explain(error:unknown) {const code=error instanceof Error?error.message:'request_failed';return errors[code]||'The request could not be completed. Please retry.'}

export default function CorrectionsPage() {return <Suspense fallback={<p>Loading…</p>}><Corrections/></Suspense>}

function Corrections() {
  const {token,requireMfa,me}=useAuth()
  const params=useSearchParams(), acting=useActing()
  // Who it is for: ?for= comes from the person page; empty means yourself.
  const [who,setWho]=useState(()=>params.get('for')??'')
  const forId=who&&who!==acting?.me.employeeId?who:'', forName=acting?.people.find(p=>p.employeeId===forId)?.displayName.split(' ')[0]??'them'
  // From History's Regularize: the day comes filled in; a missing time is taken from the shift, so only the reason is left.
  const fill=params.get('date')
  const reasonRef=useRef<HTMLTextAreaElement>(null)
  const [past,setPast]=useState(false)
  const [owned,setOwned]=useState<Day[]>([])
  const shown=owned.filter(d=>(d.status!=='PENDING')===past), decided=owned.some(d=>d.status!=='PENDING')
  const [reason,setReason]=useState('')
  const [drafts,setDrafts]=useState<Draft[]>([empty()])
  const [message,setMessage]=useState('')
  const [busy,setBusy]=useState(false)
  const [reload,setReload]=useState(0)
  const [limit,setLimit]=useState<number|null>(null)
  useOnRefresh(()=>setReload(n=>n+1))
  useLive(['correction'],()=>setReload(n=>n+1))
  useEffect(()=>{setOwned([]);setPast(false)},[token])
  /** The date of one row: read what is on record and show it in In and Out. */
  async function choose(id:number,date:string,given?:Times) {
    const put=(change:(d:Draft)=>Draft)=>setDrafts(current=>current.map(d=>d.id===id&&d.date===date?change(d):d))
    setDrafts(current=>current.map(d=>d.id===id?{...empty(),id,date,given}:d))
    setMessage('')
    if (!date||!token) return
    let day:EffectiveDay
    try { day=(await call<{day:EffectiveDay}>(`/api/corrections/day?date=${date}`+(forId?'&employeeId='+encodeURIComponent(forId):''),token)).day }
    // In and Out stay locked: an unread day must never look like a day without punches.
    catch (error) {if (error instanceof Error&&error.message==='mfa_required') requireMfa(); return put(d=>({...d,failed:true}))}
    const was={in:hhmm(day?.in?.recordedAt),out:hhmm(day?.out?.recordedAt)}
    put(d=>({...d,was,proposedIn:was.in||given?.in||'',proposedOut:was.out||given?.out||''}))
  }
  useEffect(()=>{
    if (!fill||forId||!token||!me?.employeeId) return
    reasonRef.current?.focus()
    const id=me.employeeId, row=drafts[0]!.id
    void call<{days:{startTime:string|null,requiredMinutes:number|null}[]}>(`/api/schedule/days/${encodeURIComponent(id)}?from=${fill}&to=${fill}`,token).then(({days})=>{
      const d=days[0]; if (!d?.startTime) return undefined
      const start=d.startTime.slice(0,5), m=Number(start.slice(0,2))*60+Number(start.slice(3))+(d.requiredMinutes??0)
      return {in:start,out:String(Math.floor(m/60)%24).padStart(2,'0')+':'+String(m%60).padStart(2,'0')}
    }).catch(()=>undefined).then(shift=>choose(row,fill,shift))
    // Once per link: a renewed token must not wipe what was typed since.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[fill,!token,me?.employeeId])
  useEffect(()=>{
    if (!token) return
    let active=true
    call<{days:Day[],limit:number}>('/api/corrections/requests?scope=mine',token).then(r=>{if (active) {setOwned(r.days);setLimit(r.limit);setMessage('')}},error=>{if (active) setMessage(explain(error))})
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
      toast(forId?`Regularization approved for ${forName}.`:'Regularization submitted for approval.')
    } catch(error) {if (error instanceof Error&&error.message==='mfa_required') requireMfa(); else setMessage(explain(error))} finally {setBusy(false)}
  }
  const edit=(id:number,field:'proposedIn'|'proposedOut',value:string)=>setDrafts(current=>current.map(item=>item.id===id?{...item,[field]:value}:item))
  // Own monthly limit: pending and approved dates count, and so do the ones being filled in here. None when acting for someone.
  const used=(m:string)=>new Set(owned.filter(d=>d.status!=='REJECTED'&&d.date.startsWith(m)).map(d=>d.date)).size
  const monthOf=(d:Draft)=>(d.date||istMonth()).slice(0,7), here=(m:string)=>drafts.filter(d=>monthOf(d)===m).length
  const months=[...new Set(drafts.map(monthOf))], capped=!forId&&limit!==null
  const over=capped?months.find(m=>used(m)+here(m)>limit):undefined
  const twice=new Set(drafts.map(d=>d.date)).size!==drafts.length
  const issue=(d:Draft)=>!forId&&owned.some(o=>o.date===d.date&&o.status!=='REJECTED')?errors.correction_date_unavailable!:wrong(d)
  const ready=!over&&!twice&&!!reason.trim()&&drafts.every(d=>!!d.date&&(newIn(d)||newOut(d))&&!issue(d))
  return <section><h1>Attendance regularization</h1>
    <form className="card leave-form" onSubmit={submit}>
      {!!acting?.people.length&&<PersonPicker label="Employee" people={[acting.me,...acting.people]} me={acting.me.employeeId} value={who||acting.me.employeeId} disabled={busy}
        onPick={id=>{setWho(id);setDrafts([empty()]);setMessage('')}}/>}
      {forId&&<p className="muted small">Approved straight away. Your name and reason are recorded.</p>}
      <div className="cx-days">
        {drafts.map((day,index)=><div className={'cx-day'+(index?' more':'')} key={day.id}>
          <div className="cx-top"><div className="cx-head"><span id={`cx-d${index}`}>{drafts.length>1?`Date ${index+1}`:'Date'}</span>
            {drafts.length>1&&<button type="button" className="cx-del" aria-label={`Remove date ${index+1}`} onClick={()=>setDrafts(current=>current.filter(d=>d.id!==day.id))}><Icon name="trash" size={16}/></button>}</div>
            <input type="date" required aria-labelledby={`cx-d${index}`} value={day.date} onChange={event=>void choose(day.id,event.target.value)}/></div>
          {day.date&&<><label><span>In</span><input type="time" aria-label={`In time ${index+1}`} disabled={!day.was} value={day.proposedIn} onChange={event=>edit(day.id,'proposedIn',event.target.value)}/></label>
          <label><span>Out</span><input type="time" aria-label={`Out time ${index+1}`} disabled={!day.was} value={day.proposedOut} onChange={event=>edit(day.id,'proposedOut',event.target.value)}/></label></>}
          {day.failed&&<p className="form-error cx-failed" role="status">Couldn’t load this day’s times. <button type="button" className="hide" onClick={()=>void choose(day.id,day.date,day.given)}><Icon name="refresh" size={14}/> Try again</button></p>}
          {issue(day)&&<p className="form-error" role="status">{issue(day)}</p>}
        </div>)}
      </div>
      {drafts.every(d=>d.date)&&<button type="button" className="hide cx-add" disabled={drafts.length>=31} onClick={()=>setDrafts(current=>[...current,empty()])}><Icon name="plus" size={14}/> Add another date</button>}
      <label>Reason<textarea ref={reasonRef} required maxLength={1000} rows={2} placeholder="e.g. Forgot to check out" value={reason} onChange={event=>setReason(event.target.value)}/></label>
      {(over||twice)&&!drafts.some(issue)&&<p className="form-error" role="status">{over?`No regularizations left in ${monthText(over)}. Ask your manager to regularize this date.`:'The same date is there twice.'}</p>}
      <button disabled={busy||!ready}>Submit</button>
    </form>
    {message&&<p className="form-error" role="status">{message}</p>}
    {forId?<><div className="section-head"><h2>{forName==='them'?'Their':forName+'’s'} regularizations</h2></div><ChangeList key={forId} area="fix" employeeId={forId} refresh={reload}/></>:<>
    {owned.length>0&&<div className="rq-slim mine">
      <div className={shown.length?'section-head':'leave-tools'}>{shown.length>0&&<h2>My requests</h2>}{decided&&<button type="button" className="hide" aria-pressed={past} onClick={()=>setPast(!past)}><Icon name="history" size={14}/> {past?'Back to open':shown.length?'History':'Past requests'}</button>}</div>
      {shown.length>0&&<ul className="rq-list">{shown.map(day=><Row key={day.dayId} day={day}/>)}</ul>}</div>}</>}
  </section>
}
