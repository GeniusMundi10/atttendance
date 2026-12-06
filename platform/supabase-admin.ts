// PURPOSE: Supabase Auth admin calls (change a sign-in email); server-only, uses the secret key.
import { HttpError } from './http.ts'

/** Sets a user's sign-in email and marks it confirmed. 422 from Supabase means the email is taken. */
export async function updateAuthEmail(userId: string, email: string): Promise<void> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SECRET_KEY
  if (!url || !key) throw new HttpError(503, 'auth_admin_unavailable')
  const headers: Record<string, string> = { apikey: key, 'Content-Type': 'application/json' }
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`
  const res = await fetch(`${url.replace(/\/+$/, '')}/auth/v1/admin/users/${encodeURIComponent(userId)}`,
    { method: 'PUT', headers, body: JSON.stringify({ email, email_confirm: true }) })
  if (res.status === 422) throw new HttpError(409, 'email_taken')
  if (!res.ok) throw new HttpError(502, 'auth_admin_failed')
}
