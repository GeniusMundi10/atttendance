// PURPOSE: Bind password changes to one explicitly verified, in-memory recovery session.
import type { SupabaseClient } from '@supabase/supabase-js'

export function parseRecoveryFragment(hash: string): string | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  if (params.getAll('type').length !== 1 || params.get('type') !== 'recovery' || params.getAll('token_hash').length !== 1) return null
  return params.get('token_hash')?.trim() || null
}

type Outcome = { status: 'success' | 'invalid' | 'retry' | 'mfa' | 'validation'; message?: string }
const invalid: Outcome = { status: 'invalid', message: 'This link or code is invalid or has expired. Request a new reset.' }
const retry: Outcome = { status: 'retry', message: 'Could not complete your reset. Check your connection and try again.' }

type Credentials = { token_hash: string, type: 'recovery' } | { email: string, token: string, type: 'recovery' }
/** The email link: verify its token_hash once, then set the password. */
export const createRecoveryFlow = (auth: SupabaseClient['auth'], tokenHash: string) => recoveryFlow(auth, { token_hash: tokenHash, type: 'recovery' })
/** A 6-digit code read out by an Admin: the same flow, verified with email + code. */
export const createCodeRecoveryFlow = (auth: SupabaseClient['auth'], email: string, code: string) => recoveryFlow(auth, { email: email.trim(), token: code.trim(), type: 'recovery' })

function recoveryFlow(auth: SupabaseClient['auth'], credentials: Credentials | null) {
  let verified = false
  let finished = false
  let busy = false

  async function submit(password: string, confirmation: string): Promise<Outcome> {
    if (finished) return invalid
    if (password.length < 8) return { status: 'validation', message: 'Use at least 8 characters.' }
    if (password !== confirmation) return { status: 'validation', message: 'Passwords do not match.' }
    if (busy) return retry
    busy = true
    try {
      if (!verified) {
        const { data, error } = await auth.verifyOtp(credentials!)
        if (error && (!error.status || error.status === 429 || error.status >= 500)) return retry
        if (error || !data.session) { finished = true; return invalid }
        verified = true
        credentials = null
      }
      const assurance = await auth.mfa.getAuthenticatorAssuranceLevel()
      if (assurance.error || !assurance.data.currentLevel) return retry
      if (assurance.data.nextLevel === 'aal2' && assurance.data.currentLevel !== 'aal2') return { status: 'mfa' }
      const { error } = await auth.updateUser({ password })
      if (error?.code === 'insufficient_aal' || error?.code === 'mfa_required') return { status: 'mfa' }
      if (error?.code === 'weak_password' || error?.code === 'same_password') return { status: 'validation', message: 'Choose a different, stronger password and try again.' }
      if (error) return retry
      finished = true
      try { await auth.signOut({ scope: 'local' }) } catch { /* The password was already changed. */ }
      return { status: 'success' }
    } catch { return retry }
    finally { busy = false }
  }
  return { submit }
}
