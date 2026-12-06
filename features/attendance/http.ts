// PURPOSE: Serve field-attendance routes under /api/field/ to verified portal sessions.
import { portalIdentity } from '../../platform/auth.ts'
import { transaction } from '../../platform/db.ts'
import { body, HttpError, json, uuid } from '../../platform/http.ts'
import { resolveAuthenticatedSubject } from '../access/access.ts'
import type { Actor, QueryClient } from '../access/access.ts'
import { createGrant, currentGrant, listFieldPunches, listGrants, recordFieldPunch, reviewFieldPunch, revokeGrant } from './field.ts'

/** Routes: GET me, GET|POST punches, POST punches/:id/review, GET|POST grants, POST grants/:id/revoke. */
export async function fieldApi(request: Request, parts: string[]): Promise<Response> {
  const subject = await portalIdentity(request)
  const get = request.method === 'GET', post = request.method === 'POST'
  const run = (work: (tx: QueryClient, actor: Actor) => Promise<unknown>) =>
    transaction(async tx => json(await work(tx, await resolveAuthenticatedSubject(tx, subject))))
  const [a, b, c] = parts
  if (parts.length === 1 && a === 'me' && get) return run(async (tx, x) => ({ grant: await currentGrant(tx, x.employeeId) }))
  if (parts.length === 1 && a === 'punches' && get) {
    const q = new URL(request.url).searchParams
    return run(async (tx, x) => ({ punches: await listFieldPunches(tx, x, { from: q.get('from'), to: q.get('to') }) }))
  }
  if (parts.length === 1 && a === 'punches' && post) { const data = await body(request); return run((tx, x) => recordFieldPunch(tx, x, data)) }
  if (parts.length === 3 && a === 'punches' && c === 'review' && post) {
    const id = uuid(b), data = await body(request)
    return run((tx, x) => reviewFieldPunch(tx, x, id, data.note))
  }
  if (parts.length === 1 && a === 'grants' && get) return run(async (tx, x) => ({ grants: await listGrants(tx, x) }))
  if (parts.length === 1 && a === 'grants' && post) { const data = await body(request); return run((tx, x) => createGrant(tx, x, data)) }
  if (parts.length === 3 && a === 'grants' && c === 'revoke' && post) { const id = uuid(b); await body(request); return run((tx, x) => revokeGrant(tx, x, id)) }
  throw new HttpError(404, 'unknown_endpoint')
}
