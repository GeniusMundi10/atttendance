// PURPOSE: After a write is answered, send its push notifications or Cliq status straight away; the scheduler retries whatever is left.
import { after } from 'next/server.js'
import { runCliqPass } from '../../../../features/cliq/cliq.ts'
import { runPushPass } from '../../../../features/notifications/push.ts'

export function pushSoon(response: Response): Response {
  if (response.ok && process.env.FCM_SERVICE_ACCOUNT) after(() => runPushPass().catch(() => { console.error('Push pass failed') }))
  return response
}

/** Runs after the kiosk has its answer, so Cliq can never slow down or stop a punch. */
export function cliqSoon(response: Response): Response {
  if (response.ok) after(() => runCliqPass().catch(() => { console.error('Cliq pass failed') }))
  return response
}
