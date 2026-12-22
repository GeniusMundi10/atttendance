// PURPOSE: Forward Next.js requests into the server's kiosk and receipt API.
import { api } from '../../../../../platform/api.ts'
import { pushSoon } from '../pushSoon.ts'
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
type Context = { params: Promise<{path:string[]}> }
async function handle(request:Request, context:Context) {
  const path = (await context.params).path, response = await api(request,path)
  // Only what can create a notification: corrections, work from home, and manager or status changes.
  return request.method === 'POST' && ['corrections','field','employees-admin'].includes(path[0]!) ? pushSoon(response) : response
}
export {handle as GET,handle as POST}
