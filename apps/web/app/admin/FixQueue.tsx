'use client'
// PURPOSE: Waiting attendance corrections as cards that open to the times, a reason and the decision; used by Admin Home and My team.
import { useState } from 'react'
import { ApiError, api, useAuth } from '../AppShell'
import { dayText, timeText } from '../dates'
import { toast } from '../Toast'
import { RequestCard } from './Cards'
import type { CorrectionDay } from '../../../../features/corrections/corrections.ts'

export function FixQueue({ days, onChanged }: { days: CorrectionDay[], onChanged: () => void }) {
  const { token } = useAuth()
  const [open, setOpen] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function decide(day: CorrectionDay, decision: 'APPROVE' | 'REJECT') {
    if (busy) return
    setBusy(true); setError('')
    try {
      await api(`/api/corrections/days/${day.dayId}/decision`, token, { method: 'POST', body: JSON.stringify({ decision, expectedRevision: day.revision, overrideReason: reason.trim() }) })
      toast(`${dayText(day.date)} ${decision === 'APPROVE' ? 'approved' : 'rejected'}.`); setOpen(''); setReason('')
    } catch (e) { setError(e instanceof ApiError && e.code === 'stale_correction_revision' ? 'This date was already decided. The list shows the latest.' : e instanceof ApiError && e.code === 'access_denied' ? 'This request now belongs to another reporting manager.' : 'That did not go through. Try again.') }
    finally { setBusy(false); onChanged() }
  }
  if (!days.length) return <p className="muted empty">No correction requests are waiting.</p>
  const time = (iso: string | null) => iso ? timeText(iso) : 'No change'
  return <>{error && <p className="form-error" role="alert">{error}</p>}
    <ul className="rq-list">{days.map((day, index) => <RequestCard key={day.dayId} icon="fix" name={day.employeeName} sub={dayText(day.date)} tag="Pending" index={index} open={open === day.dayId} leaving={false} stale={false}
      onToggle={() => { setOpen(o => o === day.dayId ? '' : day.dayId); setReason('') }}>
      <p>{day.reason}</p>
      <p className="muted small">In: {time(day.proposedIn)} · Out: {time(day.proposedOut)}</p>
      <div className="decide"><label><span className="sr-only">Decision reason</span><input maxLength={1000} placeholder="Reason" value={open === day.dayId ? reason : ''} onChange={e => setReason(e.target.value)} /></label>
        <div className="decide-buttons">
          <button type="button" disabled={busy || !reason.trim()} onClick={() => void decide(day, 'APPROVE')}>Approve</button>
          <button type="button" className="secondary" disabled={busy || !reason.trim()} onClick={() => void decide(day, 'REJECT')}>Reject</button>
        </div></div>
    </RequestCard>)}</ul></>
}
