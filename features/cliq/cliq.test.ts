// PURPOSE: Verify connecting (one use, right Zoho account only), what each kiosk punch sends to Cliq, retries, and leaving.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import test from 'node:test'
import { startDatabase } from '../../tests/database.ts'
import { migrate } from '../../scripts/migrate.ts'
import { transaction } from '../../platform/db.ts'
import { AccessDeniedError, resolveAuthenticatedSubject } from '../access/access.ts'
import { disconnect, finishConnect, listCliq, readCliq, runCliqPass, startConnect, statusFor } from './cliq.ts'
import { finishPage } from './http.ts'

test('statuses end when they should', () => {
  // 09:32 IST: "Present" ends at midnight IST.
  assert.deepEqual(statusFor('IN', new Date('2026-12-28T04:02:00Z')), { code: 'available', message: 'Present', expiry: Date.parse('2026-12-28T18:30:00Z') })
  // 00:10 IST is already the next day.
  assert.equal(statusFor('IN', new Date('2026-12-28T18:40:00Z')).expiry, Date.parse('2026-12-29T18:30:00Z'))
  assert.equal(statusFor('OUT', new Date()).message, 'Checked out')
})

test('Cliq follows the kiosk', async t => {
  Object.assign(process.env, { CLIQ_CLIENT_ID: 'id', CLIQ_CLIENT_SECRET: 'secret', CLIQ_TOKEN_KEY_HEX: randomBytes(32).toString('hex') })
  const cluster = await startDatabase()
  const pg = await import('pg')
  const pool = new pg.default.Pool({ connectionString: cluster.url })
  t.after(async () => { await pool.end(); await cluster.stop() })
  await migrate(pool)
  const [esha, asha] = [randomUUID(), randomUUID()], site = randomUUID()
  await pool.query("INSERT INTO access_sites(id,name) VALUES ($1,'Office')", [site])
  for (const [id, name] of [[esha, 'Esha'], [asha, 'Asha']]) {
    await pool.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)', [id, name])
    await pool.query("INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ('issuer',$1,$2)", [id, id])
  }
  await pool.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')", [asha])
  const run = <T>(work: (db: any) => Promise<T>) => transaction(work, pool) as Promise<T>
  const as = <T>(id: string, work: (db: any, actor: any) => Promise<T>) => run(async db => work(db, await resolveAuthenticatedSubject(db, { authProvider: 'issuer', authSubject: id, aal: 'aal1' })))
  const state = async () => (await as(esha, readCliq)).state

  // A pretend Zoho.
  const sent: { code: string, message: string }[] = [], revoked: string[] = []
  let email = 'Esha@elt.test', refused = '', cliqDown = false
  const zoho = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input), form = init.body instanceof URLSearchParams ? init.body : new URLSearchParams()
    if (url.pathname === '/oauth/v2/token/revoke') { revoked.push(form.get('token')!); return new Response('{}') }
    if (url.pathname === '/oauth/v2/token') return refused ? Response.json({ error: refused }) : Response.json({ access_token: 'access', ...form.get('grant_type') === 'refresh_token' ? {} : { refresh_token: 'refresh-secret' } })
    if (url.pathname === '/oauth/user/info') return Response.json({ Email: email })
    assert.equal(url.href, 'https://cliq.zoho.in/api/v2/statuses/ephemeral')
    if (cliqDown) return new Response('', { status: 500 })
    sent.push(JSON.parse(String(init.body)))
    return new Response(null, { status: 204 })
  }) as typeof fetch
  const pass = () => runCliqPass(zoho, run as never)
  const begin = async () => new URL((await as(esha, (db, a) => startConnect(db, a, 'esha@elt.test', 'https://app.test'))).url)
  const back = (query: Record<string, string>) => finishConnect(new URLSearchParams(query), 'https://app.test', zoho, run as never)
  const punch = async (action: 'IN' | 'OUT', ago = 0) => (await pool.query(
    `INSERT INTO attendance_punches(punch_id,request_id,device_id,challenge_id,proof_digest,employee_id,site_id,action,recorded_at)
     VALUES (gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),repeat('a',64),$1,$2,$3,clock_timestamp()-$4*interval '1 second') RETURNING punch_id`, [esha, site, action, ago])).rows[0].punch_id

  await t.test('connecting: once, by the right person', async () => {
    assert.equal(await state(), 'new')
    const url = await begin(), key = url.searchParams.get('state')!
    assert.equal(url.searchParams.get('redirect_uri'), 'https://app.test/api/cliq/callback')
    assert.deepEqual(await back({ state: 'guess', code: 'x' }), { result: 'expired' })
    email = 'someone@else.test'
    assert.deepEqual(await back({ state: key, code: 'x' }), { result: 'other_account', email: 'esha@elt.test' })
    assert.deepEqual(revoked, ['refresh-secret'])
    email = 'Esha@elt.test'
    assert.deepEqual(await back({ state: key, code: 'x' }), { result: 'expired' }, 'a state works once')
    assert.deepEqual(await back({ state: (await begin()).searchParams.get('state')!, error: 'access_denied' }), { result: 'denied' })
    assert.equal(await state(), 'new', 'the screen stays until they connect')
    assert.deepEqual(await back({ state: (await begin()).searchParams.get('state')!, code: 'x' }), { result: 'connected' })
    assert.equal(await state(), 'connected')
    const stored = (await pool.query('SELECT refresh_token FROM cliq_links')).rows[0].refresh_token
    assert.ok(!stored.includes('refresh-secret') && !Buffer.from(stored, 'base64').includes('refresh-secret'))
  })

  await t.test('a punch sends one status; a phone punch and an old one send none', async () => {
    await pass(); assert.equal(sent.length, 0)
    await punch('OUT', 13 * 3600); await pass(); assert.equal(sent.length, 0)
    await pool.query('INSERT INTO attendance_field_punches(punch_id,latitude,longitude,accuracy_m,fix_at) VALUES ($1,0,0,1,now())', [await punch('IN', 2)])
    await pass(); assert.equal(sent.length, 0)
    await punch('IN', 1); await Promise.all([pass(), pass()])
    assert.deepEqual(sent.map(s => s.message), ['Present'])
    await punch('OUT'); await pass(); await pass()
    assert.deepEqual(sent.map(s => s.message), ['Present', 'Checked out'])
  })

  await t.test('Cliq down: tried again a minute later, with the latest punch', async () => {
    cliqDown = true
    await punch('IN'); assert.equal((await pass()).deferred, 1)
    await punch('OUT'); assert.equal((await pass()).attempted, 0)
    cliqDown = false; await pool.query('UPDATE cliq_links SET next_attempt_at = now()')
    await pass(); assert.equal(sent.length, 3); assert.equal(sent.at(-1)!.message, 'Checked out')
  })

  await t.test('permission taken back, disconnecting and leaving all stop it; the screen never returns', async () => {
    refused = 'invalid_code'; await punch('IN'); await pass(); refused = ''
    assert.equal(await state(), 'disconnected')
    const connect = async () => back({ state: (await begin()).searchParams.get('state')!, code: 'x' })
    await connect(); assert.equal(await state(), 'connected')
    assert.deepEqual(await as(asha, listCliq), { on: true, connected: 1, missing: ['Asha'] })
    await assert.rejects(as(esha, listCliq), AccessDeniedError)
    revoked.length = 0
    assert.equal((await as(esha, (db, a) => disconnect(db, a, zoho))).state, 'disconnected')
    assert.deepEqual(revoked, ['refresh-secret'])
    await connect(); await pool.query('UPDATE access_employees SET active = false WHERE id = $1', [esha])
    assert.equal((await pool.query('SELECT refresh_token FROM cliq_links')).rows[0].refresh_token, null)
    sent.length = 0; await pass(); assert.equal(sent.length, 0)
  })

  await t.test('without settings nothing shows or runs, and the page escapes what it prints', async () => {
    delete process.env.CLIQ_CLIENT_ID
    assert.equal((await as(asha, readCliq)).state, 'off')
    assert.deepEqual(await pass(), { attempted: 0, published: 0, deferred: 0 })
    assert.ok(!(await finishPage({ result: 'other_account', email: '<b>@x' }).text()).includes('<b>'))
  })
})
