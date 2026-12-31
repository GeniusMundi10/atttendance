'use client'
// PURPOSE: One Supabase session for password or AdminFlow sign-in, approval wait, HR second factor, and portal navigation.
import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js'
import { createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import Link from 'next/link'
import { brand, brandNames } from './brand'
import { PasswordField } from './PasswordField'
import { SecondFactor } from './SecondFactor'
import { ResetRequest } from './ResetRequest'
import { PullToRefresh } from './PullToRefresh'
import { forgetPhone, usePush } from './push'
import { readLast, writeLast } from './lastAccount'
import { PullHint } from './PullHint'
import { Toaster } from './Toast'
import { CliqAsk } from './CliqConnect'
import { useCentralLogin } from './central/useCentralLogin'
import { ADMINFLOW, managedInAdminFlow } from '../../../features/adminflow/config.ts'

export type Me = {
  employeeId: string
  displayName: string
  employeeCode: string | null
  registered: boolean
  approvalPending: boolean
  registrationAvailable: boolean
  reregistrationRequested: boolean
  eligibleSites: { siteId: string, siteName: string }[]
  activeCodeRequest: { requestId: string, siteId: string, state: string, expiresAt: string } | null
  notice: { version: string, text: string } | null
}
/** `me` is GET /api/me/face-enrollment, read once here for the top bar and Home; `reloadMe` asks for it again. */
type Auth = { auth: SupabaseClient, token: string, email: string, operator: boolean, operatorRole: 'HR' | 'ADMIN' | null, /** A reporting manager without an HR or Admin role: the Admin screens, for their own people only. */ manager: boolean, me: Me | null, meError: boolean, reloadMe: () => void, signOut: () => void, requireMfa: () => void }
const AuthContext = createContext<Auth | null>(null)
export function useAuth(): Auth {
  const value = useContext(AuthContext)
  if (!value) throw Error('useAuth must be used inside AppShell')
  return value
}

export class ApiError extends Error {
  code: string
  data: Record<string, unknown>
  constructor(code: string, data: Record<string, unknown>) { super(code); this.code = code; this.data = data }
}
async function send<T>(path: string, token: string, init: RequestInit): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('Authorization', 'Bearer ' + token)
  if (init.body) headers.set('Content-Type', 'application/json')
  const res = await fetch(path, { ...init, cache: 'no-store', headers })
  const data = await res.json().catch(() => ({})) as Record<string, unknown>
  if (!res.ok) throw new ApiError(typeof data.error === 'string' ? data.error : 'service_unavailable', data)
  return data as T
}

// GET answers stay in memory so revisiting a screen paints at once with no request. They are dropped when they can
// have changed: a live signal of their kind, any write, pull-to-refresh, returning to the app, or a change of person.
// The age limit is only a backstop for data that has no signal (schedules, profiles).
const FRESH_MS = 5 * 60_000
const cache = new Map<string, { at: number, data: Promise<unknown>, value?: unknown }>()
export function clearApiCache() { cache.clear() }
/** The last answer for `path`, if it is still in memory; lets a screen draw before its effect runs. */
export function cached<T>(path: string): T | undefined {
  const hit = cache.get(path)
  return hit && Date.now() - hit.at <= FRESH_MS ? hit.value as T | undefined : undefined
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') cache.clear() })

// Live updates: the database sends only a signal {kind}; the section that cares re-reads its own data through the API.
export type LiveKind = 'punch' | 'leave' | 'correction' | 'signup' | 'face' | 'document' | 'onboarding' | 'field' | 'reset' | 'notification'
const liveListeners = new Set<(kind: LiveKind) => void>()
// Which remembered answers each kind of change can affect; everything else stays.
const LIVE_PATHS: Record<LiveKind, string[]> = {
  punch: ['/api/employees/', '/api/field/', '/api/corrections/day'],
  leave: ['/api/leave/', '/api/schedule/today'],
  correction: ['/api/corrections/', '/api/employees/'],
  signup: ['/api/hr/signups', '/api/admin/candidates', '/api/employees-admin'],
  face: ['/api/me/face-enrollment', '/api/hr/face-enrollment', '/api/employees-admin', '/api/onboarding/'],
  document: ['/api/documents/', '/api/onboarding/'],
  onboarding: ['/api/onboarding/'],
  field: ['/api/field/'],
  reset: ['/api/password-reset/'],
  notification: ['/api/profile/team', '/api/leave/', '/api/corrections/', '/api/field/'], // how a manager hears about their people
}
// A hidden tab ignores signals: coming back clears the cache and every screen reloads itself.
const dispatchLive = (message: { payload?: { kind?: unknown } }) => {
  const kind = message.payload?.kind as LiveKind
  for (const path of cache.keys()) if (LIVE_PATHS[kind]?.some(prefix => path.startsWith(prefix))) cache.delete(path)
  if (document.visibilityState === 'visible') liveListeners.forEach(listener => listener(kind))
}

/** Run `reload` after a signal of one of `kinds`, at most once per `minGapMs` (a trailing call covers signals inside the gap). The signal already dropped the affected answers, so `reload` reads fresh data. */
export function useLive(kinds: LiveKind[], reload: () => void, minGapMs = 3000) {
  const latest = useRef({ kinds, reload })
  useEffect(() => { latest.current = { kinds, reload } })
  useEffect(() => {
    let last = 0, timer: ReturnType<typeof setTimeout> | undefined
    const run = () => { timer = undefined; last = Date.now(); latest.current.reload() }
    const listener = (kind: LiveKind) => {
      if (timer || !latest.current.kinds.includes(kind)) return
      const wait = last + minGapMs - Date.now()
      if (wait <= 0) run(); else timer = setTimeout(run, wait)
    }
    liveListeners.add(listener)
    return () => { liveListeners.delete(listener); clearTimeout(timer) }
  }, [minGapMs])
}

// Every save shows on the button that started it: the button pressed (or the form's submit button) just before a
// write gets aria-busy, which styles.css draws as a spinner and makes unpressable, until that write settles.
let pressed: { el: HTMLButtonElement, at: number } | undefined
if (typeof document !== 'undefined') {
  document.addEventListener('click', e => { const b = (e.target as Element | null)?.closest?.('button'); if (b) pressed = { el: b, at: Date.now() } }, true)
  document.addEventListener('submit', e => { const b = (e as SubmitEvent).submitter; if (b instanceof HTMLButtonElement) pressed = { el: b, at: Date.now() } }, true)
}
function markBusy() {
  const el = pressed && Date.now() - pressed.at < 1500 ? pressed.el : undefined
  if (!el) return () => {}
  el.dataset.busy = String(Number(el.dataset.busy ?? 0) + 1)
  el.setAttribute('aria-busy', 'true')
  return () => {
    const left = Number(el.dataset.busy) - 1
    if (left > 0) { el.dataset.busy = String(left); return }
    delete el.dataset.busy
    el.removeAttribute('aria-busy')
    if (pressed?.el === el) pressed.at = Date.now() // a follow-up save from the same press keeps the spinner
  }
}

/** JSON call to the portal API with the signed-in bearer token. Throws ApiError carrying the server's error code. */
export async function api<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  if ((init.method ?? 'GET').toUpperCase() !== 'GET') {
    const done = markBusy()
    try { return await send<T>(path, token, init) } finally { cache.clear(); done() }
  }
  let hit = cache.get(path)
  if (!hit || Date.now() - hit.at > FRESH_MS) {
    const entry: { at: number, data: Promise<unknown>, value?: unknown } = { at: Date.now(), data: send<unknown>(path, token, { ...init, signal: undefined }) }
    entry.data.then(value => { entry.value = value }, () => { if (cache.get(path) === entry) cache.delete(path) })
    cache.set(path, hit = entry)
  }
  const signal = init.signal
  if (!signal) return hit.data as Promise<T>
  // The shared request keeps going for the next reader; only this caller stops waiting.
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new DOMException('Aborted', 'AbortError'))
    if (signal.aborted) return abort()
    signal.addEventListener('abort', abort, { once: true })
    ;(hit.data as Promise<T>).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

// Outline icons, 24px grid, drawn with the current text colour.
const icons = {
  home: 'M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8M3 10a2 2 0 0 1 .7-1.5l7-6a2 2 0 0 1 2.6 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  history: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5M12 7v5l4 2',
  leave: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01M16 18h.01',
  fix: 'M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M18.4 2.6a1 1 0 0 1 3 3l-9 9a2 2 0 0 1-.85.5l-2.87.84a.5.5 0 0 1-.62-.62l.84-2.87a2 2 0 0 1 .5-.85z',
  settings: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  admin: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zM9 12l2 2 4-4',
  menu: 'M4 6h16M4 12h16M4 18h16',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  today: 'M8 2v4M16 2v4M3 9h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM9 15l2 2 4-4',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  face: 'M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M12 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM7 18a5 5 0 0 1 10 0',
  chevron: 'm9 18 6-6-6-6',
  down: 'm6 9 6 6 6-6',
  checkin: 'M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3',
  filter: 'M22 3H2l8 9.46V19l4 2v-8.54z',
  show: 'M3 6h18M7 12h10M10 18h4',
  alert: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 8v4.5M12 16h.01',
  kiosk: 'M4 4h16v11H4zM8 21h8M12 15v6',
  refresh: 'M21 12a9 9 0 0 1-15.5 6.2L3 16M3 21v-5h5M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5',
  userplus: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M22 11h-6M19 8v6M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  up: 'm18 15-6-6-6 6',
  search: 'M21 21l-4.3-4.3M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z',
  cake: 'M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8M4 16s.5-1 2-1 2.5 2 4 2 2.5-2 4-2 2.5 2 4 2 2-1 2-1M2 21h20M7 8v3M12 8v3M17 8v3M7 4h.01M12 4h.01M17 4h.01',
  file: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7zM14 2v4a2 2 0 0 0 2 2h4M10 9H8M16 13H8M16 17H8',
  pin: 'M20 10c0 4.99-5.54 10.19-7.4 11.8a1 1 0 0 1-1.2 0C9.54 20.19 4 14.99 4 10a8 8 0 0 1 16 0zM12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  camera: 'M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3zM12 16a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  user: 'M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  list: 'M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11',
  plus: 'M12 5v14M5 12h14',
  check: 'M20 6 9 17l-5-5',
  lock: 'M7 11V7a5 5 0 0 1 10 0v4M5 11h14a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  code: 'M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M8 8h3v3H8zM13 8h3v3h-3zM8 13h3v3H8zM13 13h3v3h-3z',
}
export function Icon({ name, size = 22 }: { name: keyof typeof icons, size?: number }) {
  return <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]} /></svg>
}

/** `central` signs in at AdminFlow and returns a message when that did not work. A new employee's account is always made here. Without it the password is checked here: the phone app always, everyone until AdminFlow is on. */
function SignIn({ auth, central, notice = '' }: { auth: SupabaseClient; central?: Pick<ReturnType<typeof useCentralLogin>, 'signIn' | 'signUp'>; notice?: string }) {
  const managed = managedInAdminFlow()
  const [creating, setCreating] = useState(false)
  const [forgot, setForgot] = useState(false)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(notice)
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setMessage('')
    try {
      const create = async () => {
        const { data, error } = await auth.auth.signUp({ email: email.trim(), password, options: { data: { name: name.trim() } } })
        if (error) return error.message.includes('registered') ? 'That email already has an account. Sign in instead.' : 'Could not create the account: ' + error.message
        if (!data.session) return 'Account created, but email confirmation is still switched on in Supabase. Ask your admin.'
        // Without AdminFlow the app stays signed in and sends the request to HR itself.
        if (!central) return null
        return send<Account>('/api/signup', data.session.access_token, { method: 'POST', body: JSON.stringify({ displayName: name.trim(), company: brand.company }) })
          .then(() => null, () => 'Your account was created, but HR was not told. Ask HR, or sign in once in the phone app.')
      }
      if (creating) setMessage(await (central ? central.signUp(create) : create()) ?? '')
      else if (central) setMessage(await central.signIn(email.trim(), password) ?? '')
      else {
        const { error } = await auth.auth.signInWithPassword({ email: email.trim(), password })
        if (error) setMessage('Wrong email or password.')
      }
    } catch { setMessage('Could not reach sign-in. Check your connection.') } finally { setBusy(false); setPassword('') }
  }
  return <div className="auth-screen"><div className="auth-card">
    <img src={brand.logo} alt={brand.name} />
    {forgot ? <ResetRequest initialEmail={email} onBack={() => { setForgot(false); setMessage('') }} /> : <>
    <h1>{creating ? 'Create your account' : 'Welcome back'}</h1>
    <p>{creating ? 'HR approves new accounts before you can register your face.' : central ? 'Sign in with your AdminFlow email and password.' : managed ? 'Sign in with your AdminFlow password. If you have not chosen one yet, use your old HR Flow password.' : 'Sign in to see your attendance.'}</p>
    <form onSubmit={submit}>
      {creating && <label>Full name<input autoComplete="name" required maxLength={120} value={name} onChange={e => setName(e.target.value)} /></label>}
      <label>Work email<input type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} /></label>
      <PasswordField label="Password" autoComplete={creating ? 'new-password' : 'current-password'} required minLength={8} value={password} onChange={e => setPassword(e.target.value)} />
      <button disabled={busy}>{busy ? 'Please wait…' : creating ? 'Create account' : 'Sign in'}</button>
    </form>
    {message && <p className="form-error" role="alert">{message}</p>}
      {creating ? null : managed ? <p>Forgot your password? Ask your AdminFlow admin for a new one.</p>
        : <button type="button" className="link-button" onClick={() => { setForgot(true); setMessage('') }}>Forgot your password?</button>}
      <button type="button" className="link-button" onClick={() => { setCreating(value => !value); setMessage('') }}>
        {creating ? 'I already have an account' : 'New here? Create an account'}
      </button>
    </>}
  </div></div>
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="auth-screen"><div className="auth-card">{children}</div></div>
}

const tabs = [
  { href: '/', label: 'Home', icon: 'home' },
  { href: '/history', label: 'History', icon: 'history' },
  { href: '/leave', label: 'Leave', icon: 'leave' },
  { href: '/corrections', label: 'Regularize', icon: 'fix' },
  { href: '/profile', label: 'Profile', icon: 'user' },
] as const

/** The glass bar. The pill only ever animates `transform`, so the graphics chip moves it and it stays smooth while the next page loads: the outer
 * span slides (styles.css), the inner one stretches a little on the way, more for a longer jump. */
function TabBar({ path, active, onTap }: { path: string, active: number, onTap: (href: string) => void }) {
  const drop = useRef<HTMLSpanElement>(null), from = useRef(active)
  useEffect(() => {
    const jump = Math.abs(active - from.current), visible = from.current >= 0 && active >= 0
    from.current = active
    if (!jump || !visible || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    drop.current?.animate([{ transform: 'none', easing: 'ease-in-out' }, { transform: `scale(${1.08 + jump * .05}, .9)`, offset: .4, easing: 'ease-in-out' }, { transform: 'none' }], 620)
  }, [active])
  return <nav className="tabs" aria-label="App sections">
    {/* Hidden on pages outside the tab bar (e.g. Admin). */}
    <span className="tab-pill" aria-hidden="true" style={{ opacity: active < 0 ? 0 : 1, transform: `translateX(${Math.max(active, 0) * 100}%)` }}><span ref={drop} /></span>
    {/* Tab to tab reuses the history entry: Back then goes to Home, and Chrome does not stop to picture the old page mid-slide. */}
    {tabs.map((tab, i) => <Link key={tab.href} href={tab.href} replace={i > 0 && tabs.findIndex(t => t.href === path) > 0} className={i === active ? 'on' : undefined} aria-current={path === tab.href ? 'page' : undefined} onClick={() => onTap(tab.href)}><Icon name={tab.icon} /><span>{tab.label}</span></Link>)}
  </nav>
}

export function AppShell({ children }: { children: ReactNode }) {
  const path = usePathname()
  if (path === '/reset-password') return managedInAdminFlow() ? <Centered><h1>Your password is in AdminFlow</h1><p>HR Flow uses your AdminFlow password. If you forgot it, ask your AdminFlow admin for a new one.</p><a className="link-button" href={ADMINFLOW.websiteUrl}>Go to AdminFlow</a><a className="link-button" href="/">Back to HR Flow</a></Centered> : <>{children}</>
  return <PortalShell path={path}>{children}</PortalShell>
}

export type Account = { state: 'pending' | 'approved' | 'deactivated', operator: boolean, role: 'HR' | 'ADMIN' | null, manager?: boolean, company?: string }
let supabase: SupabaseClient | undefined // one client per tab, even when React mounts the shell twice

function PortalShell({ children, path }: { children: ReactNode; path: string }) {
  const [auth, setAuth] = useState<SupabaseClient>()
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const [account, setAccount] = useState<'checking' | 'pending' | 'approved' | 'deactivated' | 'error'>('checking')
  const [operator, setOperator] = useState(false)
  const [company, setCompany] = useState<string>(brand.company)
  const [wrongApp, setWrongApp] = useState('')
  const [operatorRole, setOperatorRole] = useState<'HR' | 'ADMIN' | null>(null)
  const [manager, setManager] = useState(false)
  const [mfa, setMfa] = useState(false)
  const [recheck, setRecheck] = useState(0)
  const [me, setMe] = useState<Me | null>(() => cached<Me>('/api/me/face-enrollment') ?? null)
  const [meError, setMeError] = useState(false)
  const [meReload, setMeReload] = useState(0)
  const [meLive, setMeLive] = useState(0)
  // The tab just tapped, so the pill moves immediately instead of waiting for the route to load.
  const [tapped, setTapped] = useState<string | null>(null)
  useEffect(() => setTapped(null), [path])
  // Which side the next page glides in from: a tab further left, or leaving a sub-page for a tab, comes from the left.
  const [route, setRoute] = useState({ path, back: false })
  if (route.path !== path) {
    const [was, now] = [route.path, path].map(p => tabs.findIndex(tab => tab.href === p)) as [number, number]
    setRoute({ path, back: now >= 0 && (was < 0 || now < was) })
  }
  useEffect(() => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
    if (!url || !key) { setSession(null); return }
    const client = supabase ??= createClient(url, key)
    setAuth(client)
    void client.auth.getSession().then(({ data }) => setSession(data.session))
    const { data } = client.auth.onAuthStateChange((event, next) => { setSession(next); if (event === 'SIGNED_OUT') { setMfa(false); writeLast(null) } })
    return () => data.subscription.unsubscribe()
  }, [])
  const token = session?.access_token
  const userId = session?.user.id
  const central = useCentralLogin(auth, userId)
  // Keyed on the person, not the token: a routine token renewal must not blank the app or lose typed text.
  const checkedUser = useRef<string>(undefined)
  useEffect(() => {
    clearApiCache()
    // A pull re-checks role and status quietly; only a new person or a screen that isn't the app shows Loading.
    const sameUser = checkedUser.current === userId
    checkedUser.current = userId
    const last = readLast(userId)
    setAccount(state => (sameUser && state === 'approved') || last ? 'approved' : 'checking')
    if (last && !sameUser) { setCompany(last.account.company ?? brand.company); setOperator(last.account.operator); setOperatorRole(last.account.role); setManager(!last.account.operator && !!last.account.manager) }
    if (!token || !session) return
    const controller = new AbortController()
    const meta = session.user.user_metadata as { name?: unknown }
    const displayName = typeof meta?.name === 'string' && meta.name.trim() ? meta.name.trim() : (session.user.email ?? 'Employee').split('@')[0]
    send<Account>('/api/signup', token, { method: 'POST', body: JSON.stringify({ displayName, company: brand.company }), signal: controller.signal })
      .then(result => { if (controller.signal.aborted) return
        const wrong = !!result.company && result.company !== brand.company
        writeLast(userId && !wrong && result.state === 'approved' ? { userId, account: result, me: readLast(userId)?.me ?? null } : null)
        if (result.company && result.company !== brand.company) { setWrongApp(`This account belongs to ${brandNames[result.company] ?? result.company}. Please use that company’s attendance app.`); void supabase?.auth.signOut(); return }
        setWrongApp(''); setCompany(result.company ?? brand.company); setAccount(result.state); setOperator(result.operator); setOperatorRole(result.role); setManager(!result.operator && !!result.manager) })
      .catch(() => { if (!controller.signal.aborted && !last) setAccount('error') })
    return () => controller.abort()
  }, [userId, recheck])

  // Realtime is optional: if a channel cannot be joined the app simply keeps working without live updates.
  const approved = account === 'approved'
  useEffect(() => {
    if (!auth || !approved || !token || !userId) return
    auth.realtime.setAuth(token)
    const channels = [`user:${userId}`, ...(operator ? [`ops:${company}`] : [])].map(topic =>
      auth.channel(topic, { config: { private: true } }).on('broadcast', { event: 'changed' }, dispatchLive).subscribe())
    return () => { channels.forEach(channel => { void auth.removeChannel(channel) }) }
  }, [auth, approved, userId, operator, company])
  useEffect(() => { if (auth && approved && token) auth.realtime.setAuth(token) }, [token])

  usePush(token, approved)

  // Name and Employee ID for the top bar and Home. Another person never inherits the last one's.
  useEffect(() => { setMe(readLast(userId)?.me ?? null) }, [userId])
  useLive(['face'], () => setMeLive(n => n + 1))
  useEffect(() => {
    if (!approved || !token) return
    const controller = new AbortController()
    api<Me>('/api/me/face-enrollment', token, { signal: controller.signal })
      .then(next => { if (!controller.signal.aborted) {
        setMe(next); setMeError(false)
        const last = readLast(userId)
        if (last) writeLast({ ...last, me: next })
      } })
      .catch(error => {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.code === 'mfa_required') setMfa(true)
        else setMeError(true)
      })
    return () => controller.abort()
  }, [token, approved, meReload, meLive])
  // Once the open screen has its own data, read what the other tabs need, so their first opening is instant too.
  useEffect(() => {
    if (!approved || !token) return
    const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7)
    const timer = setTimeout(() => {
      if (document.visibilityState !== 'visible') return
      for (const read of ['/api/reports/month?month=' + month, '/api/leave/balance', '/api/leave/requests', '/api/corrections/requests?scope=mine', '/api/profile/acting', '/api/profile/me', '/api/profile/team', '/api/documents/me']) api(read, token).catch(() => {})
    }, 1500)
    return () => clearTimeout(timer)
  }, [approved, userId, meReload])
  useEffect(() => {
    const onReturn = () => { if (document.visibilityState === 'visible') setMeReload(n => n + 1) }
    document.addEventListener('visibilitychange', onReturn)
    return () => document.removeEventListener('visibilitychange', onReturn)
  }, [])

  if (session === undefined) return <Centered><p>Loading…</p></Centered>
  if (!auth) return <Centered><h1>Not configured</h1><p>Sign-in has not been configured on this server. Contact HR.</p></Centered>
  if (central.waiting) return <Centered><p>Loading…</p></Centered>
  if (central.stopped) return <Centered>
    <h1>{central.stopped.title}</h1><p role="alert">{central.stopped.message}</p>
    <button onClick={central.retry}>Try again</button>
    <a className="link-button" href={ADMINFLOW.websiteUrl}>Go to AdminFlow</a>
    <button className="link-button" onClick={() => void central.signOut()}>Use another account</button>
  </Centered>
  if (!session || !token) return <SignIn auth={auth} central={central.on ? central : undefined} notice={wrongApp} />
  const signOut = () => { void forgetPhone(token).then(async () => { await (central.on ? central.signOut() : auth.auth.signOut()) }) }
  if (account === 'checking') return <Centered><p>Loading your account…</p></Centered>
  if (account === 'error') return <Centered><h1>Can’t reach attendance</h1><p>Check your connection and try again.</p><button onClick={() => setRecheck(n => n + 1)}>Try again</button><button className="link-button" onClick={signOut}>Sign out</button></Centered>
  if (account === 'deactivated') return <Centered><p>Your account has been deactivated. Contact HR.</p><button onClick={signOut}>Sign out</button></Centered>
  if (account === 'pending') return <PullToRefresh onPull={() => setRecheck(n => n + 1)}><Centered>
    <div className="pending-badge">Pending approval</div>
    <h1>You’re on the list</h1>
    <p>An admin needs to approve your account. After that you get your Employee ID and can register your face at the kiosk.</p>
    <button className="link-button" onClick={signOut}>Sign out</button>
  </Centered></PullToRefresh>
  if (mfa && operatorRole !== 'ADMIN') return <Centered>
    <p>HR accounts confirm sign-in with the 6-digit code from an authenticator app.</p>
    <SecondFactor auth={auth} onVerified={() => { void auth.auth.refreshSession().then(({ data }) => { setSession(data.session); setMfa(false) }) }} />
    <button className="link-button" onClick={signOut}>Sign out</button>
  </Centered>

  const value: Auth = { auth, token, email: session.user.email ?? '', operator, operatorRole, manager, me, meError, reloadMe: () => setMeReload(n => n + 1), signOut, requireMfa: () => setMfa(true) }
  const initials = me ? me.displayName.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join('') : ''
  const active = tabs.findIndex(tab => tab.href === (tapped ?? path))
  return <AuthContext.Provider value={value}>
    <div className="shell">
      <TabBar path={path} active={active} onTap={setTapped} />
      <main>
        <PullHint />
        <header className="topbar">
          <Link href="/" className="wordmark" aria-label={`HR Flow by ${brand.name} home`}><img src={brand.barLogo} alt="" height={40} /><span className="wordmark-text"><b>HR <span>Flow</span></b><small>By {brand.name}</small></span></Link>
          {me && <Link href="/profile" className="me-link" aria-label="Your profile"><span className="me-name">{me.displayName.split(' ')[0]}</span><span className="me-initials" aria-hidden="true">{initials}</span></Link>}
        </header>
        {/* Each route glides in with plain CSS (styles.css, "Page changes"). A ViewTransition would freeze the whole screen while the tab pill slides. */}
        <PullToRefresh onPull={() => setRecheck(n => n + 1)}><div key={path} className={'route-in' + (route.back ? ' back-in' : '')}>{children}</div></PullToRefresh>
      </main>
      <CliqAsk />
      <Toaster />
    </div>
  </AuthContext.Provider>
}
