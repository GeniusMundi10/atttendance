// PURPOSE: What AdminFlow access means in HR Flow: the sign-in link, the operator role and the login. Kiosk punching and employment status stay with HR.
import { issuerUrl } from '../../platform/auth.ts'
import { transaction } from '../../platform/db.ts'
import { HttpError } from '../../platform/http.ts'
import { createAuthUser, startAuthSession, updateAuthEmail } from '../../platform/supabase-admin.ts'
import { linkSignup } from '../access/access.ts'
import type { QueryClient } from '../access/access.ts'
import { DEPARTMENT_LABELS, type Department } from '../access/profile.ts'
import { COMPANY } from './config.ts'
import { detailsTaken, replaceDetails, replacePhoto } from './details.ts'
import { AdapterRefusal, type Adapter } from './kit/connector.ts'

type Person = { id: string, active: boolean, company: string, subject: string | null, linked: boolean, email: string | null, role: 'HR' | 'ADMIN' | null }

const TAKEN = 'Another HR Flow account already uses this email address.'
/** Every role AdminFlow may give here. AdminFlow reads this list, so a new role added here appears there by itself. */
const ROLES = [
  { key: 'EMPLOYEE', name: 'Employee', description: 'Own attendance, leave and corrections', level: 1 },
  { key: 'HR', name: 'HR', description: 'Attendance, leave and employees of the company', level: 4 },
  { key: 'ADMIN', name: 'Admin', description: 'Everything, including who is HR or Admin', level: 5 },
] as const
type Role = (typeof ROLES)[number]['key']
const isRole = (value: string): value is Role => ROLES.some(role => role.key === value)

/** AdminFlow knows people by their employee ID, or by email the first time. No row lock: setAccess runs one at a time under its advisory lock. */
async function find(tx: QueryClient, by: 'id' | 'email', value: string): Promise<Person | null> {
  const rows = (await tx.query<Person>(
    `SELECT e.id, e.active, e.company, l.auth_subject AS subject, COALESCE(l.active, false) AS linked, u.email,
            (SELECT r.role FROM access_operator_roles r WHERE r.employee_id = e.id AND r.active) AS role
       FROM access_employees e
       LEFT JOIN access_subject_links l ON l.employee_id = e.id AND l.auth_provider = $2
       LEFT JOIN auth.users u ON u.id::text = l.auth_subject
      WHERE ${by === 'id' ? 'e.id::text = $1' : 'lower(u.email) = $1'}`, [value, issuerUrl()])).rows
  return rows[0] ?? null
}

const audit = (tx: QueryClient, employeeId: string, action: string, detail: Record<string, unknown>) =>
  tx.query('INSERT INTO access_employee_audit (employee_id, action, detail) VALUES ($1, $2, $3::jsonb)', [employeeId, action, JSON.stringify(detail)])

/** Someone must always be able to run HR Flow. The caller holds the same lock as promoteAdmin and demoteAdmin's removals. */
async function keepAnAdmin(tx: QueryClient, person: Person) {
  if (person.role !== 'ADMIN' || !person.linked) return
  const others = await tx.query(
    `SELECT 1 FROM access_operator_roles r JOIN access_employees e ON e.id = r.employee_id AND e.active
       JOIN access_subject_links l ON l.employee_id = e.id AND l.active
      WHERE r.active AND r.role = 'ADMIN' AND e.company = $1 AND e.id <> $2 LIMIT 1`, [person.company, person.id])
  if (!others.rows.length) throw new AdapterRefusal('This is the last Admin in HR Flow. Make someone else an Admin first.')
}

/** Ends the sign-in only: records stay, and the kiosk keeps working until HR deactivates the employee. */
async function remove(tx: QueryClient, person: Person) {
  await keepAnAdmin(tx, person)
  await tx.query('UPDATE access_operator_roles SET active = false WHERE employee_id = $1 AND active', [person.id])
  await tx.query('UPDATE access_subject_links SET active = false WHERE employee_id = $1 AND active', [person.id])
  if (person.subject) {
    await tx.query(`UPDATE auth.users SET banned_until = now() + interval '100 years' WHERE id::text = $1 AND (banned_until IS NULL OR banned_until < now() + interval '1 year')`, [person.subject])
    await tx.query('DELETE FROM auth.sessions WHERE user_id::text = $1', [person.subject])
  }
  if (person.linked) await audit(tx, person.id, 'adminflow.remove', { was: person.role ?? 'EMPLOYEE' })
}

/** A new employee with the company's next code and default site, exactly as approving a sign-up gives. HR still approves the face. */
async function create(tx: QueryClient, email: string, fullName: string): Promise<Person> {
  const namesake = await tx.query(
    `SELECT 1 FROM access_employees e WHERE e.company = $1 AND lower(btrim(e.display_name)) = lower($2)
        AND NOT EXISTS (SELECT 1 FROM access_subject_links l WHERE l.employee_id = e.id) LIMIT 1`, [COMPANY, fullName])
  if (namesake.rows.length) throw new AdapterRefusal('HR Flow already has an employee with this name and no login. Ask HR to check before adding a second one.')

  let subject = (await tx.query<{ id: string }>('SELECT id::text AS id FROM auth.users WHERE lower(email) = $1', [email])).rows[0]?.id
  if (subject) {
    // Anyone can sign up with any address, so an account nobody approved may be someone else's: throw its password away and sign it out.
    await tx.query(`UPDATE auth.users SET encrypted_password = '', recovery_token = '', email_change = '', email_change_token_new = '', email_change_token_current = ''
                     WHERE id::text = $1`, [subject])
    await tx.query('DELETE FROM auth.sessions WHERE user_id::text = $1', [subject])
  } else subject = await createAuthUser(email, fullName)

  const request = (await tx.query<{ request_id: string, company: string }>(
    `INSERT INTO access_signup_requests (auth_provider, auth_subject, email, display_name, company) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (auth_provider, auth_subject) DO UPDATE SET email = EXCLUDED.email, display_name = EXCLUDED.display_name
     RETURNING request_id, company`, [issuerUrl(), subject, email, fullName, COMPANY])).rows[0]!
  if (request.company !== COMPANY) throw new AdapterRefusal('This person signed up for another company in HR Flow.')
  const { employeeId } = await linkSignup(tx, request.request_id)
  return { id: employeeId, active: true, company: COMPANY, subject, linked: true, email, role: null }
}

async function grant(tx: QueryClient, person: Person, role: Role, email: string, passwordHash: string | null) {
  if (person.company !== COMPANY) throw new AdapterRefusal('This person belongs to another company in HR Flow.')
  if (!person.active) throw new AdapterRefusal('HR has deactivated this person in HR Flow. Reactivate them there first.')
  if (!person.subject) throw new AdapterRefusal('This employee has no login in HR Flow.')
  if (role !== 'ADMIN') await keepAnAdmin(tx, person)

  // Supabase changes the login itself, so this comes before this transaction touches (and locks) the same row.
  if (person.email?.toLowerCase() !== email) await updateAuthEmail(person.subject, email)
  await tx.query('UPDATE access_signup_requests SET email = $3 WHERE auth_provider = $1 AND auth_subject = $2 AND email <> $3', [issuerUrl(), person.subject, email])

  await tx.query('UPDATE access_subject_links SET active = true WHERE employee_id = $1 AND auth_provider = $2 AND NOT active', [person.id, issuerUrl()])
  await tx.query('UPDATE auth.users SET banned_until = NULL WHERE id::text = $1 AND banned_until IS NOT NULL', [person.subject])
  if (role === 'EMPLOYEE') await tx.query('UPDATE access_operator_roles SET active = false WHERE employee_id = $1 AND active', [person.id])
  else await tx.query(`INSERT INTO access_operator_roles (employee_id, role) VALUES ($1, $2)
    ON CONFLICT (employee_id) DO UPDATE SET role = EXCLUDED.role, active = true`, [person.id, role])
  if (!person.linked || (person.role ?? 'EMPLOYEE') !== role) await audit(tx, person.id, 'adminflow.access', { was: person.linked ? person.role ?? 'EMPLOYEE' : null, now: role })

  if (passwordHash === null) return
  // People stay signed in on their phones. The readable password never arrives here.
  if (!/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(passwordHash)) throw new AdapterRefusal('AdminFlow sent a password HR Flow cannot use.')
  await tx.query('UPDATE auth.users SET encrypted_password = $2, updated_at = now() WHERE id::text = $1 AND encrypted_password IS DISTINCT FROM $2', [person.subject, passwordHash])
}

/** Database messages can hold personal data, and the kit logs what is thrown: keep only the kind of problem. */
async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try { return await work() }
  catch (error) {
    if (error instanceof AdapterRefusal) throw error
    if (error instanceof HttpError && error.code === 'email_taken') throw new AdapterRefusal(TAKEN)
    if (error instanceof RangeError) throw new AdapterRefusal('HR Flow has no active site for new people. Add one there first.')
    throw new Error('AdminFlow request failed: ' + String((error as { code?: unknown })?.code ?? (error instanceof Error ? error.name : 'unknown')))
  }
}

export const adapter: Adapter = {
  setAccess: ({ person, roles }) => guarded(async () => {
    const role = roles[0]?.role ?? null
    if (roles.length > 1) throw new AdapterRefusal('A person has one role in HR Flow.')
    if (role !== null && !isRole(role)) throw new AdapterRefusal(`HR Flow has no role called "${role}".`)
    const email = person.email.trim().toLowerCase(), name = person.fullName.trim().slice(0, 120)
    const answer = await transaction(async tx => {
      // The lock demoteAdmin takes: two removals at once must not leave HR Flow without an Admin.
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('access:admins', 0))")
      const found = person.localId ? await find(tx, 'id', person.localId) : await find(tx, 'email', email)
      if (person.localId && !found) throw new AdapterRefusal('This employee no longer exists in HR Flow.')
      if (role === null) {
        if (found) await remove(tx, found)
        return { localId: found?.id ?? null }
      }
      const target = found ?? await create(tx, email, name)
      await grant(tx, target, role, email, person.passwordHash)
      if (person.details) await replaceDetails(tx, target.id, COMPANY, name, person.details)
      return { localId: target.id }
    })
    if (answer.localId && role !== null && person.details) await replacePhoto(answer.localId, person.details.photo)
    return answer
  }),

  startSession: localId => guarded(async () => {
    const person = await transaction(tx => find(tx, 'id', localId))
    if (!person?.active || !person.linked || !person.email || person.company !== COMPANY) throw new AdapterRefusal('This account is switched off in HR Flow.')
    const session = await startAuthSession(person.email)
    if (session.userId !== person.subject) throw new Error('Wrong account')
    return { accessToken: session.accessToken, refreshToken: session.refreshToken }
  }),

  listRoles: async () => [...ROLES],
  detailsTaken,

  /** Those who can sign in now, so the same people startSession accepts. */
  listPeople: () => guarded(async () => {
    const people = await transaction(tx => tx.query<{ id: string, email: string, name: string, role: Role, code: string, department: Department | null, title: string | null, phone: string | null, joined: string | null }>(
      `SELECT e.id, lower(u.email) AS email, e.display_name AS name, e.employee_code AS code, e.department, e.job_title AS title, e.whatsapp_number AS phone, to_char(e.joined_on, 'YYYY-MM-DD') AS joined,
              COALESCE((SELECT r.role FROM access_operator_roles r WHERE r.employee_id = e.id AND r.active), 'EMPLOYEE') AS role
         FROM access_employees e
         JOIN access_subject_links l ON l.employee_id = e.id AND l.auth_provider = $2 AND l.active
         JOIN auth.users u ON u.id::text = l.auth_subject
        WHERE e.active AND e.company = $1 AND u.email IS NOT NULL AND (u.banned_until IS NULL OR u.banned_until < now())
        ORDER BY e.id`, [COMPANY, issuerUrl()]))
    return people.rows.map(({ id, email, name, role, code, department, title, phone, joined }) => ({ localId: id, email, fullName: name, roles: [{ role, scope: null }],
      details: { employeeId: code, mobile: phone ?? '', joiningDate: joined ?? '', department: department ? DEPARTMENT_LABELS[department] : '', designation: title ?? '' } }))
  }),
}
