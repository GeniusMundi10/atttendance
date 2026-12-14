'use client'
// PURPOSE: Work from home and field work: apply against credits, decide the team's requests, and on an approved day check
// in or out from the phone's location.
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ApiError, Icon, api, useAuth, useLive } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import { KIND_LABELS, nextAction, todayPunches, type DayPunch } from './FieldCard'
import { duration } from '../Home'
import './field.css'
import { toast } from '../Toast'
import type { FieldMe, FieldRequest, Kind } from '../../../../features/attendance/field.ts'

type Fix = { latitude: number, longitude: number, accuracyM: number, fixAt: string, mock: boolean }
const BROWSER_ERRORS = ['', 'permission_denied', 'location_off', 'location_timeout']
/** Fallback outside the ELT app (or an older app build): the browser's own location, flagged for review by the server. */
const browserFix = () => new Promise<Fix>((done, fail) => navigator.geolocation
  ? navigator.geolocation.getCurrentPosition(
    p => done({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracyM: p.coords.accuracy, fixAt: new Date(p.timestamp).toISOString(), mock: false }),
    e => fail(BROWSER_ERRORS[e.code] ?? 'location_timeout'), { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 })
  : fail('location_off'))
type Plugin = { current(): Promise<Fix> }

const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const day = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
const locationErrors: Record<string, string> = {
  permission_denied: 'Allow location for this app in your phone settings, then try again.',
  location_off: 'Turn on location on your phone, then try again.',
  location_timeout: 'Could not get your location. Move to an open area and try again.',
}

const errors: Record<string, string> = {
  date_out_of_window: 'Choose a date from tomorrow up to 60 days ahead.',
  not_working_day: 'That day is already off (Sunday or a holiday). Pick a working day.',
  on_leave: 'You have leave on that date.',
  date_already_requested: 'You already have a request for that date.',
  no_credits: 'You have no credits left for that. Ask your Admin.',
  not_enabled: 'This option is not enabled on your profile.',
  note_required: 'Add a reason.',
  reason_required: 'Add a message to the employee.',
  already_decided: 'This request has already been decided. Pull down to see it.',
  already_attended: 'They have already checked in that day, so it cannot be rejected.',
  date_passed: 'That day has passed, so it can no longer be approved.',
  request_not_found: 'That request is no longer pending. Pull down to see it.',
  mfa_required: 'Sign in again with your security code.',
}
const said = (e: unknown) => e instanceof ApiError ? errors[e.code] ?? 'That did not go through. Try again.' : 'That did not go through. Try again.'
const dayLabel = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
const workDay = (d: string) => day.format(new Date(d + 'T12:00:00+05:30'))
const inDays = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + n * 864e5))
const statusText = { PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected', CANCELLED: 'Cancelled' }

export default function Page() {
  const { token } = useAuth()
  const [me, setMe] = useState<FieldMe | null>(null)
  const [requests, setRequests] = useState<FieldRequest[]>([])
  const [punches, setPunches] = useState<DayPunch[]>([])
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const [busy, setBusy] = useState(false)
  const [picked, setPicked] = useState<Kind | ''>('')
  const [workDate, setWorkDate] = useState('')
  const [note, setNote] = useState('')
  const [reasons, setReasons] = useState<Record<string, string>>({})
  const [n, setN] = useState(0)
  const retry = useRef<{ action: string, id: string } | null>(null)
  const reload = () => setN(v => v + 1)
  useOnRefresh(reload)
  useLive(['field', 'punch'], reload)
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 10000); return () => clearInterval(t) }, [])
  useEffect(() => {
    const c = new AbortController()
    Promise.all([
      api<FieldMe>('/api/field/me', token, { signal: c.signal }),
      api<{ requests: FieldRequest[] }>('/api/field/requests', token, { signal: c.signal }),
      todayPunches(token, c.signal),
    ]).then(([m, r, p]) => { setMe(m); setRequests(r.requests); setPunches(p); setNow(Date.now()); setMessage('') })
      .catch(() => { if (!c.signal.aborted) setMessage('Could not load this page. Pull down to try again.') })
    return () => c.abort()
  }, [token, n])

  async function go() {
    setMessage('')
    const plugin = (window as unknown as { Capacitor?: { Plugins?: { EltLocation?: Plugin } } }).Capacitor?.Plugins?.EltLocation
    setBusy(true)
    try {
      let fix: Fix
      try { fix = plugin ? await plugin.current() : await browserFix() } catch (e) {
        return setMessage(locationErrors[String(e instanceof Error ? e.message : e)] ?? 'Could not get your location. Try again.')
      }
      if (fix.mock) return setMessage('Turn off mock location apps, then try again.')
      if (retry.current?.action !== next) retry.current = { action: next, id: crypto.randomUUID() }
      const r = await api<{ receipt: { recordedAt: string } }>('/api/field/punches', token, { method: 'POST', body: JSON.stringify({
        requestId: retry.current!.id, action: next, latitude: fix.latitude, longitude: fix.longitude, accuracyM: fix.accuracyM, fixAt: fix.fixAt, mock: false, browser: !plugin }) })
      retry.current = null
      toast(`Checked ${next === 'IN' ? 'in' : 'out'} at ${clock.format(new Date(r.receipt.recordedAt))}.`)
      reload()
    } catch (e) {
      if (!(e instanceof ApiError)) return setMessage('Could not record your attendance. Try again.')
      if (e.code === 'ATTENDANCE_ACTION_ORDER') {
        const exp = e.data.expectedAction === 'IN' ? 'in' : 'out', at = typeof e.data.lastRecordedAt === 'string' ? ` at ${clock.format(new Date(e.data.lastRecordedAt))}` : ''
        retry.current = null
        setMessage(`You already checked ${exp === 'in' ? 'out' : 'in'}${at}. Next is check ${exp}.`); reload()
      } else if (e.code === 'ATTENDANCE_OUT_TOO_SOON') setMessage(`Too soon to check out. Try again in ${Math.ceil(Number(e.data.waitSeconds) || 1)} seconds.`)
      else if (e.code === 'field_not_allowed') setMessage('You do not have an approved request for today.')
      else if (e.code === 'mock_location') setMessage('Turn off mock location apps, then try again.')
      else setMessage('Could not record your attendance. Try again.')
    } finally { setBusy(false) }
  }

  async function send(path: string, body: object, done: string) {
    if (busy) return
    setBusy(true); setError('')
    try { await api('/api/field/' + path, token, { method: 'POST', body: JSON.stringify(body) }); toast(done); reload(); return true }
    catch (e) { setError(said(e)); return false }
    finally { setBusy(false) }
  }
  const next = nextAction(punches)
  const firstIn = punches.find(p => p.action === 'IN'), lastOut = next === 'IN' ? punches.findLast(p => p.action === 'OUT') : undefined
  const state = next === 'OUT' ? 'on' : lastOut ? 'done' : 'idle'
  // Same measure as Home: first check-in to now, or to the last check-out.
  const worked = firstIn ? duration((lastOut ? Date.parse(lastOut.recordedAt) : now) - Date.parse(firstIn.recordedAt)) : ''
  const kind = me?.options.find(o => o.kind === picked) ?? me?.options[0]
  async function apply(e: FormEvent) {
    e.preventDefault()
    if (kind && await send('requests', { kind: kind.kind, workDate, note }, 'Sent to your reporting manager.')) { setWorkDate(''); setNote('') }
  }
  const mine = requests.filter(r => r.mine)
  const waiting = requests.filter(r => r.canDecide && r.status === 'PENDING')
  const approvedAhead = requests.filter(r => r.canDecide && r.status === 'APPROVED')

  const card = (r: FieldRequest) => {
    const reason = (reasons[r.id] ?? '').trim()
    const decide = (decision: 'APPROVE' | 'REJECT') => void send(`requests/${r.id}/decision`, { decision, reason }, 'Decision recorded.')
    return <li key={r.id} className="rq">
      <div className="rq-head">
        <span className="tile"><Icon name="pin" size={18} /></span>
        <span className="who"><b>{r.mine ? '' : r.displayName + ' · '}{workDay(r.workDate)}</b><small>{KIND_LABELS[r.kind]}</small></span>
        <span className={'status ' + r.status.toLowerCase()}>{statusText[r.status]}</span>
      </div>
      <div className="rq-body">
        <p className="leave-note"><b>Reason</b>{r.note}</p>
        {r.reason && <p className={'leave-note ' + r.status.toLowerCase()}><b>{r.status === 'REJECTED' ? 'Rejection reason' : 'Decision note'}</b>{r.reason}</p>}
        {r.mine && r.status === 'PENDING' && <button type="button" className="secondary" disabled={busy} onClick={() => void send(`requests/${r.id}/cancel`, {}, 'Request cancelled.')}>Cancel request</button>}
        {r.canDecide && <div className="decide">
          <label>Message to employee<input value={reasons[r.id] ?? ''} maxLength={500} placeholder={r.needsReason ? 'Required' : 'Required to reject'} onChange={e => setReasons(old => ({ ...old, [r.id]: e.target.value }))} /></label>
          <div className="decide-buttons">
            {r.status === 'PENDING' && <button type="button" disabled={busy || (r.needsReason && !reason)} onClick={() => decide('APPROVE')}>Approve</button>}
            <button type="button" className="secondary" disabled={busy || !reason} onClick={() => decide('REJECT')}>Reject</button>
          </div>
        </div>}
      </div>
    </li>
  }

  return <section className="home">
    <h1>Work from home &amp; field work</h1>
    {!me ? <p className="muted">{message || 'Loading…'}</p> : <>
      {me.access && <div className={'card field-today ' + state}>
        <div className="field-today-top"><span className="field-chip">{KIND_LABELS[me.access]}</span><span className="muted">{dayLabel.format(now)}</span></div>
        <p className="field-time">{clock.format(now)}</p>
        <p className="field-state" role="status">{state === 'on' ? `On duty · ${worked}` : state === 'done' ? `Checked out · ${worked} worked` : 'Not checked in yet'}</p>
        <div className="field-times">
          <span><i className="punch-icon in"><Icon name="checkin" size={16} /></i><span><small>Check-in</small><b>{firstIn ? clock.format(new Date(firstIn.recordedAt)) : '--:--'}</b></span></span>
          <span><i className="punch-icon out"><Icon name="logout" size={16} /></i><span><small>Check-out</small><b>{lastOut ? clock.format(new Date(lastOut.recordedAt)) : '--:--'}</b></span></span>
        </div>
        <button type="button" className={'field-big ' + (next === 'IN' ? 'in' : 'out')} disabled={busy} onClick={() => void go()}>
          <Icon name={next === 'IN' ? 'checkin' : 'logout'} size={22} />{busy ? 'Getting location…' : next === 'OUT' ? 'Check out' : lastOut ? 'Check in again' : 'Check in'}
        </button>
        <p className="field-note muted"><Icon name="pin" size={14} />Your location is saved when you tap.</p>
      </div>}
      {message && <p className="form-error" role="alert">{message}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}

      {kind ? <form className="card field-apply" onSubmit={apply}>
        <h2>Apply</h2>
        <div className="field-chips">{me.options.map(o => <span key={o.kind} className="field-chip">{KIND_LABELS[o.kind]}: {o.balance} {o.balance === 1 ? 'credit' : 'credits'}</span>)}</div>
        {me.options.length > 1 && <label>Type<select value={kind.kind} onChange={e => setPicked(e.target.value as Kind)}>{me.options.map(o => <option key={o.kind} value={o.kind}>{KIND_LABELS[o.kind]}</option>)}</select></label>}
        <label>Date<input type="date" required min={inDays(1)} max={inDays(60)} value={workDate} onChange={e => setWorkDate(e.target.value)} /></label>
        <label>Reason<textarea rows={2} required maxLength={500} value={note} onChange={e => setNote(e.target.value)} /></label>
        <button type="submit" disabled={busy || kind.balance < 1}>Send for approval</button>
        {kind.balance < 1 && <p className="muted">No credits left. Your Admin adds them.</p>}
      </form> : !me.access && !waiting.length && !mine.length && <p className="muted">Work from home and field work are not enabled for you. Your Admin enables them after management approval.</p>}

      {waiting.length > 0 && <><h2>Waiting for your decision</h2><ul className="rq-list">{waiting.map(card)}</ul></>}
      {mine.length > 0 && <><h2>My requests</h2><ul className="rq-list">{mine.map(card)}</ul></>}
      {approvedAhead.length > 0 && <><h2>Approved team days</h2><ul className="rq-list">{approvedAhead.map(card)}</ul></>}
    </>}
  </section>
}
