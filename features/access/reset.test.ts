// PURPOSE: Verify the Admin-assisted password reset on PostgreSQL: generic public request, limits, issue rules, and that the code is never stored or logged.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { AccessDeniedError, resolveAuthenticatedSubject } from './access.ts'
import { generateRecoveryCode, issueReset, listResets, rejectReset, requestReset } from './reset.ts'

const read = (path: string) => readFile(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const status = (s: number, code: string) => (e: unknown) => (e as { status?: number }).status === s && (e as { code?: string }).code === code

test('assisted reset: request, limits, issue, reject, expiry, no code at rest', {
  skip: !process.env.ACCESS_TEST_DATABASE_URL && 'Set ACCESS_TEST_DATABASE_URL for PostgreSQL test',
}, async () => {
  const pg = await import('pg')
  const schema = 'reset_test_' + randomUUID().replaceAll('-', '')
  const db = new pg.default.Client({ connectionString: process.env.ACCESS_TEST_DATABASE_URL })
  await db.connect()
  const logs: string[] = [], realLog = { log: console.log, error: console.error, warn: console.warn }
  console.log = console.error = console.warn = (...a: unknown[]) => { logs.push(a.join(' ')) }
  try {
    await db.query(`CREATE SCHEMA "${schema}"`)
    await db.query(`SET search_path TO "${schema}"`)
    for (const f of ['001_access', '002_employee_code', '003_signup_requests', '004_profile', '005_job_title', '006_employee_admin', '008_joined_on', '009_company', '010_assisted_reset']) await db.query(await read(`./migrations/${f}.sql`))
    for (const f of ['001_biometrics', '002_face_enrollment']) await db.query(await read(`../biometrics/migrations/${f}.sql`))

    const mk = async (name: string, company = 'ELT') => {
      const id = randomUUID()
      await db.query('INSERT INTO access_employees(id,display_name,company) VALUES ($1,$2,$3)', [id, name, company])
      await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', ['issuer', id, id])
      await db.query('INSERT INTO access_signup_requests(auth_provider,auth_subject,email,display_name,employee_id) VALUES ($1,$2,$3,$4,$5)',
        ['issuer', id, `${name.toLowerCase().replace(' ', '.')}@example.test`, name, id])
      return id
    }
    const [admin, hr, gbAdmin, asha, ben, cara] = [await mk('Ad Min'), await mk('Hr Person'), await mk('Gb Admin', 'GROWBRO'), await mk('Asha Rao'), await mk('Ben Roy'), await mk('Cara Das')]
    await db.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN'), ($3,'HR'), ($2,'ADMIN')", [admin, gbAdmin, hr])
    const as = (id: string) => resolveAuthenticatedSubject(db, { authProvider: 'issuer', authSubject: id, aal: 'aal1' })
    const adminA = await as(admin), gbA = await as(gbAdmin)
    const code = '482916'
    const gen = async () => code
    const table = async () => (await db.query('SELECT * FROM access_reset_requests ORDER BY created_at')).rows

    // Unknown identifier: resolves, creates nothing
    await requestReset(db, { identifier: 'nobody@example.test', note: '', ip: '1.1.1.1' })
    assert.equal((await table()).length, 0)
    await assert.rejects(requestReset(db, { identifier: '  ', note: '', ip: 'x' }), status(400, 'invalid_identifier'))
    await assert.rejects(requestReset(db, { identifier: 'a@b.test', note: 'x'.repeat(301), ip: 'x' }), status(400, 'invalid_note'))

    // Email, case and spaces; a repeat refreshes the one PENDING row; the raw IP is never stored
    await requestReset(db, { identifier: ' ASHA.Rao@Example.Test ', note: 'Call me on 99999', ip: '2.2.2.2' })
    await requestReset(db, { identifier: 'asha.rao@example.test', note: 'New number 88888', ip: '2.2.2.2' })
    let rows = await table()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].note, 'New number 88888')
    assert.ok(!JSON.stringify(rows).includes('2.2.2.2'))
    // Employee code works too
    const benCode = (await db.query('SELECT employee_code FROM access_employees WHERE id=$1', [ben])).rows[0].employee_code
    await requestReset(db, { identifier: benCode.toLowerCase(), note: '', ip: '3.3.3.3' })
    assert.equal((await table()).length, 2)

    // Limits: 3 an hour per IP (the fourth is dropped silently), 3 a day per identifier
    for (let i = 0; i < 4; i++) await requestReset(db, { identifier: 'cara.das@example.test', note: 'try ' + i, ip: '4.4.4.4' })
    assert.equal((await db.query('SELECT note FROM access_reset_requests WHERE employee_id=$1', [cara])).rows[0].note, 'try 2')
    for (let i = 0; i < 4; i++) await requestReset(db, { identifier: 'hr.person@example.test', note: 'n' + i, ip: '5.5.5.' + i })
    assert.equal((await db.query('SELECT note FROM access_reset_requests WHERE employee_id=$1', [hr])).rows[0].note, 'n2')

    // Who may see and decide
    const list = (await listResets(db, adminA, 'pending')).requests
    assert.deepEqual(list.map(r => r.displayName).sort(), ['Asha Rao', 'Ben Roy', 'Cara Das', 'Hr Person'])
    assert.equal(list.find(r => r.displayName === 'Asha Rao')!.email, 'asha.rao@example.test')
    await assert.rejects(listResets(db, await as(ben), 'pending'), AccessDeniedError)
    await assert.rejects(listResets(db, adminA, 'all'), status(400, 'invalid_scope'))
    assert.equal((await listResets(db, gbA, 'pending')).requests.length, 0)
    const ashaReq = list.find(r => r.displayName === 'Asha Rao')!.id
    await assert.rejects(issueReset(db, await as(ben), ashaReq, gen), AccessDeniedError)
    await assert.rejects(issueReset(db, gbA, ashaReq, gen), AccessDeniedError)
    await assert.rejects(issueReset(db, adminA, randomUUID(), gen), status(404, 'unknown_request'))

    // Issue: code returned once, request ISSUED, nothing stored or logged
    const issued = await issueReset(db, adminA, ashaReq, gen) as { email: string, code: string, expiresAt: string }
    assert.deepEqual([issued.email, issued.code], ['asha.rao@example.test', code])
    assert.ok(new Date(issued.expiresAt).getTime() > Date.now())
    await assert.rejects(issueReset(db, adminA, ashaReq, gen), status(409, 'not_pending'))
    await assert.rejects(rejectReset(db, adminA, ashaReq, 'late'), status(409, 'not_pending'))
    assert.equal((await db.query('SELECT status, decided_by FROM access_reset_requests WHERE id=$1', [ashaReq])).rows[0].status, 'ISSUED')
    const dump = JSON.stringify([(await table()), (await db.query('SELECT * FROM access_employee_audit')).rows, (await db.query('SELECT * FROM access_reset_attempts')).rows])
    assert.ok(!dump.includes(code), 'code at rest')
    assert.ok(!logs.join('\n').includes(code), 'code in logs')

    // Reject needs a reason
    const benReq = list.find(r => r.displayName === 'Ben Roy')!.id
    for (const bad of [undefined, '', '  ', 5]) await assert.rejects(rejectReset(db, adminA, benReq, bad), status(400, 'reason_required'))
    assert.deepEqual(await rejectReset(db, adminA, benReq, 'Could not verify'), { id: benReq, status: 'REJECTED' })
    const decided = (await listResets(db, adminA, 'decided')).requests
    assert.deepEqual(decided.map(r => r.status).sort(), ['ISSUED', 'REJECTED'])
    assert.equal(decided[0]!.decidedBy, 'Ad Min')

    // Expiry after 7 days, deactivated account, no account
    const caraReq = list.find(r => r.displayName === 'Cara Das')!.id
    await db.query(`UPDATE access_reset_requests SET created_at = now() - interval '8 days' WHERE id=$1`, [caraReq])
    assert.deepEqual(await issueReset(db, adminA, caraReq, gen), { expired: true })
    assert.equal((await db.query('SELECT status FROM access_reset_requests WHERE id=$1', [caraReq])).rows[0].status, 'EXPIRED')
    const hrReq = list.find(r => r.displayName === 'Hr Person')!.id
    await db.query('UPDATE access_employees SET active=false WHERE id=$1', [hr])
    await assert.rejects(issueReset(db, adminA, hrReq, gen), status(409, 'account_deactivated'))
    await db.query('UPDATE access_employees SET active=true WHERE id=$1', [hr])
    await db.query('DELETE FROM access_signup_requests WHERE employee_id=$1', [hr])
    await assert.rejects(issueReset(db, adminA, hrReq, gen), status(409, 'no_account'))
    assert.equal((await db.query('SELECT status FROM access_reset_requests WHERE id=$1', [hrReq])).rows[0].status, 'PENDING')

    // generateRecoveryCode: request shape, 6-digit check, no response body in errors
    const realFetch = globalThis.fetch, oldEnv = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.SUPABASE_SECRET_KEY }
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://synthetic.test/'; process.env.SUPABASE_SECRET_KEY = 'sb_secret_x'
    try {
      let seen: { url: string, init: RequestInit } | undefined
      globalThis.fetch = (async (url: string, init: RequestInit) => { seen = { url, init }; return Response.json({ email_otp: '123456', hashed_token: 'h' }) }) as typeof fetch
      assert.equal(await generateRecoveryCode('a@example.test'), '123456')
      assert.equal(seen!.url, 'https://synthetic.test/auth/v1/admin/generate_link')
      assert.deepEqual(JSON.parse(seen!.init.body as string), { type: 'recovery', email: 'a@example.test' })
      globalThis.fetch = (async () => Response.json({ properties: { email_otp: 'abc' } })) as typeof fetch
      await assert.rejects(generateRecoveryCode('a@example.test'), status(502, 'auth_admin_failed'))
      globalThis.fetch = (async () => new Response('{"msg":"secret detail"}', { status: 422 })) as typeof fetch
      await assert.rejects(generateRecoveryCode('a@example.test'), status(409, 'no_account'))
      globalThis.fetch = (async () => new Response('boom', { status: 500 })) as typeof fetch
      await assert.rejects(generateRecoveryCode('a@example.test'), (e: Error) => status(502, 'auth_admin_failed')(e) && !e.message.includes('boom'))
    } finally {
      globalThis.fetch = realFetch
      for (const [n, v] of [['NEXT_PUBLIC_SUPABASE_URL', oldEnv.url], ['SUPABASE_SECRET_KEY', oldEnv.key]] as const) { if (v === undefined) delete process.env[n]; else process.env[n] = v }
    }
  } finally {
    Object.assign(console, realLog)
    await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {})
    await db.end()
  }
})
