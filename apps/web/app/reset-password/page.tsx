'use client'
// PURPOSE: Open the email link without consuming it until the employee submits a new password.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { brand } from '../brand'
import { PasswordField } from '../PasswordField'
import { SecondFactor } from '../SecondFactor'
import { ResetRequest } from '../ResetRequest'
import { createCodeRecoveryFlow, createRecoveryFlow, parseRecoveryFragment } from './recovery'

function recoveryClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  if (!url || !key) return null
  return createClient(url, key, { auth: { storageKey: 'elt-password-recovery', persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
}

function RecoveryCard({ children }: { children: ReactNode }) {
  return <div className="auth-screen"><div className="auth-card"><img src={brand.logo} alt={brand.name} />{children}</div></div>
}

export default function ResetPasswordPage() {
  const initialized = useRef(false)
  const recovery = useRef<{ client: SupabaseClient; flow: ReturnType<typeof createRecoveryFlow> } | null>(null)
  const [stage, setStage] = useState<'loading' | 'code' | 'form' | 'invalid' | 'mfa' | 'done'>('loading')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')

  useEffect(() => {
    if (initialized.current) return
    initialized.current = true
    const token = parseRecoveryFragment(window.location.hash)
    window.history.replaceState(window.history.state, '', window.location.pathname)
    const client = recoveryClient()
    if (!client) {
      setMessage('Password reset is unavailable. Contact HR.')
      setStage('invalid')
      return
    }
    // No link fragment: the person has a 6-digit code from their Admin.
    if (!token) { setStage('code'); return }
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

  function startWithCode(event: FormEvent) {
    event.preventDefault()
    const client = recoveryClient()
    if (!client) return
    recovery.current = { client, flow: createCodeRecoveryFlow(client.auth, email, code) }
    setMessage('')
    setStage('form')
  }

  function submit(event: FormEvent) { event.preventDefault(); void save() }
  if (stage === 'loading') return <RecoveryCard><p>Opening reset link…</p></RecoveryCard>
  if (stage === 'code') return <RecoveryCard><h1>Enter your code</h1><p>Use the 6-digit code your Admin gave you.</p><form onSubmit={startWithCode}>
    <label>Work email<input type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} /></label>
    <label>6-digit code<input inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{6}" maxLength={6} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} /></label>
    <button>Continue</button>
  </form><a href="/">Return to portal</a></RecoveryCard>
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
