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
  const face = photo ? <img src={photo} alt="" /> : initials
  async function go() {
    if (busy) return
    setBusy(true); setError('')
    try { await connect(token) } catch { setError(FAILED) } finally { setBusy(false) }
  }
  return <dialog ref={ref} className={'cq ' + font.className} aria-labelledby="cq-title" onClose={() => setClosedAt(Date.now())}>
    <div className="cq-in">
      <button type="button" className="cq-later" onClick={() => ref.current?.close()}>Not now</button>
      {/* One working day on a loop: the kiosk's own face oval recognises the person and sends the status to Cliq. */}
      <div className="cq-day" aria-hidden="true">
        <span className="cq-oval"><i /><svg viewBox="0 0 64 64"><path d="M21 23v5M43 23v5M32 24v12h-4M21 45c6 6 16 6 22 0" /></svg></span>
        <span className="cq-swap"><span className="cq-in1">Check in <em>9:32 am</em></span><span className="cq-out1">Check out <em>6:34 pm</em></span></span>
        <span className="cq-line"><i /><i className="out" /></span>
        <span className="cq-card">
          <span className="cq-swap"><span className="cq-face cq-in2">{face}</span><span className="cq-face out cq-out2">{face}</span></span>
          <span><small>Your Cliq status</small><span className="cq-swap left"><span className="cq-in2"><b />Present</span><span className="cq-out2 out"><b />Checked out</span></span></span>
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
