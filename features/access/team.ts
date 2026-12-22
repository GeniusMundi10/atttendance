// PURPOSE: What a signed-in person is (role), who handles their requests, and, for a reporting manager, the people under them with what waits.
import { signDownloads } from '../../platform/storage.ts'
import { resolveAuthenticatedSubject } from './access.ts'
import type { Actor, QueryClient } from './access.ts'

export type Role = 'ADMIN' | 'HR' | 'MANAGER' | 'EMPLOYEE'
export type TeamPerson = { employeeId: string, employeeCode: string, displayName: string, jobTitle: string | null, photoUrl: string | null, waiting: number }
/** `manager` is null when HR and Admins handle this person's requests. `waiting` counts requests, not days. */
export type Team = { role: Role, manager: string | null, people: TeamPerson[], waiting: number }

export async function readTeam(client: QueryClient, actor: Actor): Promise<Team> {
  const me = await resolveAuthenticatedSubject(client, actor)
  const manager = (await client.query<{ name: string }>('SELECT display_name AS name FROM access_employees WHERE id = access_manager_of($1)', [me.employeeId])).rows[0]?.name ?? null
  const rows = (await client.query<{ id: string, employee_code: string, display_name: string, job_title: string | null, photo_path: string | null, waiting: number }>(
    `SELECT e.id, e.employee_code, e.display_name, e.job_title, e.photo_path,
            ((SELECT count(DISTINCT coalesce(batch_id, id)) FROM leave_requests WHERE employee_id = e.id AND status = 'PENDING')
             + (SELECT count(*) FROM correction_days WHERE employee_id = e.id AND status = 'PENDING')
             + (SELECT count(DISTINCT batch_id) FROM attendance_field_requests WHERE employee_id = e.id AND status = 'PENDING'))::int AS waiting
       FROM access_employees e WHERE e.active AND e.company = $2 AND access_reviews($1, e.id) ORDER BY e.display_name, e.id`, [me.employeeId, me.company])).rows
  const paths = rows.flatMap(r => r.photo_path ? [r.photo_path] : [])
  const links = paths.length ? await signDownloads('profile-photos', paths, 3600) : new Map<string, string>()
  return { role: me.operatorRole ?? (rows.length ? 'MANAGER' : 'EMPLOYEE'), manager, waiting: rows.reduce((n, r) => n + r.waiting, 0),
    people: rows.map(r => ({ employeeId: r.id, employeeCode: r.employee_code, displayName: r.display_name, jobTitle: r.job_title,
      photoUrl: r.photo_path ? links.get(r.photo_path) ?? null : null, waiting: r.waiting })) }
}
