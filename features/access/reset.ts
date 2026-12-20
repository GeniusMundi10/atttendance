// PURPOSE: Password reset through the Admin: public request, Admin list, issue a one-time code (shown once, never stored or logged), reject.
import { createHmac } from 'node:crypto'
import { HttpError } from '../../platform/http.ts'
import { authorizeAdmin, AccessDeniedError } from './access.ts'
import type { Actor, QueryClient } from './access.ts'

/** Assumption: the Supabase project's email OTP lasts 15 minutes. If Auth > otp_exp is longer, the screen only understates it. */
export const CODE_MINUTES = 15
const WINDOW_DAYS = 7

export type ResetRow = { id: string, employeeId: string, displayName: string, employeeCode: string, email: string | null, note: string,
  status: string, createdAt: string, decidedAt: string | null, decidedBy: string | null }
/** Supplies the one-time code for an email; replaced in tests. */
export type GenerateCode = (email: string) => Promise<string>

// ponytail: the salt falls back to the Supabase secret key; set RESET_HASH_SALT to rotate it on its own.
const hash = (value: string) => createHmac('sha256', process.env.RESET_HASH_SALT ?? process.env.SUPABASE_SECRET_KEY ?? 'elt-reset').update(value).digest('hex')

/** Asks Supabase Auth for a recovery code without sending an email. Never reads or logs the response beyond the code. */
export const generateRecoveryCode: GenerateCode = async email => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SECRET_KEY
  if (!url || !key) throw new HttpError(503, 'auth_admin_unavailable')
  const headers: Record<string, string> = { apikey: key, 'Content-Type': 'application/json' }
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`
  const res = await fetch(`${url.replace(/\/+$/, '')}/auth/v1/admin/generate_link`, { method: 'POST', headers, body: JSON.stringify({ type: 'recovery', email }) })
  if (res.status === 404 || res.status === 422) throw new HttpError(409, 'no_account')
  if (!res.ok) throw new HttpError(502, 'auth_admin_failed')
  let code: unknown
  try { const d = await res.json() as { email_otp?: unknown, properties?: { email_otp?: unknown } }; code = d.email_otp ?? d.properties?.email_otp } catch { /* falls through */ }
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new HttpError(502, 'auth_admin_failed')
  return code
}

/** Public. Always resolves; the caller answers 202 whether or not anyone matched or a limit was hit. */
export async function requestReset(client: QueryClient, input: { identifier: unknown, note: unknown, ip: string }): Promise<void> {
  const identifier = typeof input.identifier === 'string' ? input.identifier.trim().toLowerCase() : ''
  if (identifier.length < 1 || identifier.length > 254) throw new HttpError(400, 'invalid_identifier')
  if (input.note != null && typeof input.note !== 'string') throw new HttpError(400, 'invalid_note')
  const note = (input.note as string | undefined)?.trim() ?? ''
  if (note.length > 300) throw new HttpError(400, 'invalid_note')
  const ipHash = hash('ip:' + input.ip), idHash = hash('id:' + identifier)
  const counts = (await client.query<{ ip: string, id: string }>(
    `SELECT (SELECT count(*) FROM access_reset_attempts WHERE ip_hash = $1 AND created_at > now() - interval '1 hour')::text AS ip,
            (SELECT count(*) FROM access_reset_attempts WHERE id_hash = $2 AND created_at > now() - interval '1 day')::text AS id`, [ipHash, idHash])).rows[0]!
  const limited = Number(counts.ip) >= 3 || Number(counts.id) >= 3
  const found = (await client.query<{ id: string, company: string }>(
    `SELECT e.id, e.company FROM access_employees e
      WHERE lower(e.employee_code) = $1 OR EXISTS (SELECT 1 FROM access_subject_links l
              JOIN access_signup_requests s ON s.auth_provider = l.auth_provider AND s.auth_subject = l.auth_subject
             WHERE l.employee_id = e.id AND l.active AND lower(s.email) = $1)
      ORDER BY e.active DESC LIMIT 1`, [identifier])).rows[0]
  if (limited) return
  await client.query(`DELETE FROM access_reset_attempts WHERE created_at < now() - interval '2 days'`)
  await client.query('INSERT INTO access_reset_attempts(ip_hash, id_hash) VALUES ($1, $2)', [ipHash, idHash])
  // ponytail: no match runs a read of the same table instead of the write, so timing is close, not identical.
  if (!found) { await client.query('SELECT 1 FROM access_reset_requests WHERE employee_id = gen_random_uuid() LIMIT 1'); return }
  await client.query(
    `INSERT INTO access_reset_requests(employee_id, company, note, ip_hash) VALUES ($1, $2, $3, $4)
     ON CONFLICT (employee_id) WHERE status = 'PENDING' DO UPDATE SET note = EXCLUDED.note, created_at = clock_timestamp(), ip_hash = EXCLUDED.ip_hash`,
    [found.id, found.company, note, ipHash])
}

type Row = { id: string, employee_id: string, company: string, status: string, created_at: Date, decided_at: Date | null, note: string,
  display_name: string, employee_code: string, email: string | null, decided_by_name: string | null, expired: boolean }
const SELECT = `SELECT r.id, r.employee_id, r.company, r.status, r.created_at, r.decided_at, r.note, e.display_name, e.employee_code, d.display_name AS decided_by_name,
    r.created_at < now() - interval '${WINDOW_DAYS} days' AS expired,
    (SELECT s.email FROM access_subject_links l JOIN access_signup_requests s ON s.auth_provider = l.auth_provider AND s.auth_subject = l.auth_subject
      WHERE l.employee_id = e.id AND l.active ORDER BY s.created_at DESC LIMIT 1) AS email
  FROM access_reset_requests r JOIN access_employees e ON e.id = r.employee_id LEFT JOIN access_employees d ON d.id = r.decided_by`
const rowOf = (r: Row): ResetRow => ({ id: r.id, employeeId: r.employee_id, displayName: r.display_name, employeeCode: r.employee_code, email: r.email, note: r.note,
  status: r.status, createdAt: new Date(r.created_at).toISOString(), decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null, decidedBy: r.decided_by_name })

export async function listResets(client: QueryClient, actor: Actor, scope: unknown): Promise<{ requests: ResetRow[] }> {
  if (scope !== 'pending' && scope !== 'decided') throw new HttpError(400, 'invalid_scope')
  const admin = await authorizeAdmin(client, actor)
  await client.query(`UPDATE access_reset_requests SET status = 'EXPIRED', decided_at = clock_timestamp()
                       WHERE company = $1 AND status = 'PENDING' AND created_at < now() - interval '${WINDOW_DAYS} days'`, [admin.company])
  const where = scope === 'pending' ? `r.status = 'PENDING' ORDER BY r.created_at DESC`
    : `r.status <> 'PENDING' AND r.decided_at > now() - interval '90 days' ORDER BY r.decided_at DESC`
  return { requests: (await client.query<Row>(`${SELECT} WHERE r.company = $1 AND ${where} LIMIT 200`, [admin.company])).rows.map(rowOf) }
}

async function pendingOf(client: QueryClient, actor: Actor, id: string): Promise<{ admin: Awaited<ReturnType<typeof authorizeAdmin>>, row: Row }> {
  const admin = await authorizeAdmin(client, actor)
  const row = (await client.query<Row>(`${SELECT} WHERE r.id = $1 FOR UPDATE OF r`, [id])).rows[0]
  if (!row) throw new HttpError(404, 'unknown_request')
  if (row.company !== admin.company) throw new AccessDeniedError()
  if (row.status !== 'PENDING') throw new HttpError(409, 'not_pending')
  return { admin, row }
}
const audit = (client: QueryClient, row: Row, actor: Actor, action: string, detail: unknown) =>
  client.query('INSERT INTO access_employee_audit(employee_id, actor_employee_id, action, detail) VALUES ($1, $2, $3, $4::jsonb)',
    [row.employee_id, actor.employeeId, action, JSON.stringify(detail)])

/** Returns the code once. `{ expired: true }` means the request was older than 7 days and is now EXPIRED (the caller answers 409 after commit). */
export async function issueReset(client: QueryClient, actor: Actor, id: string, generate: GenerateCode = generateRecoveryCode):
  Promise<{ email: string, code: string, expiresAt: string } | { expired: true }> {
  const { admin, row } = await pendingOf(client, actor, id)
  if (row.expired) {
    await client.query(`UPDATE access_reset_requests SET status = 'EXPIRED', decided_at = clock_timestamp() WHERE id = $1`, [id])
    return { expired: true }
  }
  // A deactivated person can never sign in (sign-in requires an active employee), so a new password would be useless.
  if (!(await client.query('SELECT 1 FROM access_employees WHERE id = $1 AND active', [row.employee_id])).rows.length) throw new HttpError(409, 'account_deactivated')
  if (!row.email) throw new HttpError(409, 'no_account')
  const code = await generate(row.email)
  await client.query(`UPDATE access_reset_requests SET status = 'ISSUED', decided_by = $2, decided_at = clock_timestamp() WHERE id = $1`, [id, admin.employeeId])
  await audit(client, row, actor, 'reset.issue', { requestId: id })
  return { email: row.email, code, expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000).toISOString() }
}

export async function rejectReset(client: QueryClient, actor: Actor, id: string, reason: unknown): Promise<{ id: string, status: 'REJECTED' }> {
  const text = typeof reason === 'string' ? reason.trim() : ''
  if (!text || text.length > 500) throw new HttpError(400, 'reason_required')
  const { admin, row } = await pendingOf(client, actor, id)
  await client.query(`UPDATE access_reset_requests SET status = 'REJECTED', decided_by = $2, decision_reason = $3, decided_at = clock_timestamp() WHERE id = $1`, [id, admin.employeeId, text])
  await audit(client, row, actor, 'reset.reject', { requestId: id, reason: text })
  return { id, status: 'REJECTED' }
}
