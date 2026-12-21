'use client'
// PURPOSE: Admin only, on a person's page: set their own shift start and end time from a date (or return them to their shift's
// timings). Late status, worked hours, reports and the Admin dashboard all measure from these.
import { Fold } from './Fold'
import { useEffect, useState, type FormEvent } from 'react'
import { ApiError, api, useAuth } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import { toast } from '../Toast'
import { clockText } from './digest'
import type { EmployeeTiming } from '../../../../features/schedule/manage.ts'

const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const when = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
const ERRORS: Record<string, string> = {
  invalid_timing: 'Enter a start and an end time, with the end at least an hour after the start.',
  invalid_date: 'Choose the date these timings start from.',
}
const span = (start: string, end: string) => `${clockText(start)} – ${clockText(end)}`

export function ShiftTimings({ employeeId }: { employeeId: string }) {
  const { token } = useAuth()
  const [data, setData] = useState<EmployeeTiming | null>(null)
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [from, setFrom] = useState(istToday)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [n, setN] = useState(0)
  useOnRefresh(() => setN(v => v + 1))
  const path = '/api/schedule/timings'
  useEffect(() => {
    const c = new AbortController()
    api<EmployeeTiming>(path + '/' + encodeURIComponent(employeeId), token, { signal: c.signal }).then(d => {
      setData(d)
      // Start from what applies now, so a change is an edit rather than typing both times again.
      setStart(s => s || d.current?.startTime || d.shift.startTime); setEnd(e => e || d.current?.endTime || '')
    }).catch(() => { if (!c.signal.aborted) setError('Could not load shift timings. Pull down to try again.') })
    return () => c.abort()
  }, [employeeId, token, n])

  async function send(startTime: string | null, endTime: string | null, done: string) {
    if (busy) return
    setBusy(true); setError('')
    try {
      const d = await api<EmployeeTiming>(path, token, { method: 'POST', body: JSON.stringify({ employeeId, startTime, endTime, effectiveFrom: from }) })
      setData(d); toast(done)
      if (startTime === null) { setStart(d.shift.startTime); setEnd('') }
    } catch (e) { setError(e instanceof ApiError ? ERRORS[e.code] ?? 'That did not go through. Try again.' : 'That did not go through. Try again.') }
    finally { setBusy(false) }
  }
  const save = (e: FormEvent) => { e.preventDefault(); void send(start, end, 'Shift timings saved.') }

  return <Fold title="Shift timings" icon="clock" group="person" sub={!data ? '' : data.current ? 'Own timings · ' + span(data.current.startTime, data.current.endTime) : data.shift.name}>
    {error && <p className="form-error" role="alert">{error}</p>}
    {!data ? !error && <p className="muted">Loading…</p> : <>
      <div className="field-row">
        <div>
          <strong>{data.current ? span(data.current.startTime, data.current.endTime) : `Starts ${clockText(data.shift.startTime)}`}</strong>
          <span className="muted">{data.current ? 'Own timings' : data.shift.name + ' · no own timings'}</span>
        </div>
      </div>
      <form className="field-form" onSubmit={save}>
        <label>Start time<input type="time" required value={start} onChange={e => setStart(e.target.value)} /></label>
        <label>End time<input type="time" required value={end} onChange={e => setEnd(e.target.value)} /></label>
        <label>From<input type="date" required value={from} onChange={e => setFrom(e.target.value)} /></label>
        <button type="submit" disabled={busy}>Save timings</button>
      </form>
      <p className="muted small">Late is counted after the start time plus the shift's late grace. A full day is start to end and a half day is half of that. Weekly off and holidays stay with the shift. A date in the past changes earlier reports too.</p>
      {(data.current || data.entries.some(e => e.startTime)) && <button type="button" className="secondary" disabled={busy}
        onClick={() => { if (window.confirm(`Go back to ${data.shift.name} timings from ${when.format(new Date(from + 'T12:00:00+05:30'))}?`)) void send(null, null, 'Back to the shift timings.') }}>Use the shift's timings from this date</button>}
      {data.entries.length > 0 && <ul className="emp-history">{data.entries.map(e => <li key={e.effectiveFrom}>
        {e.startTime && e.endTime ? span(e.startTime, e.endTime) : 'Shift timings'} from {when.format(new Date(e.effectiveFrom + 'T12:00:00+05:30'))} · {e.by}</li>)}</ul>}
    </>}
  </Fold>
}
