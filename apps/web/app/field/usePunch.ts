'use client'
// PURPOSE: One check-in / check-out from the phone's location, shared by the Home card and the work from home page.
import { useRef, useState } from 'react'
import { ApiError, api, useAuth } from '../AppShell'
import { toast } from '../Toast'

type Fix = { latitude: number, longitude: number, accuracyM: number, fixAt: string, mock: boolean }
type Plugin = { current(): Promise<Fix> }
const BROWSER_ERRORS = ['', 'permission_denied', 'location_off', 'location_timeout']
/** Fallback in a browser: the browser's own location, flagged for review by the server. */
const browserFix = () => new Promise<Fix>((done, fail) => navigator.geolocation
  ? navigator.geolocation.getCurrentPosition(
    p => done({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracyM: p.coords.accuracy, fixAt: new Date(p.timestamp).toISOString(), mock: false }),
    e => fail(BROWSER_ERRORS[e.code] ?? 'location_timeout'), { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 })
  : fail('location_off'))
const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const locationErrors: Record<string, string> = {
  permission_denied: 'Allow precise location for this app in your phone settings, then try again.',
  location_off: 'Turn on location on your phone, then try again.',
  location_timeout: 'Could not get your location. Move to an open area and try again.',
}

/** `punch(action)` records the check-in or check-out and calls `done`; `message` is what to show when it did not work. */
export function useFieldPunch(done: () => void) {
  const { token } = useAuth()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const retry = useRef<{ action: string, id: string } | null>(null)
  async function punch(next: 'IN' | 'OUT') {
    setMessage('')
    const shell = (window as unknown as { Capacitor?: { isNativePlatform?(): boolean, Plugins?: { EltLocation?: Plugin } } }).Capacitor
    const plugin = shell?.Plugins?.EltLocation
    // App builds before 1.1 can never get a location, whatever the phone's settings.
    if (shell?.isNativePlatform?.() && !plugin) return setMessage('This version of the app cannot read your location. Install the latest HR Flow app, then try again.')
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
      done()
    } catch (e) {
      if (!(e instanceof ApiError)) return setMessage('Could not record your attendance. Try again.')
      if (e.code === 'ATTENDANCE_ACTION_ORDER') {
        const exp = e.data.expectedAction === 'IN' ? 'in' : 'out', at = typeof e.data.lastRecordedAt === 'string' ? ` at ${clock.format(new Date(e.data.lastRecordedAt))}` : ''
        retry.current = null
        setMessage(`You already checked ${exp === 'in' ? 'out' : 'in'}${at}. Next is check ${exp}.`); done()
      } else if (e.code === 'ATTENDANCE_OUT_TOO_SOON') setMessage(`Too soon to check out. Try again in ${Math.ceil(Number(e.data.waitSeconds) || 1)} seconds.`)
      else if (e.code === 'field_not_allowed') setMessage('You do not have an approved request for today.')
      else if (e.code === 'mock_location') setMessage('Turn off mock location apps, then try again.')
      else setMessage('Could not record your attendance. Try again.')
    } finally { setBusy(false) }
  }
  return { punch, busy, message }
}
