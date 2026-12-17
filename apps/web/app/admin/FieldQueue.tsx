'use client'
// PURPOSE: Admin queue of work from home / field work requests: each request opens to its days, which the Admin ticks or
// skips one by one, then approves or rejects. Also the decided-requests History list.
import { useEffect, useState } from 'react'
import { ApiError, Icon, api, useAuth } from '../AppShell'
import { toast } from '../Toast'
import { RequestCard } from './Cards'
import { KINDS_TEXT, PORTION_TEXT, STATUS, dayLong, istToday, sizeText, span, unitsOf, unitsText } from '../field/requests'
import '../field/field.css'
import type { FieldRequest } from '../../../../features/attendance/field.ts'

const ERRORS: Record<string, string> = {
  reason_required: 'Add a message to the employee for the day you are not approving.',
  already_decided: 'This was already decided. Pull down to refresh.',
  date_passed: 'One of those days has passed, so it can no longer be approved. Skip it.',
  invalid_request: 'Keep at least one day ticked, or use Reject all.',
  mfa_required: 'Sign in again with your security code.',
}
const kindChip = (r: FieldRequest) => <span className="kind">{r.kind === 'FIELD' ? 'Field' : 'WFH'}</span>

function Decision({ request, onDone }: { request: FieldRequest, onDone: () => void }) {
  const { token } = useAuth()
  const pending = request.days.filter(d => d.status === 'PENDING')
  const [skip, setSkip] = useState<string[]>([])
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const approved = pending.length - skip.length
  const approvedCredits = unitsText(pending.filter(d => !skip.includes(d.date)).reduce((n, d) => n + unitsOf(d.portion), 0))
  async function decide(body: object, done: string) {
    if (busy) return
    setBusy(true); setError('')
    try { await api(`/api/field/requests/${request.id}/decision`, token, { method: 'POST', body: JSON.stringify(body) }); toast(done); onDone() }
    catch (e) { setError(e instanceof ApiError ? ERRORS[e.code] ?? 'That did not go through. Try again.' : 'That did not go through. Try again.') }
    finally { setBusy(false) }
  }
  const name = request.displayName
  return <div className="field-rq">
    <p className="leave-note"><b>Reason</b>{request.note}</p>
    <ul className="days">{pending.map(d => {
      const on = !skip.includes(d.date), label = `${on ? 'Approve' : 'Skip'} ${dayLong(d.date)}`
      return <li key={d.date} className={on ? '' : 'skip'}>
        <span className="d">{dayLong(d.date)}{d.portion !== 'FULL' && <small>{PORTION_TEXT[d.portion]}</small>}{d.date === istToday() && <small>Today</small>}</span>
        <span className="st">{on ? 'Approve' : 'Skip'}</span>
        <button type="button" className={'tick' + (on ? ' on' : '')} aria-pressed={on} aria-label={label}
          onClick={() => setSkip(s => on ? [...s, d.date] : s.filter(x => x !== d.date))}><i>{on && <Icon name="check" size={16} />}</i></button>
      </li>
    })}</ul>
    <p className="info">Credits are already held for {pending.length === 1 ? 'this day' : 'these days'}. A day you skip goes back to {name.split(' ')[0]}.</p>
    <label>Message to employee <span className="muted" style={{ fontWeight: 400 }}>· {skip.length ? 'needed because you skip a day' : 'needed to reject'}</span>
      <input maxLength={500} value={message} onChange={e => setMessage(e.target.value)} /></label>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="decide-buttons">
      <button type="button" style={{ flex: 1.5 }} disabled={busy || approved < 1 || (skip.length > 0 && !message.trim())}
        onClick={() => void decide({ decision: 'APPROVE', skip, reason: message }, `${name}: ${approvedCredits.toLowerCase()} approved.`)}>Approve {approvedCredits.toLowerCase()}</button>
      <button type="button" className="secondary" disabled={busy || !message.trim()} onClick={() => void decide({ decision: 'REJECT', reason: message }, `${name}: rejected.`)}>Reject all</button>
    </div>
  </div>
}

/** Pending requests only; decided ones are in History. */
export function FieldQueue({ requests, onChanged }: { requests: FieldRequest[], onChanged: () => void }) {
  const [open, setOpen] = useState<string | null>(null)
  if (!requests.length) return <p className="muted empty">No requests are waiting.</p>
  const today = istToday()
  return <ul className="rq-list">{requests.map((r, i) => <RequestCard key={r.id} icon={r.kind === 'FIELD' ? 'pin' : 'home'}
    name={<>{r.displayName} {kindChip(r)}</>} sub={`${span(r.days)} · ${sizeText(r.days, true)}`}
    tag={r.days.some(d => d.date === today && d.status === 'PENDING') ? 'Today' : 'Pending'} tagClass={r.days.some(d => d.date === today && d.status === 'PENDING') ? 'today' : 'pending'}
    staleText="needs a decision today" index={i} open={open === r.id} leaving={false} stale={r.days.some(d => d.date === today && d.status === 'PENDING')} onToggle={() => setOpen(o => o === r.id ? null : r.id)}>
    <Decision request={r} onDone={onChanged} />
  </RequestCard>)}</ul>
}

/** Decided requests of the last 90 days, newest first. */
export function FieldHistory() {
  const { token } = useAuth()
  const [rows, setRows] = useState<FieldRequest[] | null>(null)
  const [query, setQuery] = useState('')
  useEffect(() => {
    const c = new AbortController()
    api<{ requests: FieldRequest[] }>('/api/field/requests?scope=decided', token, { signal: c.signal }).then(r => setRows(r.requests)).catch(() => { if (!c.signal.aborted) setRows([]) })
    return () => c.abort()
  }, [token])
  const shown = (rows ?? []).filter(r => r.displayName.toLowerCase().includes(query.trim().toLowerCase()))
  return <>
    <label className="search"><Icon name="search" size={18} /><input type="search" placeholder="Search employee" aria-label="Search employees" value={query} onChange={e => setQuery(e.target.value)} /></label>
    {rows === null ? <p className="muted">Loading…</p> : shown.length === 0 ? <p className="muted">Nothing decided in the last 90 days.</p>
      : <ul className="rq-list" style={{ background: 'var(--surface)' }}>{shown.map(r => {
        const live = r.days.filter(d => d.status !== 'CANCELLED'), ok = live.filter(d => d.status === 'APPROVED').length
        const tag = r.status === 'PARTIAL' ? { text: `${ok} of ${live.length} days`, cls: 'part' } : { text: STATUS[r.status].text, cls: r.status === 'APPROVED' ? 'ok' : r.status === 'REJECTED' ? 'no' : 'leave' }
        return <li key={r.id} className="rq"><div className="rq-head" style={{ cursor: 'default' }}>
          <span className="tile"><Icon name={r.kind === 'FIELD' ? 'pin' : 'home'} size={18} /></span>
          <span className="who"><b>{r.displayName} {kindChip(r)}</b><small>{span(r.days)} · {sizeText(r.days, true)}{r.decidedBy && ` · ${r.decidedBy.split(' ')[0]}`}</small></span>
          <span className={'pill ' + tag.cls}>{tag.text}</span>
        </div></li>
      })}</ul>}
    <p className="hint" style={{ margin: '12px 4px' }}>{KINDS_TEXT.WFH} and {KINDS_TEXT.FIELD.toLowerCase()}, last 90 days.</p>
  </>
}
