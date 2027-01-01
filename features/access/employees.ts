// PURPOSE: Employee management: search, read, edit, change sign-in email, deactivate/reactivate, all audited. A reporting manager lists and reads their own people, and hands them over or takes on people without a manager.
import { HttpError } from '../../platform/http.ts'
import { signDownloads } from '../../platform/storage.ts'
import { updateAuthEmail } from '../../platform/supabase-admin.ts'
import { AccessDeniedError, authorizeHrOperator, isManagerSql, listScope, manages, resolveAuthenticatedSubject } from './access.ts'
import type { Actor, Person, QueryClient, ResolvedActor } from './access.ts'
import { birthDateOf, DEPARTMENTS } from './profile.ts'
import type { Department } from './profile.ts'

export const WORK_TYPES = ['OFFICE', 'FIELD', 'WFH'] as const
export type WorkType = typeof WORK_TYPES[number]
export type EmployeeRow = { employeeId: string, employeeCode: string, displayName: string, department: Department | null,
  jobTitle: string | null, workType: WorkType, active: boolean, photoUrl: string | null,
  /** MANAGER: people report to them, or they are the company's default manager. It comes and goes with those people. */
  role: 'ADMIN' | 'HR' | 'MANAGER' | null }
export type EmployeeDetail = EmployeeRow & { email: string | null, whatsappNumber: string | null, birthDate: string | null, joinedOn: string | null, managerId: string | null,
  /** Who handles leave and corrections when no manager is set; null for that person and in a company without a default. */
  defaultManager: string | null, defaultManagerId: string | null,
  /** The active people whose requests this person handles as their reporting manager (for the default manager, also everyone with none set). */
  reports: { employeeId: string, employeeCode: string, displayName: string }[],
  operatorRole: 'HR' | 'ADMIN' | null, faceRegistered: boolean, createdAt: string | null,
  history: { action: string, actorName: string | null, at: string, detail: Record<string, unknown> }[] }

const PAGE = 50
type Row = { id: string, employee_code: string, display_name: string, department: Department | null, job_title: string | null,
  work_type: WorkType, active: boolean, photo_path: string | null, role: EmployeeRow['role'] }
const COLUMNS = `e.id, e.employee_code, e.display_name, e.department, e.job_title, e.work_type, e.active, e.photo_path,
  COALESCE((SELECT o.role FROM access_operator_roles o WHERE o.employee_id = e.id AND o.active),
    CASE WHEN ${isManagerSql('e.id')} THEN 'MANAGER' END) AS role`
const rowOf = (r: Row, photoUrl: string | null): EmployeeRow => ({ employeeId: r.id, employeeCode: r.employee_code,
  displayName: r.display_name, department: r.department, jobTitle: r.job_title, workType: r.work_type, active: r.active, photoUrl, role: r.role })

/** The verified operator (database role, not a token claim). */
async function operator(client: QueryClient, actor: Actor): Promise<ResolvedActor> {
  await authorizeHrOperator(client, actor)
  return resolveAuthenticatedSubject(client, actor)
}

/** An existing target in another company is off limits (a missing one falls through to the caller's 404). */
async function inCompany(client: QueryClient, op: ResolvedActor, employeeId: string): Promise<void> {
  if ((await client.query('SELECT 1 FROM access_employees WHERE id = $1 AND company <> $2', [employeeId, op.company])).rows.length) throw new AccessDeniedError()
}

export async function listEmployees(client: QueryClient, actor: Actor,
  input: { q?: unknown, status?: unknown, department?: unknown, offset?: unknown }): Promise<{ employees: EmployeeRow[], total: number }> {
  const manager = await listScope(client, actor)
  const op = await resolveAuthenticatedSubject(client, actor)
  const status = input.status ?? 'active'
  if (status !== 'active' && status !== 'inactive' && status !== 'all') throw new HttpError(400, 'invalid_status')
  if (input.department != null && input.department !== '' && !DEPARTMENTS.includes(input.department as Department)) throw new HttpError(400, 'invalid_department')
  const offset = input.offset ?? 0
  if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0 || offset > 100000) throw new HttpError(400, 'invalid_offset')
  const q = input.q == null ? '' : typeof input.q === 'string' ? input.q.trim() : null
  if (q === null || q.length > 80) throw new HttpError(400, 'invalid_query')
  const like = q ? `%${q.replace(/[\\%_]/g, '\\$&')}%` : null
  const where = `e.company = $4 AND ($5::uuid IS NULL OR (e.active AND access_manager_of(e.id) = $5)) AND ($1::text = 'all' OR e.active = ($1 = 'active'))
    AND ($2::text IS NULL OR e.department = $2)
    AND ($3::text IS NULL OR e.display_name ILIKE $3 OR e.employee_code ILIKE $3 OR e.whatsapp_number ILIKE $3
      OR EXISTS (SELECT 1 FROM access_subject_links l JOIN access_signup_requests s
                   ON s.auth_provider = l.auth_provider AND s.auth_subject = l.auth_subject
                  WHERE l.employee_id = e.id AND l.active AND s.email ILIKE $3))`
  const filter = [status, input.department || null, like, op.company, manager]
  const total = Number((await client.query<{ n: string }>(`SELECT count(*) AS n FROM access_employees e WHERE ${where}`, filter)).rows[0]!.n)
  const rows = (await client.query<Row>(
    `SELECT ${COLUMNS} FROM access_employees e WHERE ${where} ORDER BY e.display_name, e.id LIMIT ${PAGE} OFFSET $6`, [...filter, offset])).rows
  const paths = rows.map(r => r.photo_path).filter((p): p is string => p !== null)
  const links = paths.length ? await signDownloads('profile-photos', paths, 3600) : new Map<string, string>()
  return { employees: rows.map(r => rowOf(r, r.photo_path ? links.get(r.photo_path) ?? null : null)), total }
}

export async function readEmployee(client: QueryClient, actor: Actor, employeeId: string): Promise<EmployeeDetail> {
  const me = await resolveAuthenticatedSubject(client, actor)
  // A manager sees who the person is, not their birth year or what HR and Admins changed.
  if (me.employeeId === actor.employeeId && !me.operatorRole && await manages(client, me.employeeId, employeeId))
    return { ...await detailOf(client, employeeId), birthDate: null, history: [] }
  await inCompany(client, await operator(client, actor), employeeId)
  return detailOf(client, employeeId)
}

/** People $1 (a manager) may take on: active, no manager set, not HR, an Admin, the default manager or the manager's own manager. */
const FREE = `e.active AND e.company = access_company_of($1) AND e.id <> $1 AND access_manager_of(e.id) IS DISTINCT FROM $1 AND e.id IS DISTINCT FROM access_manager_of($1)
  AND NOT EXISTS (SELECT 1 FROM access_manager_reports m JOIN access_employees a ON a.id = m.manager_id AND a.active WHERE m.report_id = e.id AND m.active)
  AND NOT EXISTS (SELECT 1 FROM access_operator_roles r WHERE r.employee_id = e.id AND r.active)
  AND NOT EXISTS (SELECT 1 FROM access_companies c WHERE c.default_manager_id = e.id)`
export type TeamChoices = { managers: Person[], free: Person[], defaultManagerId: string | null }
/** What a manager's own Team needs: whom to hand someone over to, and who can be taken on. */
export async function teamChoices(client: QueryClient, actor: Actor): Promise<TeamChoices> {
  await listScope(client, actor)
  const rows = (await client.query<{ id: string, employee_code: string, display_name: string, free: boolean, is_default: boolean }>(
    `SELECT e.id, e.employee_code, e.display_name, (${FREE}) AS free, EXISTS (SELECT 1 FROM access_companies c WHERE c.default_manager_id = e.id) AS is_default
       FROM access_employees e WHERE e.active AND e.company = access_company_of($1) AND e.id <> $1 ORDER BY e.display_name, e.id`, [actor.employeeId])).rows
  const person = (r: typeof rows[number]): Person => ({ employeeId: r.id, employeeCode: r.employee_code, displayName: r.display_name })
  return { managers: rows.map(person), free: rows.filter(r => r.free).map(person), defaultManagerId: rows.find(r => r.is_default)?.id ?? null }
}
/** A manager hands one of their people to someone else, or takes on someone who has no manager. Never someone else's person. */
export async function moveTeamMember(client: QueryClient, actor: Actor, employeeId: string, managerId: unknown): Promise<{ ok: true }> {
  await client.query('SELECT 1 FROM access_employees WHERE id = $1 FOR UPDATE', [employeeId])
  await listScope(client, actor)
  const me = await resolveAuthenticatedSubject(client, actor)
  const allowed = managerId === me.employeeId
    ? (await client.query(`SELECT 1 FROM access_employees e WHERE e.id = $2 AND ${FREE}`, [me.employeeId, employeeId])).rows.length > 0
    : typeof managerId === 'string' && await manages(client, me.employeeId, employeeId)
  if (!allowed) throw new AccessDeniedError()
  await setReportingManager(client, me, employeeId, managerId)
  return { ok: true }
}

async function detailOf(client: QueryClient, employeeId: string): Promise<EmployeeDetail> {
  const row = (await client.query<Row & { whatsapp_number: string | null, birth_date: string | null, joined_on: string | null, email: string | null,
    created_at: Date | null, operator_role: 'HR' | 'ADMIN' | null, face_registered: boolean, manager_id: string | null, default_manager: string | null, default_manager_id: string | null }>(
    `SELECT ${COLUMNS}, e.whatsapp_number, to_char(e.birth_date, 'YYYY-MM-DD') AS birth_date, to_char(e.joined_on, 'YYYY-MM-DD') AS joined_on,
            sr.email, sr.created_at,
            (SELECT r.role FROM access_operator_roles r WHERE r.employee_id = e.id AND r.active) AS operator_role,
            (SELECT m.manager_id FROM access_manager_reports m WHERE m.report_id = e.id AND m.active ORDER BY m.manager_id LIMIT 1) AS manager_id,
            dm.display_name AS default_manager, dm.id AS default_manager_id,
            EXISTS (SELECT 1 FROM kiosk_face_registrations f WHERE f.employee_id = e.id AND f.registered_at IS NOT NULL) AS face_registered
       FROM access_employees e
       LEFT JOIN access_companies c ON c.code = e.company
       LEFT JOIN access_employees dm ON dm.id = c.default_manager_id AND dm.active AND dm.id <> e.id
       LEFT JOIN LATERAL (SELECT s.email, s.created_at FROM access_subject_links l
                            JOIN access_signup_requests s ON s.auth_provider = l.auth_provider AND s.auth_subject = l.auth_subject
                           WHERE l.employee_id = e.id AND l.active ORDER BY s.created_at DESC LIMIT 1) sr ON true
      WHERE e.id = $1`, [employeeId])).rows[0]
  if (!row) throw new HttpError(404, 'unknown_employee')
  const history = (await client.query<{ action: string, actor_name: string | null, created_at: Date, detail: Record<string, unknown> }>(
    `SELECT h.action, a.display_name AS actor_name, h.created_at, h.detail
       FROM access_employee_audit h LEFT JOIN access_employees a ON a.id = h.actor_employee_id
      WHERE h.employee_id = $1 ORDER BY h.id DESC LIMIT 20`, [employeeId])).rows
  const reports = (await client.query<{ id: string, employee_code: string, display_name: string }>(
    `SELECT e.id, e.employee_code, e.display_name FROM access_employees e JOIN access_employees m ON m.id = $1 AND m.company = e.company
      WHERE e.active AND access_manager_of(e.id) = m.id ORDER BY e.display_name, e.id`, [employeeId])).rows
  const photo = row.photo_path ? (await signDownloads('profile-photos', [row.photo_path], 3600)).get(row.photo_path) ?? null : null
  return { ...rowOf(row, photo), email: row.email, whatsappNumber: row.whatsapp_number, birthDate: row.birth_date, joinedOn: row.joined_on, managerId: row.manager_id, defaultManager: row.default_manager, defaultManagerId: row.default_manager_id,
    reports: reports.map(r => ({ employeeId: r.id, employeeCode: r.employee_code, displayName: r.display_name })),
    operatorRole: row.operator_role, faceRegistered: row.face_registered, createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    history: history.map(h => ({ action: h.action, actorName: h.actor_name, at: new Date(h.created_at).toISOString(), detail: h.detail })) }
}

const audit = (client: QueryClient, employeeId: string, actor: Actor, action: string, detail: unknown) =>
  client.query('INSERT INTO access_employee_audit (employee_id, actor_employee_id, action, detail) VALUES ($1, $2, $3, $4::jsonb)',
    [employeeId, actor.employeeId, action, JSON.stringify(detail)])

/** '98765 43210' -> '+919876543210'; '' or null clears. */
export function whatsappOf(value: unknown): string | null {
  if (value === null || value === '') return null
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_whatsapp_number')
  let n = value.replace(/[\s\-()]/g, '')
  if (n === '') return null
  if (/^[6-9][0-9]{9}$/.test(n)) n = '+91' + n
  if (!/^\+[1-9][0-9]{7,14}$/.test(n)) throw new HttpError(400, 'invalid_whatsapp_number')
  return n
}

/** Joining date drives the optional-holiday wait (three months of service) and the pay days; not before 2000, not in the future. */
export function joinedOnOf(d: unknown): string {
  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)
  const real = typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d
  if (!real || d < '2000-01-01' || d > today) throw new HttpError(400, 'invalid_joined_on')
  return d
}

export async function updateEmployee(client: QueryClient, actor: Actor, employeeId: string,
  input: { displayName?: unknown, whatsappNumber?: unknown, workType?: unknown, department?: unknown, jobTitle?: unknown, birthDate?: unknown, joinedOn?: unknown, managerId?: unknown }): Promise<EmployeeDetail> {
  const op = await operator(client, actor)
  await inCompany(client, op, employeeId)
  const next: Record<string, string | null> = {}   // column -> new value
  if (input.displayName !== undefined) {
    const name = typeof input.displayName === 'string' ? input.displayName.trim() : ''
    if (name.length < 1 || name.length > 120) throw new HttpError(400, 'invalid_display_name')
    next.display_name = name
  }
  if (input.whatsappNumber !== undefined) next.whatsapp_number = whatsappOf(input.whatsappNumber)
  if (input.workType !== undefined) {
    if (!WORK_TYPES.includes(input.workType as WorkType)) throw new HttpError(400, 'invalid_work_type')
    next.work_type = input.workType as string
  }
  if (input.department !== undefined) {
    if (input.department !== null && !DEPARTMENTS.includes(input.department as Department)) throw new HttpError(400, 'invalid_department')
    next.department = input.department as string | null
  }
  if (input.jobTitle !== undefined) {
    const title = typeof input.jobTitle === 'string' ? input.jobTitle.trim() : input.jobTitle === null ? '' : undefined
    if (title === undefined || title.length > 80) throw new HttpError(400, 'invalid_job_title')
    next.job_title = title || null
  }
  if (input.birthDate !== undefined) next.birth_date = input.birthDate === null ? null : birthDateOf(input.birthDate)
  if (input.joinedOn !== undefined) next.joined_on = input.joinedOn === null ? null : joinedOnOf(input.joinedOn)
  const cur = (await client.query<Record<string, string | null>>(
    `SELECT display_name, whatsapp_number, work_type, department, job_title, to_char(birth_date, 'YYYY-MM-DD') AS birth_date, to_char(joined_on, 'YYYY-MM-DD') AS joined_on
       FROM access_employees WHERE id = $1 FOR UPDATE`, [employeeId])).rows[0]
  if (!cur) throw new HttpError(404, 'unknown_employee')
  const cols = Object.keys(next).filter(c => next[c] !== cur[c])
  if (cols.length) {
    await client.query(`UPDATE access_employees SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`,
      [employeeId, ...cols.map(c => next[c])])
    const camel = (c: string) => c.replace(/_(\w)/g, (_, ch: string) => ch.toUpperCase())
    await audit(client, employeeId, op, 'employee.update',
      { changed: Object.fromEntries(cols.map(c => [camel(c), { from: cur[c], to: next[c] }])) })
  }
  if (input.managerId !== undefined) await setReportingManager(client, op, employeeId, input.managerId)
  return detailOf(client, employeeId)
}

/** One reporting manager per person (null clears). The manager also approves this person's leave and corrections. */
async function setReportingManager(client: QueryClient, op: ResolvedActor, employeeId: string, value: unknown): Promise<void> {
  if (value !== null && (typeof value !== 'string' || value === employeeId
    || !(await client.query('SELECT 1 FROM access_employees WHERE id::text = $1 AND active AND company = $2', [value, op.company])).rows.length))
    throw new HttpError(400, 'invalid_manager')
  const before = (await client.query<{ id: string, name: string }>(
    `SELECT e.id, e.display_name AS name FROM access_manager_reports m JOIN access_employees e ON e.id = m.manager_id
      WHERE m.report_id = $1 AND m.active ORDER BY e.id`, [employeeId])).rows
  if (before.length === (value ? 1 : 0) && (before[0]?.id ?? null) === value) return
  await client.query('UPDATE access_manager_reports SET active = false WHERE report_id = $1 AND active', [employeeId])
  if (value) await client.query(`INSERT INTO access_manager_reports (manager_id, report_id) VALUES ($1, $2)
    ON CONFLICT (manager_id, report_id) DO UPDATE SET active = true`, [value, employeeId])
  const to = value ? (await client.query<{ name: string }>('SELECT display_name AS name FROM access_employees WHERE id = $1', [value])).rows[0]!.name : null
  await audit(client, employeeId, op, 'employee.manager', { from: before.map(b => b.name).join(', ') || null, to })
}

export async function changeEmployeeEmail(client: QueryClient, actor: Actor, employeeId: string, email: unknown): Promise<EmployeeDetail> {
  const op = await operator(client, actor)
  await inCompany(client, op, employeeId)
  const to = typeof email === 'string' ? email.trim().toLowerCase() : ''
  if (to.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new HttpError(400, 'invalid_email')
  const link = (await client.query<{ auth_provider: string, auth_subject: string }>(
    `SELECT l.auth_provider, l.auth_subject FROM access_subject_links l
      WHERE l.employee_id = $1 AND l.active ORDER BY l.auth_provider, l.auth_subject LIMIT 1 FOR UPDATE`, [employeeId])).rows[0]
  if (!link) {
    if (!(await client.query('SELECT 1 FROM access_employees WHERE id = $1', [employeeId])).rows.length) throw new HttpError(404, 'unknown_employee')
    throw new HttpError(409, 'no_sign_in_account')
  }
  const from = (await client.query<{ email: string }>(
    'SELECT email FROM access_signup_requests WHERE auth_provider = $1 AND auth_subject = $2', [link.auth_provider, link.auth_subject])).rows[0]?.email ?? null
  // ponytail: Supabase is changed first; a later database failure leaves the two out of step until the operator retries.
  await updateAuthEmail(link.auth_subject, to)
  await client.query('UPDATE access_signup_requests SET email = $3 WHERE auth_provider = $1 AND auth_subject = $2', [link.auth_provider, link.auth_subject, to])
  await audit(client, employeeId, op, 'employee.email', { from, to })
  return detailOf(client, employeeId)
}

export async function setEmployeeActive(client: QueryClient, actor: Actor, employeeId: string,
  input: { active: unknown, reason: unknown }): Promise<EmployeeDetail> {
  const op = await operator(client, actor)
  await inCompany(client, op, employeeId)
  if (typeof input.active !== 'boolean') throw new HttpError(400, 'invalid_active')
  const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
  if (reason.length < 1 || reason.length > 500) throw new HttpError(400, 'reason_required')
  if (!input.active && employeeId === op.employeeId) throw new HttpError(400, 'cannot_deactivate_self')
  const target = (await client.query<{ active: boolean, role: 'HR' | 'ADMIN' | null }>(
    `SELECT e.active, (SELECT r.role FROM access_operator_roles r WHERE r.employee_id = e.id AND r.active) AS role
       FROM access_employees e WHERE e.id = $1 FOR UPDATE OF e`, [employeeId])).rows[0]
  if (!target) throw new HttpError(404, 'unknown_employee')
  if (target.role === 'ADMIN' && op.operatorRole !== 'ADMIN') throw new AccessDeniedError()
  if (target.active !== input.active) {
    await client.query('UPDATE access_employees SET active = $2 WHERE id = $1', [employeeId, input.active])
    await audit(client, employeeId, op, input.active ? 'employee.reactivate' : 'employee.deactivate', { reason })
  }
  return detailOf(client, employeeId)
}
