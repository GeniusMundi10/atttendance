// PURPOSE: Connect a person's own Zoho Cliq (OAuth, kept encrypted) and set their Cliq status from their latest kiosk punch, with retries.
// Cliq lets a token change only its owner's status, so every person connects once.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { transaction } from '../../platform/db.ts'
import { HttpError } from '../../platform/http.ts'
import { authorizeHrOperator, resolveAuthenticatedSubject } from '../access/access.ts'
import type { Actor, QueryClient } from '../access/access.ts'

type Transact = <T>(work: (tx: QueryClient) => Promise<T>) => Promise<T>
type Fetch = typeof fetch
export type CliqState = 'off' | 'new' | 'connected' | 'disconnected'
export type Finish = { result: 'connected' | 'denied' | 'expired' | 'failed' } | { result: 'other_account', email: string }
export type CliqPass = { attempted: number, published: number, deferred: number }

const SCOPES = 'ZohoCliq.Profile.UPDATE,AaaServer.profile.READ'
const PASS_LIMIT = 50, PASS_BUDGET_MS = 20_000, CALL_TIMEOUT_MS = 5_000
const DAY_MS = 86_400_000
/** "Checked out" stays until the next check-in, or this long. ponytail: Zoho documents no maximum; shorten if Cliq refuses it. */
const OUT_MS = 7 * DAY_MS

function settings() {
  const { CLIQ_CLIENT_ID: id, CLIQ_CLIENT_SECRET: secret, CLIQ_TOKEN_KEY_HEX: hex } = process.env
  if (!id || !secret || !/^[0-9a-f]{64}$/i.test(hex ?? '')) return null
  return { id, secret, key: Buffer.from(hex!, 'hex'),
    accounts: process.env.CLIQ_ACCOUNTS_URL ?? 'https://accounts.zoho.in', api: process.env.CLIQ_API_URL ?? 'https://cliq.zoho.in' }
}
const required = () => { const s = settings(); if (!s) throw new HttpError(503, 'cliq_unconfigured'); return s }

export function seal(key: Buffer, employeeId: string, text: string): string {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(employeeId))
  return Buffer.concat([iv, cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64')
}
export function open(key: Buffer, employeeId: string, sealed: string): string {
  const raw = Buffer.from(sealed, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12)).setAAD(Buffer.from(employeeId)).setAuthTag(raw.subarray(-16))
  return decipher.update(raw.subarray(12, -16), undefined, 'utf8') + decipher.final('utf8')
}
const hash = (state: string) => createHash('sha256').update(state).digest('hex')
const callback = (origin: string) => origin + '/api/cliq/callback'

export async function readCliq(tx: QueryClient, actor: Actor): Promise<{ state: CliqState }> {
  if (!settings()) return { state: 'off' }
  const row = (await tx.query<{ on: boolean }>('SELECT refresh_token IS NOT NULL AS on FROM cliq_links WHERE employee_id = $1', [actor.employeeId])).rows[0]
  return { state: !row ? 'new' : row.on ? 'connected' : 'disconnected' }
}

/** Zoho's Accept page for this person. The state ties the answer to them, whichever browser it comes back in. */
export async function startConnect(tx: QueryClient, actor: Actor, email: string, origin: string): Promise<{ url: string }> {
  const s = required()
  if (!email) throw new HttpError(400, 'email_required')
  const state = randomBytes(32).toString('base64url')
  await tx.query('DELETE FROM cliq_connects WHERE expires_at < clock_timestamp() OR employee_id = $1', [actor.employeeId])
  await tx.query('INSERT INTO cliq_connects (state_hash, employee_id, email) VALUES ($1,$2,$3)', [hash(state), actor.employeeId, email.toLowerCase()])
  return { url: s.accounts + '/oauth/v2/auth?' + new URLSearchParams({ response_type: 'code', client_id: s.id, scope: SCOPES,
    redirect_uri: callback(origin), access_type: 'offline', prompt: 'consent', state }) }
}

const ask = (call: Fetch, url: string, init: RequestInit = {}) =>
  call(url, { ...init, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(CALL_TIMEOUT_MS) })
/** Zoho answers a refused token request with an `error` field, whatever the status. */
async function token(call: Fetch, params: Record<string, string>): Promise<Record<string, unknown>> {
  const s = required()
  const res = await ask(call, s.accounts + '/oauth/v2/token', { method: 'POST', body: new URLSearchParams({ client_id: s.id, client_secret: s.secret, ...params }) })
  return await res.json().catch(() => ({ error: 'http_' + res.status })) as Record<string, unknown>
}
const revoke = (call: Fetch, refresh: string) =>
  ask(call, required().accounts + '/oauth/v2/token/revoke', { method: 'POST', body: new URLSearchParams({ token: refresh }) }).then(r => r.body?.cancel()).catch(() => {})

/** Zoho sent the person back. The Zoho account must have their HR Flow email, so nobody drives another person's status. */
export async function finishConnect(query: URLSearchParams, origin: string, call: Fetch = fetch, transact: Transact = transaction): Promise<Finish> {
  const s = required(), state = query.get('state') ?? ''
  const asked = (await transact(tx => tx.query<{ employee_id: string, email: string }>(
    'DELETE FROM cliq_connects WHERE state_hash = $1 AND expires_at > clock_timestamp() RETURNING employee_id, email', [hash(state)]))).rows[0]
  if (!asked) return { result: 'expired' }
  const code = query.get('code')
  if (!code) return { result: 'denied' }
  try {
    const answer = await token(call, { grant_type: 'authorization_code', code, redirect_uri: callback(origin) })
    const { access_token: access, refresh_token: refresh } = answer
    if (typeof access !== 'string' || typeof refresh !== 'string') return { result: 'failed' }
    const info = await ask(call, s.accounts + '/oauth/user/info', { headers: { Authorization: 'Zoho-oauthtoken ' + access } })
    const who = info.ok ? await info.json() as { Email?: unknown } : {}
    if (typeof who.Email !== 'string') { await revoke(call, refresh); return { result: 'failed' } }
    if (who.Email.toLowerCase() !== asked.email) { await revoke(call, refresh); return { result: 'other_account', email: asked.email } }
    const saved = await transact(tx => tx.query(
      `INSERT INTO cliq_links (employee_id, refresh_token) SELECT id, $2 FROM access_employees WHERE id = $1 AND active
       ON CONFLICT (employee_id) DO UPDATE SET refresh_token = excluded.refresh_token, connected_at = clock_timestamp(), sent_punch_id = NULL, next_attempt_at = CURRENT_TIMESTAMP
       RETURNING 1`, [asked.employee_id, seal(s.key, asked.employee_id, refresh)]))
    if (!saved.rows.length) { await revoke(call, refresh); return { result: 'failed' } }
    return { result: 'connected' }
  } catch { return { result: 'failed' } }
}

export async function disconnect(tx: QueryClient, actor: Actor, call: Fetch = fetch): Promise<{ state: CliqState }> {
  const s = required()
  const row = (await tx.query<{ refresh_token: string | null }>('SELECT refresh_token FROM cliq_links WHERE employee_id = $1 FOR UPDATE', [actor.employeeId])).rows[0]
  await tx.query('UPDATE cliq_links SET refresh_token = NULL WHERE employee_id = $1', [actor.employeeId])
  if (row?.refresh_token) await revoke(call, open(s.key, actor.employeeId, row.refresh_token))
  return readCliq(tx, actor)
}

/** For HR and Admin: who in their company has not connected. */
export async function listCliq(tx: QueryClient, actor: Actor): Promise<{ on: boolean, connected: number, missing: string[] }> {
  await authorizeHrOperator(tx, actor)
  if (!settings()) return { on: false, connected: 0, missing: [] }
  const { company } = await resolveAuthenticatedSubject(tx, actor)
  const { rows } = await tx.query<{ name: string, on: boolean }>(
    `SELECT e.display_name AS name, l.refresh_token IS NOT NULL AS on FROM access_employees e LEFT JOIN cliq_links l ON l.employee_id = e.id
      WHERE e.active AND e.company = $1 ORDER BY e.display_name`, [company])
  return { on: true, connected: rows.filter(r => r.on).length, missing: rows.filter(r => !r.on).map(r => r.name) }
}

/** What a punch shows in Cliq, and until when: "Present" ends by itself at midnight, for a forgotten check-out. */
export function statusFor(action: string, recordedAt: Date): { code: string, message: string, expiry: number } {
  const at = recordedAt.getTime(), midnight = (Math.floor((at + 19_800_000) / DAY_MS) + 1) * DAY_MS - 19_800_000
  return action === 'IN' ? { code: 'available', message: 'Present', expiry: midnight } : { code: 'away', message: 'Checked out', expiry: at + OUT_MS }
}

/** Lock one person through the send, so two passes never send the same punch twice. */
async function deliverOne(tx: QueryClient, call: Fetch): Promise<'published' | 'deferred' | undefined> {
  const s = required()
  await tx.query(`SET LOCAL statement_timeout = '5s'; SET LOCAL idle_in_transaction_session_timeout = '30s'`)
  // Kiosk punches only (a phone punch also has a row in attendance_field_punches). An old punch is not news: a check-in counts today, a check-out for 12 hours.
  const row = (await tx.query<{ employee_id: string, refresh_token: string, punch_id: string, action: string, recorded_at: Date }>(
    `SELECT l.employee_id, l.refresh_token, p.punch_id, p.action, p.recorded_at
       FROM cliq_links l JOIN access_employees e ON e.id = l.employee_id AND e.active
       JOIN LATERAL (SELECT k.punch_id, k.action, k.recorded_at FROM attendance_punches k
                      WHERE k.employee_id = l.employee_id AND NOT EXISTS (SELECT 1 FROM attendance_field_punches f WHERE f.punch_id = k.punch_id)
                      ORDER BY k.sequence DESC LIMIT 1) p ON true
      WHERE l.refresh_token IS NOT NULL AND l.next_attempt_at <= CURRENT_TIMESTAMP AND p.punch_id IS DISTINCT FROM l.sent_punch_id
        AND CASE p.action WHEN 'IN' THEN (p.recorded_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date
                          ELSE p.recorded_at > now() - interval '12 hours' END
      ORDER BY l.next_attempt_at, l.employee_id LIMIT 1 FOR UPDATE OF l SKIP LOCKED`)).rows[0]
  if (!row) return
  try {
    const answer = await token(call, { grant_type: 'refresh_token', refresh_token: open(s.key, row.employee_id, row.refresh_token) })
    // The person or their Zoho Admin took the permission back: stop, and let Profile offer to connect again.
    if (answer.error === 'invalid_code') {
      await tx.query('UPDATE cliq_links SET refresh_token = NULL WHERE employee_id = $1', [row.employee_id])
      return 'published'
    }
    if (typeof answer.access_token !== 'string') throw new Error('no access token')
    const res = await ask(call, s.api + '/api/v2/statuses/ephemeral', { method: 'PUT',
      headers: { Authorization: 'Zoho-oauthtoken ' + answer.access_token, 'Content-Type': 'application/json' }, body: JSON.stringify(statusFor(row.action, row.recorded_at)) })
    await res.body?.cancel().catch(() => {})
    if (!res.ok) throw new Error('Cliq ' + res.status)
  } catch {
    await tx.query(`UPDATE cliq_links SET next_attempt_at = clock_timestamp() + interval '1 minute' WHERE employee_id = $1`, [row.employee_id])
    return 'deferred'
  }
  await tx.query('UPDATE cliq_links SET sent_punch_id = $2, next_attempt_at = CURRENT_TIMESTAMP WHERE employee_id = $1', [row.employee_id, row.punch_id])
  return 'published'
}

export async function runCliqPass(call: Fetch = fetch, transact: Transact = transaction): Promise<CliqPass> {
  const result: CliqPass = { attempted: 0, published: 0, deferred: 0 }
  if (!settings()) return result
  const deadline = performance.now() + PASS_BUDGET_MS
  while (result.attempted < PASS_LIMIT && performance.now() < deadline) {
    const outcome = await transact(tx => deliverOne(tx, call))
    if (!outcome) break
    result.attempted++
    result[outcome]++
  }
  return result
}
