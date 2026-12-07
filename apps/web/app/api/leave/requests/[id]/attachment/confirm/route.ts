// PURPOSE: Confirm an uploaded leave attachment (type and size checked) and link it to the request or batch.
import { leaveHttp } from '../../../../../../../../../features/leave/http.ts'
export const runtime='nodejs'
export const dynamic='force-dynamic'
export async function POST(request:Request,context:{params:Promise<{id:string}>}) {
  return leaveHttp(request,'attachment-confirm',(await context.params).id)
}
