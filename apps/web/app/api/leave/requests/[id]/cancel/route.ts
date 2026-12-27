// PURPOSE: Let an employee cancel days of their own leave: pending ones, or approved ones from today on.
import { leaveHttp } from '../../../../../../../../features/leave/http.ts'
import { pushSoon } from '../../../../pushSoon.ts'
export const runtime='nodejs'
export const dynamic='force-dynamic'
export async function POST(request:Request,context:{params:Promise<{id:string}>}) {
  return pushSoon(await leaveHttp(request,'cancel',(await context.params).id))
}
