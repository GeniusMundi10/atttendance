// PURPOSE: Run one authenticated pass for the scheduler (same bearer secret as the WhatsApp worker): Cliq statuses still to send, then phone notifications.
import { runCliqPass } from '../../../../../../features/cliq/cliq.ts'
import { runPushPass } from '../../../../../../features/notifications/push.ts'
import { whatsappHttp } from '../../../../../../platform/whatsapp-http.ts'

export const runtime = 'nodejs'
export const maxDuration = 60

export function POST(request: Request) {
  return whatsappHttp(request, async () => {
    // On the same schedule, so Cliq needs no job of its own; neither stops the other.
    await runCliqPass().catch(() => { console.error('Cliq pass failed') })
    return runPushPass()
  })
}
