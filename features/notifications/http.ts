// PURPOSE: Serve /api/notifications/ to verified portal sessions: GET "" (whether push is set up), POST devices, POST devices/remove.
import { portalIdentity } from '../../platform/auth.ts'
import { transaction } from '../../platform/db.ts'
import { body, HttpError, json } from '../../platform/http.ts'
import { resolveAuthenticatedSubject } from '../access/access.ts'
import type { Actor, QueryClient } from '../access/access.ts'
import { addDevice, removeDevice } from './notifications.ts'

export async function notificationsApi(request: Request, parts: string[]): Promise<Response> {
  const subject = await portalIdentity(request)
  const path = parts.join('/')
  const run = (work: (tx: QueryClient, actor: Actor) => Promise<unknown>) =>
    transaction(async tx => json(await work(tx, await resolveAuthenticatedSubject(tx, subject))))
  // The app asks Android for permission only when `push` is true: registering without Firebase set up crashes the app.
  if (request.method === 'GET' && path === '') return run(async () => ({ push: !!process.env.FCM_SERVICE_ACCOUNT }))
  if (request.method === 'POST') {
    const data = await body(request)
    if (path === 'devices') return run((tx, a) => addDevice(tx, a, data.token))
    if (path === 'devices/remove') return run((tx, a) => removeDevice(tx, a, data.token))
  }
  throw new HttpError(404, 'unknown_endpoint')
}
