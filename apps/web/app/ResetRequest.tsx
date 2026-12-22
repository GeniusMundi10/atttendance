'use client'
// PURPOSE: Request a password-reset email, or ask the Admin for a code when the email is out of reach, without reading, persisting, or changing the portal session.
import { useEffect, useState, type FormEvent } from 'react'
import { createClient } from '@supabase/supabase-js'

const genericMessage = 'If an account exists for that email, we sent a password reset link.'

export function ResetRequest({ initialEmail = '', onBack }: { initialEmail?: string; onBack?: () => void }) {
  const [email, setEmail] = useState(initialEmail)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const [assisted, setAssisted] = useState(false)
  const [who, setWho] = useState(initialEmail)
  const [note, setNote] = useState('')
  const [sent, setSent] = useState(false)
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

  async function askAdmin(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true); setMessage('')
    try {
      const res = await fetch('/api/password-reset/requests', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: who.trim(), note: note.trim() }) })
      if (res.status === 202) setSent(true)
      else setMessage(res.status === 400 ? 'Check what you entered and try again.' : 'Could not reach your Admin. Try again in a moment.')
    } catch { setMessage('Could not reach your Admin. Check your connection and try again.') }
    finally { setBusy(false) }
  }

  if (assisted) return <>
    <h1>Ask your Admin</h1>
    {sent ? <p>Your Admin will contact you with a 6-digit code. Then come back here and choose ‘I have a code’.</p> : <>
      <p>Your Admin will check who you are and give you a 6-digit code.</p>
      <form onSubmit={askAdmin}>
        <label>Email or Employee ID<input autoComplete="username" required maxLength={254} value={who} onChange={event => setWho(event.target.value)} /></label>
        <label>How can your Admin reach you?<textarea maxLength={300} rows={2} value={note} onChange={event => setNote(event.target.value)} /></label>
        <button disabled={busy}>{busy ? 'Please wait…' : 'Send to Admin'}</button>
      </form>
      {message && <p className="form-error" role="alert">{message}</p>}
    </>}
    <a className="link-button" href="/reset-password?code=1">I have a code</a>
    <button type="button" className="link-button" onClick={() => { setAssisted(false); setSent(false); setMessage('') }}>Back to email reset</button>
  </>

  return <>
    <h1>Reset your password</h1>
    <p>Enter your work email and we’ll send a reset link if an account exists.</p>
    <form onSubmit={submit}>
      <label>Work email<input type="email" autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)} /></label>
      <button disabled={busy || cooldown}>{busy ? 'Please wait…' : cooldown ? 'Try again in a minute' : 'Send reset link'}</button>
    </form>
    {message && <p className="form-error" role="alert">{message}</p>}
    <button type="button" className="link-button" onClick={() => { setAssisted(true); setMessage('') }}>Can’t reach your email? Ask your Admin</button>
    <a className="link-button" href="/reset-password?code=1">I have a code from my Admin</a>
    {onBack && <button type="button" className="link-button" onClick={onBack}>Back to sign in</button>}
  </>
}
