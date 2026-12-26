// PURPOSE: Verify profile validation, authorization, directory privacy and onboarding facts on PostgreSQL (no real storage).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { AccessDeniedError, resolveAuthenticatedSubject } from './access.ts'
import { listDirectory, profileFacts, readProfile, updateEmployeeProfile } from './profile.ts'

const read = (path: string) => readFile(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const bad = (code: string) => (e: unknown) => (e as { status?: number, code?: string }).status === 400 && (e as { code?: string }).code === code

test('profile: validation, authorization, directory privacy and facts', {
  skip: !process.env.ACCESS_TEST_DATABASE_URL && 'Set ACCESS_TEST_DATABASE_URL for PostgreSQL test',
}, async () => {
  const pg = await import('pg')
  const schema = 'profile_test_' + randomUUID().replaceAll('-', '')
  const db = new pg.default.Client({ connectionString: process.env.ACCESS_TEST_DATABASE_URL })
  await db.connect()
  try {
    await db.query(`CREATE SCHEMA "${schema}"`)
    await db.query(`SET search_path TO "${schema}"`)
    for (const f of ['001_access', '002_employee_code', '003_signup_requests', '004_profile', '005_job_title', '009_company', '011_default_manager']) await db.query(await read(`./migrations/${f}.sql`))
    const [emp, other, hr, admin] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
    for (const [id, name] of [[emp, 'Employee'], [other, 'Other'], [hr, 'Hr'], [admin, 'Admin']]) {
      await db.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)', [id, name])
      await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', ['issuer', id, id])
    }
    await db.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'HR')", [hr])
    await db.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')", [admin])
    const as = (id: string, aal?: string) => resolveAuthenticatedSubject(db, { authProvider: 'issuer', authSubject: id, aal })
    const empA = await as(emp), hrA = await as(hr, 'aal2'), adminA = await as(admin, 'aal1')

    // SQL CHECKs
    await assert.rejects(db.query("UPDATE access_employees SET department='NOPE' WHERE id=$1", [emp]), /check/i)
    await assert.rejects(db.query("UPDATE access_employees SET birth_date='1939-12-31' WHERE id=$1", [emp]), /check/i)

    // Birth date validation
    const year = new Date(Date.now() + 330 * 60000).getUTCFullYear()
    for (const v of ['2001-02-30', 'nope', '1939-12-31', `${year - 10}-01-01`, `${year + 1}-01-01`, null, 5])
      await assert.rejects(updateEmployeeProfile(db, adminA, emp, { birthDate: v }), bad('invalid_birth_date'), String(v))
    await assert.rejects(updateEmployeeProfile(db, adminA, emp, { birthDate: '1990-13-01' }), bad('invalid_birth_date'))
    await assert.rejects(updateEmployeeProfile(db, adminA, emp, { department: 'CEO' }), bad('invalid_department'))
    await assert.rejects(updateEmployeeProfile(db, adminA, emp, { department: 7 }), bad('invalid_department'))

    // HR sets the birth date; the employee reads it but can't change it, and sees nobody else's profile
    await updateEmployeeProfile(db, adminA, emp, { birthDate: '1990-05-17' })
    const own = await readProfile(db, empA, emp)
    assert.deepEqual([own.birthDate, own.department, own.photoUrl], ['1990-05-17', null, null])
    await assert.rejects(updateEmployeeProfile(db, empA, emp, { birthDate: '1991-01-01' }), AccessDeniedError)
    assert.equal((await readProfile(db, empA, emp)).birthDate, '1990-05-17')
    await assert.rejects(readProfile(db, empA, other), AccessDeniedError)
    await assert.rejects(updateEmployeeProfile(db, empA, emp, { department: 'TECH' }), AccessDeniedError)

    // HR without aal2 refused; HR with aal2 and ADMIN allowed
    await assert.rejects(updateEmployeeProfile(db, { ...hrA, aal: 'aal1' }, emp, { department: 'TECH' }), AccessDeniedError)
    assert.equal((await updateEmployeeProfile(db, hrA, emp, { department: 'TECH' })).department, 'TECH')
    assert.equal((await updateEmployeeProfile(db, adminA, emp, { department: 'SALES' })).department, 'SALES')
    assert.equal((await updateEmployeeProfile(db, adminA, emp, { department: null })).department, null)
    assert.equal((await updateEmployeeProfile(db, hrA, emp, { jobTitle: '  Sales Executive ' })).jobTitle, 'Sales Executive')
    await assert.rejects(updateEmployeeProfile(db, hrA, emp, { jobTitle: 'x'.repeat(81) }), bad('invalid_job_title'))
    await assert.rejects(updateEmployeeProfile(db, hrA, emp, { jobTitle: 5 }), bad('invalid_job_title'))
    await assert.rejects(updateEmployeeProfile(db, empA, emp, { jobTitle: 'Boss' }), AccessDeniedError)
    assert.equal((await updateEmployeeProfile(db, hrA, emp, { jobTitle: '' })).jobTitle, null)
    assert.equal((await readProfile(db, hrA, emp)).birthDate, '1990-05-17')

    // Directory: MM-DD only; others' photos never reach a non-operator, and no photo means no storage call
    await db.query("UPDATE access_employees SET birth_date='1985-03-09' WHERE id=$1", [other])
    await db.query("UPDATE access_employees SET photo_path='x/y.img' WHERE id=$1", [other])
    assert.deepEqual((await listDirectory(db, empA)).map(e => [e.employeeId, e.birthday, e.photoUrl]), [[emp, '05-17', null]])
    await db.query('UPDATE access_employees SET photo_path=NULL WHERE id=$1', [other])
    const dir = await listDirectory(db, adminA)
    assert.equal(dir.length, 4)
    assert.equal(dir.find(e => e.employeeId === other)!.birthday, '03-09')
    assert.ok(!JSON.stringify(dir).includes('1985') && !JSON.stringify(dir).includes('1990'))

    // Facts
    await db.query("UPDATE access_employees SET department='HR', photo_path='p' WHERE id=$1", [emp])
    const facts = await profileFacts(db, [emp, other, hr])
    assert.deepEqual(facts.get(emp), { hasDetails: true, hasPhoto: true })
    assert.deepEqual(facts.get(other), { hasDetails: false, hasPhoto: false })
    assert.deepEqual(facts.get(hr), { hasDetails: false, hasPhoto: false })

    // Company wall: a GROWBRO HR cannot read or edit an ELT profile
    const [gbHr, gbEmp] = [randomUUID(), randomUUID()]
    for (const [id, name] of [[gbHr, 'Gb Hr'], [gbEmp, 'Gb Person']]) {
      await db.query('INSERT INTO access_employees(id,display_name,company) VALUES ($1,$2,$3)', [id, name, 'GROWBRO'])
      await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', ['issuer', id, id])
    }
    await db.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'HR')", [gbHr])
    const gbHrA = await as(gbHr, 'aal2')
    await assert.rejects(readProfile(db, gbHrA, emp), AccessDeniedError)
    await assert.rejects(updateEmployeeProfile(db, gbHrA, emp, { department: 'SALES' }), AccessDeniedError)
    assert.equal((await updateEmployeeProfile(db, gbHrA, gbEmp, { department: 'SALES' })).department, 'SALES')
    assert.deepEqual((await listDirectory(db, gbHrA)).map(e => e.employeeId).sort(), [gbHr, gbEmp].sort())
  } finally {
    await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    await db.end()
  }
})
