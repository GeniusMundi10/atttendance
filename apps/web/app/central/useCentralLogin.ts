'use client'
// PURPOSE: Sign in through AdminFlow on the website: check on opening, every minute and on coming back, and hand the shell what to show. Off in the phone app and on addresses outside AdminFlow's own domain, which keep the password form.
import type { SupabaseClient } from '@supabase/supabase-js'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ADMINFLOW, managedInAdminFlow } from '../../../../features/adminflow/config.ts'
import { follow, pair, type Step } from './follow.ts'
import { sharesDomain } from './domain.ts'
import { createSsoClient } from './ssoClient.ts'

const KEY = 'hrflow-adminflow', CHECK_EVERY_MS = 60_000
const known = {
  read() { try { return localStorage.getItem(KEY) } catch { return null } },
  write(value: string | null) { try { if (value) localStorage.setItem(KEY, value); else localStorage.removeItem(KEY) } catch { /* asked again next time */ } },
}
/** Browser only. AdminFlow's cookie reaches this page only on its own domain, and phone apps keep their own login (owner's decision). */
function usesAdminFlow() {
  const native = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.() === true
  return managedInAdminFlow() && !native && sharesDomain(location.hostname, ADMINFLOW.websiteUrl)
}

export function useCentralLogin(auth: SupabaseClient | undefined, userId: string | undefined) {
  const [on, setOn] = useState<boolean>()
  const [state, setState] = useState<Step | { step: 'checking' }>({ step: 'checking' })
  const running = useRef<Promise<Step | null> | null>(null), leaving = useRef(false), client = useRef<ReturnType<typeof createSsoClient>>(undefined)
  useEffect(() => setOn(usesAdminFlow()), [])

  /** One at a time: whoever asks meanwhile gets the same answer. */
  const run = useCallback((): Promise<Step | null> => {
    if (!on || !auth || leaving.current) return Promise.resolve(null)
    const sso = client.current ??= createSsoClient(ADMINFLOW)
    running.current ??= follow({ sso, known,
      user: async () => (await auth.auth.getSession()).data.session?.user.id,
      begin: async (access_token, refresh_token) => { const { error } = await auth.auth.setSession({ access_token, refresh_token }); if (error) throw error },
      // Only this browser: the same person's phone stays signed in.
      end: async () => { await auth.auth.signOut({ scope: 'local' }) },
    }).then(next => {
      if (leaving.current) return null
      setState(next)
      return next
    }).catch(() => {
      setState(now => now.step === 'in' ? now : { step: 'stopped', title: 'HR Flow could not sign you in', message: 'Something went wrong. Try again in a moment.' })
      return null
    }).finally(() => { running.current = null })
    return running.current
  }, [on, auth])

  // On opening, and again when the session here starts or ends for any other reason.
  useEffect(() => { void run() }, [run, userId])
  useEffect(() => {
    if (!on) return
    const back = () => { if (document.visibilityState === 'visible') void run() }
    const timer = setInterval(back, CHECK_EVERY_MS)
    document.addEventListener('visibilitychange', back)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', back) }
  }, [on, run])

  /** Returns a message when signing in did not work, otherwise null. The password is kept nowhere. */
  const signIn = useCallback(async (email: string, password: string): Promise<string | null> => {
    const sso = client.current ??= createSsoClient(ADMINFLOW)
    const answer = await sso.logIn(email, password)
    if (answer.outcome !== 'logged_in') return answer.message
    await running.current // a check that began before the login would still say "signed out"
    const next = await run()
    return next?.step === 'signed_out' ? 'Your password is right, but this browser did not keep the login. Allow cookies for this website, then try again.' : null
  }, [run])

  /**
   * A new employee's own account, before AdminFlow knows them. `create` makes it and asks HR to approve it. The check waits meanwhile,
   * because it would end this session: AdminFlow does not know them yet. Returns a message when it did not work, otherwise null.
   */
  const signUp = useCallback(async (create: () => Promise<string | null>): Promise<string | null> => {
    if (!auth) return null
    leaving.current = true
    await running.current
    const problem = await create().catch(() => 'Could not reach sign-in. Check your connection.')
    await auth.auth.signOut({ scope: 'local' })
    leaving.current = false
    if (!problem) setState({ step: 'stopped', title: 'Account created', message: 'HR approves new accounts. After that an AdminFlow admin adds you and tells you your AdminFlow password.' })
    return problem
  }, [auth])

  const signOut = useCallback(async () => {
    if (!auth) return
    leaving.current = true
    setState({ step: 'checking' })
    await running.current
    await auth.auth.signOut({ scope: 'local' })
    known.write(null)
    const done = await (client.current ??= createSsoClient(ADMINFLOW)).logOut()
    leaving.current = false
    setState(done ? { step: 'signed_out' } : { step: 'stopped', title: 'Sign-out is not finished', message: 'HR Flow is closed, but AdminFlow did not answer, so you are still signed in there. Try again, then sign out once more.' })
  }, [auth])

  const retry = useCallback(() => { setState({ step: 'checking' }); void run() }, [run])
  // Someone AdminFlow signed in here before sees the app at once while it is checked again; the server decides every request anyway.
  const waiting = on === undefined || (on && (state.step === 'checking' ? !(userId && known.read()?.endsWith(pair('', userId))) : state.step === 'in' && !userId))
  return { on: on === true, waiting, stopped: on && state.step === 'stopped' ? state : null, signIn, signUp, signOut, retry }
}
