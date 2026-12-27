// PURPOSE: Verify WFH/field credits, approval, punches, flags and review rules on PostgreSQL with synthetic people and coordinates.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { AccessDeniedError, resolveAuthenticatedSubject } from '../access/access.ts'
import { isWorkingDay } from '../schedule/schedule.ts'
import { FIELD_DEVICE_ID, allocateCredits, applyFieldRequest, cancelFieldRequest, decideFieldRequest, fieldDays, fieldMarks, fieldMe, listFieldPunches, listFieldRequests, readFieldSettings, recordFieldPunch, reviewFieldPunch, setFieldEnabled } from './field.ts'

const read = (path: string) => readFile(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const status = (s: number, code: string) => (e: unknown) => (e as { status?: number }).status === s && (e as { code?: string }).code === code

test('WFH and field work: credits, approval, punches, flags and review', {
  skip: !process.env.ATTENDANCE_TEST_DATABASE_URL && 'Set ATTENDANCE_TEST_DATABASE_URL for PostgreSQL test',
}, async () => {
  const pg = await import('pg')
  const schema = 'field_test_' + randomUUID().replaceAll('-', '')
  const db = new pg.default.Client({ connectionString: process.env.ATTENDANCE_TEST_DATABASE_URL })
  await db.connect()
  try {
    await db.query(`CREATE SCHEMA "${schema}"`)
    await db.query(`SET search_path TO "${schema}"`)
    for (const feature of ['access', 'leave', 'schedule', 'attendance']) {
      const dir = fileURLToPath(new URL(`../${feature}/migrations/`, import.meta.url))
      for (const f of (await readdir(dir)).filter(f => f.endsWith('.sql')).sort()) await db.query(await readFile(dir + f, 'utf8'))
    }
    const [emp, other, admin, site] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
    await db.query('INSERT INTO access_sites(id,name) VALUES ($1,$2)', [site, 'Site'])
    for (const [id, name] of [[emp, 'Field One'], [other, 'Field Two'], [admin, 'Admin']]) {
      await db.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)', [id, name])
      await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', ['issuer', id, id])
      await db.query('INSERT INTO access_employee_sites(employee_id,site_id) VALUES ($1,$2)', [id, site])
    }
    await db.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')", [admin])
    const as = (id: string) => resolveAuthenticatedSubject(db, { authProvider: 'issuer', authSubject: id, aal: 'aal1' })
    const empA = await as(emp), otherA = await as(other), adminA = await as(admin)
    const fix = (over: Record<string, unknown> = {}) => ({
      requestId: randomUUID(), action: 'IN', latitude: 12.9, longitude: 77.6, accuracyM: 10,
      fixAt: new Date().toISOString(), mock: false, ...over,
    })
    const day = (offset: number) => new Date(Date.now() + 330 * 60000 + offset * 86400000).toISOString().slice(0, 10)

    // Validation, mock and missing grant
    await assert.rejects(recordFieldPunch(db, empA, fix({ latitude: 91 })), status(400, 'invalid_request'))
    await assert.rejects(recordFieldPunch(db, empA, fix({ accuracyM: -1 })), status(400, 'invalid_request'))
    await assert.rejects(recordFieldPunch(db, empA, fix({ mock: true })), status(422, 'mock_location'))
    await assert.rejects(recordFieldPunch(db, empA, fix()), status(403, 'field_not_allowed'))

    // Only an Admin enables and allocates, and only against a management approval reference
    const boss = randomUUID()
    await db.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)', [boss, 'Boss'])
    await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', ['issuer', boss, boss])
    await db.query('INSERT INTO access_manager_reports(manager_id,report_id) VALUES ($1,$2)', [boss, emp])
    const bossA = await as(boss)
    const give = (amount: unknown, over: Record<string, unknown> = {}) => ({ kind: 'WFH', amount, reference: 'Email from Director', ...over })
    const workdays: string[] = []
    for (let i = 1; workdays.length < 5; i++) if (await isWorkingDay(db, emp, day(i))) workdays.push(day(i))
    const [d1, d2, d3, d4, d5] = workdays as [string, string, string, string, string]
    const ask = (workDate: string, over: Record<string, unknown> = {}) => ({ kind: 'WFH', workDate, note: 'Plumber visit', ...over })

    await assert.rejects(applyFieldRequest(db, empA, ask(d1)), status(403, 'not_enabled'))
    await assert.rejects(setFieldEnabled(db, empA, emp, { kind: 'WFH', enabled: true }), AccessDeniedError)
    await assert.rejects(allocateCredits(db, adminA, emp, give(2)), status(403, 'not_enabled'))
    await setFieldEnabled(db, adminA, emp, { kind: 'WFH', enabled: true })
    await assert.rejects(allocateCredits(db, bossA, other, give(2)), AccessDeniedError) // not their person
    await assert.rejects(allocateCredits(db, bossA, boss, give(2)), AccessDeniedError) // never their own
    await assert.rejects(setFieldEnabled(db, bossA, other, { kind: 'WFH', enabled: true }), AccessDeniedError)
    await assert.rejects(allocateCredits(db, adminA, emp, give(2, { reference: ' ' })), status(400, 'reference_required'))
    await assert.rejects(allocateCredits(db, adminA, emp, give(1.5)), status(400, 'invalid_amount'))
    await assert.rejects(allocateCredits(db, adminA, emp, give(-1)), status(409, 'balance_below_zero'))
    await assert.rejects(applyFieldRequest(db, empA, ask(d1)), status(409, 'no_credits'))
    await allocateCredits(db, bossA, emp, give(2)) // their reporting manager, like an Admin
    assert.deepEqual((await fieldMe(db, empA)).options, [{ kind: 'WFH', balance: 2 }])

    // Today onwards, working days, with a reason, only for an enabled option, not on a day of leave
    await assert.rejects(applyFieldRequest(db, empA, ask(day(-1))), status(400, 'date_out_of_window'))
    await assert.rejects(applyFieldRequest(db, empA, ask(day(61))), status(400, 'date_out_of_window'))
    await assert.rejects(applyFieldRequest(db, empA, ask(d1, { note: '' })), status(400, 'note_required'))
    await assert.rejects(applyFieldRequest(db, empA, ask(d1, { kind: 'FIELD' })), status(403, 'not_enabled'))
    await db.query('INSERT INTO leave_work_dates(employee_id,work_date) VALUES ($1,$2)', [emp, d5])
    await db.query("INSERT INTO leave_balances(employee_id,month_start) VALUES ($1,date_trunc('month',$2::date))", [emp, d5])
    await db.query(`INSERT INTO leave_requests(id,employee_id,month_start,work_date,status,note) VALUES ($1,$2,date_trunc('month',$3::date),$3::date,'PENDING','x')`, [randomUUID(), emp, d5])
    await assert.rejects(applyFieldRequest(db, empA, ask(d5)), status(409, 'on_leave'))

    // A pending request holds a credit; the manager decides, a stranger and the employee cannot
    const q1 = (await applyFieldRequest(db, empA, ask(d1))).id
    await assert.rejects(applyFieldRequest(db, empA, ask(d1)), status(409, 'date_already_requested'))
    const q2 = (await applyFieldRequest(db, empA, ask(d2))).id
    await assert.rejects(applyFieldRequest(db, empA, ask(d3)), status(409, 'no_credits'))
    assert.equal((await listFieldRequests(db, otherA)).length, 0)
    assert.equal((await fieldMe(db, bossA)).toDecide, 2)
    assert.ok((await listFieldRequests(db, bossA)).every(r => r.canDecide && !r.mine))
    await assert.rejects(decideFieldRequest(db, otherA, q1, { decision: 'APPROVE' }), AccessDeniedError)
    await assert.rejects(decideFieldRequest(db, empA, q1, { decision: 'APPROVE' }), status(403, 'self_decision_forbidden'))
    await assert.rejects(decideFieldRequest(db, bossA, q1, { decision: 'REJECT' }), status(400, 'reason_required'))
    await decideFieldRequest(db, bossA, q1, { decision: 'APPROVE' })
    await assert.rejects(decideFieldRequest(db, bossA, q1, { decision: 'REJECT', reason: 'No' }), status(409, 'already_decided'))

    // Reject, cancel and an Admin rejection of an approved day each give the credit back
    const balance = async () => (await readFieldSettings(db, adminA, emp)).balances.WFH
    assert.equal(await balance(), 0)
    await decideFieldRequest(db, bossA, q2, { decision: 'REJECT', reason: 'Needed in office' })
    assert.equal(await balance(), 1)
    const q3 = (await applyFieldRequest(db, empA, ask(d3))).id
    await assert.rejects(cancelFieldRequest(db, otherA, q3), status(404, 'request_not_found'))
    await cancelFieldRequest(db, empA, q3)
    assert.equal(await balance(), 1)
    await decideFieldRequest(db, adminA, q1, { decision: 'REJECT', reason: 'Plan changed' })
    assert.equal(await balance(), 2)

    // A pending request whose day has gone by frees its credit and cannot be approved
    const q4 = (await applyFieldRequest(db, empA, ask(d4))).id
    await db.query('UPDATE attendance_field_requests SET work_date=$2 WHERE id=$1', [q4, day(-1)])
    assert.equal(await balance(), 2)
    await assert.rejects(decideFieldRequest(db, bossA, q4, { decision: 'APPROVE' }), status(409, 'date_passed'))

    // Switching the option off rejects what is still ahead and returns the credits
    await decideFieldRequest(db, bossA, (await applyFieldRequest(db, empA, ask(d1))).id, { decision: 'APPROVE' })
    await applyFieldRequest(db, empA, ask(d2))
    await setFieldEnabled(db, adminA, emp, { kind: 'WFH', enabled: false })
    assert.equal(await balance(), 2)
    assert.deepEqual((await fieldMe(db, empA)).options, [])

    // Check-in opens only on an approved day
    await setFieldEnabled(db, adminA, emp, { kind: 'WFH', enabled: true })
    const q5 = (await applyFieldRequest(db, empA, ask(d1))).id
    await db.query('UPDATE attendance_field_requests SET work_date=$2 WHERE id=$1', [q5, day(0)])
    await assert.rejects(recordFieldPunch(db, empA, fix()), status(403, 'field_not_allowed'))
    await decideFieldRequest(db, bossA, q5, { decision: 'APPROVE' })
    assert.equal((await fieldMe(db, empA)).access, 'WFH')

    // Granted IN is recorded with the field device and an outbox row; retry returns the same receipt
    const first = fix()
    const r1 = await recordFieldPunch(db, empA, first)
    assert.deepEqual(r1.flags, [])
    assert.equal(r1.receipt.action, 'IN')
    const row = (await db.query('SELECT device_id FROM attendance_punches WHERE punch_id=$1', [r1.receipt.punchId])).rows[0]
    assert.equal(row.device_id, FIELD_DEVICE_ID)
    assert.equal((await db.query('SELECT 1 FROM attendance_outbox WHERE punch_id=$1', [r1.receipt.punchId])).rowCount, 1)
    assert.deepEqual(await recordFieldPunch(db, empA, first), r1)
    assert.equal((await db.query('SELECT 1 FROM attendance_field_punches')).rowCount, 1)

    // Stale + low accuracy + repeated coordinates on the OUT
    await db.query("UPDATE attendance_punches SET recorded_at = recorded_at - interval '10 minutes'")
    const out = await recordFieldPunch(db, empA, fix({ action: 'OUT', accuracyM: 300, fixAt: new Date(Date.now() - 600000).toISOString() }))
    assert.deepEqual(out.flags.sort(), ['LOW_ACCURACY', 'REPEATED_FIX', 'STALE_FIX'])

    // About 111 km away within minutes of the previous fix
    const jump = await recordFieldPunch(db, empA, fix({ latitude: 13.9 }))
    assert.deepEqual(jump.flags, ['IMPOSSIBLE_JUMP'])
    // A fix well in the future is stale too
    await db.query("UPDATE attendance_punches SET recorded_at = recorded_at - interval '10 minutes'")
    const future = await recordFieldPunch(db, empA, fix({ action: 'OUT', latitude: 13.9, longitude: 70, fixAt: new Date(Date.now() + 60000).toISOString() }))
    assert.ok(future.flags.includes('STALE_FIX'))

    // Visibility: employee sees own, admin sees all. Two days, since backdated punches cross IST midnight.
    const recent = { from: day(-1), to: day(0) }
    // An attended day cannot be refunded
    await assert.rejects(decideFieldRequest(db, adminA, q5, { decision: 'REJECT', reason: 'x' }), status(409, 'already_attended'))
    const allow = (id: string) => db.query(`INSERT INTO attendance_field_requests(id,batch_id,employee_id,kind,work_date,note,status) VALUES ($1,$1,$2,'FIELD',$3,'x','APPROVED')`, [randomUUID(), id, day(0)])
    await allow(other)
    await recordFieldPunch(db, otherA, fix({ latitude: 20 }))
    const mine = await listFieldPunches(db, empA, recent)
    assert.equal(mine.length, 4)
    assert.ok(mine.every(p => p.employeeId === emp && p.displayName === 'Field One'))
    assert.equal((await listFieldPunches(db, otherA, recent)).length, 1)
    assert.equal((await listFieldPunches(db, adminA, recent)).length, 5)
    await assert.rejects(listFieldPunches(db, adminA, { from: day(-70), to: day(0) }), status(400, 'invalid_request'))

    // Companies: a GROWBRO admin neither sees nor reviews nor changes ELT field work, and the reverse
    const [gbEmp, gbAdmin] = [randomUUID(), randomUUID()]
    for (const [id, name] of [[gbEmp, 'Gb Field'], [gbAdmin, 'Gb Admin']]) {
      await db.query("INSERT INTO access_employees(id,display_name,company) VALUES ($1,$2,'GROWBRO')", [id, name])
      await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', ['issuer', id, id])
      await db.query('INSERT INTO access_employee_sites(employee_id,site_id) VALUES ($1,$2)', [id, site])
    }
    await db.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')", [gbAdmin])
    const gbEmpA = await as(gbEmp), gbAdminA = await as(gbAdmin)
    await assert.rejects(setFieldEnabled(db, adminA, gbEmp, { kind: 'FIELD', enabled: true }), status(404, 'unknown_employee'))
    await assert.rejects(readFieldSettings(db, gbAdminA, emp), status(404, 'unknown_employee'))
    await allow(gbEmp)
    const gbPunch = (await recordFieldPunch(db, gbEmpA, fix())).receipt.punchId
    assert.equal((await listFieldPunches(db, adminA, recent)).length, 5)
    assert.deepEqual((await listFieldPunches(db, gbAdminA, recent)).map(p => p.employeeId), [gbEmp])
    assert.ok((await listFieldRequests(db, gbAdminA)).every(r => r.employeeId === gbEmp))
    await assert.rejects(decideFieldRequest(db, gbAdminA, q5, { decision: 'REJECT', reason: 'cross' }), AccessDeniedError)
    await assert.rejects(reviewFieldPunch(db, adminA, gbPunch, 'cross'), status(404, 'unknown_punch'))
    await assert.rejects(reviewFieldPunch(db, gbAdminA, mine[0]!.punchId, 'cross'), status(404, 'unknown_punch'))

    // Review: admin only, note required
    const id = mine[0]!.punchId
    await assert.rejects(reviewFieldPunch(db, empA, id, 'ok'), AccessDeniedError)
    await assert.rejects(reviewFieldPunch(db, adminA, id, ''), status(400, 'invalid_request'))
    await assert.rejects(reviewFieldPunch(db, adminA, id, 'x'.repeat(501)), status(400, 'invalid_request'))
    assert.deepEqual(await reviewFieldPunch(db, adminA, id, 'Checked with manager'), { ok: true })
    assert.ok((await listFieldPunches(db, empA, recent)).find(p => p.punchId === id)!.reviewedAt)

    // Without an approval for today, no punch; the old work type no longer opens it
    await db.query("UPDATE attendance_field_requests SET status = 'CANCELLED' WHERE employee_id = $1", [other])
    await db.query("UPDATE access_employees SET work_type = 'WFH' WHERE id = $1", [other])
    await assert.rejects(recordFieldPunch(db, otherA, fix({ action: 'OUT' })), status(403, 'field_not_allowed'))
    await allow(other)
    await db.query("UPDATE attendance_punches SET recorded_at = recorded_at - interval '10 minutes'")
    assert.equal((await recordFieldPunch(db, otherA, fix({ action: 'OUT' }))).receipt.action, 'OUT')
    // Browser location is flagged for review; a non-boolean is refused
    await assert.rejects(recordFieldPunch(db, otherA, fix({ browser: 'yes' })), status(400, 'invalid_request'))
    assert.ok((await recordFieldPunch(db, otherA, fix({ action: 'IN', browser: true }))).flags.includes('BROWSER_LOCATION'))

    // Two sessions cannot spend the same last credit
    await db.query("UPDATE attendance_field_requests SET status = 'CANCELLED' WHERE employee_id = $1 AND work_date > $2", [emp, day(0)])
    const extra = 1 - await balance()
    if (extra) await allocateCredits(db, adminA, emp, give(extra))
    assert.equal(await balance(), 1)
    const second = new pg.default.Client({ connectionString: process.env.ATTENDANCE_TEST_DATABASE_URL })
    await second.connect()
    try {
      await second.query(`SET search_path TO "${schema}"`)
      const inTx = async (client: typeof db, workDate: string) => {
        await client.query('BEGIN')
        try { await applyFieldRequest(client, empA, ask(workDate)); await client.query('COMMIT'); return 'ok' }
        catch (e) { await client.query('ROLLBACK'); return (e as { code?: string }).code }
      }
      assert.deepEqual((await Promise.all([inTx(db, d2), inTx(second, d3)])).sort(), ['no_credits', 'ok'])
    } finally { await second.end() }

    // Several days in one application; the Admin decides day by day and approving needs no words
    await allocateCredits(db, adminA, emp, give(8))
    const ahead = async (from: number, n: number) => { const out: string[] = []; for (let i = from; out.length < n; i++) if (await isWorkingDay(db, emp, day(i))) out.push(day(i)); return out }
    const [m1, m2, m3, m4, n1, n2] = await ahead(12, 6) as [string, string, string, string, string, string]
    let sunday = ''
    for (let i = 12; !sunday; i++) if (new Date(day(i) + 'T00:00:00Z').getUTCDay() === 0) sunday = day(i)
    const dates = (r: { days: { date: string }[] }) => r.days.map(d => d.date)
    const calendar = await fieldDays(db, empA)
    assert.equal(calendar.length, 61)
    assert.equal(calendar.find(d => d.date === sunday)?.state, 'off')
    assert.equal(calendar.find(d => d.date === m1)?.state, 'open')
    const credits = await balance()
    await assert.rejects(applyFieldRequest(db, empA, { kind: 'WFH', workDates: [], note: 'x' }), status(400, 'invalid_request'))
    await assert.rejects(applyFieldRequest(db, empA, { kind: 'WFH', workDates: [m1, sunday], note: 'x' }), status(400, 'not_working_day'))
    await assert.rejects(applyFieldRequest(db, empA, { kind: 'WFH', workDates: [m1, day(61)], note: 'x' }), status(400, 'date_out_of_window'))
    assert.equal(await balance(), credits)
    const batch = (await applyFieldRequest(db, empA, { kind: 'WFH', workDates: [m4, m1, m2, m3, m2], note: 'Exams' })).id
    assert.equal(await balance(), credits - 4)
    assert.equal((await fieldDays(db, empA)).find(d => d.date === m1)?.state, 'requested')
    await assert.rejects(applyFieldRequest(db, empA, { kind: 'WFH', workDates: [m3, n1], note: 'x' }), status(409, 'date_already_requested'))
    const waiting = (await listFieldRequests(db, empA)).find(r => r.id === batch)!
    assert.deepEqual([waiting.status, dates(waiting)], ['PENDING', [m1, m2, m3, m4]])
    // It waits for the reporting manager only: not in the Admin's queue, and the Admin cannot decide it (the override can).
    assert.equal((await listFieldRequests(db, adminA, 'pending')).some(r => r.id === batch), false)
    await assert.rejects(decideFieldRequest(db, adminA, batch, { decision: 'APPROVE' }), AccessDeniedError)
    assert.equal((await listFieldRequests(db, bossA, 'pending')).find(r => r.id === batch)?.canDecide, true)
    assert.equal((await listFieldRequests(db, empA, 'history')).some(r => r.id === batch), false)
    await assert.rejects(listFieldRequests(db, empA, 'all' as 'open'), status(400, 'invalid_request'))
    await assert.rejects(decideFieldRequest(db, bossA, batch, { decision: 'APPROVE', skip: [m3] }), status(400, 'reason_required'))
    await assert.rejects(decideFieldRequest(db, bossA, batch, { decision: 'APPROVE', skip: [n1] }), status(400, 'invalid_request'))
    await assert.rejects(decideFieldRequest(db, bossA, batch, { decision: 'APPROVE', skip: [m1, m2, m3, m4] }), status(400, 'invalid_request'))
    await decideFieldRequest(db, bossA, batch, { decision: 'APPROVE', skip: [m3], reason: 'Team demo that day' })
    const decided = (await listFieldRequests(db, empA)).find(r => r.id === batch)!
    assert.deepEqual([decided.status, decided.reason, decided.days.map(d => d.status)], ['PARTIAL', 'Team demo that day', ['APPROVED', 'APPROVED', 'REJECTED', 'APPROVED']])
    assert.equal(await balance(), credits - 3)
    assert.equal((await listFieldRequests(db, adminA, 'pending')).some(r => r.id === batch), false)
    await assert.rejects(decideFieldRequest(db, bossA, batch, { decision: 'APPROVE' }), status(409, 'already_decided'))
    // The Admin may take back one approved day; the rest stay
    await decideFieldRequest(db, adminA, batch, { decision: 'REJECT', dates: [m4], reason: 'Plans changed' })
    assert.deepEqual((await listFieldRequests(db, empA)).find(r => r.id === batch)!.days.map(d => d.status), ['APPROVED', 'APPROVED', 'REJECTED', 'REJECTED'])
    assert.equal(await balance(), credits - 2)
    // Once its days and decision are old, it moves to History
    await db.query("UPDATE attendance_field_requests SET work_date = work_date - 40, decided_at = now() - interval '5 days' WHERE batch_id = $1", [batch])
    assert.equal((await listFieldRequests(db, empA)).some(r => r.id === batch), false)
    assert.equal((await listFieldRequests(db, empA, 'history')).some(r => r.id === batch), true)
    // Reject all, and cancel all
    const two = (await applyFieldRequest(db, empA, { kind: 'WFH', workDates: [n1, n2], note: 'Trip' })).id
    await assert.rejects(decideFieldRequest(db, bossA, two, { decision: 'REJECT' }), status(400, 'reason_required'))
    await decideFieldRequest(db, bossA, two, { decision: 'REJECT', reason: 'Busy week' })
    assert.equal((await listFieldRequests(db, empA)).find(r => r.id === two)!.status, 'REJECTED')
    assert.equal(await balance(), credits - 2)
    const three = (await applyFieldRequest(db, empA, { kind: 'WFH', workDates: [n1, n2], note: 'Trip' })).id
    await cancelFieldRequest(db, empA, three)
    assert.equal((await listFieldRequests(db, empA)).some(r => r.id === three), false)
    assert.equal(await balance(), credits - 2)

    // Badge data: approved days only, an operator sees the company, an employee only themselves.
    const four = (await applyFieldRequest(db, empA, { kind: 'WFH', workDates: [n1], note: 'Marks' })).id
    assert.deepEqual(await fieldMarks(db, adminA, { from: n1, to: n2 }), { marks: {}, halves: {} })
    await decideFieldRequest(db, bossA, four, { decision: 'APPROVE' })
    assert.deepEqual(await fieldMarks(db, adminA, { from: n1, to: n2 }), { marks: { [empA.employeeId]: { [n1]: 'WFH' } }, halves: {} })
    assert.deepEqual(await fieldMarks(db, empA, { from: n1 }), { marks: { [empA.employeeId]: { [n1]: 'WFH' } }, halves: {} })
    // Admin History: the approved request (a day still ahead) is findable there; the pending queue no longer lists it.
    assert.equal((await listFieldRequests(db, adminA, 'decided')).some(r => r.id === four), true)
    assert.equal((await listFieldRequests(db, adminA, 'pending')).some(r => r.id === four), false)
    // A request made without a portion is a whole day
    assert.deepEqual((await listFieldRequests(db, empA)).find(r => r.id === four)!.days.map(d => d.portion), ['FULL'])

    // Half days: first half (morning) or second half (afternoon), half a credit each, whole days unchanged.
    // A fresh employee keeps the credit sums easy to follow.
    const half = randomUUID()
    await db.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)', [half, 'Half Day'])
    await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', ['issuer', half, half])
    await db.query('INSERT INTO access_employee_sites(employee_id,site_id) VALUES ($1,$2)', [half, site])
    const halfA = await as(half)
    await setFieldEnabled(db, adminA, half, { kind: 'WFH', enabled: true })
    await allocateCredits(db, adminA, half, give(3))
    const left = async () => (await readFieldSettings(db, adminA, half)).balances.WFH
    const open: string[] = []
    for (let i = 40; open.length < 8; i++) if (await isWorkingDay(db, half, day(i))) open.push(day(i))
    const [h1, h2, h3, h4, h5, h6, h7] = open as [string, string, string, string, string, string, string]
    const part = (workDates: string[], portion: unknown) => ({ kind: 'WFH', workDates, portion, note: 'Half day' })
    const portions = async (id: string) => (await listFieldRequests(db, halfA)).find(r => r.id === id)!.days.map(d => d.portion)

    await assert.rejects(applyFieldRequest(db, halfA, part([h1], 'MORNING')), status(400, 'invalid_portion'))
    await assert.rejects(applyFieldRequest(db, halfA, part([h1], null)), status(400, 'invalid_portion'))
    const morning = (await applyFieldRequest(db, halfA, part([h1], 'FIRST_HALF'))).id
    assert.equal(await left(), 2.5)
    assert.deepEqual(await portions(morning), ['FIRST_HALF'])
    const afternoons = (await applyFieldRequest(db, halfA, part([h2, h3], 'SECOND_HALF'))).id
    assert.equal(await left(), 1.5)
    assert.deepEqual(await portions(afternoons), ['SECOND_HALF', 'SECOND_HALF'])
    assert.deepEqual((await fieldMe(db, halfA)).options, [{ kind: 'WFH', balance: 1.5 }])
    // One request per date, whichever portion: both halves of a day are just a whole day
    await assert.rejects(applyFieldRequest(db, halfA, part([h1], 'SECOND_HALF')), status(409, 'date_already_requested'))
    await assert.rejects(applyFieldRequest(db, halfA, part([h1], 'FULL')), status(409, 'date_already_requested'))
    // Leave: half-day leave blocks only its own half
    await db.query('INSERT INTO leave_work_dates(employee_id,work_date) VALUES ($1,$2)', [half, h4])
    await db.query("INSERT INTO leave_balances(employee_id,month_start) VALUES ($1,date_trunc('month',$2::date)) ON CONFLICT DO NOTHING", [half, h4])
    await db.query(`INSERT INTO leave_requests(id,employee_id,month_start,work_date,status,note,leave_type,portion) VALUES ($1,$2,date_trunc('month',$3::date),$3::date,'PENDING','x','PAID','FIRST_HALF')`, [randomUUID(), half, h4])
    await assert.rejects(applyFieldRequest(db, halfA, part([h4], 'FIRST_HALF')), status(409, 'on_leave'))
    assert.equal(await left(), 1.5)
    await applyFieldRequest(db, halfA, part([h4], 'SECOND_HALF'))
    assert.equal(await left(), 1)
    // Credits: a whole day needs a whole credit, a half day half of one
    await assert.rejects(applyFieldRequest(db, halfA, part([h5, h6], 'FULL')), status(409, 'no_credits'))
    await applyFieldRequest(db, halfA, part([h5, h6], 'SECOND_HALF'))
    assert.equal(await left(), 0)
    await assert.rejects(applyFieldRequest(db, halfA, part([h7], 'FIRST_HALF')), status(409, 'no_credits'))
    // Rejecting or cancelling a half day gives back half a credit
    await decideFieldRequest(db, adminA, morning, { decision: 'REJECT', reason: 'Needed in office' })
    assert.equal(await left(), 0.5)
    await cancelFieldRequest(db, halfA, afternoons)
    assert.equal(await left(), 1.5)
    // An approved half day for today opens the app check-in and reports its portion
    const today = (await applyFieldRequest(db, halfA, part([h1], 'FIRST_HALF'))).id
    await db.query('UPDATE attendance_field_requests SET work_date = $2 WHERE batch_id = $1', [today, day(0)])
    assert.deepEqual([(await fieldMe(db, halfA)).access, (await fieldMe(db, halfA)).portion], [null, null])
    await decideFieldRequest(db, adminA, today, { decision: 'APPROVE' })
    assert.deepEqual([(await fieldMe(db, halfA)).access, (await fieldMe(db, halfA)).portion], ['WFH', 'FIRST_HALF'])
    assert.equal((await recordFieldPunch(db, halfA, fix())).receipt.action, 'IN')
    // Markers: every approved day is marked; only half days are listed under `halves`
    const marked = await fieldMarks(db, adminA, { from: day(0), to: day(0) })
    assert.equal(marked.marks[half]?.[day(0)], 'WFH')
    assert.equal(marked.marks[emp]?.[day(0)], 'WFH')
    assert.deepEqual(marked.halves, { [half]: { [day(0)]: 'FIRST_HALF' } })

    // Mixed modes in one application: each day has its own portion; credits are the sum (1 + 0.5 + 0.5 = 2).
    const mixer = async (name: string, role?: string, company?: string) => {
      const id = randomUUID()
      await db.query('INSERT INTO access_employees(id,display_name,company) VALUES ($1,$2,$3)', [id, name, company ?? 'ELT'])
      await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', ['issuer', id, id])
      await db.query('INSERT INTO access_employee_sites(employee_id,site_id) VALUES ($1,$2)', [id, site])
      if (role) await db.query('INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,$2)', [id, role])
      return id
    }
    const mix = await mixer('Mixed Modes'), mixA = await as(mix)
    await setFieldEnabled(db, adminA, mix, { kind: 'WFH', enabled: true })
    await allocateCredits(db, adminA, mix, give(3))
    const mixLeft = async () => (await readFieldSettings(db, adminA, mix)).balances.WFH
    const free: string[] = []
    for (let i = 3; free.length < 8; i++) if (await isWorkingDay(db, mix, day(i))) free.push(day(i))
    const [x1, x2, x3, x4, x5, x6, x7, x8] = free as [string, string, string, string, string, string, string, string]
    const modes = (...d: [string, string][]) => ({ kind: 'WFH', note: 'Mixed', days: d.map(([date, portion]) => ({ date, portion })) })
    await assert.rejects(applyFieldRequest(db, mixA, modes([x1, 'FULL'], [x1, 'FIRST_HALF'])), status(400, 'duplicate_date'))
    await assert.rejects(applyFieldRequest(db, mixA, modes([x1, 'MORNING'])), status(400, 'invalid_portion'))
    const mixed = (await applyFieldRequest(db, mixA, modes([x3, 'SECOND_HALF'], [x1, 'FULL'], [x2, 'FIRST_HALF']))).id
    assert.equal(await mixLeft(), 1)
    assert.deepEqual((await listFieldRequests(db, mixA)).find(r => r.id === mixed)!.days.map(d => [d.date, d.portion]),
      [[x1, 'FULL'], [x2, 'FIRST_HALF'], [x3, 'SECOND_HALF']])
    // Over the balance with halves: 1 left, a whole day plus a half needs 1.5
    await assert.rejects(applyFieldRequest(db, mixA, modes([x4, 'FULL'], [x5, 'FIRST_HALF'])), status(409, 'no_credits'))
    await applyFieldRequest(db, mixA, modes([x4, 'FIRST_HALF'], [x5, 'SECOND_HALF']))
    assert.equal(await mixLeft(), 0)
    // The old body (workDates + one portion) still works
    await allocateCredits(db, adminA, mix, give(2))
    await applyFieldRequest(db, mixA, { kind: 'WFH', workDates: [x6], portion: 'FIRST_HALF', note: 'Old body' })
    assert.equal(await mixLeft(), 1.5)

    // Acting for someone: Admin only, same company, reason required, approved at once, credits used
    const hr = await mixer('HR Person', 'HR'), hrA = await resolveAuthenticatedSubject(db, { authProvider: 'issuer', authSubject: hr, aal: 'aal2' })
    const stranger = await mixer('Other Company', undefined, 'GROWBRO')
    const behalf = (over: Record<string, unknown> = {}) => ({ ...modes([x7, 'FULL'], [x8, 'SECOND_HALF']), forEmployeeId: mix, reason: 'Left a message with the manager', ...over })
    await assert.rejects(applyFieldRequest(db, hrA, behalf()), status(403, 'admin_only'))
    await assert.rejects(applyFieldRequest(db, mixA, behalf()), status(403, 'admin_only'))
    await assert.rejects(applyFieldRequest(db, adminA, behalf({ reason: ' ' })), status(400, 'reason_required'))
    await assert.rejects(applyFieldRequest(db, adminA, behalf({ forEmployeeId: stranger })), AccessDeniedError)
    await assert.rejects(applyFieldRequest(db, adminA, behalf({ forEmployeeId: adminA.employeeId })), status(403, 'self_decision_forbidden'))
    const done = (await applyFieldRequest(db, adminA, behalf())).id
    assert.equal(await mixLeft(), 0)
    const [filed] = (await listFieldRequests(db, adminA, 'decided')).filter(r => r.id === done)
    assert.deepEqual([filed!.employeeId, filed!.status, filed!.decidedBy, filed!.reason], [mix, 'APPROVED', 'Admin', 'Left a message with the manager'])
    // No date window for the Admin, but still no duplicates and no credits from nowhere
    await allocateCredits(db, adminA, mix, give(1))
    await assert.rejects(applyFieldRequest(db, adminA, behalf({ ...modes([x7, 'FIRST_HALF']) })), status(409, 'date_already_requested'))
    const past: string[] = []
    for (let i = 1; past.length < 1; i++) if (await isWorkingDay(db, mix, day(-i))) past.push(day(-i))
    await applyFieldRequest(db, adminA, behalf({ ...modes([past[0]!, 'FULL']) }))
    assert.equal(await mixLeft(), 0)
    // The calendar of another person is for the Admin only
    assert.equal((await fieldDays(db, adminA, mix)).length, 271)
    await assert.rejects(fieldDays(db, hrA, mix), AccessDeniedError)
  } finally {
    await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {})
    await db.end()
  }
})
