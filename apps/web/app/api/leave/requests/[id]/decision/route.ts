// PURPOSE: Record a scoped manager decision or reasoned HR override.
import { leaveHttp } from '../../../../../../../../features/leave/http.ts'
import { pushSoon } from '../../../../pushSoon.ts'
export const runtime='nodejs'
export const dynamic='force-dynamic'
export async function POST(request:Request,context:{params:Promise<{id:string}>}) {
  return pushSoon(await leaveHttp(request,'decision',(await context.params).id))
}
