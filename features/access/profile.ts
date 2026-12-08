// PURPOSE: Employee profile (department, role, birth date, photo) and directory with birth-year privacy.
import { randomUUID } from 'node:crypto'
import { HttpError } from '../../platform/http.ts'
import { confirmUpload, remove, signDownload, signDownloads, signUpload } from '../../platform/storage.ts'
import { AccessDeniedError, assertSameCompany, authorizeHrOperator, listReadableEmployees, resolveAuthenticatedSubject, TEAM_LIMIT } from './access.ts'
import type { Actor, QueryClient } from './access.ts'

export const DEPARTMENTS = ['SALES','MARKETING','OPERATIONS','HR','ADMIN','ACCOUNTS','TECH','FOUNDERS_OFFICE'] as const
export type Department = typeof DEPARTMENTS[number]
export const DEPARTMENT_LABELS: Record<Department, string> = {
  SALES: 'Sales', MARKETING: 'Marketing', OPERATIONS: 'Operations', HR: 'HR', ADMIN: 'Admin',
  ACCOUNTS: 'Accounts', TECH: 'Tech', FOUNDERS_OFFICE: 'Founders Office',
}
export type Profile = { employeeId: string, employeeCode: string, displayName: string, department: Department | null,
  jobTitle: string | null, birthDate: string | null, photoUrl: string | null }
export type DirectoryEntry = { employeeId: string, employeeCode: string, displayName: string, department: Department | null,
  jobTitle: string | null, birthday: string | null, photoUrl: string | null }

type Row = { id: string, employee_code: string, display_name: string, department: Department | null, job_title: string | null,
  birth_date: string | null, photo_path: string | null }

async function self(client: QueryClient, actor: Actor): Promise<Actor> {
  const resolved = await resolveAuthenticatedSubject(client, actor)
  if (resolved.employeeId !== actor.employeeId) throw new AccessDeniedError()
  return resolved
}

async function profileOf(client: QueryClient, employeeId: string): Promise<Profile> {
  const row = (await client.query<Row>(
    `SELECT id, employee_code, display_name, department, job_title, to_char(birth_date,'YYYY-MM-DD') AS birth_date, photo_path
       FROM access_employees WHERE id = $1 AND active`, [employeeId])).rows[0]
  if (!row) throw new AccessDeniedError()
  return {
    employeeId: row.id, employeeCode: row.employee_code, displayName: row.display_name, department: row.department,
    jobTitle: row.job_title, birthDate: row.birth_date, photoUrl: row.photo_path ? await signDownload('profile-photos', row.photo_path, 3600) : null,
  }
}

export async function readProfile(client: QueryClient, actor: Actor, employeeId: string): Promise<Profile> {
  const me = await self(client, actor)
  if (me.employeeId !== employeeId) { await authorizeHrOperator(client, actor); await assertSameCompany(client, actor, employeeId) }
  return profileOf(client, employeeId)
}

/** Real calendar date, 1940 or later, and at least 15 years old today (IST). */
export function birthDateOf(value: unknown): string {
  const m = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null
  if (!m || new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!)).toISOString().slice(0, 10) !== value) throw new HttpError(400, 'invalid_birth_date')
  const date = value as string
  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)
  const youngest = `${+today.slice(0, 4) - 15}${today.slice(4)}`
  if (date < '1940-01-01' || date > youngest) throw new HttpError(400, 'invalid_birth_date')
  return date
}

export async function updateEmployeeProfile(client: QueryClient, actor: Actor, employeeId: string,
  input: { department?: unknown, jobTitle?: unknown, birthDate?: unknown }): Promise<Profile> {
  await authorizeHrOperator(client, actor)
  await assertSameCompany(client, actor, employeeId)
  const sets: string[] = [], values: unknown[] = [employeeId]
  if (input.department !== undefined) {
    if (input.department !== null && !DEPARTMENTS.includes(input.department as Department)) throw new HttpError(400, 'invalid_department')
    values.push(input.department); sets.push(`department = $${values.length}`)
  }
  if (input.jobTitle !== undefined) {
    // Blank clears the role; otherwise up to 80 characters after trimming.
    const title = typeof input.jobTitle === 'string' ? input.jobTitle.trim() : input.jobTitle === null ? '' : undefined
    if (title === undefined || title.length > 80) throw new HttpError(400, 'invalid_job_title')
    values.push(title || null); sets.push(`job_title = $${values.length}`)
  }
  if (input.birthDate !== undefined) { values.push(birthDateOf(input.birthDate)); sets.push(`birth_date = $${values.length}`) }
  if (sets.length) {
    const done = await client.query(`UPDATE access_employees SET ${sets.join(', ')} WHERE id = $1 AND active RETURNING id`, values)
    if (!done.rows.length) throw new AccessDeniedError()
  }
  return profileOf(client, employeeId)
}

export async function startPhotoUpload(client: QueryClient, actor: Actor): Promise<{ uploadUrl: string }> {
  const me = await self(client, actor)
  const path = `${me.employeeId}/${randomUUID()}.img`
  await client.query('UPDATE access_employees SET pending_photo_path = $2 WHERE id = $1', [me.employeeId, path])
  return { uploadUrl: await signUpload('profile-photos', path) }
}

export async function confirmPhoto(client: QueryClient, actor: Actor): Promise<Profile> {
  const me = await self(client, actor)
  // No row lock across the Storage call: every request's sign-in check reads this row FOR SHARE,
  // so holding FOR UPDATE here froze the whole app for this person until the call ended.
  const row = (await client.query<{ photo_path: string | null, pending_photo_path: string | null }>(
    'SELECT photo_path, pending_photo_path FROM access_employees WHERE id = $1', [me.employeeId])).rows[0]
  if (!row?.pending_photo_path) throw new HttpError(409, 'no_pending_photo')
  await confirmUpload('profile-photos', row.pending_photo_path)
  const done = await client.query('UPDATE access_employees SET photo_path = pending_photo_path, pending_photo_path = NULL WHERE id = $1 AND pending_photo_path = $2 AND photo_path IS NOT DISTINCT FROM $3 RETURNING id',
    [me.employeeId, row.pending_photo_path, row.photo_path])
  if (!done.rows.length) throw new HttpError(409, 'no_pending_photo')
  const profile = await profileOf(client, me.employeeId)
  // ponytail: removal is last and best-effort; a commit failure after it can orphan nothing worse than the old object.
  if (row.photo_path) await remove('profile-photos', [row.photo_path]).catch(() => {})
  return profile
}

export async function listDirectory(client: QueryClient, actor: Actor): Promise<DirectoryEntry[]> {
  const me = await self(client, actor)
  const people = await listReadableEmployees(client, actor, { limit: TEAM_LIMIT })
  if (!people.length) return []
  const rows = (await client.query<Omit<Row, 'birth_date'> & { birthday: string | null }>(
    `SELECT id, employee_code, display_name, department, job_title, to_char(birth_date,'MM-DD') AS birthday, photo_path
       FROM access_employees WHERE id = ANY($1::uuid[])`, [people.map(p => p.employeeId)])).rows
  const operator = me.operatorRole === 'HR' || me.operatorRole === 'ADMIN'
  const visible = (r: { id: string, photo_path: string | null }) => (operator || r.id === me.employeeId) ? r.photo_path : null
  const paths = rows.map(visible).filter((p): p is string => p !== null)
  const links = paths.length ? await signDownloads('profile-photos', paths, 3600) : new Map<string, string>()
  const byId = new Map(rows.map(r => [r.id, r]))
  return people.flatMap(p => {
    const r = byId.get(p.employeeId)
    if (!r) return []
    const path = visible(r)
    return [{ employeeId: r.id, employeeCode: r.employee_code, displayName: r.display_name, department: r.department,
      jobTitle: r.job_title, birthday: r.birthday, photoUrl: path ? links.get(path) ?? null : null }]
  })
}

/** No auth: internal, for onboarding. */
export async function profileFacts(client: QueryClient, employeeIds: string[]): Promise<Map<string, { hasDetails: boolean, hasPhoto: boolean }>> {
  const rows = (await client.query<{ id: string, has_details: boolean, has_photo: boolean }>(
    `SELECT id, (department IS NOT NULL AND birth_date IS NOT NULL) AS has_details, (photo_path IS NOT NULL) AS has_photo
       FROM access_employees WHERE id = ANY($1::uuid[])`, [employeeIds])).rows
  return new Map(rows.map(r => [r.id, { hasDetails: r.has_details, hasPhoto: r.has_photo }]))
}
