// PURPOSE: Issue an upload link (POST) or a short download link (GET) for a leave request's attachment.
import { leaveHttp } from '../../../../../../../../features/leave/http.ts'
export const runtime='nodejs'
export const dynamic='force-dynamic'
export async function GET(request:Request,context:{params:Promise<{id:string}>}) {
  return leaveHttp(request,'attachment',(await context.params).id)
}
export async function POST(request:Request,context:{params:Promise<{id:string}>}) {
  return leaveHttp(request,'attachment',(await context.params).id)
}
