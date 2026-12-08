// PURPOSE: Employee documents: upload/confirm, private viewing with audit, HR verification, expiry and required-document status.
import { randomUUID } from 'node:crypto'
import { HttpError } from '../../platform/http.ts'
import { confirmUpload, signDownload, signUpload } from '../../platform/storage.ts'
import { AccessDeniedError, assertSameCompany, authorizeHrOperator, resolveAuthenticatedSubject } from '../access/access.ts'
import type { Actor, QueryClient } from '../access/access.ts'

export type DocumentType = { code: string, label: string, required: boolean, hrOnly: boolean }
export type EmployeeDocument = { id: string, employeeId: string, type: string, status: 'PENDING'|'VERIFIED'|'REJECTED'|'REPLACED',
  fileKind: 'pdf'|'jpeg'|'png', expiresOn: string | null, reason: string | null, createdAt: string, decidedAt: string | null }
export type ReviewDocument = EmployeeDocument & { displayName: string }

type Row = { id: string, employee_id: string, type: string, status: string, file_kind: string, expires_on: string | null,
  reason: string | null, created_at: Date, decided_at: Date | null, uploaded_by: string, storage_path: string, hr_only: boolean, display_name: string }
const SELECT = `SELECT d.id, d.employee_id, d.type, d.status, d.file_kind, to_char(d.expires_on,'YYYY-MM-DD') AS expires_on, d.reason,
  d.created_at, d.decided_at, d.uploaded_by, d.storage_path, t.hr_only, e.display_name
  FROM employee_documents d JOIN document_types t ON t.code = d.type JOIN access_employees e ON e.id = d.employee_id`
const MULTI = ['EDUCATION', 'OTHER']
const blank = (s: unknown) => typeof s !== 'string' || s.trim() === ''

const shape = (r: Row): EmployeeDocument => ({ id: r.id, employeeId: r.employee_id, type: r.type, status: r.status as EmployeeDocument['status'],
  fileKind: r.file_kind as EmployeeDocument['fileKind'], expiresOn: r.expires_on, reason: r.reason,
  createdAt: r.created_at.toISOString(), decidedAt: r.decided_at?.toISOString() ?? null })
const withName = (r: Row): ReviewDocument => ({ ...shape(r), displayName: r.display_name })

async function self(client: QueryClient, actor: Actor): Promise<Actor> {
  const resolved = await resolveAuthenticatedSubject(client, actor)
  if (resolved.employeeId !== actor.employeeId) throw new AccessDeniedError()
  return resolved
}
/** True for an authorized HR/ADMIN operator; any other denial means "not an operator". */
async function isOperator(client: QueryClient, actor: Actor): Promise<boolean> {
  try { await authorizeHrOperator(client, actor); return true } catch (e) { if (e instanceof AccessDeniedError) return false; throw e }
}
async function load(client: QueryClient, id: string): Promise<Row> {
  const row = (await client.query<Row>(`${SELECT} WHERE d.id = $1 FOR UPDATE OF d`, [id])).rows[0]
  if (!row) throw new HttpError(404, 'not_found')
  return row
}
const audit = (client: QueryClient, documentId: string, actor: string, action: string, note?: string | null) =>
  client.query('INSERT INTO document_audit(document_id,actor_employee_id,action,note) VALUES ($1,$2,$3,$4)', [documentId, actor, action, note ?? null])

export async function listTypes(client: QueryClient): Promise<DocumentType[]> {
  return (await client.query<{ code: string, label: string, required: boolean, hr_only: boolean }>(
    'SELECT code, label, required, hr_only FROM document_types ORDER BY sort')).rows
    .map(r => ({ code: r.code, label: r.label, required: r.required, hrOnly: r.hr_only }))
}

export async function setTypeRequired(client: QueryClient, actor: Actor, code: string, required: unknown): Promise<DocumentType> {
  await authorizeHrOperator(client, actor)
  if (typeof required !== 'boolean') throw new HttpError(400, 'invalid_required')
  const r = await client.query('UPDATE document_types SET required = $2 WHERE code = $1 RETURNING code', [code, required])
  if (!r.rows.length) throw new HttpError(400, 'invalid_type')
  return (await listTypes(client)).find(t => t.code === code)!
}

export async function listDocuments(client: QueryClient, actor: Actor, employeeId: string): Promise<EmployeeDocument[]> {
  const me = await self(client, actor)
  if (me.employeeId !== employeeId) { await authorizeHrOperator(client, actor); await assertSameCompany(client, actor, employeeId) }
  return (await client.query<Row>(`${SELECT} WHERE d.employee_id = $1 AND d.status <> 'UPLOADING'
    ORDER BY d.created_at DESC`, [employeeId])).rows.map(shape)
}

function expiry(value: unknown): string | null {
  if (value === undefined || value === null) return null
  const m = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null
  if (!m || new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!)).toISOString().slice(0, 10) !== value) throw new HttpError(400, 'invalid_expiry')
  return value as string
}

/** The live row an upload would replace. A VERIFIED one needs a replace note. */
async function liveRow(client: QueryClient, employeeId: string, type: string, note: unknown): Promise<Row | undefined> {
  if (MULTI.includes(type)) return undefined
  const old = (await client.query<Row>(`${SELECT} WHERE d.employee_id = $1 AND d.type = $2 AND d.status IN ('PENDING','VERIFIED') FOR UPDATE OF d`, [employeeId, type])).rows[0]
  if (old?.status === 'VERIFIED' && blank(note)) throw new HttpError(400, 'note_required')
  return old
}

/** replaceNote is kept in the UPLOADING row's reason column until confirm, which moves it to the replaced row. */
export async function startUpload(client: QueryClient, actor: Actor, input: { employeeId: string, type: unknown, expiresOn?: unknown, replaceNote?: unknown })
  : Promise<{ documentId: string, uploadUrl: string }> {
  const me = await self(client, actor)
  const type = (await client.query<{ hr_only: boolean }>('SELECT hr_only FROM document_types WHERE code = $1', [input.type])).rows[0]
  if (!type) throw new HttpError(400, 'invalid_type')
  if (me.employeeId === input.employeeId) { if (type.hr_only && !await isOperator(client, actor)) throw new AccessDeniedError() }
  else { await authorizeHrOperator(client, actor); await assertSameCompany(client, actor, input.employeeId) }
  if (!(await client.query('SELECT 1 FROM access_employees WHERE id = $1 AND active', [input.employeeId])).rows.length) throw new AccessDeniedError()
  const expiresOn = expiry(input.expiresOn)
  const note = typeof input.replaceNote === 'string' ? input.replaceNote.trim() || null : null
  await liveRow(client, input.employeeId, input.type as string, note)
  const id = randomUUID(), path = `${input.employeeId}/${id}`
  await client.query(`INSERT INTO employee_documents(id,employee_id,type,storage_path,expires_on,reason,uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [id, input.employeeId, input.type, path, expiresOn, note, me.employeeId])
  return { documentId: id, uploadUrl: await signUpload('employee-documents', path) }
}

export async function confirmDocument(client: QueryClient, actor: Actor, id: string): Promise<EmployeeDocument> {
  const me = await self(client, actor)
  const doc = await load(client, id)
  if (doc.uploaded_by !== me.employeeId && !await isOperator(client, actor)) throw new AccessDeniedError()
  if (doc.employee_id !== me.employeeId) await assertSameCompany(client, actor, doc.employee_id)
  if (doc.status !== 'UPLOADING') throw new HttpError(409, 'not_pending')
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('documents:' || $1::text || ':' || $2::text, 0))`, [doc.employee_id, doc.type])
  const old = await liveRow(client, doc.employee_id, doc.type, doc.reason)   // before storage: a missing note must not cost the upload
  const kind = await confirmUpload('employee-documents', doc.storage_path)
  if (old) {
    await client.query(`UPDATE employee_documents SET status = 'REPLACED', reason = $2 WHERE id = $1`, [old.id, doc.reason])
    await audit(client, old.id, me.employeeId, 'REPLACE', doc.reason)
  }
  await client.query(`UPDATE employee_documents SET status = 'PENDING', file_kind = $2, reason = NULL WHERE id = $1`, [id, kind])
  await audit(client, id, me.employeeId, 'UPLOAD')
  return shape(await load(client, id))
}

export async function viewDocument(client: QueryClient, actor: Actor, id: string): Promise<{ url: string }> {
  const me = await self(client, actor)
  const doc = await load(client, id)
  const op = await isOperator(client, actor)
  const owner = doc.employee_id === me.employeeId
  if (!op && !owner) throw new AccessDeniedError()
  if (!owner) await assertSameCompany(client, actor, doc.employee_id)
  if (doc.status === 'UPLOADING') throw new HttpError(409, 'not_pending')
  if (!owner) await audit(client, id, me.employeeId, 'VIEW')
  return { url: await signDownload('employee-documents', doc.storage_path, 60) }
}

export async function decideDocument(client: QueryClient, actor: Actor, id: string, input: { status: unknown, reason?: unknown }): Promise<EmployeeDocument> {
  await authorizeHrOperator(client, actor)
  if (input.status !== 'VERIFIED' && input.status !== 'REJECTED') throw new HttpError(400, 'invalid_status')
  const reason = typeof input.reason === 'string' ? input.reason.trim() || null : null
  const doc = await load(client, id)
  await assertSameCompany(client, actor, doc.employee_id)
  if (doc.status !== 'PENDING' && !(doc.status === 'VERIFIED' && input.status === 'REJECTED')) throw new HttpError(409, 'not_pending')
  if (input.status === 'REJECTED' && !reason) throw new HttpError(400, 'note_required')
  await client.query(`UPDATE employee_documents SET status = $2, reason = $3, decided_by = $4, decided_at = clock_timestamp() WHERE id = $1`,
    [id, input.status, reason, actor.employeeId])
  await audit(client, id, actor.employeeId, input.status === 'VERIFIED' ? 'VERIFY' : 'REJECT', reason)
  return shape(await load(client, id))
}

export async function reviewQueue(client: QueryClient, actor: Actor): Promise<ReviewDocument[]> {
  await authorizeHrOperator(client, actor)
  const { company } = await resolveAuthenticatedSubject(client, actor)
  return (await client.query<Row>(`${SELECT} WHERE d.status = 'PENDING' AND e.company = $1 ORDER BY d.created_at`, [company])).rows.map(withName)
}

export async function expiringDocuments(client: QueryClient, actor: Actor, days: number): Promise<ReviewDocument[]> {
  await authorizeHrOperator(client, actor)
  const { company } = await resolveAuthenticatedSubject(client, actor)
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new HttpError(400, 'invalid_days')
  return (await client.query<Row>(`${SELECT} WHERE d.status = 'VERIFIED' AND d.expires_on BETWEEN (now() AT TIME ZONE 'Asia/Kolkata')::date
    AND (now() AT TIME ZONE 'Asia/Kolkata')::date + $1::int AND e.company = $2 ORDER BY d.expires_on`, [days, company])).rows.map(withName)
}

/** No authorization: callers (onboarding) decide who may see the counts. */
export async function requiredDocumentsStatus(client: QueryClient, employeeIds: string[]): Promise<Map<string, { required: number, verified: number, missing: string[] }>> {
  const out = new Map<string, { required: number, verified: number, missing: string[] }>()
  if (!employeeIds.length) return out
  const rows = (await client.query<{ id: string, label: string, ok: boolean }>(
    `SELECT e.id, t.label, EXISTS (SELECT 1 FROM employee_documents d WHERE d.employee_id = e.id AND d.type = t.code AND d.status = 'VERIFIED') AS ok
       FROM unnest($1::uuid[]) AS e(id) CROSS JOIN document_types t WHERE t.required ORDER BY t.sort`, [employeeIds])).rows
  for (const id of employeeIds) out.set(id, { required: 0, verified: 0, missing: [] })
  for (const r of rows) { const s = out.get(r.id)!; s.required++; if (r.ok) s.verified++; else s.missing.push(r.label) }
  return out
}
