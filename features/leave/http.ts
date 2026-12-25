// PURPOSE: Bind paid leave commands to verified portal sessions and safe HTTP errors.
import { AccessDeniedError, AccessMfaRequiredError, resolveAuthenticatedSubject } from '../access/access.ts'
import { portalIdentity } from '../../platform/auth.ts'
import { transaction } from '../../platform/db.ts'
import { HttpError, body, json } from '../../platform/http.ts'
import { applyForPaidLeave, attachmentDownloadUrl, attachmentUploadUrl, cancelLeave, confirmAttachment, decidePaidLeave, getLeaveBalance, leaveCalendar, LeaveError, listLeaveRequests, overrideLeave } from './leave.ts'

type Action='balance'|'requests'|'decision'|'override'|'cancel'|'attachment'|'attachment-confirm'
async function serve(request:Request, action:Action, id?:string):Promise<Response> {
  const subject=await portalIdentity(request)
  return transaction(async client=>{
    const actor=await resolveAuthenticatedSubject(client,subject)
    if (action==='balance' && request.method==='GET') {
      const person=new URL(request.url).searchParams.get('employeeId')??undefined
      return json({balance:await getLeaveBalance(client,actor,person),calendar:await leaveCalendar(client,actor,person)})
    }
    if (action==='requests' && request.method==='GET') return json({requests:await listLeaveRequests(client,actor,new URL(request.url).searchParams.get('employeeId')??undefined)})
    if (action==='requests' && request.method==='POST') {
      const data=await body(request)
      const result=await applyForPaidLeave(client,actor,{workDate:data.workDate,days:data.days,toDate:data.toDate,note:data.note,leaveType:data.leaveType,portion:data.portion,shortHours:data.shortHours,shortStart:data.shortStart,forEmployeeId:data.forEmployeeId,reason:data.reason})
      return json(result,201)
    }
    if (action==='decision' && request.method==='POST' && id) {
      const data=await body(request)
      await decidePaidLeave(client,actor,{id,decision:data.decision,reason:data.reason})
      return json({ok:true})
    }
    if (action==='override' && request.method==='POST' && id) {
      const data=await body(request)
      await overrideLeave(client,actor,{id,decision:data.decision,leaveType:data.leaveType,reason:data.reason})
      return json({ok:true})
    }
    if (action==='cancel' && request.method==='POST' && id) { await cancelLeave(client,actor,id,(await body(request)).dates); return json({ok:true}) }
    if (action==='attachment' && id && request.method==='POST') return json(await attachmentUploadUrl(client,actor,id))
    if (action==='attachment' && id && request.method==='GET') return json(await attachmentDownloadUrl(client,actor,id))
    if (action==='attachment-confirm' && id && request.method==='POST') { await confirmAttachment(client,actor,id); return json({ok:true}) }
    throw new HttpError(405,'method_not_allowed')
  })
}
export async function leaveHttp(request:Request,action:Action,id?:string):Promise<Response> {
  try { return await serve(request,action,id) }
  catch(error) {
    if (error instanceof HttpError) return json({error:error.code},error.status)
    if (error instanceof AccessMfaRequiredError) return json({error:'mfa_required'},403)
    if (error instanceof AccessDeniedError) return json({error:'access_denied'},403)
    if (error instanceof LeaveError) return json({error:error.code},error.status)
    if (error instanceof Error && error.message==='storage_failed') return json({error:'storage_unavailable'},503)
    const incident=crypto.randomUUID()
    console.error('Leave request failed',incident,error instanceof Error?error.name:'Error')
    return json({error:'service_unavailable',incident},503)
  }
}
