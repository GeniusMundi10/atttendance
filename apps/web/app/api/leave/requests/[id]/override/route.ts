// PURPOSE: Let an Admin change one leave day whatever was decided before.
import { leaveHttp } from '../../../../../../../../features/leave/http.ts'
import { pushSoon } from '../../../../pushSoon.ts'
export const runtime='nodejs'
export const dynamic='force-dynamic'
export async function POST(request:Request,context:{params:Promise<{id:string}>}) {
  return pushSoon(await leaveHttp(request,'override',(await context.params).id))
}
