// PURPOSE: Run work from home / field work through the real HTTP routes, so a field a route forgets to pass on fails here.
import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { exportJWK, SignJWT } from 'jose'
import { startDatabase } from './database.ts'
import { api } from '../platform/api.ts'
import { database } from '../platform/db.ts'
import { migrate } from '../scripts/migrate.ts'

test('manager, credits, request and approval through the HTTP routes', async t => {
  const cluster = await startDatabase()
  process.env.DATABASE_URL = cluster.url
  const pool = database()
  t.after(async () => { await pool.end(); await cluster.stop() })
  await migrate(pool)
  const url = 'https://elt-auth.example.invalid', issuer = url + '/auth/v1'
  process.env.NEXT_PUBLIC_SUPABASE_URL = url
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = { ...await exportJWK(keys.publicKey), kid: 'portal', alg: 'ES256' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ keys: [jwk] }))

  const [admin, manager, employee, site] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
  await pool.query('INSERT INTO access_sites(id,name) VALUES ($1,$2)', [site, 'Office'])
  for (const id of [admin, manager, employee]) {
    await pool.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)', [id, 'Person'])
    await pool.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', [issuer, id, id])
    await pool.query('INSERT INTO access_employee_sites(employee_id,site_id) VALUES ($1,$2)', [id, site])
  }
  await pool.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')", [admin])

  async function call(as: string, path: string, body?: unknown) {
    const token = await new SignJWT({ role: 'authenticated', aal: 'aal1' }).setProtectedHeader({ alg: 'ES256', kid: 'portal' })
      .setIssuer(issuer).setAudience('authenticated').setSubject(as).setExpirationTime('5m').sign(keys.privateKey)
    const response = await api(new Request('http://portal.invalid/api/' + path, {
      method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    }), path.split('?')[0]!.split('/'))
    const data = await response.json() as any
    assert.ok(response.ok, `${path}: ${response.status} ${data.error}`)
    return data
  }

  assert.equal((await call(admin, 'employees-admin/' + employee, { managerId: manager })).managerId, manager)
  await call(admin, `field/employees/${employee}/enabled`, { kind: 'WFH', enabled: true })
  const settings = await call(admin, `field/employees/${employee}/credits`, { kind: 'WFH', amount: 3, reference: 'Email' })
  assert.equal(settings.balances.WFH, 3)
  // The next Monday to Friday is a working day on the standard shift.
  let workDate = '', ahead = 1
  do workDate = new Date(Date.now() + 330 * 60000 + ahead++ * 86400000).toISOString().slice(0, 10)
  while ([0, 6].includes(new Date(workDate + 'T00:00:00Z').getUTCDay()))
  const { id } = await call(employee, 'field/requests', { kind: 'WFH', workDate, note: 'Home' })
  await call(manager, `field/requests/${id}/decision`, { decision: 'APPROVE' })
  const [request] = (await call(employee, 'field/requests')).requests
  assert.deepEqual([request.status, request.workDate], ['APPROVED', workDate])
  assert.deepEqual((await call(employee, 'field/me')).options, [{ kind: 'WFH', balance: 2 }])
})
