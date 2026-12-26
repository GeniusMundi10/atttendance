// PURPOSE: An Admin (or, for leave and corrections, the reporting manager) overrides decided leave, corrections and work from home days through the real HTTP routes: who may, balances, and the change history.
import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { exportJWK, SignJWT } from 'jose'
import { startDatabase } from './database.ts'
import { api } from '../platform/api.ts'
import { database } from '../platform/db.ts'
import { migrate } from '../scripts/migrate.ts'
import { leaveHttp } from '../features/leave/http.ts'
import { POST as leaveOverride } from '../apps/web/app/api/leave/requests/[id]/override/route.ts'

test('an Admin overrides any decided day, a reporting manager those of their own people; nobody else can', async t => {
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

  const [admin, otherAdmin, hr, manager, emp, stranger] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()]
  for (const id of [admin, otherAdmin, hr, manager, emp, stranger]) {
    await pool.query('INSERT INTO access_employees(id,display_name,company) VALUES ($1,$2,$3)', [id, 'Person', id === otherAdmin ? 'GROWBRO' : 'ELT'])
    await pool.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', [issuer, id, id])
  }
  await pool.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN'),($2,'ADMIN'),($3,'HR')", [admin, otherAdmin, hr])
  await pool.query('INSERT INTO access_manager_reports(manager_id,report_id) VALUES ($1,$2)', [manager, emp])

  async function call(as: string, path: string, body?: unknown) {
    const token = await new SignJWT({ role: 'authenticated', aal: 'aal2' }).setProtectedHeader({ alg: 'ES256', kid: 'portal' })
      .setIssuer(issuer).setAudience('authenticated').setSubject(as).setExpirationTime('5m').sign(keys.privateKey)
    const request = new Request('http://portal.invalid/api/' + path, { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' } })
    const parts = path.split('?')[0]!.split('/')
    const response = parts[0] !== 'leave' ? await api(request, parts)
      : parts[3] === 'override' ? await leaveOverride(request, { params: Promise.resolve({ id: parts[2]! }) }) : await leaveHttp(request, 'requests')
    return { status: response.status, data: await response.json() as any }
  }
  const outsiders = async (path: string, body: Record<string, unknown>, who4 = [emp, stranger, hr, otherAdmin]) => {
    for (const who of who4) assert.equal((await call(who, path, body)).status, 403)
    assert.equal((await call(admin, path, { ...body, reason: ' ' })).status, 400)
  }
  const is = (r: { status: number, data: any }, status: number, code?: string) => assert.deepEqual([r.status, r.data.error], [status, code])

  // Three working days (Mon–Wed) of a month well in the past: every date window is over.
  const days = ['2026-03-09', '2026-03-10', '2026-03-11'] as const, [d1, d2, d3] = days
  await pool.query("DELETE FROM schedule_holidays WHERE holiday_date BETWEEN '2026-03-01' AND '2026-03-31'")

  await t.test('leave: one day of an approved batch, type and balance', async () => {
    const filed = await call(admin, 'leave/requests', { forEmployeeId: emp, reason: 'Told us by phone', days: days.map((date, i) => ({ date, leaveType: i ? 'UNPAID' : 'PAID', portion: 'FULL' })) })
    assert.equal(filed.status, 201)
    const list = async () => Object.fromEntries((await call(admin, 'leave/requests?employeeId=' + emp)).data.requests.map((r: any) => [r.workDate, r]))
    const used = async () => Number((await pool.query("SELECT used FROM leave_balances WHERE employee_id=$1 AND month_start='2026-03-01'", [emp])).rows[0].used)
    const at = async (d: string) => `leave/requests/${(await list())[d].id}/override`
    await outsiders(await at(d1), { decision: 'REJECT', reason: 'x' })
    assert.equal(await used(), 1)
    is(await call(admin, await at(d2), { decision: 'APPROVE', leaveType: 'PAID', reason: 'Swap' }), 409, 'no_paid_day_available')
    is(await call(admin, await at(d1), { decision: 'APPROVE', reason: 'Again' }), 409, 'already_decided')
    is(await call(admin, await at(d1), { decision: 'APPROVE', leaveType: 'SHORT', reason: 'No' }), 400, 'invalid_leave_type')
    is(await call(admin, await at(d1), { decision: 'REJECT', reason: 'Was at work' }), 200)
    assert.equal(await used(), 0)
    const after = await list()
    assert.deepEqual(days.map(d => after[d].status), ['REJECTED', 'APPROVED', 'APPROVED'])
    assert.equal(after[d2].batchId, after[d3].batchId)
    assert.equal(after[d1].batchId, null)
    // The freed paid day can go to another day; then the first one no longer fits as paid, only as unpaid.
    is(await call(admin, await at(d2), { decision: 'APPROVE', leaveType: 'PAID', reason: 'Use the paid day' }), 200)
    assert.equal(await used(), 1)
    is(await call(admin, await at(d1), { decision: 'APPROVE', reason: 'Back' }), 409, 'no_paid_day_available')
    is(await call(manager, await at(d1), { decision: 'APPROVE', leaveType: 'UNPAID', reason: 'Back' }), 200)
    assert.deepEqual([(await list())[d1].status, (await list())[d1].leaveType, await used()], ['APPROVED', 'UNPAID', 1])
  })

  await t.test('corrections: reject, bring back and change the times of an approved date', async () => {
    const filed = await call(admin, 'corrections/requests', { forEmployeeId: emp, reason: 'Kiosk was down', days: [{ date: d1, proposedIn: d1 + 'T04:00:00Z', proposedOut: d1 + 'T13:00:00Z' }] })
    let day = filed.data.days[0]
    const path = `corrections/days/${day.dayId}/override`
    const send = async (body: Record<string, unknown>) => { const r = await call(admin, path, { expectedRevision: day.revision, reason: 'Checked', ...body }); if (r.status === 200) day = r.data.day; return r }
    await outsiders(path, { decision: 'REJECT', reason: 'x', expectedRevision: day.revision })
    is(await send({ decision: 'APPROVE' }), 409, 'already_decided')
    is(await send({ decision: 'APPROVE', proposedIn: d1 + 'T14:00:00Z' }), 400, 'invalid_proposed_order')
    is(await send({ decision: 'APPROVE', proposedOut: d1 + 'T12:30:00Z' }), 200)
    assert.deepEqual([day.proposedIn, day.proposedOut, day.status], [d1 + 'T04:00:00.000Z', d1 + 'T12:30:00.000Z', 'APPROVED'])
    is(await send({ decision: 'REJECT', expectedRevision: 1 }), 409, 'stale_correction_revision')
    const byManager = await call(manager, path, { decision: 'APPROVE', proposedOut: d1 + 'T12:40:00Z', reason: 'Saw them', expectedRevision: day.revision })
    assert.equal(byManager.status, 200); day = byManager.data.day
    is(await send({ decision: 'REJECT' }), 200)
    is(await send({ decision: 'APPROVE' }), 200)
    is(await send({ decision: 'REJECT' }), 200)
    await call(admin, 'corrections/requests', { forEmployeeId: emp, reason: 'Second', days: [{ date: d1, proposedIn: d1 + 'T04:10:00Z' }] })
    is(await send({ decision: 'APPROVE' }), 409, 'correction_date_unavailable')
  })

  await t.test('work from home: switched off, no credits, past days', async () => {
    const [w1, w2] = ['2026-03-12', '2026-03-13']
    is(await call(admin, 'field/requests', { kind: 'WFH', days: [{ date: d2, portion: 'FULL' }], note: 'x', forEmployeeId: emp, reason: 'x' }), 409, 'on_leave')
    const filed = await call(admin, 'field/requests', { kind: 'WFH', days: [{ date: w1, portion: 'FULL' }, { date: w2, portion: 'FIRST_HALF' }], note: 'Rain', forEmployeeId: emp, reason: 'Agreed on call' })
    assert.equal(filed.status, 200)
    const left = async () => (await call(admin, 'field/employees/' + emp)).data.balances.WFH
    assert.equal(await left(), -1.5)
    const path = `field/requests/${filed.data.id}/override`
    await outsiders(path, { date: w1, decision: 'REJECT', reason: 'x' })
    is(await call(admin, path, { date: w1, decision: 'REJECT', reason: 'Came to the office' }), 200)
    is(await call(admin, path, { date: w1, decision: 'REJECT', reason: 'Twice' }), 409, 'already_decided')
    assert.equal(await left(), -0.5)
    for (const who of [emp, stranger, hr, otherAdmin]) assert.equal((await call(who, 'field/requests?scope=person&employeeId=' + emp)).status, 403)
    const [request] = (await call(admin, 'field/requests?scope=person&employeeId=' + emp)).data.requests
    assert.deepEqual(request.days.map((d: any) => d.status), ['REJECTED', 'APPROVED'])
    is(await call(admin, path, { date: w1, decision: 'APPROVE', reason: 'Sorry, home after all' }), 200)
    // Their reporting manager does the same for them, and for nobody else.
    is(await call(manager, path, { date: w1, decision: 'REJECT', reason: 'Was in after all' }), 200)
    is(await call(manager, path, { date: w1, decision: 'APPROVE', reason: 'My mistake' }), 200)
    is(await call(manager, 'field/requests', { kind: 'WFH', days: [{ date: w1, portion: 'FULL' }], note: 'x', forEmployeeId: stranger, reason: 'x' }), 403, 'admin_only')
    // Adding credits works while the balance is below zero.
    is(await call(admin, `field/employees/${emp}/enabled`, { kind: 'WFH', enabled: true }), 200)
    is(await call(admin, `field/employees/${emp}/credits`, { kind: 'WFH', amount: 1, reference: 'Mail' }), 200)
    assert.equal(await left(), -0.5)
  })

  await t.test('never for oneself, and every override is in the change history', async () => {
    const own = randomUUID()
    await pool.query("INSERT INTO attendance_field_requests(id,batch_id,employee_id,kind,work_date,note) VALUES ($1,$1,$2,'WFH','2026-03-12','x')", [own, admin])
    is(await call(admin, `field/requests/${own}/override`, { date: '2026-03-12', decision: 'APPROVE', reason: 'Me' }), 403, 'self_decision_forbidden')
    const log = (await pool.query("SELECT action,count(*)::int AS n FROM access_employee_audit WHERE employee_id=$1 AND actor_employee_id=$2 AND action LIKE 'override.%' GROUP BY 1 ORDER BY 1", [emp, admin])).rows
    assert.deepEqual(log.map(r => [r.action, r.n]), [['override.correction', 4], ['override.field', 2], ['override.leave', 2]])
  })
})
