// PURPOSE: Run one authenticated phone-notification pass for the scheduler (same bearer secret as the WhatsApp worker).
import { runPushPass } from '../../../../../../features/notifications/push.ts'
import { whatsappHttp } from '../../../../../../platform/whatsapp-http.ts'

export const runtime = 'nodejs'
export const maxDuration = 60

export function POST(request: Request) {
  return whatsappHttp(request, () => runPushPass())
}
