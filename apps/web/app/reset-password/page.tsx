'use client'
// PURPOSE: Open the email link without consuming it until the employee submits a new password.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { brand } from '../brand'
import { PasswordField } from '../PasswordField'
import { SecondFactor } from '../SecondFactor'
import { ResetRequest } from '../ResetRequest'
import { createRecoveryFlow, parseRecoveryFragment } from './recovery'

function RecoveryCard({ children }: { children: ReactNode }) {
  return <div className="auth-screen"><div className="auth-card"><img src={brand.logo} alt={brand.name} />{children}</div></div>
}

export default function ResetPasswordPage() {
  const initialized = useRef(false)
  const recovery = useRef<{ client: SupabaseClient; flow: ReturnType<typeof createRecoveryFlow> } | null>(null)
  const [stage, setStage] = useState<'loading' | 'form' | 'invalid' | 'mfa' | 'done'>('loading')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => {
    if (initialized.current) return
    initialized.current = true
    const token = parseRecoveryFragment(window.location.hash)
    window.history.replaceState(window.history.state, '', window.location.pathname)
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
    if (!token || !url || !key) {
      setMessage(token ? 'Password reset is unavailable. Contact HR.' : 'This link is invalid or has expired. Request a new reset email.')
      setStage('invalid')
      return
    }
    const client = createClient(url, key, { auth: {
      storageKey: 'elt-password-recovery', persistSession: false, autoRefreshToken: false, detectSessionInUrl: false,
    } })
    recovery.current = { client, flow: createRecoveryFlow(client.auth, token) }
    setStage('form')
  }, [])

  async function save() {
    if (!recovery.current || busy) return
    setBusy(true)
    setMessage('')
    try {
      const result = await recovery.current.flow.submit(password, confirmation)
      setMessage(result.message ?? '')
      if (result.status === 'mfa') setStage('mfa')
      else if (result.status === 'invalid' || result.status === 'success') {
        recovery.current = null
        setPassword('')
        setConfirmation('')
        setStage(result.status === 'success' ? 'done' : 'invalid')
      } else setStage('form')
    } finally { setBusy(false) }
  }

  function submit(event: FormEvent) { event.preventDefault(); void save() }
  if (stage === 'loading') return <RecoveryCard><p>Opening reset link…</p></RecoveryCard>
  if (stage === 'done') return <RecoveryCard><h1>Password updated</h1><p>You can now sign in with your new password.</p><a href="/">Return to portal</a></RecoveryCard>
  if (stage === 'invalid') return <RecoveryCard><p role="alert">{message}</p><ResetRequest /><a href="/">Return to portal</a></RecoveryCard>
  if (stage === 'mfa' && recovery.current) return <RecoveryCard><SecondFactor auth={recovery.current.client} allowEnrollment={false} onVerified={() => { void save() }} /></RecoveryCard>
  return <RecoveryCard><h1>Choose a new password</h1><form onSubmit={submit}>
    <PasswordField label="New password" autoComplete="new-password" required minLength={8} value={password} onChange={e => setPassword(e.target.value)} />
    <PasswordField label="Confirm password" autoComplete="new-password" required minLength={8} value={confirmation} onChange={e => setConfirmation(e.target.value)} />
    {message && <p role="alert">{message}</p>}
    <button disabled={busy}>{busy ? 'Updating…' : 'Update password'}</button>
  </form></RecoveryCard>
}
