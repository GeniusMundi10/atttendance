// PURPOSE: Onboarding checklist for employees Admin switches on: six derived steps, policy text and completion.
import { AccessDeniedError, authorizeAdmin, resolveAuthenticatedSubject } from '../access/access.ts'
import type { Actor, QueryClient } from '../access/access.ts'
import { profileFacts } from '../access/profile.ts'
import { requiredDocumentsStatus } from '../documents/documents.ts'
import { HttpError } from '../../platform/http.ts'

export type StepId = 'details' | 'documents' | 'photo' | 'face' | 'policy' | 'complete'
export type OnboardingStatus = { employeeId: string, displayName: string, startedAt: string, completedAt: string | null,
  steps: { id: StepId, done: boolean }[], doneCount: number, total: 6, missingDocuments: string[] }

type Row = { employee_id: string, display_name: string, started_at: Date, completed_at: Date | null, policy_accepted_at: Date | null }

/** Status for any employees that have an onboarding row, with a fixed number of queries. */
async function statuses(client: QueryClient, ids: string[]): Promise<Map<string, OnboardingStatus>> {
  const out = new Map<string, OnboardingStatus>()
  if (!ids.length) return out
  const rows = (await client.query<Row>(
    `SELECT o.employee_id, e.display_name, o.started_at, o.completed_at, o.policy_accepted_at
       FROM onboarding_employees o JOIN access_employees e ON e.id = o.employee_id
      WHERE o.employee_id = ANY($1::uuid[])`, [ids])).rows
  const found = rows.map(r => r.employee_id)
  const facts = await profileFacts(client, found), docs = await requiredDocumentsStatus(client, found)
  const face = await client.query<{ employee_id: string }>(
    'SELECT employee_id FROM kiosk_face_registrations WHERE employee_id = ANY($1::uuid[]) AND registered_at IS NOT NULL', [found])
  const faced = new Set(face.rows.map(r => r.employee_id))
  for (const r of rows) {
    const f = facts.get(r.employee_id), d = docs.get(r.employee_id)
    const docsDone = !!d && d.verified === d.required
    const done: Record<StepId, boolean> = {
      details: !!f?.hasDetails, documents: docsDone, photo: !!f?.hasPhoto,
      face: faced.has(r.employee_id), policy: r.policy_accepted_at !== null, complete: r.completed_at !== null,
    }
    const steps = (Object.keys(done) as StepId[]).map(id => ({ id, done: done[id] }))
    out.set(r.employee_id, { employeeId: r.employee_id, displayName: r.display_name, startedAt: r.started_at.toISOString(),
      completedAt: r.completed_at?.toISOString() ?? null, steps, doneCount: steps.filter(s => s.done).length, total: 6,
      missingDocuments: d && !docsDone ? d.missing : [] })
  }
  return out
}

/** An existing employee of another company is off limits (a missing one falls through to the caller's 404). */
const inCompany = async (client: QueryClient, company: string, id: string) => {
  if ((await client.query('SELECT 1 FROM access_employees WHERE id = $1 AND company <> $2', [id, company])).rows.length) throw new AccessDeniedError()
}

const one = async (client: QueryClient, id: string) => {
  const s = (await statuses(client, [id])).get(id)
  if (!s) throw new HttpError(404, 'unknown_employee')
  return s
}

export async function ownOnboarding(client: QueryClient, actor: Actor): Promise<OnboardingStatus | null> {
  const on = await client.query('SELECT 1 FROM onboarding_employees WHERE employee_id = $1 AND active', [actor.employeeId])
  return on.rows.length ? one(client, actor.employeeId) : null
}

export async function latestPolicy(client: QueryClient, company: string): Promise<{ version: number, body: string } | null> {
  const r = await client.query<{ version: number, body: string }>('SELECT version, body FROM onboarding_policies WHERE company = $1 ORDER BY version DESC LIMIT 1', [company])
  return r.rows[0] ?? null
}

export async function acceptPolicy(client: QueryClient, actor: Actor, version: unknown): Promise<OnboardingStatus> {
  if (!Number.isInteger(version)) throw new HttpError(400, 'invalid_version')
  const row = await client.query('SELECT 1 FROM onboarding_employees WHERE employee_id = $1 AND active FOR UPDATE', [actor.employeeId])
  if (!row.rows.length) throw new HttpError(404, 'onboarding_off')
  const policy = await latestPolicy(client, (await resolveAuthenticatedSubject(client, actor)).company)
  if (!policy) throw new HttpError(404, 'no_policy')
  if (policy.version !== version) throw new HttpError(409, 'policy_changed')
  await client.query(
    `UPDATE onboarding_employees SET policy_version = $2, policy_accepted_at = COALESCE(policy_accepted_at, clock_timestamp())
      WHERE employee_id = $1`, [actor.employeeId, policy.version])
  return one(client, actor.employeeId)
}

export async function writePolicy(client: QueryClient, actor: Actor, text: unknown): Promise<{ version: number }> {
  const admin = await authorizeAdmin(client, actor)
  const body = typeof text === 'string' ? text.trim() : ''
  if (body.length < 1 || body.length > 20000) throw new HttpError(400, 'invalid_policy')
  const r = await client.query<{ version: number }>('INSERT INTO onboarding_policies(body, created_by, company) VALUES ($1,$2,$3) RETURNING version', [body, admin.employeeId, admin.company])
  return { version: r.rows[0]!.version }
}

export async function onboardingPeople(client: QueryClient, actor: Actor): Promise<OnboardingStatus[]> {
  const admin = await authorizeAdmin(client, actor)
  const ids = (await client.query<{ employee_id: string }>(
    `SELECT o.employee_id FROM onboarding_employees o JOIN access_employees e ON e.id = o.employee_id
      WHERE o.active AND o.completed_at IS NULL AND e.company = $1 ORDER BY o.started_at, o.employee_id`, [admin.company])).rows.map(r => r.employee_id)
  const all = await statuses(client, ids)
  return ids.map(id => all.get(id)!)
}

export async function startOnboarding(client: QueryClient, actor: Actor, employeeId: string): Promise<OnboardingStatus> {
  const admin = await authorizeAdmin(client, actor)
  await inCompany(client, admin.company, employeeId)
  const emp = await client.query('SELECT 1 FROM access_employees WHERE id = $1 AND active', [employeeId])
  if (!emp.rows.length) throw new HttpError(404, 'unknown_employee')
  await client.query(
    `INSERT INTO onboarding_employees(employee_id, started_by) VALUES ($1,$2)
     ON CONFLICT (employee_id) DO UPDATE SET active = true`, [employeeId, admin.employeeId])
  return one(client, employeeId)
}

export async function stopOnboarding(client: QueryClient, actor: Actor, employeeId: string): Promise<{ ok: true }> {
  const admin = await authorizeAdmin(client, actor)
  await inCompany(client, admin.company, employeeId)
  const r = await client.query('UPDATE onboarding_employees SET active = false WHERE employee_id = $1 RETURNING 1', [employeeId])
  if (!r.rows.length) throw new HttpError(404, 'unknown_employee')
  return { ok: true }
}

export async function completeOnboarding(client: QueryClient, actor: Actor, employeeId: string): Promise<OnboardingStatus> {
  const admin = await authorizeAdmin(client, actor)
  await inCompany(client, admin.company, employeeId)
  const row = await client.query<{ completed_at: Date | null }>('SELECT completed_at FROM onboarding_employees WHERE employee_id = $1 FOR UPDATE', [employeeId])
  if (!row.rows.length) throw new HttpError(404, 'unknown_employee')
  if (row.rows[0]!.completed_at) return one(client, employeeId)
  const status = await one(client, employeeId)
  if (!status.steps.slice(0, 5).every(s => s.done)) throw new HttpError(409, 'steps_incomplete')
  await client.query('UPDATE onboarding_employees SET completed_by = $2, completed_at = clock_timestamp() WHERE employee_id = $1', [employeeId, admin.employeeId])
  return one(client, employeeId)
}
