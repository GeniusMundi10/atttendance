'use client'
// PURPOSE: Field attendance: check in or out from the phone's location inside the ELT app, plus today's own field punches.
import { useEffect, useRef, useState } from 'react'
import { ApiError, api, useAuth } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import { nextAction } from './FieldCard'
import './field.css'

type Fix = { latitude: number, longitude: number, accuracyM: number, fixAt: string, mock: boolean }
type Plugin = { current(): Promise<Fix> }
type Punch = { punchId: string, action: 'IN' | 'OUT', recordedAt: string }
type Grant = { startsOn: string, endsOn: string }
type Access = 'FIELD' | 'WFH' | null

const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const day = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
const locationErrors: Record<string, string> = {
  permission_denied: 'Allow location for the ELT app in your phone settings, then try again.',
  location_off: 'Turn on location on your phone, then try again.',
  location_timeout: 'Could not get your location. Move to an open area and try again.',
}

export default function Page() {
  const { token } = useAuth()
  const [grant, setGrant] = useState<Grant | null>(null)
  const [access, setAccess] = useState<Access | undefined>(undefined)
  const [punches, setPunches] = useState<Punch[]>([])
  const [message, setMessage] = useState('')
  const [receipt, setReceipt] = useState('')
  const [next, setNext] = useState<'IN' | 'OUT'>('IN')
  const [busy, setBusy] = useState(false)
  const [n, setN] = useState(0)
  const retry = useRef<{ action: string, id: string } | null>(null)
  useOnRefresh(() => setN(v => v + 1))
  useEffect(() => {
    const c = new AbortController()
    Promise.all([
      api<{ grant: Grant | null, access: Access }>('/api/field/me', token, { signal: c.signal }),
      api<{ punches: Punch[] }>('/api/field/punches', token, { signal: c.signal }),
      nextAction(token, c.signal),
    ]).then(([me, p, a]) => { setGrant(me.grant); setAccess(me.access); setPunches(p.punches); setNext(a) })
      .catch(() => { if (!c.signal.aborted) setMessage('Could not load field attendance. Pull down to try again.') })
    return () => c.abort()
  }, [token, n])

  async function go() {
    setMessage(''); setReceipt('')
    const plugin = (window as unknown as { Capacitor?: { Plugins?: { EltLocation?: Plugin } } }).Capacitor?.Plugins?.EltLocation
    if (!plugin) return setMessage('Open the ELT app on your phone to mark field attendance.')
    setBusy(true)
    try {
      let fix: Fix
      try { fix = await plugin.current() } catch (e) {
        return setMessage(locationErrors[String(e instanceof Error ? e.message : e)] ?? 'Could not get your location. Try again.')
      }
      if (fix.mock) return setMessage('Turn off mock location apps, then try again.')
      if (retry.current?.action !== next) retry.current = { action: next, id: crypto.randomUUID() }
      const r = await api<{ receipt: { recordedAt: string } }>('/api/field/punches', token, { method: 'POST', body: JSON.stringify({
        requestId: retry.current!.id, action: next, latitude: fix.latitude, longitude: fix.longitude, accuracyM: fix.accuracyM, fixAt: fix.fixAt, mock: false }) })
      retry.current = null
      setReceipt(`Checked ${next === 'IN' ? 'in' : 'out'} at ${clock.format(new Date(r.receipt.recordedAt))}.`)
      setN(v => v + 1)
    } catch (e) {
      if (!(e instanceof ApiError)) return setMessage('Could not record your attendance. Try again.')
      if (e.code === 'ATTENDANCE_ACTION_ORDER') {
        const exp = e.data.expectedAction === 'IN' ? 'in' : 'out', at = typeof e.data.lastRecordedAt === 'string' ? ` at ${clock.format(new Date(e.data.lastRecordedAt))}` : ''
        retry.current = null
        setNext(e.data.expectedAction === 'IN' ? 'IN' : 'OUT')
        setMessage(`You already checked ${exp === 'in' ? 'out' : 'in'}${at}. Next is check ${exp}.`); setN(v => v + 1)
      } else if (e.code === 'ATTENDANCE_OUT_TOO_SOON') setMessage(`Too soon to check out. Try again in ${Math.ceil(Number(e.data.waitSeconds) || 1)} seconds.`)
      else if (e.code === 'field_not_allowed') setMessage('You do not have field attendance today.')
      else if (e.code === 'mock_location') setMessage('Turn off mock location apps, then try again.')
      else setMessage('Could not record your attendance. Try again.')
    } finally { setBusy(false) }
  }

  return <section className="home">
    <h1>{access === 'WFH' ? 'Work from home' : 'Field'} attendance</h1>
    {access === undefined ? <p className="muted">{message || 'Loading…'}</p>
      : !access ? <p className="muted">You do not have field attendance today.</p>
      : <div className="card">
        {grant && <p className="muted">Allowed {day.format(new Date(grant.startsOn + 'T00:00:00+05:30'))} to {day.format(new Date(grant.endsOn + 'T00:00:00+05:30'))}.</p>}
        <button type="button" className="field-big" disabled={busy} onClick={() => void go()}>{busy ? 'Getting location…' : next === 'IN' ? 'Check in here' : 'Check out here'}</button>
        {receipt && <p role="status"><strong>{receipt}</strong></p>}
        {message && <p className="form-error" role="alert">{message}</p>}
      </div>}
    {access && <><h2>Today</h2>
      {punches.length ? punches.map(p => <p key={p.punchId} className="field-row"><strong>{p.action}</strong> {clock.format(new Date(p.recordedAt))}</p>) : <p className="muted">No field punches yet.</p>}</>}
  </section>
}
