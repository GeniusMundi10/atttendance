// PURPOSE: Verify field punches, flags, grants and review rules on PostgreSQL with synthetic people and coordinates.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { AccessDeniedError, resolveAuthenticatedSubject } from '../access/access.ts'
import { FIELD_DEVICE_ID, createGrant, fieldAccess, listFieldPunches, listGrants, recordFieldPunch, reviewFieldPunch, revokeGrant } from './field.ts'

const read = (path: string) => readFile(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const status = (s: number, code: string) => (e: unknown) => (e as { status?: number }).status === s && (e as { code?: string }).code === code

test('field attendance: grants, punches, flags and review', {
  skip: !process.env.ATTENDANCE_TEST_DATABASE_URL && 'Set ATTENDANCE_TEST_DATABASE_URL for PostgreSQL test',
}, async () => {
  const pg = await import('pg')
  const schema = 'field_test_' + randomUUID().replaceAll('-', '')
  const db = new pg.default.Client({ connectionString: process.env.ATTENDANCE_TEST_DATABASE_URL })
  await db.connect()
  try {
    await db.query(`CREATE SCHEMA "${schema}"`)
    await db.query(`SET search_path TO "${schema}"`)
    for (const f of ['001_access', '002_employee_code', '003_signup_requests', '004_profile', '005_job_title', '006_employee_admin', '009_company']) await db.query(await read(`../access/migrations/${f}.sql`))
    for (const f of ['001_punches', '002_whatsapp_retry', '003_field']) await db.query(await read(`./migrations/${f}.sql`))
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

    // Only admins manage grants
    await assert.rejects(createGrant(db, empA, { employeeId: emp, startsOn: day(0), endsOn: day(1) }), AccessDeniedError)
    await assert.rejects(createGrant(db, adminA, { employeeId: emp, startsOn: day(1), endsOn: day(0) }), status(400, 'invalid_request'))
    await assert.rejects(createGrant(db, adminA, { employeeId: emp, startsOn: day(0), endsOn: day(400) }), status(400, 'invalid_request'))
    const grant = await createGrant(db, adminA, { employeeId: emp, startsOn: day(0), endsOn: day(1) })
    assert.equal((await listGrants(db, adminA)).length, 1)
    await assert.rejects(listGrants(db, empA), AccessDeniedError)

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

    // Visibility: employee sees own, admin sees all
    await db.query('UPDATE attendance_field_grants SET revoked_at = NULL')
    await createGrant(db, adminA, { employeeId: other, startsOn: day(0), endsOn: day(0) })
    await recordFieldPunch(db, otherA, fix({ latitude: 20 }))
    const mine = await listFieldPunches(db, empA, {})
    assert.equal(mine.length, 4)
    assert.ok(mine.every(p => p.employeeId === emp && p.displayName === 'Field One'))
    assert.equal((await listFieldPunches(db, otherA, {})).length, 1)
    assert.equal((await listFieldPunches(db, adminA, {})).length, 5)
    await assert.rejects(listFieldPunches(db, adminA, { from: day(-70), to: day(0) }), status(400, 'invalid_request'))

    // Companies: a GROWBRO admin neither sees nor reviews nor grants ELT field work, and the reverse
    const [gbEmp, gbAdmin] = [randomUUID(), randomUUID()]
    for (const [id, name] of [[gbEmp, 'Gb Field'], [gbAdmin, 'Gb Admin']]) {
      await db.query("INSERT INTO access_employees(id,display_name,company) VALUES ($1,$2,'GROWBRO')", [id, name])
      await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', ['issuer', id, id])
      await db.query('INSERT INTO access_employee_sites(employee_id,site_id) VALUES ($1,$2)', [id, site])
    }
    await db.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')", [gbAdmin])
    const gbEmpA = await as(gbEmp), gbAdminA = await as(gbAdmin)
    await assert.rejects(createGrant(db, adminA, { employeeId: gbEmp, startsOn: day(0), endsOn: day(0) }), status(404, 'unknown_employee'))
    await assert.rejects(createGrant(db, gbAdminA, { employeeId: emp, startsOn: day(0), endsOn: day(0) }), status(404, 'unknown_employee'))
    const gbGrant = await createGrant(db, gbAdminA, { employeeId: gbEmp, startsOn: day(0), endsOn: day(0) })
    const gbPunch = (await recordFieldPunch(db, gbEmpA, fix())).receipt.punchId
    assert.equal((await listFieldPunches(db, adminA, {})).length, 5)
    assert.deepEqual((await listFieldPunches(db, gbAdminA, {})).map(p => p.employeeId), [gbEmp])
    assert.deepEqual((await listGrants(db, gbAdminA)).map(g => g.employeeId), [gbEmp])
    assert.ok((await listGrants(db, adminA)).every(g => g.employeeId !== gbEmp))
    await assert.rejects(reviewFieldPunch(db, adminA, gbPunch, 'cross'), status(404, 'unknown_punch'))
    await assert.rejects(reviewFieldPunch(db, gbAdminA, mine[0]!.punchId, 'cross'), status(404, 'unknown_punch'))
    await assert.rejects(revokeGrant(db, adminA, gbGrant.id), status(404, 'unknown_grant'))
    assert.deepEqual(await revokeGrant(db, gbAdminA, gbGrant.id), { ok: true })

    // Review: admin only, note required
    const id = mine[0]!.punchId
    await assert.rejects(reviewFieldPunch(db, empA, id, 'ok'), AccessDeniedError)
    await assert.rejects(reviewFieldPunch(db, adminA, id, ''), status(400, 'invalid_request'))
    await assert.rejects(reviewFieldPunch(db, adminA, id, 'x'.repeat(501)), status(400, 'invalid_request'))
    assert.deepEqual(await reviewFieldPunch(db, adminA, id, 'Checked with manager'), { ok: true })
    assert.ok((await listFieldPunches(db, empA, {})).find(p => p.punchId === id)!.reviewedAt)

    // Revoked grant blocks punching
    await assert.rejects(revokeGrant(db, empA, grant.id), AccessDeniedError)
    await revokeGrant(db, adminA, grant.id)
    await assert.rejects(recordFieldPunch(db, empA, fix({ action: 'IN' })), status(403, 'field_not_allowed'))

    // Work type: WFH and FIELD need no grant; OFFICE without one is refused; field/me access values
    assert.deepEqual(await fieldAccess(db, empA.employeeId), { grant: null, workType: 'OFFICE', access: null })
    await db.query('UPDATE attendance_field_grants SET revoked_at = clock_timestamp() WHERE revoked_at IS NULL')
    await assert.rejects(recordFieldPunch(db, otherA, fix({ action: 'OUT' })), status(403, 'field_not_allowed'))
    await db.query("UPDATE access_employees SET work_type = 'WFH' WHERE id = $1", [other])
    assert.equal((await fieldAccess(db, otherA.employeeId)).access, 'WFH')
    await db.query("UPDATE attendance_punches SET recorded_at = recorded_at - interval '10 minutes'")
    assert.equal((await recordFieldPunch(db, otherA, fix({ action: 'OUT' }))).receipt.action, 'OUT')
    await db.query("UPDATE access_employees SET work_type = 'FIELD' WHERE id = $1", [other])
    assert.equal((await fieldAccess(db, otherA.employeeId)).access, 'FIELD')
    const dated = await createGrant(db, adminA, { employeeId: emp, startsOn: day(0), endsOn: day(1) })
    assert.deepEqual(await fieldAccess(db, empA.employeeId), { grant: { id: dated.id, startsOn: day(0), endsOn: day(1) }, workType: 'OFFICE', access: 'FIELD' })
    // Browser location is flagged for review; a non-boolean is refused
    await assert.rejects(recordFieldPunch(db, otherA, fix({ browser: 'yes' })), status(400, 'invalid_request'))
    assert.ok((await recordFieldPunch(db, otherA, fix({ action: 'IN', browser: true }))).flags.includes('BROWSER_LOCATION'))
  } finally {
    await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {})
    await db.end()
  }
})
