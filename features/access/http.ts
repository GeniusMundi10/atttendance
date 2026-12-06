// PURPOSE: Serve profile, photo and directory routes under /api/profile/ to verified portal sessions.
import { portalIdentity } from '../../platform/auth.ts'
import { transaction } from '../../platform/db.ts'
import { body, HttpError, json, uuid } from '../../platform/http.ts'
import { resolveAuthenticatedSubject } from './access.ts'
import type { Actor, QueryClient } from './access.ts'
import { confirmPhoto, listDirectory, readProfile, startPhotoUpload, updateEmployeeProfile, updateOwnProfile } from './profile.ts'
/** Routes: GET|POST me, POST me/photo/upload-url, POST me/photo/confirm, GET directory, GET|POST :employeeId. */
export async function profileApi(request: Request, parts: string[]): Promise<Response> {
  const subject = await portalIdentity(request)
  const get = request.method === 'GET', post = request.method === 'POST'
  const run = (work: (tx: QueryClient, actor: Actor) => Promise<unknown>) =>
    transaction(async tx => json(await work(tx, await resolveAuthenticatedSubject(tx, subject))))
  if (parts[0] === 'me') {
    if (parts.length === 1 && get) return run((tx, a) => readProfile(tx, a, a.employeeId))
    if (parts.length === 1 && post) { const data = await body(request); return run((tx, a) => updateOwnProfile(tx, a, { birthDate: data.birthDate })) }
    if (parts.length === 3 && post && parts[1] === 'photo' && parts[2] === 'upload-url') { await body(request); return run((tx, a) => startPhotoUpload(tx, a)) }
    if (parts.length === 3 && post && parts[1] === 'photo' && parts[2] === 'confirm') { await body(request); return run((tx, a) => confirmPhoto(tx, a)) }
  } else if (parts.length === 1 && get && parts[0] === 'directory') {
    return run(async (tx, a) => ({ people: await listDirectory(tx, a) }))
  } else if (parts.length === 1 && get) {
    const id = uuid(parts[0])
    return run((tx, a) => readProfile(tx, a, id))
  } else if (parts.length === 1 && post) {
    const id = uuid(parts[0]), data = await body(request)
    return run((tx, a) => updateEmployeeProfile(tx, a, id, { department: data.department, jobTitle: data.jobTitle, birthDate: data.birthDate }))
  }
  throw new HttpError(404, 'unknown_endpoint')
}
