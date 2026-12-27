// PURPOSE: Reserve correction dates, authorize per-date decisions, and derive effective attendance without rewriting punches.
import { randomUUID } from 'node:crypto';
import { actsFor, assertSameCompany, resolveAuthenticatedSubject, type Actor, type QueryClient } from '../access/access.ts';

export class CorrectionError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.name = 'CorrectionError';
    this.status = status;
    this.code = code;
  }
}

/** Pending or approved correction dates allowed per IST month: `CORRECTION_MONTHLY_LIMIT` (0–31), policy default 3. */
export function correctionLimit(): number {
  const raw = process.env.CORRECTION_MONTHLY_LIMIT;
  const n = raw === undefined || raw === '' ? 3 : Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 31) throw new Error('CORRECTION_MONTHLY_LIMIT must be a whole number from 0 to 31');
  return n;
}
export type CorrectionDecision = 'APPROVE' | 'REJECT';
export type CorrectionStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
export type CorrectionDay = {
  dayId: string; requestId: string; employeeId: string; employeeName: string; date: string;
  proposedIn: string | null; proposedOut: string | null;
  reason: string; status: CorrectionStatus; revision: number;
  overrideReason: string | null; decidedBy: string | null; decidedAt: string | null;
  /** Who decided, by id; `decidedBy` is their display name. */
  decidedById: string | null;
  original: { action: 'IN' | 'OUT'; at: string }[]; corrected: { action: 'IN' | 'OUT'; at: string }[];
};
export type EffectiveTime = { recordedAt: string; source: 'PUNCH'; punchId: string } |
  { recordedAt: string; source: 'APPROVED_CORRECTION'; correctionDayId: string };
export type EffectiveDay = { date: string; in: EffectiveTime | null; out: EffectiveTime | null };

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const dateParts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });

function istDate(value: Date): string {
  const parts = Object.fromEntries(dateParts.formatToParts(value).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function instant(value: unknown, date: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !ISO.test(value)) throw new CorrectionError(400, 'invalid_proposed_time');
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || istDate(parsed) !== date) throw new CorrectionError(400, 'proposed_time_wrong_date');
  return parsed.toISOString();
}
function text(value: unknown, code: string): string {
  if (typeof value !== 'string' || value.trim().length < 1 || value.trim().length > 1000) {
    throw new CorrectionError(400, code);
  }
  return value.trim();
}
function fromRow(row: Record<string, unknown>): CorrectionDay {
  const iso = (value: unknown) => value == null ? null : new Date(value as string | Date).toISOString();
  const proposedIn = iso(row.proposed_in_at), proposedOut = iso(row.proposed_out_at);
  const original = ((row.original ?? []) as { action: 'IN' | 'OUT'; at: string }[]).map(p => ({ action: p.action, at: new Date(p.at).toISOString() }));
  const corrected = [...(proposedIn ? [{ action: 'IN' as const, at: proposedIn }] : []), ...(proposedOut ? [{ action: 'OUT' as const, at: proposedOut }] : [])];
  return { original, corrected, decidedById: row.decided_by == null ? null : String(row.decided_by),
    dayId: String(row.day_id), requestId: String(row.request_id), employeeId: String(row.employee_id), employeeName: String(row.employee_name ?? ''),
    date: String(row.work_date).slice(0, 10), proposedIn: iso(row.proposed_in_at), proposedOut: iso(row.proposed_out_at),
    reason: String(row.reason), status: row.status as CorrectionStatus, revision: Number(row.revision),
    overrideReason: row.decision_reason == null ? null : String(row.decision_reason),
    decidedBy: row.decided_by_name == null ? null : String(row.decided_by_name), decidedAt: iso(row.decided_at),
  };
}
const daySelect = `SELECT d.day_id,d.request_id,d.employee_id,d.work_date::text AS work_date,d.proposed_in_at,d.proposed_out_at,
  d.status,d.revision,d.decision_reason,d.decided_by,d.decided_at,r.reason,e.display_name AS decided_by_name,w.display_name AS employee_name,
  (SELECT coalesce(json_agg(json_build_object('action',p.action,'at',p.recorded_at) ORDER BY p.recorded_at),'[]'::json)
     FROM attendance_punches p WHERE p.employee_id=d.employee_id AND (p.recorded_at AT TIME ZONE 'Asia/Kolkata')::date=d.work_date) AS original
  FROM correction_days d JOIN correction_requests r ON r.request_id=d.request_id
  LEFT JOIN access_employees e ON e.id=d.decided_by
  LEFT JOIN access_employees w ON w.id=d.employee_id`;

async function checkedActor(client: QueryClient, actor: Actor): Promise<Actor> {
  const resolved = await resolveAuthenticatedSubject(client, actor);
  if (resolved.employeeId !== actor.employeeId) throw new CorrectionError(403, 'access_denied');
  return resolved;
}

export async function createCorrectionRequest(client: QueryClient, actor: Actor, raw: Record<string, unknown>): Promise<CorrectionDay[]> {
  const actingAs = await checkedActor(client, actor);
  // An ADMIN or the reporting manager may file for someone they act for: created approved, no monthly limit (contracts.md "Acting for someone").
  const onBehalf = raw.forEmployeeId !== undefined && raw.forEmployeeId !== null;
  if (onBehalf) {
    if (typeof raw.forEmployeeId !== 'string' || !UUID.test(raw.forEmployeeId)) throw new CorrectionError(400, 'invalid_employee_id');
    if (raw.forEmployeeId === actingAs.employeeId) throw new CorrectionError(403, 'self_decision_forbidden');
    if (!await actsFor(client, actingAs.employeeId, raw.forEmployeeId)) throw new CorrectionError(403, 'admin_only');
  }
  if (typeof raw.reason !== 'string' || raw.reason.trim().length < 1) throw new CorrectionError(400, 'reason_required');
  const employee = onBehalf ? { ...actingAs, employeeId: raw.forEmployeeId as string } : actingAs;
  const reason = text(raw.reason, 'invalid_reason');
  if (!Array.isArray(raw.days) || raw.days.length < 1 || raw.days.length > 31) throw new CorrectionError(400, 'invalid_dates');
  const days = raw.days.map((rawDay: unknown) => {
    if (!rawDay || typeof rawDay !== 'object' || Array.isArray(rawDay)) throw new CorrectionError(400, 'invalid_dates');
    const item = rawDay as Record<string, unknown>;
    if (!validDate(item.date)) throw new CorrectionError(400, 'invalid_dates');
    const proposedIn = instant(item.proposedIn, item.date);
    const proposedOut = instant(item.proposedOut, item.date);
    if (!proposedIn && !proposedOut) throw new CorrectionError(400, 'proposed_time_required');
    if (proposedIn && proposedOut && proposedIn >= proposedOut) throw new CorrectionError(400, 'invalid_proposed_order');
    return { date: item.date, proposedIn, proposedOut };
  });
  if (new Set(days.map(day => day.date)).size !== days.length) throw new CorrectionError(400, 'duplicate_dates');
  const months = [...new Set(days.map(day => `${day.date.slice(0, 7)}-01`))].sort();
  for (const month of months) {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('correction:month:' || $1 || ':' || $2, 0))", [employee.employeeId, month]);
    if (onBehalf) continue;
    const count = await client.query<{ count: number }>(
      `SELECT count(DISTINCT work_date)::int AS count FROM correction_days
       WHERE employee_id=$1 AND work_date >= $2::date AND work_date < ($2::date + interval '1 month')
         AND status IN ('PENDING','APPROVED')`, [employee.employeeId, month]);
    if (count.rows[0]!.count + days.filter(day => day.date.startsWith(month.slice(0, 7))).length > correctionLimit()) {
      throw new CorrectionError(409, 'monthly_correction_limit');
    }
  }
  const occupied = await client.query(
    `SELECT work_date FROM correction_days WHERE employee_id=$1 AND work_date=ANY($2::date[])
      AND status IN ('PENDING','APPROVED')`, [employee.employeeId, days.map(day => day.date)]);
  if (occupied.rows.length) throw new CorrectionError(409, 'correction_date_unavailable');

  const requestId = randomUUID();
  await client.query('INSERT INTO correction_requests(request_id,employee_id,reason) VALUES($1,$2,$3)',
    [requestId, employee.employeeId, reason]);
  const created: Record<string, unknown>[] = [];
  for (const day of days) {
    const dayId = randomUUID();
    await client.query(
      `INSERT INTO correction_days(day_id,request_id,employee_id,work_date,proposed_in_at,proposed_out_at,status,decided_by,decision_reason,decided_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,CASE WHEN $8::uuid IS NULL THEN NULL ELSE clock_timestamp() END)`,
      [dayId, requestId, employee.employeeId, day.date, day.proposedIn, day.proposedOut,
        onBehalf ? 'APPROVED' : 'PENDING', onBehalf ? actingAs.employeeId : null, onBehalf ? reason : null]);
    created.push((await client.query(`${daySelect} WHERE d.day_id=$1`, [dayId])).rows[0]!);
  }
  return created.map(fromRow);
}

/**
 * mine: my days, every status (the profile counts approved ones against the limit). review: pending only. decided: my own decided days. review_decided: decided days a reviewer can see.
 * person: every status for `employeeId`, ADMIN/HR of the same company or their reporting manager.
 */
export type CorrectionScope = 'mine' | 'decided' | 'review' | 'review_decided' | 'person';
export async function listCorrectionDays(client: QueryClient, actor: Actor, scope: CorrectionScope, employeeId?: string): Promise<CorrectionDay[]> {
  const viewer = await checkedActor(client, actor);
  // Only the person's reporting manager reviews (access_reviews; HR and Admins step in when someone has no manager at all).
  const reviewable = (status: string) => `d.status${status} AND access_reviews($1,d.employee_id)`;
  const params: unknown[] = [viewer.employeeId];
  let condition: string;
  if (scope === 'mine') condition = 'd.employee_id=$1';
  else if (scope === 'decided') condition = "d.employee_id=$1 AND d.status<>'PENDING'";
  else if (scope === 'review') condition = reviewable("='PENDING'");
  else if (scope === 'review_decided') condition = reviewable("<>'PENDING'");
  else if (scope === 'person') {
    if (typeof employeeId !== 'string' || !UUID.test(employeeId)) throw new CorrectionError(400, 'invalid_employee_id');
    if (!await actsFor(client, viewer.employeeId, employeeId)) {
      if (!viewer.operatorRole) throw new CorrectionError(403, 'access_denied');
      await assertSameCompany(client, actor, employeeId);
    }
    params.push(employeeId);
    condition = 'd.employee_id=$2 AND $1::uuid IS NOT NULL';
  } else throw new CorrectionError(400, 'invalid_scope');
  const result = await client.query(`${daySelect} WHERE ${condition} ORDER BY d.work_date DESC,d.day_id LIMIT 100`, params);
  return result.rows.map(fromRow);
}

export async function decideCorrectionDay(client: QueryClient, actor: Actor, dayId: string, raw: Record<string, unknown>): Promise<CorrectionDay> {
  const reviewer = await checkedActor(client, actor);
  if (!UUID.test(dayId)) throw new CorrectionError(400, 'invalid_day_id');
  const decision = raw.decision;
  if (decision !== 'APPROVE' && decision !== 'REJECT') throw new CorrectionError(400, 'invalid_decision');
  const expectedRevision = raw.expectedRevision;
  if (!Number.isSafeInteger(expectedRevision) || Number(expectedRevision) < 1) throw new CorrectionError(400, 'invalid_revision');
  const overrideReason = text(raw.overrideReason, 'override_reason_required');
  const initial = await client.query('SELECT employee_id,work_date::text AS work_date FROM correction_days WHERE day_id=$1', [dayId]);
  if (!initial.rows[0]) throw new CorrectionError(404, 'correction_day_not_found');
  const owner = String(initial.rows[0].employee_id);
  const date = String(initial.rows[0].work_date).slice(0, 10);
  if (reviewer.employeeId === owner) throw new CorrectionError(403, 'self_approval_denied');
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('correction:month:' || $1 || ':' || $2, 0))",
    [owner, `${date.slice(0, 7)}-01`]);
  const authorized = await client.query<{ allowed: boolean }>('SELECT access_reviews($1,$2) AS allowed', [reviewer.employeeId, owner]);
  if (!authorized.rows[0]?.allowed) throw new CorrectionError(403, 'access_denied');
  const current = await client.query('SELECT revision,status FROM correction_days WHERE day_id=$1 FOR UPDATE', [dayId]);
  if (current.rows[0]?.status !== 'PENDING' || current.rows[0]?.revision !== expectedRevision) {
    throw new CorrectionError(409, 'stale_correction_revision');
  }
  await client.query(
    `UPDATE correction_days SET status=$2,revision=revision+1,decided_by=$3,decision_reason=$4,decided_at=clock_timestamp()
      WHERE day_id=$1`, [dayId, decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', reviewer.employeeId, overrideReason]);
  const updated = await client.query(`${daySelect} WHERE d.day_id=$1`, [dayId]);
  return fromRow(updated.rows[0]!);
}

/**
 * An ADMIN or the reporting manager settles one date of someone they act for, whatever was decided before: approve or reject it,
 * or approve it with other times. Punches stay as recorded. The times and status replaced are kept in the person's change history.
 */
export async function overrideCorrectionDay(client: QueryClient, actor: Actor, dayId: string, raw: Record<string, unknown>): Promise<CorrectionDay> {
  const admin = await checkedActor(client, actor);
  if (!UUID.test(dayId)) throw new CorrectionError(400, 'invalid_day_id');
  if (raw.decision !== 'APPROVE' && raw.decision !== 'REJECT') throw new CorrectionError(400, 'invalid_decision');
  const reason = text(raw.reason, 'reason_required');
  const initial = await client.query('SELECT employee_id,work_date::text AS work_date FROM correction_days WHERE day_id=$1', [dayId]);
  if (!initial.rows[0]) throw new CorrectionError(404, 'correction_day_not_found');
  const owner = String(initial.rows[0].employee_id), date = String(initial.rows[0].work_date).slice(0, 10);
  if (owner === admin.employeeId) throw new CorrectionError(403, 'self_decision_forbidden');
  if (!await actsFor(client, admin.employeeId, owner)) throw new CorrectionError(403, 'admin_only');
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('correction:month:' || $1 || ':' || $2, 0))", [owner, `${date.slice(0, 7)}-01`]);
  const was = (await client.query('SELECT revision,status,proposed_in_at,proposed_out_at FROM correction_days WHERE day_id=$1 FOR UPDATE', [dayId])).rows[0]!;
  if (was.revision !== raw.expectedRevision) throw new CorrectionError(409, 'stale_correction_revision');
  const iso = (value: unknown) => value == null ? null : new Date(value as string | Date).toISOString();
  const to = raw.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', oldIn = iso(was.proposed_in_at), oldOut = iso(was.proposed_out_at);
  // Times left out of the body stay as they are; a rejection never changes them.
  const newIn = to === 'REJECTED' || raw.proposedIn === undefined ? oldIn : instant(raw.proposedIn, date);
  const newOut = to === 'REJECTED' || raw.proposedOut === undefined ? oldOut : instant(raw.proposedOut, date);
  if (!newIn && !newOut) throw new CorrectionError(400, 'proposed_time_required');
  if (newIn && newOut && newIn >= newOut) throw new CorrectionError(400, 'invalid_proposed_order');
  if (was.status === to && newIn === oldIn && newOut === oldOut) throw new CorrectionError(409, 'already_decided');
  if (was.status === 'REJECTED') {
    const occupied = await client.query("SELECT 1 FROM correction_days WHERE employee_id=$1 AND work_date=$2 AND status IN ('PENDING','APPROVED')", [owner, date]);
    if (occupied.rows.length) throw new CorrectionError(409, 'correction_date_unavailable');
  }
  await client.query(
    `UPDATE correction_days SET status=$2,revision=revision+1,decided_by=$3,decision_reason=$4,decided_at=clock_timestamp(),proposed_in_at=$5,proposed_out_at=$6
      WHERE day_id=$1`, [dayId, to, admin.employeeId, reason, newIn, newOut]);
  await client.query('INSERT INTO access_employee_audit(employee_id,actor_employee_id,action,detail) VALUES ($1,$2,$3,$4::jsonb)',
    [owner, admin.employeeId, 'override.correction', JSON.stringify({ date, from: was.status, to, fromIn: oldIn, fromOut: oldOut, toIn: newIn, toOut: newOut, reason })]);
  return fromRow((await client.query(`${daySelect} WHERE d.day_id=$1`, [dayId])).rows[0]!);
}

/** What stands for one date (punches with approved corrections), for oneself or someone the actor acts for: fills the correction form. */
export async function readCorrectionDay(client: QueryClient, actor: Actor, date: unknown, employeeId?: string): Promise<EffectiveDay> {
  const viewer = await checkedActor(client, actor), id = employeeId ?? viewer.employeeId;
  if (!validDate(date)) throw new CorrectionError(400, 'invalid_dates');
  if (!UUID.test(id)) throw new CorrectionError(400, 'invalid_employee_id');
  if (id !== viewer.employeeId && !await actsFor(client, viewer.employeeId, id)) throw new CorrectionError(403, 'access_denied');
  return (await listEffectiveDaysByEmployee(client, [id], { from: date, to: date })).get(id)![0] ?? { date, in: null, out: null };
}

export async function listEffectiveDays(client: QueryClient, employeeId: string): Promise<EffectiveDay[]> {
  return (await listEffectiveDaysByEmployee(client, [employeeId])).get(employeeId)!;
}

/**
 * The same view for many employees in two queries. The caller authorizes every ID first.
 * Without `range` it is the latest 50 days; with it, every day from `from` to `to` (IST dates) that has a punch or correction.
 */
export async function listEffectiveDaysByEmployee(client: QueryClient, employeeIds: string[], range?: { from: string; to: string }): Promise<Map<string, EffectiveDay[]>> {
  if (!employeeIds.every(id => UUID.test(id))) throw new CorrectionError(400, 'invalid_employee_id');
  if (range && !(validDate(range.from) && validDate(range.to))) throw new CorrectionError(400, 'invalid_dates');
  const from = range?.from ?? null, to = range?.to ?? null;
  const punches = await client.query(
    `SELECT p.* FROM unnest($1::uuid[]) AS wanted(id) CROSS JOIN LATERAL (
      SELECT employee_id,punch_id,action,recorded_at,(recorded_at AT TIME ZONE 'Asia/Kolkata')::date::text AS work_date
        FROM attendance_punches WHERE employee_id=wanted.id
         AND ($2::date IS NULL OR (recorded_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $2::date AND $3::date)
        ORDER BY sequence DESC LIMIT CASE WHEN $2::date IS NULL THEN 500 END) p`, [employeeIds, from, to]);
  const approved = await client.query(
    `SELECT c.* FROM unnest($1::uuid[]) AS wanted(id) CROSS JOIN LATERAL (
      SELECT employee_id,day_id,work_date::text AS work_date,proposed_in_at,proposed_out_at FROM correction_days
        WHERE employee_id=wanted.id AND status='APPROVED' AND ($2::date IS NULL OR work_date BETWEEN $2::date AND $3::date)
        ORDER BY work_date DESC LIMIT CASE WHEN $2::date IS NULL THEN 100 END) c`, [employeeIds, from, to]);
  return new Map(employeeIds.map(id => [id, effectiveDays(
    punches.rows.filter(row => row.employee_id === id), approved.rows.filter(row => row.employee_id === id), range ? Infinity : 50)]));
}

function effectiveDays(punches: Record<string, unknown>[], approved: Record<string, unknown>[], keep: number): EffectiveDay[] {
  const days = new Map<string, EffectiveDay>();
  const entry = (date: string) => {
    let day = days.get(date);
    if (!day) { day = { date, in: null, out: null }; days.set(date, day); }
    return day;
  };
  for (const row of punches) {
    const date = String(row.work_date).slice(0, 10);
    const target = entry(date);
    const time: EffectiveTime = { recordedAt: new Date(row.recorded_at as string | Date).toISOString(),
      source: 'PUNCH', punchId: String(row.punch_id) };
    if (row.action === 'IN' && (!target.in || time.recordedAt < target.in.recordedAt)) target.in = time;
    if (row.action === 'OUT' && (!target.out || time.recordedAt > target.out.recordedAt)) target.out = time;
  }
  for (const row of approved) {
    const target = entry(String(row.work_date).slice(0, 10));
    if (row.proposed_in_at) target.in = { recordedAt: new Date(row.proposed_in_at as string | Date).toISOString(),
      source: 'APPROVED_CORRECTION', correctionDayId: String(row.day_id) };
    if (row.proposed_out_at) target.out = { recordedAt: new Date(row.proposed_out_at as string | Date).toISOString(),
      source: 'APPROVED_CORRECTION', correctionDayId: String(row.day_id) };
  }
  // A check-out punched before the day's first check-in was a mistake: the day still needs its check-out.
  for (const day of days.values()) {
    if (day.in && day.out?.source === 'PUNCH' && day.out.recordedAt < day.in.recordedAt) day.out = null;
  }
  return [...days.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, keep);
}
