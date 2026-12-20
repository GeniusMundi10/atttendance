// PURPOSE: Run the Admin-assisted password reset through the real HTTP routes, so a body field a route forgets to pass on fails here (own file: the portal pool is per process).
import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { exportJWK, SignJWT } from 'jose'
import { startDatabase } from './database.ts'
import { api } from '../platform/api.ts'
import { database } from '../platform/db.ts'
import { migrate } from '../scripts/migrate.ts'

test('password reset through the Admin over HTTP: public request, list, issue, reject', async t => {
  const cluster = await startDatabase()
  process.env.DATABASE_URL = cluster.url
  const pool = database()
  t.after(async () => { await pool.end(); await cluster.stop() })
  await migrate(pool)
  const url = 'https://elt-auth.example.invalid', issuer = url + '/auth/v1'
  process.env.NEXT_PUBLIC_SUPABASE_URL = url
  process.env.SUPABASE_SECRET_KEY = 'sb_secret_synthetic'
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = { ...await exportJWK(keys.publicKey), kid: 'portal', alg: 'ES256' }
  // Auth keys for the portal token, and the Supabase generate_link call (the real service is never contacted).
  t.mock.method(globalThis, 'fetch', async (u: string) => String(u).endsWith('/admin/generate_link') ? Response.json({ email_otp: '246810' }) : Response.json({ keys: [jwk] }))
  const [admin, person, other] = [randomUUID(), randomUUID(), randomUUID()]
  for (const [id, name, email] of [[admin, 'Ad Min', 'ad@example.test'], [person, 'Left Person', 'left@example.test'], [other, 'Other Person', 'other@example.test']]) {
    await pool.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)', [id, name])
    await pool.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', [issuer, id, id])
    await pool.query('INSERT INTO access_signup_requests(auth_provider,auth_subject,email,display_name,employee_id) VALUES ($1,$2,$3,$4,$5)', [issuer, id, email, name, id])
  }
  await pool.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')", [admin])
  async function call(path: string, opts: { as?: string, body?: unknown, status?: number } = {}) {
    const headers: Record<string, string> = { 'content-type': 'application/json', 'x-real-ip': '9.9.9.9' }
    if (opts.as) headers.authorization = 'Bearer ' + await new SignJWT({ role: 'authenticated', aal: 'aal1' }).setProtectedHeader({ alg: 'ES256', kid: 'portal' })
      .setIssuer(issuer).setAudience('authenticated').setSubject(opts.as).setExpirationTime('5m').sign(keys.privateKey)
    const response = await api(new Request('http://portal.invalid/api/' + path, { method: opts.body ? 'POST' : 'GET', body: opts.body ? JSON.stringify(opts.body) : undefined, headers }), path.split('?')[0]!.split('/'))
    const data = await response.json() as any
    assert.equal(response.status, opts.status ?? 200, `${path}: ${response.status} ${data.error}`)
    return data
  }
  // Public: always 202, even for nobody; identifier and note both reach the server.
  assert.deepEqual(await call('password-reset/requests', { body: { identifier: 'nobody@example.test', note: '' }, status: 202 }), { ok: true })
  assert.deepEqual(await call('password-reset/requests', { body: { identifier: ' LEFT@example.test', note: 'Call 98765' }, status: 202 }), { ok: true })
  const [pending] = (await call('password-reset/requests?scope=pending', { as: admin })).requests
  assert.deepEqual([pending.displayName, pending.email, pending.note, pending.status], ['Left Person', 'left@example.test', 'Call 98765', 'PENDING'])
  await call('password-reset/requests?scope=pending', { as: person, status: 403 })
  const issued = await call(`password-reset/requests/${pending.id}/issue`, { as: admin, body: {} })
  assert.deepEqual([issued.email, issued.code], ['left@example.test', '246810'])
  await call(`password-reset/requests/${pending.id}/issue`, { as: admin, body: {}, status: 409 })
  // Reject: the reason field reaches the server.
  await call('password-reset/requests', { body: { identifier: 'other@example.test', note: '' }, status: 202 })
  const [second] = (await call('password-reset/requests?scope=pending', { as: admin })).requests
  assert.equal((await call(`password-reset/requests/${second.id}/reject`, { as: admin, body: {}, status: 400 })).error, 'reason_required')
  await call(`password-reset/requests/${second.id}/reject`, { as: admin, body: { reason: 'Not verified' } })
  assert.deepEqual((await call('password-reset/requests?scope=decided', { as: admin })).requests.map((r: any) => r.status).sort(), ['ISSUED', 'REJECTED'])
})
