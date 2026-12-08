// PURPOSE: Serve onboarding routes under /api/onboarding/ to verified portal sessions.
import { portalIdentity } from '../../platform/auth.ts'
import { transaction } from '../../platform/db.ts'
import { body, HttpError, json, uuid } from '../../platform/http.ts'
import { resolveAuthenticatedSubject } from '../access/access.ts'
import type { QueryClient, ResolvedActor } from '../access/access.ts'
import { acceptPolicy, completeOnboarding, latestPolicy, onboardingPeople, ownOnboarding, startOnboarding, stopOnboarding, writePolicy } from './onboarding.ts'

/** Routes: GET me|policy|people, POST policy, POST me/accept-policy, POST :employeeId/start|stop|complete. */
export async function onboardingApi(request: Request, parts: string[]): Promise<Response> {
  const subject = await portalIdentity(request)
  const get = request.method === 'GET', post = request.method === 'POST', [a, b] = parts
  const run = (work: (tx: QueryClient, actor: ResolvedActor) => Promise<unknown>) =>
    transaction(async tx => json(await work(tx, await resolveAuthenticatedSubject(tx, subject))))
  if (parts.length === 1 && get && a === 'me') return run(async (tx, me) => ({ onboarding: await ownOnboarding(tx, me) }))
  if (parts.length === 1 && get && a === 'policy') return run(async (tx, me) => ({ policy: await latestPolicy(tx, me.company) }))
  if (parts.length === 1 && get && a === 'people') return run(async (tx, me) => ({ people: await onboardingPeople(tx, me) }))
  if (parts.length === 1 && post && a === 'policy') { const data = await body(request); return run((tx, me) => writePolicy(tx, me, data.body)) }
  if (parts.length === 2 && post && a === 'me' && b === 'accept-policy') { const data = await body(request); return run((tx, me) => acceptPolicy(tx, me, data.version)) }
  if (parts.length === 2 && post && !['me', 'policy', 'people'].includes(a!) && ['start', 'stop', 'complete'].includes(b!)) {
    const id = uuid(a)
    await body(request)
    if (b === 'start') return run((tx, me) => startOnboarding(tx, me, id))
    if (b === 'stop') return run((tx, me) => stopOnboarding(tx, me, id))
    return run((tx, me) => completeOnboarding(tx, me, id))
  }
  throw new HttpError(404, 'unknown_endpoint')
}
