// PURPOSE: Supabase Auth admin calls (change a sign-in email; for AdminFlow, create a login and start a session); server-only, uses the secret key.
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

/** One call to Supabase Auth. Answers are never logged: they can hold one-time codes and sessions. */
async function authPost(path: string, key: string | undefined, input: object): Promise<{ status: number, data: Record<string, any> }> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!url || !key) throw new HttpError(503, 'auth_admin_unavailable')
  const headers: Record<string, string> = { apikey: key, 'Content-Type': 'application/json' }
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`
  const res = await fetch(`${url.replace(/\/+$/, '')}/auth/v1/${path}`, { method: 'POST', headers, body: JSON.stringify(input) })
  return { status: res.status, data: await res.json().catch(() => ({})) as Record<string, any> }
}

/** A confirmed login without a password. No email is sent. */
export async function createAuthUser(email: string, name: string): Promise<string> {
  const { status, data } = await authPost('admin/users', process.env.SUPABASE_SECRET_KEY, { email, email_confirm: true, user_metadata: { name } })
  if (status === 422) throw new HttpError(409, 'email_taken')
  if (status >= 300 || typeof data.id !== 'string') throw new HttpError(502, 'auth_admin_failed')
  return data.id
}

/** Signs someone in without their password: a one-time value is made and used here at once. No email is sent. */
export async function startAuthSession(email: string): Promise<{ userId: string, accessToken: string, refreshToken: string }> {
  const link = await authPost('admin/generate_link', process.env.SUPABASE_SECRET_KEY, { type: 'magiclink', email })
  const hash = link.data.hashed_token ?? link.data.properties?.hashed_token
  if (link.status >= 300 || typeof hash !== 'string') throw new HttpError(502, 'auth_admin_failed')
  const { status, data } = await authPost('verify', process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { type: 'magiclink', token_hash: hash })
  if (status >= 300 || typeof data.access_token !== 'string' || typeof data.refresh_token !== 'string' || typeof data.user?.id !== 'string') throw new HttpError(502, 'auth_admin_failed')
  return { userId: data.user.id, accessToken: data.access_token, refreshToken: data.refresh_token }
}
