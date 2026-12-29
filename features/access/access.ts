// PURPOSE: Enforce employee kiosk eligibility and receipt reading with database owned scope.
export interface QueryClient {
  query<R extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    values?: unknown[],
  ): Promise<{ rows: R[] }>;
}

export interface VerifiedSubject {
  authProvider: string;
  authSubject: string;
  aal?: string;
}

export interface Actor {
  employeeId: string;
  authProvider: string;
  authSubject: string;
  aal?: string;
  operatorRole?: 'HR' | 'ADMIN' | null;
  /** Always set by resolveAuthenticatedSubject; optional so hand-built test actors still compile. */
  company?: string;
}

export type ResolvedActor = Actor & { company: string };

export interface ActiveSiteAssignment {
  siteId: string;
  siteName: string;
}

export class AccessDeniedError extends Error {
  constructor(message = 'Access denied') {
    super(message);
    this.name = 'AccessDeniedError';
  }
}

export class AccessMfaRequiredError extends AccessDeniedError {
  constructor() {
    super('MFA required');
    this.name = 'AccessMfaRequiredError';
  }
}

function nonempty(value: string): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Call inside the same pg transaction that records the punch. */
export async function checkKioskEligibility(
  client: QueryClient,
  input: { employeeId: string; siteId: string },
): Promise<void> {
  const result = await client.query(
    `SELECT e.id
       FROM access_employees e
       JOIN access_employee_sites es ON es.employee_id = e.id
       JOIN access_sites s ON s.id = es.site_id
      WHERE e.id = $1 AND s.id = $2
        AND e.active AND es.active AND s.active
      FOR SHARE OF e, es, s`,
    [input.employeeId, input.siteId],
  );
  if (result.rows.length !== 1) throw new AccessDeniedError('Employee is not active at this site');
}

/** Return active employee assignments to active sites for enrollment site selection. */
export async function listActiveSiteAssignments(
  client: QueryClient,
  employeeId: string,
): Promise<ActiveSiteAssignment[]> {
  const result = await client.query<{ site_id: string; site_name: string }>(
    `SELECT s.id AS site_id, s.name AS site_name
       FROM access_employees e
       JOIN access_employee_sites es ON es.employee_id = e.id AND es.active
       JOIN access_sites s ON s.id = es.site_id AND s.active
      WHERE e.id = $1 AND e.active
      ORDER BY s.name, s.id`,
    [employeeId],
  );
  return result.rows.map(row => ({ siteId: row.site_id, siteName: row.site_name }));
}

/** The caller must verify the token before passing its issuer, subject, and AAL. */
export async function resolveAuthenticatedSubject(
  client: QueryClient,
  subject: VerifiedSubject,
): Promise<ResolvedActor> {
  if (!nonempty(subject.authProvider) || !nonempty(subject.authSubject)) {
    throw new AccessDeniedError();
  }
  const result = await client.query<{ employee_id: string; operator_role: 'HR' | 'ADMIN' | null; company: string }>(
    `SELECT l.employee_id, r.role AS operator_role, e.company
       FROM access_subject_links l
       JOIN access_employees e ON e.id = l.employee_id
       LEFT JOIN access_operator_roles r ON r.employee_id = e.id AND r.active
      WHERE l.auth_provider = $1 AND l.auth_subject = $2
        AND l.active AND e.active
      FOR SHARE OF l, e`,
    [subject.authProvider, subject.authSubject],
  );
  if (result.rows.length !== 1) throw new AccessDeniedError();
  if (result.rows[0]!.operator_role === 'HR' && subject.aal !== 'aal2') {
    throw new AccessMfaRequiredError();
  }
  return {
    employeeId: result.rows[0]!.employee_id,
    authProvider: subject.authProvider,
    authSubject: subject.authSubject,
    aal: subject.aal,
    operatorRole: result.rows[0]!.operator_role,
    company: result.rows[0]!.company,
  };
}

/** The target must exist and belong to the actor's company. Call before any operator action on another employee. */
export async function assertSameCompany(client: QueryClient, actor: Actor, employeeId: string): Promise<void> {
  const resolved = await resolveAuthenticatedSubject(client, actor);
  const result = await client.query('SELECT 1 FROM access_employees WHERE id = $1 AND company = $2', [employeeId, resolved.company]);
  if (result.rows.length !== 1) throw new AccessDeniedError();
}

/** Resolve the actor first; never accept role or employeeId from an HTTP claim. */
export async function authorizeReceiptRead(
  client: QueryClient,
  input: { actor: Actor; employeeId: string },
): Promise<void> {
  const actor = await resolveAuthenticatedSubject(client, input.actor);
  if (actor.employeeId !== input.actor.employeeId) throw new AccessDeniedError();
  const result = await client.query(
    `SELECT target.id
       FROM access_employees target
      WHERE target.id = $2 AND target.active
        AND (
          target.id = $1
          OR EXISTS (
            SELECT 1 FROM access_operator_roles r
             WHERE r.employee_id = $1 AND r.active AND r.role IN ('HR', 'ADMIN')
               AND target.company = access_company_of($1)
          )
          OR (target.company = access_company_of($1) AND access_manager_of(target.id) = $1)
        )`,
    [actor.employeeId, input.employeeId],
  );
  if (result.rows.length !== 1) throw new AccessDeniedError();
}

/** Verify a linked operator (HR requires trusted AAL2), or the person's reporting manager, before a face approval or reset. */
export async function authorizeFaceRegistrationReset(
  client: QueryClient,
  input: { actor: Actor; employeeId: string },
): Promise<void> {
  const actor = await resolveAuthenticatedSubject(client, input.actor);
  if (actor.employeeId === input.actor.employeeId && !actor.operatorRole && await manages(client, actor.employeeId, input.employeeId)) return;
  if (actor.employeeId !== input.actor.employeeId || (actor.operatorRole !== 'ADMIN' && actor.aal !== 'aal2')) {
    throw new AccessDeniedError();
  }
  const result = await client.query(
    `SELECT target.id
       FROM access_employees target
       JOIN access_operator_roles role ON role.employee_id = $1 AND role.active AND role.role IN ('HR', 'ADMIN')
      WHERE target.id = $2 AND target.company = access_company_of($1)
      FOR SHARE OF target, role`,
    [actor.employeeId, input.employeeId],
  );
  if (result.rows.length !== 1) throw new AccessDeniedError();
}

/** Verify a linked operator for HR work queues; HR requires trusted AAL2. */
export async function authorizeHrOperator(client: QueryClient, actor: Actor): Promise<void> {
  const resolved = await resolveAuthenticatedSubject(client, actor);
  if (resolved.employeeId !== actor.employeeId || (resolved.operatorRole !== 'ADMIN' && actor.aal !== 'aal2')) throw new AccessDeniedError();
  const result = await client.query(
    `SELECT 1 FROM access_operator_roles WHERE employee_id = $1 AND active AND role IN ('HR', 'ADMIN')`,
    [actor.employeeId],
  );
  if (result.rows.length !== 1) throw new AccessDeniedError();
}

/** Role grants require a database-backed ADMIN actor, never a role from the token. */
export async function authorizeAdmin(client: QueryClient, actor: Actor): Promise<ResolvedActor> {
  const resolved = await resolveAuthenticatedSubject(client, actor);
  if (resolved.employeeId !== actor.employeeId || resolved.operatorRole !== 'ADMIN') throw new AccessDeniedError();
  const role = await client.query(
    `SELECT 1 FROM access_operator_roles WHERE employee_id = $1 AND active AND role = 'ADMIN' FOR SHARE`,
    [resolved.employeeId],
  );
  if (role.rows.length !== 1) throw new AccessDeniedError();
  return resolved;
}

/** SQL: the employee is a reporting manager, now: people report to them, or they are the company's default manager. */
export const isManagerSql = (id: string) => `(EXISTS (SELECT 1 FROM access_manager_reports t JOIN access_employees p ON p.id = t.report_id AND p.active WHERE t.manager_id = ${id} AND t.active)
  OR EXISTS (SELECT 1 FROM access_companies dc WHERE dc.default_manager_id = ${id}))`;
/** A reporting manager is an Admin for their own active people only. `actorId` must come from a verified actor. */
export async function manages(client: QueryClient, actorId: string, employeeId: string): Promise<boolean> {
  return (await client.query(`SELECT 1 FROM access_employees e WHERE e.id::text = $2 AND e.active AND e.company = access_company_of($1) AND access_manager_of(e.id) = $1`,
    [actorId, employeeId])).rows.length > 0;
}
/** An ADMIN (the caller still checks the company), or the reporting manager of this person. */
export async function authorizeAdminFor(client: QueryClient, actor: Actor, employeeId: string): Promise<ResolvedActor> {
  const me = await resolveAuthenticatedSubject(client, actor);
  if (me.employeeId === actor.employeeId && me.operatorRole !== 'ADMIN' && await manages(client, me.employeeId, employeeId)) return me;
  return authorizeAdmin(client, actor);
}
/** For lists: null for HR and Admins (the whole company), or the id of the manager whose people alone may be listed. Anyone else is refused. */
export async function listScope(client: QueryClient, actor: Actor): Promise<string | null> {
  const me = await resolveAuthenticatedSubject(client, actor);
  if (me.employeeId === actor.employeeId && !me.operatorRole
    && (await client.query(`SELECT 1 WHERE ${isManagerSql('$1::uuid')}`, [me.employeeId])).rows.length) return me.employeeId;
  await authorizeHrOperator(client, actor);
  return null;
}

/**
 * Who may act for whom (leave and corrections on someone's behalf): an ADMIN for everyone in their company, a reporting manager
 * (the company's default manager included) for their own people. Never for oneself, never across companies. $1 = actor, `e` = the person.
 */
const ACTS_FOR = `e.id <> $1 AND e.company = access_company_of($1) AND (access_manager_of(e.id) = $1
  OR EXISTS (SELECT 1 FROM access_operator_roles r WHERE r.employee_id = $1 AND r.active AND r.role = 'ADMIN'))`;
/** `actorId` must come from a verified actor. */
export async function actsFor(client: QueryClient, actorId: string, employeeId: string): Promise<boolean> {
  return (await client.query(`SELECT 1 FROM access_employees e WHERE e.id = $2 AND ${ACTS_FOR}`, [actorId, employeeId])).rows.length > 0;
}

export interface Person { employeeId: string; employeeCode: string; displayName: string }
/** The signed-in person and the active people they may act for (empty for most). */
export async function listActing(client: QueryClient, actor: Actor): Promise<{ me: Person; people: Person[] }> {
  const { employeeId } = await resolveAuthenticatedSubject(client, actor);
  const result = await client.query<{ id: string; employee_code: string; display_name: string }>(
    `SELECT e.id, e.employee_code, e.display_name FROM access_employees e
      WHERE e.id = $1 OR (e.active AND ${ACTS_FOR}) ORDER BY e.display_name, e.employee_code LIMIT ${TEAM_LIMIT + 1}`, [employeeId]);
  const people = result.rows.map(row => ({ employeeId: row.id, employeeCode: row.employee_code, displayName: row.display_name }));
  return { me: people.find(p => p.employeeId === employeeId)!, people: people.filter(p => p.employeeId !== employeeId) };
}

export interface AdminCandidate {
  employeeId: string;
  employeeCode: string;
  displayName: string;
  email: string | null;
  role: 'HR' | 'ADMIN' | null;
  /** The signed-in admin's own row. */
  you: boolean;
}

/** The company's admins (yourself included) and the active linked accounts an admin can promote. */
export async function listAdminCandidates(client: QueryClient, actor: Actor): Promise<AdminCandidate[]> {
  const admin = await authorizeAdmin(client, actor);
  const result = await client.query<{ employee_id: string; employee_code: string; display_name: string; email: string | null; role: 'HR' | 'ADMIN' | null }>(
    `SELECT e.id AS employee_id, e.employee_code, e.display_name,
            (SELECT s.email FROM access_signup_requests s WHERE s.employee_id = e.id ORDER BY s.created_at DESC LIMIT 1) AS email,
            r.role
       FROM access_employees e
       LEFT JOIN access_operator_roles r ON r.employee_id = e.id AND r.active
      WHERE e.active AND e.company = $1
        AND (r.role = 'ADMIN' OR EXISTS (SELECT 1 FROM access_subject_links l WHERE l.employee_id = e.id AND l.active))
      ORDER BY e.display_name, e.employee_code LIMIT ${TEAM_LIMIT}`,
    [admin.company],
  );
  return result.rows.map(row => ({ employeeId: row.employee_id, employeeCode: row.employee_code,
    displayName: row.display_name, email: row.email, role: row.role, you: row.employee_id === admin.employeeId }));
}

/** Promote another active linked account. Repeating the same grant is harmless. */
export async function promoteAdmin(client: QueryClient, actor: Actor, employeeId: string): Promise<{ employeeId: string; employeeCode: string; role: 'ADMIN'; alreadyAdmin: boolean }> {
  const admin = await authorizeAdmin(client, actor);
  if (employeeId === admin.employeeId) throw new AccessDeniedError();
  const target = await client.query<{ id: string; employee_code: string; role: 'HR' | 'ADMIN' | null }>(
    `SELECT e.id, e.employee_code,
            (SELECT r.role FROM access_operator_roles r WHERE r.employee_id = e.id AND r.active) AS role
       FROM access_employees e
       JOIN access_subject_links l ON l.employee_id = e.id AND l.active
      WHERE e.id = $1 AND e.active AND e.company = $2
      ORDER BY l.auth_provider, l.auth_subject LIMIT 1
      FOR UPDATE OF e, l`,
    [employeeId, admin.company],
  );
  const row = target.rows[0];
  if (!row) throw new AccessDeniedError();
  await client.query(
    `INSERT INTO access_operator_roles (employee_id, role) VALUES ($1, 'ADMIN')
     ON CONFLICT (employee_id) DO UPDATE SET role = 'ADMIN', active = true`,
    [employeeId],
  );
  if (row.role !== 'ADMIN') await auditAdmin(client, admin, employeeId, 'admin.grant', { was: row.role });
  return { employeeId, employeeCode: row.employee_code, role: 'ADMIN', alreadyAdmin: row.role === 'ADMIN' };
}
const auditAdmin = (client: QueryClient, admin: ResolvedActor, employeeId: string, action: 'admin.grant' | 'admin.revoke', detail: Record<string, unknown>) =>
  client.query('INSERT INTO access_employee_audit (employee_id, actor_employee_id, action, detail) VALUES ($1, $2, $3, $4::jsonb)', [employeeId, admin.employeeId, action, JSON.stringify(detail)]);

/** Take admin access away from another admin of the company. Never from oneself, so one admin always remains.
 * There is one role per person, so someone who was HR before gets HR back: the last grant recorded it. */
export async function demoteAdmin(client: QueryClient, actor: Actor, employeeId: string): Promise<{ employeeId: string; role: 'HR' | null }> {
  // One removal at a time: of two admins removing each other, the second is checked again after the first and refused.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('access:admins', 0))");
  const admin = await authorizeAdmin(client, actor);
  if (employeeId === admin.employeeId) throw new AccessDeniedError();
  const before = await client.query<{ was: string | null }>(
    "SELECT detail->>'was' AS was FROM access_employee_audit WHERE employee_id = $1 AND action = 'admin.grant' ORDER BY id DESC LIMIT 1", [employeeId]);
  const hr = before.rows[0]?.was === 'HR';
  const removed = await client.query(
    `UPDATE access_operator_roles r SET active = $3, role = CASE WHEN $3 THEN 'HR' ELSE r.role END FROM access_employees e
      WHERE e.id = r.employee_id AND r.employee_id = $1 AND r.role = 'ADMIN' AND r.active AND e.company = $2 RETURNING r.employee_id`,
    [employeeId, admin.company, hr]);
  if (!removed.rows.length) throw new AccessDeniedError();
  await auditAdmin(client, admin, employeeId, 'admin.revoke', { now: hr ? 'HR' : null });
  return { employeeId, role: hr ? 'HR' : null };
}

export interface ReadableEmployee {
  employeeId: string;
  displayName: string;
}

/** A bounded selector using the same database scope as receipt authorization. */
// Whole-team reads (Admin, schedule, directory) take everyone in one page up to this many people.
// ponytail: team attendance sends ~50 punches per person, about 8 MB at 1,000 people; move Admin home to a
// today-only summary and records to one month or day per request before the team gets that big.
export const TEAM_LIMIT = 1000

export async function listReadableEmployees(
  client: QueryClient,
  actor: Actor,
  options: { limit?: number; offset?: number } = {},
): Promise<ReadableEmployee[]> {
  const resolved = await resolveAuthenticatedSubject(client, actor);
  if (resolved.employeeId !== actor.employeeId) throw new AccessDeniedError();
  const limit = options.limit ?? 50;
  const offset = options.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > TEAM_LIMIT ||
      !Number.isInteger(offset) || offset < 0 || offset > 1000000) {
    throw new RangeError('Invalid employee page');
  }
  const result = await client.query<{ employee_id: string; display_name: string }>(
    `SELECT target.id AS employee_id, target.display_name
       FROM access_employees target
      WHERE target.active AND (
        target.id = $1
        OR EXISTS (
          SELECT 1 FROM access_operator_roles r
           WHERE r.employee_id = $1 AND r.active AND r.role IN ('HR', 'ADMIN')
             AND target.company = access_company_of($1)
        )
        OR (target.company = access_company_of($1) AND access_manager_of(target.id) = $1)
      )
      ORDER BY target.display_name, target.id
      LIMIT $2 OFFSET $3`,
    [actor.employeeId, limit, offset],
  );
  return result.rows.map(row => ({ employeeId: row.employee_id, displayName: row.display_name }));
}

export interface SignupRequest {
  requestId: string;
  email: string;
  displayName: string;
  createdAt: string;
}

/** Record a signed-in but unlinked account for HR approval. Idempotent; reports whether it is already linked. */
export async function requestSignup(
  client: QueryClient,
  subject: VerifiedSubject & { email: string },
  displayName: unknown,
  company: unknown = 'ELT',
): Promise<{ state: 'pending' | 'approved' | 'deactivated'; operator: boolean; role: 'HR' | 'ADMIN' | null; manager?: boolean; company: string }> {
  if (!nonempty(subject.authProvider) || !nonempty(subject.authSubject) || !/^[^@\s]+@[^@\s]+$/.test(subject.email)) {
    throw new AccessDeniedError();
  }
  // A link is switched off when AdminFlow takes HR Flow away: that is not a new sign-up.
  const linked = await client.query<{ role: 'HR' | 'ADMIN' | null; active: boolean; company: string; manager: boolean }>(
    `SELECT r.role, e.active AND l.active AS active, e.company, ${isManagerSql('e.id')} AS manager FROM access_subject_links l JOIN access_employees e ON e.id = l.employee_id
       LEFT JOIN access_operator_roles r ON r.employee_id = e.id AND r.active
      WHERE l.auth_provider = $1 AND l.auth_subject = $2`,
    [subject.authProvider, subject.authSubject],
  );
  if (linked.rows.length && !linked.rows[0]!.active) return { state: 'deactivated', operator: false, role: null, company: linked.rows[0]!.company };
  // Portal role only controls the UI; every privileged action re-checks the database role on the server.
  if (linked.rows.length) return { state: 'approved', operator: linked.rows[0]!.role !== null, role: linked.rows[0]!.role, manager: linked.rows[0]!.manager, company: linked.rows[0]!.company };
  const name = typeof displayName === 'string' ? displayName.trim() : '';
  if (name.length < 1 || name.length > 120) throw new RangeError('Invalid display name');
  const code = company ?? 'ELT';
  if (typeof code !== 'string' || !(await client.query('SELECT 1 FROM access_companies WHERE code = $1', [code])).rows.length) {
    throw new RangeError('Unknown company');
  }
  await client.query(
    `INSERT INTO access_signup_requests (auth_provider, auth_subject, email, display_name, company) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (auth_provider, auth_subject) DO NOTHING`,
    [subject.authProvider, subject.authSubject, subject.email, name, code],
  );
  const stored = await client.query<{ company: string }>(
    'SELECT company FROM access_signup_requests WHERE auth_provider = $1 AND auth_subject = $2', [subject.authProvider, subject.authSubject]);
  return { state: 'pending', operator: false, role: null, company: stored.rows[0]!.company };
}

export async function listSignupRequests(client: QueryClient, actor: Actor): Promise<SignupRequest[]> {
  await authorizeHrOperator(client, actor);
  const result = await client.query<{ request_id: string; email: string; display_name: string; created_at: Date }>(
    `SELECT request_id, email, display_name, created_at FROM access_signup_requests
      WHERE employee_id IS NULL AND company = $1 ORDER BY created_at LIMIT 200`,
    [(await resolveAuthenticatedSubject(client, actor)).company],
  );
  return result.rows.map(row => ({ requestId: row.request_id, email: row.email, displayName: row.display_name,
    createdAt: new Date(row.created_at).toISOString() }));
}

/**
 * Turn a sign-up into an active employee (new code of the request's company) linked to the account and assigned to a site. Idempotent.
 * ponytail: assigns the company's default site if set and active, else the first active site by name; add a site picker when a company runs more than one site.
 */
export async function approveSignup(
  client: QueryClient,
  actor: Actor,
  requestId: string,
): Promise<{ employeeId: string; employeeCode: string }> {
  await authorizeHrOperator(client, actor);
  const mine = await client.query('SELECT 1 FROM access_signup_requests WHERE request_id = $1 AND company = $2', [requestId, (await resolveAuthenticatedSubject(client, actor)).company]);
  if (!mine.rows.length) throw new AccessDeniedError();
  return linkSignup(client, requestId);
}

/** Unauthenticated core of approveSignup. Only the offline operator CLI (provision.ts) may call it directly. */
export async function linkSignup(client: QueryClient, requestId: string): Promise<{ employeeId: string; employeeCode: string }> {
  const pending = await client.query<{ auth_provider: string; auth_subject: string; display_name: string; employee_id: string | null; company: string }>(
    `SELECT auth_provider, auth_subject, display_name, employee_id, company FROM access_signup_requests WHERE request_id = $1 FOR UPDATE`,
    [requestId],
  );
  const row = pending.rows[0];
  if (!row) throw new AccessDeniedError();
  if (row.employee_id) {
    const code = await client.query<{ employee_code: string }>('SELECT employee_code FROM access_employees WHERE id = $1', [row.employee_id]);
    return { employeeId: row.employee_id, employeeCode: code.rows[0]!.employee_code };
  }
  const site = await client.query<{ id: string }>(
    `SELECT s.id FROM access_sites s LEFT JOIN access_companies c ON c.default_site_id = s.id AND c.code = $1
      WHERE s.active ORDER BY (c.code IS NULL), s.name, s.id LIMIT 1`, [row.company]);
  if (!site.rows[0]) throw new RangeError('No active site');
  const employeeId = crypto.randomUUID();
  const created = await client.query<{ employee_code: string }>(
    'INSERT INTO access_employees (id, display_name, company) VALUES ($1, $2, $3) RETURNING employee_code',
    [employeeId, row.display_name, row.company],
  );
  await client.query('INSERT INTO access_employee_sites (employee_id, site_id) VALUES ($1, $2)', [employeeId, site.rows[0].id]);
  await client.query('INSERT INTO access_subject_links (auth_provider, auth_subject, employee_id) VALUES ($1, $2, $3)',
    [row.auth_provider, row.auth_subject, employeeId]);
  await client.query('UPDATE access_signup_requests SET employee_id = $2 WHERE request_id = $1', [requestId, employeeId]);
  return { employeeId, employeeCode: created.rows[0]!.employee_code };
}
