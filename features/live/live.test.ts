// PURPOSE: Verify live-update signals, topic authorization and the no-Realtime fallback on plain PostgreSQL.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const skip = !process.env.LIVE_TEST_DATABASE_URL && 'Set LIVE_TEST_DATABASE_URL for PostgreSQL test'
const root = fileURLToPath(new URL('..', import.meta.url))
const order = ['access', 'leave', 'schedule', 'biometrics', 'attendance', 'corrections', 'documents', 'onboarding']
type Q = (sql: string, p?: unknown[]) => Promise<any[]>

// One transaction per test: schema, optional realtime stub and elt_live all vanish on ROLLBACK.
async function sandbox(withRealtime: boolean, run: (q: Q) => Promise<void>) {
  const pg = await import('pg')
  const db = new pg.default.Client({ connectionString: process.env.LIVE_TEST_DATABASE_URL })
  await db.connect()
  const q: Q = async (sql, p) => (await db.query(sql, p)).rows
  try {
    await db.query('BEGIN')
    await db.query('CREATE SCHEMA live_test')
    await db.query('SET LOCAL search_path TO live_test')
    for (const feature of [...order, 'live']) {
      if (feature === 'live' && withRealtime) await db.query(`
        CREATE SCHEMA realtime;
        CREATE TABLE realtime.captured (topic text, payload jsonb);
        CREATE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean) RETURNS void
          LANGUAGE sql AS $$ INSERT INTO realtime.captured VALUES (topic, payload) $$`)
      const dir = root + feature + '/migrations/'
      for (const f of (await readdir(dir)).filter(f => f.endsWith('.sql')).sort()) await db.query(await readFile(dir + f, 'utf8'))
    }
    // The definer functions normally resolve tables in public; point them at the throwaway schema.
    for (const fn of ['signal(text,uuid,text)', 'can_join(text,text)'])
      await db.query(`ALTER FUNCTION elt_live.${fn} SET search_path = live_test, pg_temp`)
    await run(q)
  } finally {
    await db.query('ROLLBACK')
    await db.end()
  }
}

const person = async (q: Q, name: string, links: [string, boolean][] = [], active = true, company = 'ELT') => {
  const id = randomUUID()
  await q('INSERT INTO access_employees(id,display_name,active,company) VALUES ($1,$2,$3,$4)', [id, name, active, company])
  for (const [i, [sub, on]] of links.entries())
    await q('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id,active) VALUES ($1,$2,$3,$4)', ['p' + i, sub, id, on])
  return id
}

test('live: signals reach ops and the person\'s active user topics', { skip }, async () => {
  await sandbox(true, async q => {
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()]
    const emp = await person(q, 'Asha Testwala', [[a, true], [b, true], [c, false]])
    const seen = async () => (await q('SELECT topic, payload FROM realtime.captured ORDER BY topic'))
    const clear = () => q('DELETE FROM realtime.captured')

    // punch: ops + both active subjects, not the inactive one
    await q(`INSERT INTO attendance_punches(punch_id,request_id,device_id,challenge_id,proof_digest,employee_id,site_id,action)
             VALUES ($1,$2,$3,$4,repeat('a',64),$5,$6,'IN')`, [randomUUID(), randomUUID(), randomUUID(), randomUUID(), emp, randomUUID()])
    const punch = await seen()
    assert.deepEqual(punch.map(r => r.topic), ['ops:ELT', 'user:' + a, 'user:' + b].sort())
    assert.ok(punch.every(r => r.payload.kind === 'punch' && Object.keys(r.payload).length === 1))

    // signup with NULL employee: ops only
    await clear()
    await q('INSERT INTO access_signup_requests(auth_provider,auth_subject,email,display_name) VALUES ($1,$2,$3,$4)', ['p', randomUUID(), 'x@example.test', 'New Person'])
    assert.deepEqual((await seen()).map(r => [r.topic, r.payload.kind]), [['ops:ELT', 'signup']])

    // one table per remaining kind (a delete covers the OLD path)
    const kinds: Record<string, string> = {}
    const fire = async (name: string, sql: string, p: unknown[]) => {
      await clear(); await q(sql, p)
      const rows = await seen()
      assert.equal(rows.length, 3, name)
      kinds[name] = [...new Set(rows.map(r => r.payload.kind))].join()
    }
    const month = '2026-01-01', day = '2026-01-05'
    await q('INSERT INTO leave_work_dates(employee_id,work_date) VALUES ($1,$2)', [emp, day])
    await q('INSERT INTO leave_balances(employee_id,month_start) VALUES ($1,$2)', [emp, month])
    await fire('leave', "INSERT INTO leave_requests(id,employee_id,month_start,work_date,status) VALUES ($1,$2,$3,$4,'PENDING')", [randomUUID(), emp, month, day])
    await fire('correction', "INSERT INTO correction_requests(request_id,employee_id,reason) VALUES ($1,$2,'forgot')", [randomUUID(), emp])
    await fire('face', 'INSERT INTO kiosk_face_reregistration_requests(request_id,employee_id,reason) VALUES ($1,$2,$3)', [randomUUID(), emp, 'new look'])
    await fire('document', "INSERT INTO employee_documents(id,employee_id,type,storage_path,uploaded_by) VALUES ($1,$2,'PAN',$3,$2)", [randomUUID(), emp, 'p/' + randomUUID()])
    await fire('onboarding', 'INSERT INTO onboarding_employees(employee_id,started_by) VALUES ($1,$1)', [emp])
    await fire('delete', 'DELETE FROM onboarding_employees WHERE employee_id = $1', [emp])
    assert.deepEqual(kinds, { leave: 'leave', correction: 'correction', face: 'face', document: 'document', onboarding: 'onboarding', delete: 'onboarding' })
  })
})

test('live: can_join', { skip }, async () => {
  await sandbox(true, async q => {
    const [u, hr, admin, plain, offRole, offEmp, other] = Array.from({ length: 7 }, () => randomUUID())
    const ids: Record<string, string> = {}
    for (const [sub, active] of [[hr, true], [admin, true], [plain, true], [offRole, true], [offEmp, false]] as [string, boolean][])
      ids[sub] = await person(q, 'Person ' + sub.slice(0, 4), [[sub, true]], active)
    for (const [sub, role, on] of [[hr, 'HR', true], [admin, 'ADMIN', true], [offRole, 'HR', false], [offEmp, 'HR', true]] as [string, string, boolean][])
      await q('INSERT INTO access_operator_roles(employee_id,role,active) VALUES ($1,$2,$3)', [ids[sub], role, on])
    const can = async (topic: string, uid: string | null) => (await q('SELECT elt_live.can_join($1,$2) AS ok', [topic, uid]))[0].ok
    assert.equal(await can('user:' + u, u), true)
    assert.equal(await can('user:' + other, u), false)
    assert.equal(await can('ops:ELT', hr), true)
    assert.equal(await can('ops:ELT', admin), true)
    assert.equal(await can('ops:ELT', plain), false)
    assert.equal(await can('ops:ELT', offRole), false)
    assert.equal(await can('ops:ELT', offEmp), false)
    assert.equal(await can('ops:ELT', null), false)
    assert.equal(await can('ops', hr), false)
    // a GROWBRO operator joins only ops:GROWBRO
    const gb = randomUUID()
    await q("INSERT INTO access_operator_roles(employee_id,role,active) VALUES ($1,'HR',true)", [await person(q, 'Gb Hr', [[gb, true]], true, 'GROWBRO')])
    assert.equal(await can('ops:GROWBRO', gb), true)
    assert.equal(await can('ops:ELT', gb), false)
    assert.equal(await can('ops:GROWBRO', hr), false)
    assert.equal(await can('other', hr), false)
  })
})

test('live: migration applies without Realtime and writes still succeed', { skip }, async () => {
  await sandbox(false, async q => {
    assert.equal((await q("SELECT to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL AS none"))[0].none, true)
    const emp = await person(q, 'Plain Person', [[randomUUID(), true]])
    await q('INSERT INTO onboarding_employees(employee_id,started_by) VALUES ($1,$1)', [emp])
    assert.equal((await q('SELECT count(*)::int AS n FROM onboarding_employees'))[0].n, 1)
  })
})
