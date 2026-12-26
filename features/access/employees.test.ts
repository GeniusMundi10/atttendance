// PURPOSE: Verify employee management authorization, search, edits, audit, deactivation and email change on PostgreSQL.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { AccessDeniedError, AccessMfaRequiredError, requestSignup, resolveAuthenticatedSubject } from './access.ts'
import { changeEmployeeEmail, listEmployees, moveTeamMember, readEmployee, setEmployeeActive, teamChoices, updateEmployee } from './employees.ts'

const read = (path: string) => readFile(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const status = (s: number, code: string) => (e: unknown) => (e as { status?: number }).status === s && (e as { code?: string }).code === code

test('employees: authorization, search, edit, audit, deactivate and email change', {
  skip: !process.env.ACCESS_TEST_DATABASE_URL && 'Set ACCESS_TEST_DATABASE_URL for PostgreSQL test',
}, async () => {
  const pg = await import('pg')
  const schema = 'employees_test_' + randomUUID().replaceAll('-', '')
  const db = new pg.default.Client({ connectionString: process.env.ACCESS_TEST_DATABASE_URL })
  await db.connect()
  const realFetch = globalThis.fetch
  const oldEnv = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.SUPABASE_SECRET_KEY }
  try {
    await db.query(`CREATE SCHEMA "${schema}"`)
    await db.query(`SET search_path TO "${schema}"`)
    for (const f of ['001_access', '002_employee_code', '003_signup_requests', '004_profile', '005_job_title', '006_employee_admin', '008_joined_on', '009_company', '011_default_manager']) await db.query(await read(`./migrations/${f}.sql`))
    for (const f of ['001_biometrics', '002_face_enrollment']) await db.query(await read(`../biometrics/migrations/${f}.sql`))

    const [plain, mgr, hr, admin, asha] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()]
    const people: [string, string][] = [[plain, 'Plain Person'], [mgr, 'Manager Person'], [hr, 'Hr Person'], [admin, 'Admin Person'], [asha, 'Asha Testwala']]
    for (const [id, name] of people) {
      await db.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)', [id, name])
      await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', ['issuer', id, id])
      await db.query('INSERT INTO access_signup_requests(auth_provider,auth_subject,email,display_name,employee_id) VALUES ($1,$2,$3,$4,$5)',
        ['issuer', id, `${name.split(' ')[0]!.toLowerCase()}@example.test`, name, id])
    }
    await db.query('INSERT INTO access_manager_reports(manager_id,report_id) VALUES ($1,$2)', [mgr, plain])
    await db.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'HR')", [hr])
    await db.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')", [admin])
    await db.query("UPDATE access_employees SET whatsapp_number = '+919000000001' WHERE id = $1", [asha])
    const as = (id: string, aal = 'aal2') => resolveAuthenticatedSubject(db, { authProvider: 'issuer', authSubject: id, aal })
    const plainA = await as(plain, 'aal1'), mgrA = await as(mgr, 'aal1'), hrA = await as(hr), adminA = await as(admin, 'aal1')

    // Authorization: employees and HR without MFA are refused everywhere; a manager reaches their own person and changes nothing about anyone
    await assert.rejects(listEmployees(db, plainA, {}), AccessDeniedError)
    await db.query("UPDATE access_employees SET birth_date = '1990-05-17' WHERE id = $1", [plain])
    for (const status of ['active', 'all']) assert.deepEqual((await listEmployees(db, mgrA, { status })).employees.map(e => e.employeeId), [plain])
    const mine = await readEmployee(db, mgrA, plain)
    assert.deepEqual([mine.displayName, mine.birthDate, mine.history], ['Plain Person', null, []])
    for (const change of [updateEmployee(db, mgrA, plain, { jobTitle: 'X' }), changeEmployeeEmail(db, mgrA, plain, 'x@example.test'), setEmployeeActive(db, mgrA, plain, { active: false, reason: 'x' })])
      await assert.rejects(change, AccessDeniedError)
    // A manager takes on someone without a manager, and hands their own over; nothing else
    const choices = await teamChoices(db, mgrA)
    assert.deepEqual([choices.free.map(p => p.employeeId), choices.managers.length], [[asha], 4])
    await assert.rejects(teamChoices(db, plainA), AccessDeniedError)
    for (const [who, person, to] of [[plainA, asha, plain], [plainA, plain, asha], [mgrA, admin, mgr], [mgrA, hr, mgr], [mgrA, asha, plain], [mgrA, mgr, plain], [mgrA, plain, null]] as const)
      await assert.rejects(moveTeamMember(db, who, person, to), AccessDeniedError)
    await moveTeamMember(db, mgrA, asha, mgr)
    assert.equal((await listEmployees(db, mgrA, {})).total, 2)
    await assert.rejects(moveTeamMember(db, mgrA, asha, randomUUID()), status(400, 'invalid_manager'))
    await moveTeamMember(db, mgrA, asha, plain)
    await assert.rejects(readEmployee(db, mgrA, asha), AccessDeniedError)
    await assert.rejects(moveTeamMember(db, mgrA, asha, mgr), AccessDeniedError) // someone else's person now
    await db.query('DELETE FROM access_manager_reports WHERE report_id = $1', [asha])
    await db.query('DELETE FROM access_employee_audit'); await db.query('UPDATE access_employees SET birth_date = NULL')
    for (const a of [plainA, mgrA]) {
      await assert.rejects(readEmployee(db, a, asha), AccessDeniedError)
      await assert.rejects(updateEmployee(db, a, asha, { jobTitle: 'X' }), AccessDeniedError)
    }
    await assert.rejects(listEmployees(db, { ...hrA, aal: 'aal1' }, {}), AccessMfaRequiredError)

    // Search by name, code, number, email; status filter; department filter
    const ashaCode = (await db.query('SELECT employee_code FROM access_employees WHERE id=$1', [asha])).rows[0].employee_code as string
    for (const q of ['testwala', ashaCode.toLowerCase(), '90000000', 'asha@example'])
      assert.deepEqual((await listEmployees(db, hrA, { q })).employees.map(e => e.employeeId), [asha], q)
    assert.equal((await listEmployees(db, hrA, { q: '%' })).total, 0)
    await assert.rejects(listEmployees(db, hrA, { q: 'x'.repeat(81) }), status(400, 'invalid_query'))
    await assert.rejects(listEmployees(db, hrA, { status: 'gone' }), status(400, 'invalid_status'))
    await assert.rejects(listEmployees(db, hrA, { department: 'CEO' }), status(400, 'invalid_department'))
    await assert.rejects(listEmployees(db, hrA, { offset: -1 }), status(400, 'invalid_offset'))
    await assert.rejects(listEmployees(db, hrA, { offset: 100001 }), status(400, 'invalid_offset'))
    await assert.rejects(listEmployees(db, hrA, { offset: 1.5 }), status(400, 'invalid_offset'))

    // Pagination: 50 per page, total counts everything
    for (let i = 0; i < 55; i++) await db.query("INSERT INTO access_employees(id, display_name, department) VALUES ($2, $1, 'TECH')", [`Bulk ${String(i).padStart(2, '0')}`, randomUUID()])
    const page1 = await listEmployees(db, hrA, {}), page2 = await listEmployees(db, hrA, { offset: 50 })
    assert.deepEqual([page1.employees.length, page1.total, page2.employees.length, page2.total], [50, 60, 10, 60])
    assert.equal((await listEmployees(db, hrA, { department: 'TECH' })).total, 55)
    assert.equal((await listEmployees(db, hrA, { status: 'inactive' })).total, 0)

    // Update: normalisation, validation, one audit row, no-op writes nothing
    const upd = await updateEmployee(db, hrA, asha, { whatsappNumber: '98765 43210', workType: 'FIELD', department: 'SALES', jobTitle: ' Rep ', displayName: ' Asha T ' })
    assert.deepEqual([upd.whatsappNumber, upd.workType, upd.department, upd.jobTitle, upd.displayName], ['+919876543210', 'FIELD', 'SALES', 'Rep', 'Asha T'])
    assert.equal(upd.history.length, 1)
    assert.equal(upd.history[0]!.action, 'employee.update')
    assert.equal(upd.history[0]!.actorName, 'Hr Person')
    assert.deepEqual(upd.history[0]!.detail, { changed: {
      whatsappNumber: { from: '+919000000001', to: '+919876543210' }, workType: { from: 'OFFICE', to: 'FIELD' },
      department: { from: null, to: 'SALES' }, jobTitle: { from: null, to: 'Rep' }, displayName: { from: 'Asha Testwala', to: 'Asha T' } } })
    assert.equal((await updateEmployee(db, hrA, asha, { workType: 'FIELD', jobTitle: 'Rep' })).history.length, 1)
    assert.equal((await updateEmployee(db, hrA, asha, { whatsappNumber: '+44 (20) 7946-0958' })).whatsappNumber, '+442079460958')
    assert.equal((await updateEmployee(db, hrA, asha, { whatsappNumber: '' })).whatsappNumber, null)
    assert.equal((await updateEmployee(db, hrA, asha, { whatsappNumber: null })).history.length, 3)
    for (const v of ['12345', '+0123456789', 'abc', 5, '5876543210'])
      await assert.rejects(updateEmployee(db, hrA, asha, { whatsappNumber: v }), status(400, 'invalid_whatsapp_number'), String(v))
    await assert.rejects(updateEmployee(db, hrA, asha, { workType: 'REMOTE' }), status(400, 'invalid_work_type'))
    // Reporting manager: one at a time, never oneself, audited by name
    await assert.rejects(updateEmployee(db, hrA, asha, { managerId: asha }), status(400, 'invalid_manager'))
    await assert.rejects(updateEmployee(db, hrA, asha, { managerId: randomUUID() }), status(400, 'invalid_manager'))
    assert.equal((await updateEmployee(db, hrA, asha, { managerId: mgr })).managerId, mgr)
    const moved = await updateEmployee(db, hrA, asha, { managerId: plain })
    assert.equal(moved.managerId, plain)
    assert.deepEqual(moved.history[0]!.detail, { from: 'Manager Person', to: 'Plain Person' })
    assert.equal((await db.query('SELECT 1 FROM access_manager_reports WHERE report_id=$1 AND active', [asha])).rows.length, 1)
    // The manager's own record lists them, and stops listing them once they move to someone else
    const under = async (id: string) => (await readEmployee(db, hrA, id)).reports.map(r => r.employeeId)
    assert.ok((await under(plain)).includes(asha))
    await updateEmployee(db, hrA, asha, { managerId: mgr })
    assert.ok((await under(mgr)).includes(asha) && !(await under(plain)).includes(asha))
    assert.equal((await updateEmployee(db, hrA, asha, { managerId: null })).managerId, null)
    assert.ok(!(await under(mgr)).includes(asha))
    // With a default manager: everyone without one is theirs, and others are offered them; not they themselves
    await db.query("UPDATE access_companies SET default_manager_id=$1 WHERE code='ELT'", [mgr])
    assert.ok((await under(mgr)).includes(asha) && !(await under(mgr)).includes(mgr))
    assert.deepEqual([(await readEmployee(db, hrA, asha)).defaultManagerId, (await readEmployee(db, hrA, mgr)).defaultManagerId], [mgr, null])
    await db.query("UPDATE access_companies SET default_manager_id=NULL WHERE code='ELT'")
    await assert.rejects(updateEmployee(db, hrA, asha, { joinedOn: '2999-01-01' }), status(400, 'invalid_joined_on'))
    assert.equal((await updateEmployee(db, hrA, asha, { joinedOn: '2024-04-01' })).joinedOn, '2024-04-01')
    await assert.rejects(updateEmployee(db, hrA, asha, { displayName: '  ' }), status(400, 'invalid_display_name'))
    await assert.rejects(updateEmployee(db, hrA, asha, { department: 'CEO' }), status(400, 'invalid_department'))
    await assert.rejects(updateEmployee(db, hrA, asha, { jobTitle: 'x'.repeat(81) }), status(400, 'invalid_job_title'))
    await assert.rejects(updateEmployee(db, hrA, asha, { birthDate: '1990-13-01' }), status(400, 'invalid_birth_date'))
    assert.equal((await updateEmployee(db, hrA, asha, { birthDate: '1990-05-17' })).birthDate, '1990-05-17')
    await assert.rejects(updateEmployee(db, hrA, randomUUID(), { jobTitle: 'X' }), status(404, 'unknown_employee'))
    await assert.rejects(readEmployee(db, hrA, randomUUID()), status(404, 'unknown_employee'))

    // Detail: email, operator role, face registration
    let detail = await readEmployee(db, hrA, asha)
    assert.deepEqual([detail.email, detail.operatorRole, detail.faceRegistered], ['asha@example.test', null, false])
    assert.ok(detail.createdAt)
    assert.equal((await readEmployee(db, hrA, admin)).operatorRole, 'ADMIN')
    const site = randomUUID(), template = randomUUID()
    await db.query('INSERT INTO kiosk_face_templates(template_id,site_id,employee_id,sealed_embedding) VALUES ($1,$2,$3,$4)', [template, site, asha, 'sealed'])
    await db.query('INSERT INTO kiosk_face_registrations(employee_id,template_id,registered_at) VALUES ($1,$2,clock_timestamp())', [asha, template])
    assert.equal((await readEmployee(db, hrA, asha)).faceRegistered, true)

    // Deactivate: reason, self, ADMIN protection
    await assert.rejects(setEmployeeActive(db, hrA, asha, { active: false, reason: ' ' }), status(400, 'reason_required'))
    await assert.rejects(setEmployeeActive(db, hrA, hr, { active: false, reason: 'test' }), status(400, 'cannot_deactivate_self'))
    await assert.rejects(setEmployeeActive(db, hrA, admin, { active: false, reason: 'test' }), AccessDeniedError)
    await assert.rejects(setEmployeeActive(db, plainA, asha, { active: false, reason: 'test' }), AccessDeniedError)
    detail = await setEmployeeActive(db, hrA, asha, { active: false, reason: 'Left the company' })
    assert.equal(detail.active, false)
    assert.deepEqual([detail.history[0]!.action, detail.history[0]!.detail], ['employee.deactivate', { reason: 'Left the company' }])
    await assert.rejects(resolveAuthenticatedSubject(db, { authProvider: 'issuer', authSubject: asha, aal: 'aal1' }), AccessDeniedError)
    assert.deepEqual(await requestSignup(db, { authProvider: 'issuer', authSubject: asha, email: 'asha@example.test' }, 'Asha'), { state: 'deactivated', operator: false, role: null, company: 'ELT' })
    assert.equal((await listEmployees(db, hrA, { q: 'testwala' })).total, 0)
    assert.deepEqual((await listEmployees(db, hrA, { status: 'inactive' })).employees.map(e => e.employeeId), [asha])
    assert.equal((await listEmployees(db, hrA, { status: 'all' })).total, 60)
    assert.equal((await readEmployee(db, hrA, asha)).active, false)
    assert.equal((await updateEmployee(db, hrA, asha, { jobTitle: 'Former Rep' })).active, false)

    // Reactivate restores sign-in; an ADMIN may deactivate an ADMIN-free HR
    detail = await setEmployeeActive(db, hrA, asha, { active: true, reason: 'Rejoined' })
    assert.equal(detail.history[0]!.action, 'employee.reactivate')
    assert.equal((await as(asha, 'aal1')).employeeId, asha)
    assert.equal((await requestSignup(db, { authProvider: 'issuer', authSubject: asha, email: 'asha@example.test' }, 'Asha')).state, 'approved')
    assert.equal((await setEmployeeActive(db, adminA, hr, { active: false, reason: 'Role change' })).active, false)

    // Email change: validation, no account, stubbed Supabase call, signup email and audit
    const calls: { url: string, init: RequestInit }[] = []
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://synthetic.test'
    process.env.SUPABASE_SECRET_KEY = 'synthetic-key'
    let reply = 200
    globalThis.fetch = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response('{}', { status: reply }) }) as typeof fetch
    const hr2A = adminA
    for (const bad of ['nope', 'a@b', 'a b@c.de', 5, `${'x'.repeat(250)}@c.de`])
      await assert.rejects(changeEmployeeEmail(db, hr2A, asha, bad), status(400, 'invalid_email'), String(bad))
    const loner = randomUUID()
    await db.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)', [loner, 'No Login'])
    await assert.rejects(changeEmployeeEmail(db, hr2A, loner, 'new@example.test'), status(409, 'no_sign_in_account'))
    await assert.rejects(changeEmployeeEmail(db, hr2A, randomUUID(), 'new@example.test'), status(404, 'unknown_employee'))
    assert.equal(calls.length, 0)
    reply = 422
    await assert.rejects(changeEmployeeEmail(db, hr2A, asha, 'taken@example.test'), status(409, 'email_taken'))
    assert.equal((await readEmployee(db, hr2A, asha)).email, 'asha@example.test')
    reply = 200
    detail = await changeEmployeeEmail(db, hr2A, asha, ' New.Asha@Example.Test ')
    assert.equal(detail.email, 'new.asha@example.test')
    assert.equal(calls.at(-1)!.url, `https://synthetic.test/auth/v1/admin/users/${asha}`)
    assert.deepEqual(JSON.parse(calls.at(-1)!.init.body as string), { email: 'new.asha@example.test', email_confirm: true })
    assert.deepEqual([detail.history[0]!.action, detail.history[0]!.detail], ['employee.email', { from: 'asha@example.test', to: 'new.asha@example.test' }])
    assert.equal((await listEmployees(db, hr2A, { q: 'new.asha@' })).total, 1)

    // Company wall: a GROWBRO HR sees and changes nobody at ELT
    const [gbHr, gbEmp] = [randomUUID(), randomUUID()]
    for (const [id, name] of [[gbHr, 'Gb Hr'], [gbEmp, 'Gb Person']]) {
      await db.query('INSERT INTO access_employees(id,display_name,company) VALUES ($1,$2,$3)', [id, name, 'GROWBRO'])
      await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', ['issuer', id, id])
    }
    await db.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'HR')", [gbHr])
    const gbHrA = await as(gbHr)
    assert.deepEqual((await listEmployees(db, gbHrA, { status: 'all' })).employees.map(e => e.employeeId).sort(), [gbHr, gbEmp].sort())
    assert.equal((await listEmployees(db, gbHrA, { q: 'testwala' })).total, 0)
    assert.equal((await listEmployees(db, hr2A, { status: 'all', q: 'Gb ' })).total, 0)
    await assert.rejects(readEmployee(db, gbHrA, asha), AccessDeniedError)
    await assert.rejects(updateEmployee(db, gbHrA, asha, { jobTitle: 'X' }), AccessDeniedError)
    await assert.rejects(changeEmployeeEmail(db, gbHrA, asha, 'gb@example.test'), AccessDeniedError)
    await assert.rejects(setEmployeeActive(db, gbHrA, asha, { active: false, reason: 'x' }), AccessDeniedError)
    assert.equal((await readEmployee(db, gbHrA, gbEmp)).displayName, 'Gb Person')
    assert.equal((await db.query('SELECT active FROM access_employees WHERE id=$1', [asha])).rows[0].active, true)
  } finally {
    globalThis.fetch = realFetch
    for (const [name, v] of [['NEXT_PUBLIC_SUPABASE_URL', oldEnv.url], ['SUPABASE_SECRET_KEY', oldEnv.key]] as const) { if (v === undefined) delete process.env[name]; else process.env[name] = v }
    await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {})
    await db.end()
  }
})
