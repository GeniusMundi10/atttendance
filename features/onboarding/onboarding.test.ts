// PURPOSE: Verify onboarding switch, six derived steps, policy versions, completion and Admin-only rules on PostgreSQL.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { AccessDeniedError, resolveAuthenticatedSubject } from '../access/access.ts'
import { acceptPolicy, completeOnboarding, latestPolicy, onboardingPeople, ownOnboarding, startOnboarding, stopOnboarding, writePolicy } from './onboarding.ts'

const read = (path: string) => readFile(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const err = (status: number, code: string) => (e: unknown) => (e as { status?: number, code?: string }).status === status && (e as { code?: string }).code === code

test('onboarding: switch, steps, policy, completion', {
  skip: !process.env.ONBOARDING_TEST_DATABASE_URL && 'Set ONBOARDING_TEST_DATABASE_URL for PostgreSQL test',
}, async () => {
  const pg = await import('pg')
  const schema = 'onboarding_test_' + randomUUID().replaceAll('-', '')
  const db = new pg.default.Client({ connectionString: process.env.ONBOARDING_TEST_DATABASE_URL })
  await db.connect()
  try {
    await db.query(`CREATE SCHEMA "${schema}"`)
    await db.query(`SET search_path TO "${schema}"`)
    for (const f of ['001_access', '002_employee_code', '003_signup_requests', '004_profile', '005_job_title', '009_company', '011_default_manager']) await db.query(await read(`../access/migrations/${f}.sql`))
    for (const f of ['001_biometrics', '002_face_enrollment', '003_enrollment_approval']) await db.query(await read(`../biometrics/migrations/${f}.sql`))
    await db.query(await read('../documents/migrations/001_documents.sql'))
    await db.query(await read('./migrations/001_onboarding.sql'))
    await db.query(await read('./migrations/002_company.sql'))
    const [emp, other, admin] = [randomUUID(), randomUUID(), randomUUID()]
    for (const [id, name] of [[emp, 'Employee'], [other, 'Other'], [admin, 'Admin']]) {
      await db.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)', [id, name])
      await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', ['issuer', id, id])
    }
    await db.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')", [admin])
    const as = (id: string, aal?: string) => resolveAuthenticatedSubject(db, { authProvider: 'issuer', authSubject: id, aal })
    const empA = await as(emp), otherA = await as(other), adminA = await as(admin, 'aal2')
    const done = async () => (await ownOnboarding(db, empA))!.steps.filter(s => s.done).map(s => s.id)

    // Off until Admin starts; non-admins cannot drive it
    assert.equal(await ownOnboarding(db, empA), null)
    await assert.rejects(startOnboarding(db, empA, emp), AccessDeniedError)
    await assert.rejects(stopOnboarding(db, empA, emp), AccessDeniedError)
    await assert.rejects(completeOnboarding(db, empA, emp), AccessDeniedError)
    await assert.rejects(writePolicy(db, empA, 'x'), AccessDeniedError)
    await assert.rejects(onboardingPeople(db, empA), AccessDeniedError)
    await assert.rejects(startOnboarding(db, adminA, randomUUID()), err(404, 'unknown_employee'))
    assert.equal(await ownOnboarding(db, empA), null)

    // Policy validation
    await assert.rejects(writePolicy(db, adminA, '   '), err(400, 'invalid_policy'))
    await assert.rejects(writePolicy(db, adminA, 'a'.repeat(20001)), err(400, 'invalid_policy'))
    assert.equal(await latestPolicy(db, 'ELT'), null)
    await assert.rejects(startOnboarding(db, adminA, emp).then(() => acceptPolicy(db, empA, 1)), err(404, 'no_policy'))

    // Fresh status
    const s0 = await ownOnboarding(db, empA)
    assert.equal(s0!.total, 6)
    assert.deepEqual(s0!.steps.map(s => s.id), ['details', 'documents', 'photo', 'face', 'policy', 'complete'])
    assert.equal(s0!.doneCount, 0)
    assert.equal(s0!.missingDocuments.length, 4)
    assert.deepEqual((await onboardingPeople(db, adminA)).map(p => p.employeeId), [emp])

    // Steps flip one by one
    await db.query("UPDATE access_employees SET department='SALES' WHERE id=$1", [emp])
    assert.deepEqual(await done(), [])
    await db.query("UPDATE access_employees SET birth_date='1990-01-01' WHERE id=$1", [emp])
    assert.deepEqual(await done(), ['details'])
    for (const t of ['AADHAAR', 'PAN', 'BANK_PASSBOOK']) {
      await db.query("INSERT INTO employee_documents(id,employee_id,type,storage_path,file_kind,status,uploaded_by) VALUES ($1,$2,$3,$4,'pdf','VERIFIED',$2)", [randomUUID(), emp, t, randomUUID()])
    }
    assert.deepEqual(await done(), ['details'])
    assert.deepEqual((await ownOnboarding(db, empA))!.missingDocuments, ['Address proof'])
    await db.query("INSERT INTO employee_documents(id,employee_id,type,storage_path,file_kind,status,uploaded_by) VALUES ($1,$2,'ADDRESS_PROOF',$3,'pdf','VERIFIED',$2)", [randomUUID(), emp, randomUUID()])
    assert.deepEqual(await done(), ['details', 'documents'])
    assert.deepEqual((await ownOnboarding(db, empA))!.missingDocuments, [])
    await db.query("UPDATE access_employees SET photo_path=$2 WHERE id=$1", [emp, `${emp}/p.img`])
    assert.deepEqual(await done(), ['details', 'documents', 'photo'])
    await assert.rejects(completeOnboarding(db, adminA, emp), err(409, 'steps_incomplete'))
    const [site, template] = [randomUUID(), randomUUID()]
    await db.query("INSERT INTO kiosk_face_templates(template_id,site_id,employee_id,sealed_embedding) VALUES ($1,$2,$3,'synthetic')", [template, site, emp])
    await db.query('INSERT INTO kiosk_face_registrations(employee_id,template_id,registered_at) VALUES ($1,$2,clock_timestamp())', [emp, template])
    assert.deepEqual(await done(), ['details', 'documents', 'photo', 'face'])

    // Policy: old version refused, latest accepted, idempotent
    const v1 = (await writePolicy(db, adminA, '  Be kind.  ')).version
    const v2 = (await writePolicy(db, adminA, 'Be kind and punctual.')).version
    assert.ok(v2 > v1)
    assert.deepEqual(await latestPolicy(db, 'ELT'), { version: v2, body: 'Be kind and punctual.' })
    await assert.rejects(acceptPolicy(db, empA, v1), err(409, 'policy_changed'))
    await assert.rejects(acceptPolicy(db, otherA, v2), err(404, 'onboarding_off'))
    await assert.rejects(completeOnboarding(db, adminA, emp), err(409, 'steps_incomplete'))
    const s5 = await acceptPolicy(db, empA, v2)
    assert.equal(s5.doneCount, 5)
    await acceptPolicy(db, empA, v2)
    assert.equal((await ownOnboarding(db, empA))!.doneCount, 5)

    // Complete: sets completedAt, leaves the people list, status still readable
    const fin = await completeOnboarding(db, adminA, emp)
    assert.ok(fin.completedAt)
    assert.equal(fin.doneCount, 6)
    assert.equal((await completeOnboarding(db, adminA, emp)).completedAt, fin.completedAt)
    assert.deepEqual(await onboardingPeople(db, adminA), [])
    assert.equal((await ownOnboarding(db, empA))!.completedAt, fin.completedAt)

    // Stop hides it; start brings it back
    await stopOnboarding(db, adminA, emp)
    assert.equal(await ownOnboarding(db, empA), null)
    await assert.rejects(stopOnboarding(db, adminA, randomUUID()), err(404, 'unknown_employee'))
    assert.equal((await startOnboarding(db, adminA, emp)).completedAt, fin.completedAt)

    // Company wall: GROWBRO has its own policy and people, and cannot touch ELT's
    const [gbAdmin, gbEmp] = [randomUUID(), randomUUID()]
    for (const [id, name] of [[gbAdmin, 'Gb Admin'], [gbEmp, 'Gb Person']]) {
      await db.query('INSERT INTO access_employees(id,display_name,company) VALUES ($1,$2,$3)', [id, name, 'GROWBRO'])
      await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', ['issuer', id, id])
    }
    await db.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')", [gbAdmin])
    const gbAdminA = await as(gbAdmin, 'aal2'), gbEmpA = await as(gbEmp)
    assert.equal(await latestPolicy(db, 'GROWBRO'), null)
    const g1 = (await writePolicy(db, gbAdminA, 'Grow together.')).version
    assert.deepEqual(await latestPolicy(db, gbAdminA.company), { version: g1, body: 'Grow together.' })
    assert.equal((await latestPolicy(db, 'ELT'))!.body, 'Be kind and punctual.')
    await assert.rejects(startOnboarding(db, gbAdminA, emp), AccessDeniedError)
    await assert.rejects(stopOnboarding(db, gbAdminA, emp), AccessDeniedError)
    await assert.rejects(completeOnboarding(db, gbAdminA, emp), AccessDeniedError)
    await assert.rejects(startOnboarding(db, adminA, gbEmp), AccessDeniedError)
    await startOnboarding(db, gbAdminA, gbEmp)
    assert.deepEqual((await onboardingPeople(db, gbAdminA)).map(p => p.employeeId), [gbEmp])
    assert.deepEqual((await onboardingPeople(db, adminA)).map(p => p.employeeId), [])
    assert.equal((await acceptPolicy(db, gbEmpA, g1)).doneCount, 1)
    await assert.rejects(acceptPolicy(db, gbEmpA, v2), err(409, 'policy_changed'))
  } finally {
    await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    await db.end()
  }
})
