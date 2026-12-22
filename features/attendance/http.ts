// PURPOSE: Serve field-attendance routes under /api/field/ to verified portal sessions.
import { portalIdentity } from '../../platform/auth.ts'
import { transaction } from '../../platform/db.ts'
import { body, HttpError, json, uuid } from '../../platform/http.ts'
import { resolveAuthenticatedSubject } from '../access/access.ts'
import type { Actor, QueryClient } from '../access/access.ts'
import { allocateCredits, applyFieldRequest, cancelFieldRequest, decideFieldRequest, fieldDays, fieldMarks, fieldMe, listFieldPunches, listFieldRequests, overrideFieldDay, readFieldSettings, recordFieldPunch, reviewFieldPunch, setFieldEnabled } from './field.ts'

/** Routes: GET me, GET days[?employeeId=] (Admin: another person's calendar), GET|POST punches, POST punches/:id/review, GET requests?scope=pending|open|history, POST requests, POST requests/:id/decision|cancel,
 *  and for Admin GET requests?scope=person&employeeId=, POST requests/:id/override, GET employees/:id, POST employees/:id/enabled|credits. */
export async function fieldApi(request: Request, parts: string[]): Promise<Response> {
  const subject = await portalIdentity(request)
  const get = request.method === 'GET', post = request.method === 'POST'
  const run = (work: (tx: QueryClient, actor: Actor) => Promise<unknown>) =>
    transaction(async tx => json(await work(tx, await resolveAuthenticatedSubject(tx, subject))))
  const [a, b, c] = parts
  if (parts.length === 1 && a === 'me' && get) return run((tx, x) => fieldMe(tx, x))
  if (parts.length === 1 && a === 'punches' && get) {
    const q = new URL(request.url).searchParams
    return run(async (tx, x) => ({ punches: await listFieldPunches(tx, x, { from: q.get('from'), to: q.get('to') }) }))
  }
  if (parts.length === 1 && a === 'punches' && post) { const data = await body(request); return run((tx, x) => recordFieldPunch(tx, x, data)) }
  if (parts.length === 3 && a === 'punches' && c === 'review' && post) {
    const id = uuid(b), data = await body(request)
    return run((tx, x) => reviewFieldPunch(tx, x, id, data.note))
  }
  if (parts.length === 1 && a === 'marks' && get) { const q = new URL(request.url).searchParams; return run((tx, x) => fieldMarks(tx, x, { from: q.get('from'), to: q.get('to') })) }
  if (parts.length === 1 && a === 'days' && get) { const who = new URL(request.url).searchParams.get('employeeId'); return run(async (tx, x) => ({ days: await fieldDays(tx, x, who) })) }
  if (parts.length === 1 && a === 'requests' && get) { const q = new URL(request.url).searchParams; return run(async (tx, x) => ({ requests: await listFieldRequests(tx, x, (q.get('scope') ?? 'open') as 'open', q.get('employeeId')) })) }
  if (parts.length === 1 && a === 'requests' && post) { const data = await body(request); return run((tx, x) => applyFieldRequest(tx, x, data)) }
  if (parts.length === 3 && a === 'requests' && c === 'decision' && post) { const id = uuid(b), data = await body(request); return run((tx, x) => decideFieldRequest(tx, x, id, data)) }
  if (parts.length === 3 && a === 'requests' && c === 'override' && post) { const id = uuid(b), data = await body(request); return run((tx, x) => overrideFieldDay(tx, x, id, data)) }
  if (parts.length === 3 && a === 'requests' && c === 'cancel' && post) { const id = uuid(b); await body(request); return run((tx, x) => cancelFieldRequest(tx, x, id)) }
  if (parts.length === 2 && a === 'employees' && get) { const id = uuid(b); return run((tx, x) => readFieldSettings(tx, x, id)) }
  if (parts.length === 3 && a === 'employees' && c === 'enabled' && post) { const id = uuid(b), data = await body(request); return run((tx, x) => setFieldEnabled(tx, x, id, data)) }
  if (parts.length === 3 && a === 'employees' && c === 'credits' && post) { const id = uuid(b), data = await body(request); return run((tx, x) => allocateCredits(tx, x, id, data)) }
  throw new HttpError(404, 'unknown_endpoint')
}
