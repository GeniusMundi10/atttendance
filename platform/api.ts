// PURPOSE: Route signed kiosk commands and authenticated portal actions.
import { AccessDeniedError, AccessMfaRequiredError, approveSignup, authorizeReceiptRead, demoteAdmin, listAdminCandidates, listReadableEmployees, listSignupRequests, promoteAdmin, requestSignup, resolveAuthenticatedSubject, TEAM_LIMIT } from '../features/access/access.ts'
import { AttendanceActionOrderError, AttendanceConflictError, AttendanceOutTooSoonError, listPunchReceipts, listPunchReceiptsByEmployee } from '../features/attendance/attendance.ts'
import { BiometricsError, approveFaceEnrollment, cancelFaceEnrollment, claimFaceEnrollment, completeFaceEnrollment, enrollFace, fetchRoster, getFaceEnrollmentSessionStatus, getFaceEnrollmentStatus, issueChallenge, issueFaceEnrollmentCode, listFaceEnrollmentQueue, requestFaceReregistration, resetFaceRegistration } from '../features/biometrics/server.ts'
import { CorrectionError, listEffectiveDays, listEffectiveDaysByEmployee } from '../features/corrections/corrections.ts'
import { correctionsApi } from '../features/corrections/http.ts'
import { employeesAdminApi, passwordResetApi, profileApi } from '../features/access/http.ts'
import { fieldApi } from '../features/attendance/http.ts'
import { reportsApi } from '../features/reports/http.ts'
import { documentsApi } from '../features/documents/http.ts'
import { cliqApi } from '../features/cliq/http.ts'
import { notificationsApi } from '../features/notifications/http.ts'
import { onboardingApi } from '../features/onboarding/http.ts'
import { managedInAdminFlow } from '../features/adminflow/config.ts'
import { adminflowApi } from '../features/adminflow/http.ts'
import { scheduleApi } from '../features/schedule/http.ts'
import { ScheduleError } from '../features/schedule/schedule.ts'
import { portalIdentity } from './auth.ts'
import { transaction } from './db.ts'
import { HttpError, body, json, uuid } from './http.ts'
import { submitPunch } from './kiosk.ts'

type EnrollmentResult = Awaited<ReturnType<typeof issueFaceEnrollmentCode>> | Awaited<ReturnType<typeof claimFaceEnrollment>>
function exactKeys(data: Record<string, unknown>, keys: string[]) {
  if (Object.keys(data).length !== keys.length || keys.some(key => !Object.hasOwn(data, key))) throw new HttpError(400,'invalid_request')
}
function enrollmentResponse(result: EnrollmentResult) {
  if (result.state === 'rate_limited') return json({error:'KIOSK_ENROLLMENT_RATE_LIMIT',waitSeconds:result.waitSeconds},429)
  if (result.state === 'rejected') throw new BiometricsError('KIOSK_ENROLLMENT_REJECTED',403)
  return json(result)
}

/** What only AdminFlow may change once it manages access: admins, sign-in emails and password resets. New employees still start here: HR approves them, and Sync now in AdminFlow takes them over. */
function changesAccess(method:string, parts:string[]) {
  const [area, second, third, action] = parts
  if (area === 'password-reset') return true
  if (method !== 'POST') return false
  return (area === 'admin' && (action === 'promote' || action === 'demote')) || (area === 'employees-admin' && third === 'email')
}

async function dispatch(request:Request, parts:string[]) {
  if (parts[0] === 'adminflow') return adminflowApi(request)
  if (managedInAdminFlow() && changesAccess(request.method,parts)) throw new HttpError(403,'managed_in_adminflow')
  if (parts[0] === 'corrections') return correctionsApi(request, parts.slice(1))
  if (parts[0] === 'schedule') return scheduleApi(request, parts.slice(1))
  if (parts[0] === 'profile') return profileApi(request, parts.slice(1))
  if (parts[0] === 'employees-admin') return employeesAdminApi(request, parts.slice(1))
  if (parts[0] === 'password-reset') return passwordResetApi(request, parts.slice(1))
  if (parts[0] === 'field') return fieldApi(request, parts.slice(1))
  if (parts[0] === 'reports') return reportsApi(request, parts.slice(1))
  if (parts[0] === 'documents') return documentsApi(request, parts.slice(1))
  if (parts[0] === 'notifications') return notificationsApi(request, parts.slice(1))
  if (parts[0] === 'cliq') return cliqApi(request, parts.slice(1))
  if (parts[0] === 'onboarding') return onboardingApi(request, parts.slice(1))
  if (request.method === 'GET' && parts.length === 2 && parts[0] === 'me' && parts[1] === 'face-enrollment') {
    const subject = await portalIdentity(request)
    return transaction(async tx=>{
      const actor = await resolveAuthenticatedSubject(tx,subject)
      return json(await getFaceEnrollmentStatus(tx,{employeeId:actor.employeeId,actor}))
    })
  }
  if (request.method === 'POST' && parts.length === 3 && parts[0] === 'me' && parts[1] === 'face-enrollment' && parts[2] === 'codes') {
    const subject = await portalIdentity(request)
    const data = await body(request)
    exactKeys(data,['siteId','requestId','reissue'])
    const result = await transaction(async tx=>{
      const actor = await resolveAuthenticatedSubject(tx,subject)
      return issueFaceEnrollmentCode(tx,{employeeId:actor.employeeId,siteId:uuid(data.siteId),requestId:uuid(data.requestId),reissue:data.reissue as boolean})
    })
    return enrollmentResponse(result)
  }
  if (request.method === 'POST' && parts.length === 3 && parts[0] === 'me' && parts[1] === 'face-enrollment' && parts[2] === 'reregistration') {
    const subject = await portalIdentity(request)
    const data = await body(request)
    exactKeys(data,['requestId','reason'])
    return transaction(async tx=>{
      const actor = await resolveAuthenticatedSubject(tx,subject)
      return json(await requestFaceReregistration(tx,{employeeId:actor.employeeId,requestId:uuid(data.requestId),reason:data.reason}))
    })
  }
  if (request.method === 'POST' && parts.length === 1 && parts[0] === 'signup') {
    const subject = await portalIdentity(request)
    const data = await body(request)
    exactKeys(data,Object.hasOwn(data,'company')?['displayName','company']:['displayName']) // old clients send no company
    try { return json(await transaction(tx=>requestSignup(tx,subject,data.displayName,data.company))) }
    catch (err) { if (err instanceof RangeError) throw new HttpError(400,err.message==='Unknown company'?'invalid_company':'invalid_name'); throw err }
  }
  if (request.method === 'GET' && parts.length === 2 && parts[0] === 'admin' && parts[1] === 'candidates') {
    const subject = await portalIdentity(request)
    return transaction(async tx=>json({candidates:await listAdminCandidates(tx,await resolveAuthenticatedSubject(tx,subject))}))
  }
  if (request.method === 'POST' && parts.length === 4 && parts[0] === 'admin' && parts[1] === 'employees' && (parts[3] === 'promote' || parts[3] === 'demote')) {
    const employeeId = uuid(parts[2])
    const subject = await portalIdentity(request)
    return transaction(async tx=>json(await (parts[3] === 'promote' ? promoteAdmin : demoteAdmin)(tx,await resolveAuthenticatedSubject(tx,subject),employeeId)))
  }
  if (request.method === 'GET' && parts.length === 2 && parts[0] === 'hr' && parts[1] === 'signups') {
    const subject = await portalIdentity(request)
    return transaction(async tx=>json({signups:await listSignupRequests(tx,await resolveAuthenticatedSubject(tx,subject))}))
  }
  if (request.method === 'POST' && parts.length === 4 && parts[0] === 'hr' && parts[1] === 'signups' && parts[3] === 'approve') {
    const requestId = uuid(parts[2])
    const subject = await portalIdentity(request)
    return transaction(async tx=>{
      const actor = await resolveAuthenticatedSubject(tx,subject)
      let created
      try { created = await approveSignup(tx,actor,requestId) }
      catch (err) { if (err instanceof RangeError) throw new HttpError(409,'no_active_site'); throw err }
      // One approval: the account is linked and may register a face straight away.
      await approveFaceEnrollment(tx,{employeeId:created.employeeId},actor)
      return json(created)
    })
  }
  if (request.method === 'GET' && parts.length === 3 && parts[0] === 'hr' && parts[1] === 'face-enrollment' && parts[2] === 'queue') {
    const subject = await portalIdentity(request)
    return transaction(async tx=>json(await listFaceEnrollmentQueue(tx,await resolveAuthenticatedSubject(tx,subject))))
  }
  if (request.method === 'POST' && parts.length === 5 && parts[0] === 'hr' && parts[1] === 'employees' && parts[3] === 'face-enrollment' && parts[4] === 'approve') {
    const employeeId = uuid(parts[2])
    const subject = await portalIdentity(request)
    return transaction(async tx=>json(await approveFaceEnrollment(tx,{employeeId},await resolveAuthenticatedSubject(tx,subject))))
  }
  if (request.method === 'POST' && parts.length === 5 && parts[0] === 'hr' && parts[1] === 'employees' && parts[3] === 'face-registration' && parts[4] === 'reset') {
    const employeeId = uuid(parts[2])
    const subject = await portalIdentity(request)
    const data = await body(request)
    exactKeys(data,['requestId','reason'])
    return transaction(async tx=>{
      const actor = await resolveAuthenticatedSubject(tx,subject)
      return json(await resetFaceRegistration(tx,{employeeId,requestId:uuid(data.requestId),reason:data.reason as string},actor))
    })
  }
  if (request.method === 'POST' && parts.length === 2 && parts[0] === 'kiosk') {
    const data = await body(request)
    const proof = request.headers.get('x-kiosk-proof')
    switch (parts[1]) {
      case 'challenges': return json(await transaction(tx=>issueChallenge(tx,data,proof)))
      case 'roster': return json(await transaction(tx=>fetchRoster(tx,data,proof)))
      case 'enrollments': return json(await transaction(tx=>enrollFace(tx,data)))
      case 'enrollment-claim': {
        const result = await transaction(tx=>claimFaceEnrollment(tx,data,proof))
        return enrollmentResponse(result)
      }
      case 'enrollment-complete': {
        const result = await transaction(tx=>completeFaceEnrollment(tx,data))
        // The cancelled session is committed; the kiosk greets the already-registered person by first name.
        if (result.state === 'duplicate') return json({error:'FACE_ALREADY_REGISTERED',registeredName:result.registeredName},409)
        return json(result)
      }
      case 'enrollment-status': return json(await transaction(tx=>getFaceEnrollmentSessionStatus(tx,data,proof)))
      case 'enrollment-cancel': return json(await transaction(tx=>cancelFaceEnrollment(tx,data,proof)))
      case 'punches': return json(await transaction(tx=>submitPunch(tx,data,request.headers.get('x-kiosk-punch-order')==='any')))
    }
  }
  // One request for the whole readable team, so Admin never fans out into a request per employee.
  if (request.method === 'GET' && parts.length === 2 && parts[0] === 'employees' && parts[1] === 'attendance') {
    const subject = await portalIdentity(request)
    return transaction(async tx=>{
      const actor=await resolveAuthenticatedSubject(tx,subject)
      const ids=(await listReadableEmployees(tx,actor,{limit:TEAM_LIMIT})).map(employee=>employee.employeeId)
      const punches=await listPunchReceiptsByEmployee(tx,ids), days=await listEffectiveDaysByEmployee(tx,ids)
      return json({attendance:Object.fromEntries(ids.map(id=>[id,{punches:punches.get(id),days:days.get(id)}]))})
    })
  }
  if (request.method === 'GET' && parts[0] === 'employees' && (parts.length === 1 || (parts.length === 3 && parts[2] === 'punches'))) {
    const subject = await portalIdentity(request)
    return transaction(async tx=>{
      const actor=await resolveAuthenticatedSubject(tx,subject)
      if (parts.length===1) {
        const offset=Number(new URL(request.url).searchParams.get('offset') || 0)
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) throw new HttpError(400,'invalid_offset')
        return json({employees:await listReadableEmployees(tx,actor,{limit:TEAM_LIMIT,offset})})
      }
      const employeeId=uuid(parts[1])
      await authorizeReceiptRead(tx,{actor,employeeId})
      return json({punches:await listPunchReceipts(tx,employeeId),days:await listEffectiveDays(tx,employeeId)})
    })
  }
  throw new HttpError(404,'unknown_endpoint')
}
export async function api(request:Request, parts:string[]) {
  try { return await dispatch(request,parts) }
  catch (err) {
    if (err instanceof BiometricsError) return json({...err.detail,error:err.code},err.status)
    if (err instanceof HttpError) return json({error:err.code},err.status)
    if (err instanceof AccessMfaRequiredError) return json({error:'mfa_required'},403)
    if (err instanceof AccessDeniedError) return json({error:'access_denied'},403)
    if (err instanceof AttendanceActionOrderError) return json({error:err.code,expectedAction:err.expectedAction,lastRecordedAt:err.lastRecordedAt},409)
    if (err instanceof AttendanceOutTooSoonError) return json({error:err.code,lastRecordedAt:err.lastRecordedAt,waitSeconds:err.retryAfterSeconds},409)
    if (err instanceof AttendanceConflictError) return json({error:err.code},409)
    if (err instanceof CorrectionError) return json({error:err.code},err.status)
    if (err instanceof ScheduleError) return json({error:err.code},err.status)
    // Report only a diagnostic identifier; database errors may contain personal data.
    const incident=crypto.randomUUID()
    console.error('Attendance request failed',incident,err instanceof Error?err.name:'Error')
    return json({error:'service_unavailable',incident},503)
  }
}
