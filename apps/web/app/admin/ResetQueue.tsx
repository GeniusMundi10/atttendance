'use client'
// PURPOSE: Admin queue of password-reset requests: issue a one-time code (shown once in a dialog, kept only in memory) or reject with a reason.
import { useEffect, useRef, useState } from 'react'
import { ApiError, api, useAuth } from '../AppShell'
import { toast } from '../Toast'
import { RequestCard } from './Cards'

export type ResetRequest = { id: string, employeeId: string, displayName: string, employeeCode: string, email: string | null, note: string, createdAt: string }
type Issued = { name: string, email: string, code: string, expiresAt: string }

const ERRORS: Record<string, string> = {
  account_deactivated: 'This person is deactivated, so they cannot sign in. Reactivate them first.',
  expired: 'This request is older than 7 days and has expired. Ask them to request again.',
  not_pending: 'This was already decided. Pull down to refresh.',
  no_account: 'There is no sign-in account for this email.',
  reason_required: 'Add a reason for rejecting.',
}
const ago = (iso: string) => { const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000)); return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago` }
const at = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })

/** The code lives in this component's state only; closing the dialog drops it. */
function CodeDialog({ issued, onDone }: { issued: Issued, onDone: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [now, setNow] = useState(Date.now())
  useEffect(() => { ref.current?.showModal(); const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  const left = Math.max(0, Math.round((Date.parse(issued.expiresAt) - now) / 1000))
  return <dialog ref={ref} className="code-dialog" onCancel={e => { e.preventDefault(); onDone() }}>
    <h2>Reset code for {issued.name}</h2>
    <p className="code-digits">{issued.code}</p>
    <p className="muted">{issued.email}</p>
    <p>Read this to {issued.name.split(' ')[0]} in person or by phone. It works once and expires at {at.format(new Date(issued.expiresAt))}.</p>
    <p className="muted">{left > 0 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left` : 'Expired'}</p>
    <button type="button" onClick={onDone}>Done</button>
  </dialog>
}

export function ResetQueue({ requests, onChanged }: { requests: ResetRequest[], onChanged: () => void }) {
  const { token } = useAuth()
  const [open, setOpen] = useState<string | null>(null)
  const [issued, setIssued] = useState<Issued | null>(null)
  const [reasons, setReasons] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function post<T>(id: string, action: string, body?: object): Promise<T | null> {
    if (busy) return null
    setBusy(true); setError('')
    try { return await api<T>(`/api/password-reset/requests/${id}/${action}`, token, { method: 'POST', body: body && JSON.stringify(body) }) }
    catch (e) { setError(e instanceof ApiError ? ERRORS[e.code] ?? 'That did not go through. Try again.' : 'That did not go through. Try again.'); if (e instanceof ApiError && (e.code === 'expired' || e.code === 'not_pending')) onChanged(); return null }
    finally { setBusy(false) }
  }
  async function issue(r: ResetRequest) {
    const out = await post<{ email: string, code: string, expiresAt: string }>(r.id, 'issue')
    if (out) { setIssued({ name: r.displayName, ...out }); onChanged() }
  }
  async function reject(r: ResetRequest) {
    if (await post(r.id, 'reject', { reason: reasons[r.id] ?? '' })) { toast(`${r.displayName}: rejected.`); onChanged() }
  }
  return <>
    {issued && <CodeDialog issued={issued} onDone={() => setIssued(null)} />}
    {!requests.length ? <p className="muted empty">No password requests are waiting.</p>
      : <ul className="rq-list">{requests.map((r, i) => <RequestCard key={r.id} icon="lock" name={r.displayName} sub={`${r.employeeCode} · ${ago(r.createdAt)}`} tag="Pending" index={i}
        open={open === r.id} leaving={false} stale={Date.now() - Date.parse(r.createdAt) > 2 * 86400000} onToggle={() => { setOpen(o => o === r.id ? null : r.id); setError('') }}>
        <p>{r.email ?? 'No email on file'}</p>
        {r.note && <p className="muted small">{r.note}</p>}
        {open === r.id && error && <p className="form-error" role="alert">{error}</p>}
        <div className="decide"><label><span className="sr-only">Reason to reject</span><input maxLength={500} placeholder="Reason" value={reasons[r.id] ?? ''} onChange={e => setReasons(c => ({ ...c, [r.id]: e.target.value }))} /></label>
        <div className="decide-buttons">
          <button type="button" disabled={busy} onClick={() => void issue(r)}>Approve</button>
          <button type="button" className="secondary" disabled={busy || !reasons[r.id]?.trim()} onClick={() => void reject(r)}>Reject</button>
        </div></div>
      </RequestCard>)}</ul>}
  </>
}
