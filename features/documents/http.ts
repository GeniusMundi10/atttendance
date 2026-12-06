// PURPOSE: Serve employee document routes under /api/documents/ to verified portal sessions.
import { portalIdentity } from '../../platform/auth.ts'
import { transaction } from '../../platform/db.ts'
import { body, HttpError, json, uuid } from '../../platform/http.ts'
import { resolveAuthenticatedSubject } from '../access/access.ts'
import type { Actor, QueryClient } from '../access/access.ts'
import { confirmDocument, decideDocument, expiringDocuments, listDocuments, listTypes, reviewQueue, setTypeRequired, startUpload, viewDocument } from './documents.ts'

/** Routes: GET types, POST types/:code, GET me, GET employee/:employeeId, POST uploads, GET review, GET expiring?days=N, POST :id/confirm|view|decision. */
export async function documentsApi(request: Request, parts: string[]): Promise<Response> {
  const subject = await portalIdentity(request)
  const get = request.method === 'GET', post = request.method === 'POST', [a, b] = parts
  const run = (work: (tx: QueryClient, actor: Actor) => Promise<unknown>) =>
    transaction(async tx => json(await work(tx, await resolveAuthenticatedSubject(tx, subject))))
  if (parts.length === 1 && get && a === 'types') return run(async tx => ({ types: await listTypes(tx) }))
  if (parts.length === 2 && post && a === 'types') { const data = await body(request); return run((tx, me) => setTypeRequired(tx, me, b!, data.required)) }
  if (parts.length === 1 && get && a === 'me') return run(async (tx, me) => ({ documents: await listDocuments(tx, me, me.employeeId) }))
  if (parts.length === 2 && get && a === 'employee') { const id = uuid(b); return run(async (tx, me) => ({ documents: await listDocuments(tx, me, id) })) }
  if (parts.length === 1 && post && a === 'uploads') {
    const data = await body(request), employeeId = uuid(data.employeeId)
    return run((tx, me) => startUpload(tx, me, { employeeId, type: data.type, expiresOn: data.expiresOn, replaceNote: data.replaceNote }))
  }
  if (parts.length === 1 && get && a === 'review') return run(async (tx, me) => ({ documents: await reviewQueue(tx, me) }))
  if (parts.length === 1 && get && a === 'expiring') {
    const raw = new URL(request.url).searchParams.get('days'), days = raw === null ? 30 : /^\d+$/.test(raw) ? Number(raw) : NaN
    return run(async (tx, me) => ({ documents: await expiringDocuments(tx, me, days) }))
  }
  if (parts.length === 2 && post && !['types', 'me', 'employee', 'uploads', 'review', 'expiring'].includes(a!)) {
    const id = uuid(a)
    if (b === 'confirm') { await body(request); return run((tx, me) => confirmDocument(tx, me, id)) }
    if (b === 'view') { await body(request); return run((tx, me) => viewDocument(tx, me, id)) }
    if (b === 'decision') { const data = await body(request); return run((tx, me) => decideDocument(tx, me, id, { status: data.status, reason: data.reason })) }
  }
  throw new HttpError(404, 'unknown_endpoint')
}
