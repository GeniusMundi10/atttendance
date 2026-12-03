'use client'
// PURPOSE: Request a password-reset email without reading, persisting, or changing the portal session.
import { useEffect, useState, type FormEvent } from 'react'
import { createClient } from '@supabase/supabase-js'

const genericMessage = 'If an account exists for that email, we sent a password reset link.'

export function ResetRequest({ initialEmail = '', onBack }: { initialEmail?: string; onBack?: () => void }) {
  const [email, setEmail] = useState(initialEmail)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const [cooldown, setCooldown] = useState(false)
  useEffect(() => {
    if (!cooldown) return
    const timer = window.setTimeout(() => setCooldown(false), 60_000)
    return () => window.clearTimeout(timer)
  }, [cooldown])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || cooldown) return
    setBusy(true); setMessage('')
    try {
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL
      const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
      if (!url || !key) throw new Error('not_configured')
      const client = createClient(url, key, { auth: { storageKey: 'elt-reset-request', persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
      const { error } = await client.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${window.location.origin}/reset-password` })
      const status = error?.status ?? 0
      if (!error || (status > 0 && status < 500)) setCooldown(true)
      if (error && !status) setMessage('Could not send a reset email. Check your connection and try again.')
      else if (status === 429) setMessage('Too many reset requests. Try again later.')
      else if (status >= 500) setMessage('Reset email service is unavailable. Try again later.')
      else setMessage(genericMessage)
    } catch { setMessage('Could not send a reset email. Check your connection and try again.') }
    finally { setBusy(false) }
  }

  return <>
    <h1>Reset your password</h1>
    <p>Enter your work email and we’ll send a reset link if an account exists.</p>
    <form onSubmit={submit}>
      <label>Work email<input type="email" autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)} /></label>
      <button disabled={busy || cooldown}>{busy ? 'Please wait…' : cooldown ? 'Try again in a minute' : 'Send reset link'}</button>
    </form>
    {message && <p className="form-error" role="alert">{message}</p>}
    {onBack && <button type="button" className="link-button" onClick={onBack}>Back to sign in</button>}
  </>
}
