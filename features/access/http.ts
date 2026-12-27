// PURPOSE: Serve profile, photo and directory routes under /api/profile/ to verified portal sessions.
import { portalIdentity } from '../../platform/auth.ts'
import { transaction } from '../../platform/db.ts'
import { body, HttpError, json, uuid } from '../../platform/http.ts'
import { listActing, resolveAuthenticatedSubject } from './access.ts'
import type { Actor, QueryClient } from './access.ts'
import { changeEmployeeEmail, listEmployees, moveTeamMember, readEmployee, setEmployeeActive, teamChoices, updateEmployee } from './employees.ts'
import { issueReset, listResets, rejectReset, requestReset } from './reset.ts'
import { confirmPhoto, listDirectory, readProfile, startPhotoUpload, updateEmployeeProfile } from './profile.ts'
import { readTeam } from './team.ts'
/** Routes: GET me (employees change only their photo; HR sets birth date, department and role), POST me/photo/upload-url, POST me/photo/confirm, GET directory, GET team (own role, manager and people), GET team/choices and POST team/:employeeId {managerId} (a manager changes their own team), GET acting (oneself and the people one may act for), GET|POST :employeeId. */
export async function profileApi(request: Request, parts: string[]): Promise<Response> {
  const subject = await portalIdentity(request)
  const get = request.method === 'GET', post = request.method === 'POST'
  const run = (work: (tx: QueryClient, actor: Actor) => Promise<unknown>) =>
    transaction(async tx => json(await work(tx, await resolveAuthenticatedSubject(tx, subject))))
  if (parts[0] === 'me') {
    if (parts.length === 1 && get) return run((tx, a) => readProfile(tx, a, a.employeeId))
    if (parts.length === 3 && post && parts[1] === 'photo' && parts[2] === 'upload-url') { await body(request); return run((tx, a) => startPhotoUpload(tx, a)) }
    if (parts.length === 3 && post && parts[1] === 'photo' && parts[2] === 'confirm') { await body(request); return run((tx, a) => confirmPhoto(tx, a)) }
  } else if (parts.length === 1 && get && parts[0] === 'directory') {
    return run(async (tx, a) => ({ people: await listDirectory(tx, a) }))
  } else if (parts.length === 1 && get && parts[0] === 'team') {
    return run((tx, a) => readTeam(tx, a))
  } else if (parts.length === 2 && get && parts[0] === 'team' && parts[1] === 'choices') {
    return run((tx, a) => teamChoices(tx, a))
  } else if (parts.length === 2 && post && parts[0] === 'team') {
    const id = uuid(parts[1]), data = await body(request)
    return run((tx, a) => moveTeamMember(tx, a, id, data.managerId))
  } else if (parts.length === 1 && get && parts[0] === 'acting') {
    return run((tx, a) => listActing(tx, a))
  } else if (parts.length === 1 && get) {
    const id = uuid(parts[0])
    return run((tx, a) => readProfile(tx, a, id))
  } else if (parts.length === 1 && post) {
    const id = uuid(parts[0]), data = await body(request)
    return run((tx, a) => updateEmployeeProfile(tx, a, id, { department: data.department, jobTitle: data.jobTitle, birthDate: data.birthDate }))
  }
  throw new HttpError(404, 'unknown_endpoint')
}

/** Routes: GET ""(q,status,department,offset), GET|POST :id, POST :id/email, POST :id/active. Operators; a reporting manager may only list and read their own people. */
export async function employeesAdminApi(request: Request, parts: string[]): Promise<Response> {
  const subject = await portalIdentity(request)
  const get = request.method === 'GET', post = request.method === 'POST'
  const run = (work: (tx: QueryClient, actor: Actor) => Promise<unknown>) =>
    transaction(async tx => json(await work(tx, await resolveAuthenticatedSubject(tx, subject))))
  if (parts.length === 0 && get) {
    const q = new URL(request.url).searchParams
    const offset = q.get('offset')
    return run((tx, a) => listEmployees(tx, a, { q: q.get('q') ?? undefined, status: q.get('status') ?? undefined,
      department: q.get('department') ?? undefined, offset: offset === null ? undefined : /^\d+$/.test(offset) ? Number(offset) : NaN }))
  }
  if (parts.length === 1 && get) { const id = uuid(parts[0]); return run((tx, a) => readEmployee(tx, a, id)) }
  if (parts.length === 1 && post) {
    const id = uuid(parts[0]), d = await body(request)
    return run((tx, a) => updateEmployee(tx, a, id, { displayName: d.displayName, whatsappNumber: d.whatsappNumber,
      workType: d.workType, department: d.department, jobTitle: d.jobTitle, birthDate: d.birthDate, joinedOn: d.joinedOn, managerId: d.managerId }))
  }
  if (parts.length === 2 && post && parts[1] === 'email') { const id = uuid(parts[0]), d = await body(request); return run((tx, a) => changeEmployeeEmail(tx, a, id, d.email)) }
  if (parts.length === 2 && post && parts[1] === 'active') { const id = uuid(parts[0]), d = await body(request); return run((tx, a) => setEmployeeActive(tx, a, id, { active: d.active, reason: d.reason })) }
  throw new HttpError(404, 'unknown_endpoint')
}

/** Routes: POST requests (public, always 202), GET requests?scope=pending|decided, POST requests/:id/issue, POST requests/:id/reject. The rest is ADMIN only. */
export async function passwordResetApi(request: Request, parts: string[]): Promise<Response> {
  const get = request.method === 'GET', post = request.method === 'POST'
  if (parts[0] !== 'requests') throw new HttpError(404, 'unknown_endpoint')
  if (parts.length === 1 && post) {
    const d = await body(request)
    const ip = request.headers.get('x-real-ip') ?? request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown'
    await transaction(tx => requestReset(tx, { identifier: d.identifier, note: d.note, ip }))
    return json({ ok: true }, 202)
  }
  const subject = await portalIdentity(request)
  const run = <T>(work: (tx: QueryClient, actor: Actor) => Promise<T>) =>
    transaction(async tx => work(tx, await resolveAuthenticatedSubject(tx, subject)))
  if (parts.length === 1 && get) return json(await run((tx, a) => listResets(tx, a, new URL(request.url).searchParams.get('scope'))))
  if (parts.length === 3 && post && parts[2] === 'issue') {
    const id = uuid(parts[1])
    const result = await run((tx, a) => issueReset(tx, a, id))
    if ('expired' in result) throw new HttpError(409, 'expired')
    return json(result)
  }
  if (parts.length === 3 && post && parts[2] === 'reject') { const id = uuid(parts[1]), d = await body(request); return json(await run((tx, a) => rejectReset(tx, a, id, d.reason))) }
  throw new HttpError(404, 'unknown_endpoint')
}
