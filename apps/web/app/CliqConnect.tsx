'use client'
// PURPOSE: The Cliq connection on screen: a full-screen ask on every opening of the app until the person connects (then never again), the
// Profile row to disconnect or reconnect, and Admin's list of who is missing. All of it hides while the server has no Cliq settings.
import { Manrope } from 'next/font/google'
import { useEffect, useRef, useState } from 'react'
import { Icon, api, useAuth } from './AppShell'
import { Fold } from './admin/Fold'
import { useOnRefresh } from './PullToRefresh'
import { toast } from './Toast'
import type { Profile } from '../../../features/access/profile.ts'
import type { CliqState } from '../../../features/cliq/cliq.ts'
import './cliq.css'

const font = Manrope({ subsets: ['latin'], display: 'swap', preload: false })
/** "Not now" lasts until the app is opened again; a phone app kept in the background counts as opened again after this long. */
const REOPEN_MS = 60 * 60_000
const FAILED = 'Could not open Zoho. Check your connection and try again.'

async function connect(token: string) {
  const { url } = await api<{ url: string }>('/api/cliq/connect', token, { method: 'POST', body: '{}' })
  window.location.href = url
}

/** Read again whenever the person comes back to the app: on a phone, Zoho's page opens in the browser. */
function useCliq() {
  const { token } = useAuth()
  const [state, setState] = useState<CliqState>()
  const [n, setN] = useState(0)
  useOnRefresh(() => setN(v => v + 1))
  useEffect(() => {
    const back = () => { if (document.visibilityState === 'visible') setN(v => v + 1) }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [])
  useEffect(() => {
    const c = new AbortController()
    api<{ state: CliqState }>('/api/cliq', token, { signal: c.signal }).then(r => { if (!c.signal.aborted) setState(r.state) }).catch(() => {})
    return () => c.abort()
  }, [token, n])
  return { state, reload: () => setN(v => v + 1), token }
}

const OVAL = 'M70 6A64 84 0 0 1 70 174A64 84 0 0 1 70 6'

/** Someone in front of the camera, out of focus, for a person without a profile photo. */
function Figure() {
  return <svg viewBox="0 0 120 156" preserveAspectRatio="xMidYMid slice">
    <defs>
      <radialGradient id="cq-room" cx=".35" cy=".25" r="1"><stop offset="0" stopColor="#6d655e" /><stop offset="1" stopColor="#221f1d" /></radialGradient>
      <radialGradient id="cq-skin" cx=".36" cy=".34" r=".75"><stop offset="0" stopColor="#dcb79c" /><stop offset=".55" stopColor="#a97c60" /><stop offset="1" stopColor="#4f362a" /></radialGradient>
      <linearGradient id="cq-shirt"><stop offset="0" stopColor="#8b97a5" /><stop offset="1" stopColor="#36404b" /></linearGradient>
      <filter id="cq-blur"><feGaussianBlur stdDeviation="2.4" /></filter>
    </defs>
    <rect width="120" height="156" fill="url(#cq-room)" />
    <g filter="url(#cq-blur)">
      <path d="M4 164C8 126 34 118 60 118s52 8 56 46z" fill="url(#cq-shirt)" /><path d="M47 94h26v24c-7 9-19 9-26 0z" fill="#7d5844" />
      <ellipse cx="60" cy="72" rx="27" ry="35" fill="url(#cq-skin)" /><path d="M31 70C27 36 43 27 61 27s33 11 28 43c-3-15-9-22-15-24-13 4-26 3-33 1-6 4-9 12-10 23z" fill="#231b17" />
    </g>
  </svg>
}

export function CliqAsk() {
  const { state, token } = useCliq()
  const { me } = useAuth()
  const [closedAt, setClosedAt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [photo, setPhoto] = useState<string | null>(null)
  const ref = useRef<HTMLDialogElement>(null)
  const asking = useRef(false)
  const show = state === 'new' && Date.now() - closedAt > REOPEN_MS
  useEffect(() => {
    if (show) { asking.current = true; if (!ref.current?.open) ref.current?.showModal() }
    else if (state === 'connected' && asking.current) { asking.current = false; toast('Cliq is connected.') }
  }, [show, state])
  useEffect(() => { if (show) api<Profile>('/api/profile/me', token).then(p => setPhoto(p.photoUrl ?? null)).catch(() => {}) }, [show])
  if (!show) return null
  const initials = (me?.displayName ?? '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join('')
  async function go() {
    if (busy) return
    setBusy(true); setError('')
    try { await connect(token) } catch { setError(FAILED) } finally { setBusy(false) }
  }
  return <dialog ref={ref} className={'cq ' + font.className} aria-labelledby="cq-title" onClose={() => setClosedAt(Date.now())}>
    <div className="cq-in">
      <button type="button" className="cq-later" onClick={() => ref.current?.close()}>Not now</button>
      {/* One working day on a loop: the kiosk camera recognises the person, then the status in Cliq changes. */}
      <div className="cq-day" aria-hidden="true">
        <span className="cq-cam">
          <span className="cq-view">{photo ? <img src={photo} alt="" /> : <Figure />}</span>
          <svg viewBox="0 0 140 180" fill="none">
            <mask id="cq-ticks"><path d={OVAL} pathLength={76} stroke="#fff" strokeWidth={8} strokeDasharray=".28 .72" /></mask>
            <g mask="url(#cq-ticks)" strokeWidth={8}><path d={OVAL} stroke="#4a4642" /><path className="cq-scan" d={OVAL} pathLength={100} /></g>
          </svg>
        </span>
        <span className="cq-swap cq-when"><span className="cq-at-in">Checked in <em>9:32 am</em></span><span className="cq-at-out">Checked out <em>6:34 pm</em></span></span>
        <span className="cq-line"><i /></span>
        <span className="cq-card">
          <span className="cq-face"><span>{photo ? <img src={photo} alt="" /> : initials}</span><b /></span>
          <span><strong>{me?.displayName}</strong><span className="cq-swap left"><span className="cq-present">Present</span><span className="cq-left">Checked out</span></span></span>
        </span>
      </div>
      <h2 id="cq-title">Your Cliq status, always right</h2>
      <p>Check in or out at the kiosk and Cliq follows by itself.</p>
      {error && <p className="cq-error" role="alert">{error}</p>}
      <button type="button" className="cq-go" disabled={busy} onClick={() => void go()}><span>Connect Cliq</span><span aria-hidden="true"><Icon name="chevron" size={20} /></span></button>
    </div>
  </dialog>
}

export function CliqRow() {
  const { state, reload, token } = useCliq()
  const [error, setError] = useState('')
  if (!state || state === 'off') return null
  const on = state === 'connected'
  async function act() {
    setError('')
    try {
      if (!on) return await connect(token)
      if (!window.confirm('Disconnect Cliq? Your status will no longer follow the kiosk.')) return
      await api('/api/cliq/disconnect', token, { method: 'POST', body: '{}' }); toast('Cliq is disconnected.'); reload()
    } catch { setError(on ? 'Could not disconnect. Try again.' : FAILED) }
  }
  return <Fold title="Cliq status" sub={on ? 'Follows the kiosk' : 'Not connected'}>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="controls"><button type="button" className={on ? 'secondary' : undefined} onClick={() => void act()}>{on ? 'Disconnect Cliq' : 'Connect Cliq'}</button></div>
  </Fold>
}

export function CliqPeople() {
  const { token } = useAuth()
  const [data, setData] = useState<{ on: boolean, connected: number, missing: string[] }>()
  const [n, setN] = useState(0)
  useOnRefresh(() => setN(v => v + 1))
  useEffect(() => { api<NonNullable<typeof data>>('/api/cliq/people', token).then(setData).catch(() => {}) }, [token, n])
  if (!data?.on) return null
  return <Fold title="Cliq status" icon="users" group="people" sub={`${data.connected} of ${data.connected + data.missing.length} connected`}>
    <p className="muted small">{data.missing.length ? `Not connected: ${data.missing.join(', ')}` : 'Everyone is connected.'}</p>
  </Fold>
}
