// PURPOSE: Verify document upload, replace, decision, audit, visibility, expiry and required status on PostgreSQL with stubbed storage.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { AccessDeniedError, resolveAuthenticatedSubject } from '../access/access.ts'
import { confirmDocument, decideDocument, expiringDocuments, listDocuments, listTypes, requiredDocumentsStatus, reviewQueue, setTypeRequired, startUpload, viewDocument } from './documents.ts'

const read = (path: string) => readFile(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const err = (status: number, code: string) => (e: unknown) => (e as { status?: number, code?: string }).status === status && (e as { code?: string }).code === code
const PDF = new TextEncoder().encode('%PDF-1.7 synthetic')

test('documents: lifecycle, authorization, audit and required status', {
  skip: !process.env.DOCUMENTS_TEST_DATABASE_URL && 'Set DOCUMENTS_TEST_DATABASE_URL for PostgreSQL test',
}, async () => {
  const pg = await import('pg')
  const schema = 'documents_test_' + randomUUID().replaceAll('-', '')
  const db = new pg.default.Client({ connectionString: process.env.DOCUMENTS_TEST_DATABASE_URL })
  await db.connect()
  // Fake storage: objects the "browser" has uploaded, keyed by path.
  const objects = new Map<string, Uint8Array>()
  const real = globalThis.fetch
  const saved = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.SUPABASE_SECRET_KEY }
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://synthetic.test'
  process.env.SUPABASE_SECRET_KEY = 'synthetic-key'
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const route = new URL(url).pathname.replace('/storage/v1', ''), method = init.method
    const path = (prefix: string) => decodeURIComponent(route.slice(prefix.length))
    if (method === 'POST' && route.startsWith('/object/upload/sign/')) return Response.json({ url: route + '?token=t' })
    if (method === 'POST' && route.startsWith('/object/sign/')) return Response.json({ signedURL: route + '?token=t' })
    if (method === 'DELETE') { for (const p of JSON.parse(String(init.body)).prefixes) objects.delete(p); return new Response('{}') }
    const bytes = objects.get(path('/object/authenticated/employee-documents/'))
    if (!bytes) return new Response('{}', { status: 404 })
    return new Response(Buffer.from(bytes.subarray(0, 8)), { status: 206, headers: { 'content-range': `bytes 0-7/${bytes.length}` } })
  }) as typeof fetch
  const put = (name: string, v?: string) => { if (v === undefined) delete process.env[name]; else process.env[name] = v }
  try {
    await db.query(`CREATE SCHEMA "${schema}"`)
    await db.query(`SET search_path TO "${schema}"`)
    for (const f of ['001_access', '002_employee_code', '003_signup_requests', '004_profile', '005_job_title', '009_company', '011_default_manager']) await db.query(await read(`../access/migrations/${f}.sql`))
    await db.query(await read('./migrations/001_documents.sql'))
    const [emp, other, hr] = [randomUUID(), randomUUID(), randomUUID()]
    for (const [id, name] of [[emp, 'Employee'], [other, 'Other'], [hr, 'Hr']]) {
      await db.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)', [id, name])
      await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', ['issuer', id, id])
    }
    await db.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'HR')", [hr])
    const as = (id: string, aal?: string) => resolveAuthenticatedSubject(db, { authProvider: 'issuer', authSubject: id, aal })
    const empA = await as(emp), otherA = await as(other), hrA = await as(hr, 'aal2')
    const status = async (id: string) => (await db.query<{ status: string }>('SELECT status FROM employee_documents WHERE id=$1', [id])).rows[0]!.status
    const audits = async (id: string) => (await db.query<{ action: string }>('SELECT action FROM document_audit WHERE document_id=$1 ORDER BY id', [id])).rows.map(r => r.action)
    const upload = async (actor: typeof empA, employeeId: string, type: string, extra: Record<string, unknown> = {}, bytes: Uint8Array | null = PDF) => {
      const { documentId, uploadUrl } = await startUpload(db, actor, { employeeId, type, ...extra })
      assert.ok(uploadUrl.startsWith('https://synthetic.test/storage/v1/object/upload/sign/employee-documents/'))
      if (bytes) objects.set(`${employeeId}/${documentId}`, bytes)
      return documentId
    }

    // Types and validation
    assert.deepEqual((await listTypes(db)).filter(t => t.required).map(t => t.code), ['AADHAAR', 'PAN', 'BANK_PASSBOOK', 'ADDRESS_PROOF'])
    await assert.rejects(startUpload(db, empA, { employeeId: emp, type: 'NOPE' }), err(400, 'invalid_type'))
    await assert.rejects(startUpload(db, empA, { employeeId: emp, type: 'PAN', expiresOn: '2026-02-30' }), err(400, 'invalid_expiry'))
    await assert.rejects(startUpload(db, empA, { employeeId: emp, type: 'OFFER_LETTER' }), AccessDeniedError)
    await assert.rejects(startUpload(db, empA, { employeeId: other, type: 'PAN' }), AccessDeniedError)
    await assert.rejects(startUpload(db, empA, { employeeId: randomUUID(), type: 'PAN' }), AccessDeniedError)

    // Upload, bad file, then good file
    const bad = await upload(empA, emp, 'PAN', {}, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))
    await assert.rejects(confirmDocument(db, empA, bad), err(422, 'invalid_file'))
    assert.equal(await status(bad), 'UPLOADING')
    assert.equal(objects.has(`${emp}/${bad}`), false)
    await assert.rejects(viewDocument(db, empA, bad), err(409, 'not_pending'))
    await assert.rejects(confirmDocument(db, otherA, bad), AccessDeniedError)
    const pan1 = await upload(empA, emp, 'PAN', { expiresOn: '2099-01-01' })
    const doc = await confirmDocument(db, empA, pan1)
    assert.deepEqual([doc.status, doc.fileKind, doc.expiresOn], ['PENDING', 'pdf', '2099-01-01'])
    await assert.rejects(confirmDocument(db, empA, pan1), err(409, 'not_pending'))

    // HR can upload an OFFER_LETTER for someone; the employee cannot see or open it
    const offer = await upload(hrA, emp, 'OFFER_LETTER')
    assert.equal((await confirmDocument(db, hrA, offer)).status, 'PENDING')
    assert.ok((await listDocuments(db, empA, emp)).some(d => d.type === 'OFFER_LETTER'))
    assert.ok((await viewDocument(db, empA, offer)).url)
    await assert.rejects(viewDocument(db, otherA, offer), AccessDeniedError)

    // A second PAN upload replaces the pending one (no note needed)
    const pan2 = await upload(empA, emp, 'PAN')
    await confirmDocument(db, empA, pan2)
    assert.deepEqual([await status(pan1), await status(pan2)], ['REPLACED', 'PENDING'])
    assert.deepEqual(await audits(pan1), ['UPLOAD', 'REPLACE'])
    assert.equal((await listDocuments(db, empA, emp)).filter(d => d.type === 'PAN').length, 2)

    // Decisions
    await assert.rejects(decideDocument(db, empA, pan2, { status: 'VERIFIED' }), AccessDeniedError)
    await assert.rejects(decideDocument(db, hrA, pan2, { status: 'REJECTED' }), err(400, 'note_required'))
    await assert.rejects(decideDocument(db, hrA, pan2, { status: 'REJECTED', reason: '  ' }), err(400, 'note_required'))
    await assert.rejects(decideDocument(db, hrA, pan2, { status: 'MAYBE' }), err(400, 'invalid_status'))
    const queue = await reviewQueue(db, hrA)
    assert.deepEqual(queue.map(d => [d.id, d.displayName]).sort(), [[offer, 'Employee'], [pan2, 'Employee']].sort())
    await assert.rejects(reviewQueue(db, empA), AccessDeniedError)
    const verified = await decideDocument(db, hrA, pan2, { status: 'VERIFIED' })
    assert.equal(verified.status, 'VERIFIED')
    assert.ok(verified.decidedAt)
    await assert.rejects(decideDocument(db, hrA, pan2, { status: 'VERIFIED' }), err(409, 'not_pending'))
    assert.deepEqual(await audits(pan2), ['UPLOAD', 'VERIFY'])

    // Replacing a VERIFIED document needs a note (checked before storage is touched)
    await assert.rejects(startUpload(db, empA, { employeeId: emp, type: 'PAN' }), err(400, 'note_required'))
    const pan3 = await upload(empA, emp, 'PAN', { replaceNote: 'New card issued' })
    await confirmDocument(db, empA, pan3)
    assert.deepEqual([await status(pan2), await status(pan3)], ['REPLACED', 'PENDING'])
    assert.equal((await db.query<{ reason: string }>('SELECT reason FROM employee_documents WHERE id=$1', [pan2])).rows[0]!.reason, 'New card issued')
    assert.deepEqual(await audits(pan2), ['UPLOAD', 'VERIFY', 'REPLACE'])

    // VERIFIED -> REJECTED needs a reason, by code and by the trigger
    await decideDocument(db, hrA, pan3, { status: 'VERIFIED' })
    await assert.rejects(decideDocument(db, hrA, pan3, { status: 'REJECTED' }), err(400, 'note_required'))
    await assert.rejects(db.query("UPDATE employee_documents SET status='REJECTED', reason=NULL WHERE id=$1", [pan3]), /verified document needs a reason/)
    await assert.rejects(db.query("UPDATE employee_documents SET status='REPLACED', reason='  ' WHERE id=$1", [pan3]), /verified document needs a reason/)
    assert.equal(await status(pan3), 'VERIFIED')
    const rejected = await decideDocument(db, hrA, pan3, { status: 'REJECTED', reason: 'Photo mismatch' })
    assert.deepEqual([rejected.status, rejected.reason], ['REJECTED', 'Photo mismatch'])
    assert.equal(await status(pan3), 'REJECTED')
    // a rejected row no longer blocks a fresh upload
    await confirmDocument(db, empA, await upload(empA, emp, 'PAN'))

    // Multi-copy types do not replace
    for (let i = 0; i < 2; i++) await confirmDocument(db, empA, await upload(empA, emp, 'EDUCATION'))
    assert.equal((await db.query("SELECT count(*)::int AS n FROM employee_documents WHERE employee_id=$1 AND type='EDUCATION' AND status='PENDING'", [emp])).rows[0]!.n, 2)

    // Viewing: operator audit row, owner none, stranger refused
    const n = async () => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM document_audit WHERE action='VIEW'")).rows[0]!.n
    assert.ok((await viewDocument(db, empA, pan1)).url.startsWith('https://synthetic.test/storage/v1/object/sign/employee-documents/'))
    assert.equal(await n(), 0)
    await viewDocument(db, hrA, pan1)
    assert.equal(await n(), 1)
    assert.deepEqual(await audits(pan1), ['UPLOAD', 'REPLACE', 'VIEW'])
    await assert.rejects(viewDocument(db, otherA, pan1), AccessDeniedError)
    await assert.rejects(listDocuments(db, otherA, emp), AccessDeniedError)
    assert.deepEqual(await listDocuments(db, otherA, other), [])
    assert.ok((await listDocuments(db, hrA, emp)).some(d => d.type === 'OFFER_LETTER'))

    // Expiring: verified rows within the window only
    const aadhaar = await upload(empA, emp, 'AADHAAR')
    await confirmDocument(db, empA, aadhaar)
    await decideDocument(db, hrA, aadhaar, { status: 'VERIFIED' })
    const soon = `${new Date(Date.now() + (330 + 10 * 1440) * 60000).toISOString().slice(0, 10)}`
    await db.query('UPDATE employee_documents SET expires_on=$2 WHERE id=$1', [aadhaar, soon])
    assert.deepEqual((await expiringDocuments(db, hrA, 30)).map(d => d.id), [aadhaar])
    assert.equal((await expiringDocuments(db, hrA, 5)).length, 0)
    await assert.rejects(expiringDocuments(db, hrA, 0), err(400, 'invalid_days'))
    await assert.rejects(expiringDocuments(db, hrA, 366), err(400, 'invalid_days'))
    await assert.rejects(expiringDocuments(db, empA, 30), AccessDeniedError)

    // Required status: AADHAAR verified, PAN rejected, others absent
    const st = await requiredDocumentsStatus(db, [emp, other])
    assert.deepEqual(st.get(emp), { required: 4, verified: 1, missing: ['PAN card', 'Bank passbook photo', 'Address proof'] })
    assert.deepEqual(st.get(other), { required: 4, verified: 0, missing: ['Aadhaar card', 'PAN card', 'Bank passbook photo', 'Address proof'] })
    await assert.rejects(setTypeRequired(db, empA, 'PAN', false), AccessDeniedError)
    assert.equal((await setTypeRequired(db, hrA, 'PAN', false)).required, false)
    assert.equal((await requiredDocumentsStatus(db, [emp])).get(emp)!.required, 3)
    await assert.rejects(setTypeRequired(db, hrA, 'NOPE', true), err(400, 'invalid_type'))

    // Company wall: a GROWBRO HR sees, opens and decides nothing at ELT
    const [gbHr, gbEmp] = [randomUUID(), randomUUID()]
    for (const [id, name] of [[gbHr, 'Gb Hr'], [gbEmp, 'Gb Person']]) {
      await db.query('INSERT INTO access_employees(id,display_name,company) VALUES ($1,$2,$3)', [id, name, 'GROWBRO'])
      await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', ['issuer', id, id])
    }
    await db.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'HR')", [gbHr])
    const gbHrA = await as(gbHr, 'aal2')
    const tomorrow = new Date(Date.now() + 864e5 + 330 * 60000).toISOString().slice(0, 10)
    const elt = (await confirmDocument(db, empA, await upload(empA, emp, 'ADDRESS_PROOF', { expiresOn: tomorrow }))).id
    assert.ok((await reviewQueue(db, hrA)).some(d => d.id === elt))
    assert.deepEqual(await reviewQueue(db, gbHrA), [])
    await assert.rejects(viewDocument(db, gbHrA, elt), AccessDeniedError)
    await assert.rejects(decideDocument(db, gbHrA, elt, { status: 'VERIFIED' }), AccessDeniedError)
    await assert.rejects(listDocuments(db, gbHrA, emp), AccessDeniedError)
    await assert.rejects(startUpload(db, gbHrA, { employeeId: emp, type: 'PAN' }), AccessDeniedError)
    await decideDocument(db, hrA, elt, { status: 'VERIFIED' })
    assert.ok((await expiringDocuments(db, hrA, 7)).some(d => d.id === elt))
    assert.deepEqual(await expiringDocuments(db, gbHrA, 7), [])
    const gbDoc = (await confirmDocument(db, gbHrA, await upload(gbHrA, gbEmp, 'PAN'))).id
    assert.deepEqual((await reviewQueue(db, gbHrA)).map(d => d.id), [gbDoc])
    assert.ok(!(await reviewQueue(db, hrA)).some(d => d.id === gbDoc))
    await assert.rejects(decideDocument(db, hrA, gbDoc, { status: 'VERIFIED' }), AccessDeniedError)
  } finally {
    globalThis.fetch = real
    put('NEXT_PUBLIC_SUPABASE_URL', saved.url); put('SUPABASE_SECRET_KEY', saved.key)
    await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    await db.end()
  }
})
