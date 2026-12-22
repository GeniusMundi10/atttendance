// PURPOSE: After a write is answered, send its push notifications straight away; the scheduler retries whatever is left.
import { after } from 'next/server.js'
import { runPushPass } from '../../../../features/notifications/push.ts'

export function pushSoon(response: Response): Response {
  if (response.ok && process.env.FCM_SERVICE_ACCOUNT) after(() => runPushPass().catch(() => { console.error('Push pass failed') }))
  return response
}
