// PURPOSE: Let an employee roll back their own leave request while it is still pending.
import { leaveHttp } from '../../../../../../../../features/leave/http.ts'
export const runtime='nodejs'
export const dynamic='force-dynamic'
export async function POST(request:Request,context:{params:Promise<{id:string}>}) {
  return leaveHttp(request,'cancel',(await context.params).id)
}
