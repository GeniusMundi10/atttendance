// PURPOSE: Work from home and field work: Admin-allocated credits, requests the reporting manager approves, and the
// location-stamped check-in/out that an approved day opens.
import { randomUUID } from 'node:crypto'
import { AccessDeniedError, authorizeAdmin, listActiveSiteAssignments, resolveAuthenticatedSubject } from '../access/access.ts'
import type { Actor, QueryClient } from '../access/access.ts'
import { HttpError } from '../../platform/http.ts'
import { isWorkingDay } from '../schedule/schedule.ts'
import { digestPunchEvidence, recordPunch } from './attendance.ts'
import type { PunchAction, PunchReceipt } from './attendance.ts'

export const FIELD_DEVICE_ID = '0f1e1d00-0000-4000-8000-00000000f1e1'

export interface FieldPunch {
  punchId: string; employeeId: string; displayName: string; action: PunchAction
  recordedAt: string; latitude: number; longitude: number; accuracyM: number
  flags: string[]; reviewedAt: string | null
}
export const KINDS = ['WFH', 'FIELD'] as const
export type Kind = typeof KINDS[number]
export type RequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'
export interface FieldRequest {
  id: string; employeeId: string; displayName: string; kind: Kind; workDate: string; note: string
  status: RequestStatus; reason: string; mine: boolean; canDecide: boolean; needsReason: boolean
}
export interface FieldMe { access: Kind | null; options: { kind: Kind; balance: number }[]; toDecide: number }
export interface FieldSettings {
  enabled: Record<Kind, boolean>; balances: Record<Kind, number>
  ledger: { kind: Kind; amount: number; reference: string; by: string; at: string }[]
}
/** How far ahead a day may be requested (same window as leave). */
export const REQUEST_WINDOW_DAYS = 60

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const DATE = /^\d{4}-\d{2}-\d{2}$/
const invalid = () => new HttpError(400, 'invalid_request')
const num = (v: unknown, lo: number, hi: number) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw invalid()
  return v
}
const validDate = (v: unknown): string => {
  if (typeof v !== 'string' || !DATE.test(v) || new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) !== v) throw invalid()
  return v
}
const istToday = async (db: QueryClient) =>
  String((await db.query(`SELECT to_char(timezone('Asia/Kolkata', now()), 'YYYY-MM-DD') AS d`)).rows[0]!.d)
const dayDiff = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86400000

function haversineM(la1: number, lo1: number, la2: number, lo2: number): number {
  const r = (d: number) => d * Math.PI / 180
  const h = Math.sin(r(la2 - la1) / 2) ** 2 + Math.cos(r(la1)) * Math.cos(r(la2)) * Math.sin(r(lo2 - lo1) / 2) ** 2
  return 12742000 * Math.asin(Math.sqrt(h))
}

/** The kind of an approved request for today (IST), or null: the only thing that opens a check-in from the app. */
export async function fieldAccess(db: QueryClient, employeeId: string): Promise<Kind | null> {
  const r = await db.query(`SELECT kind FROM attendance_field_requests WHERE employee_id = $1 AND work_date = $2 AND status = 'APPROVED'`,
    [employeeId, await istToday(db)])
  return (r.rows[0]?.kind as Kind | undefined) ?? null
}

export async function recordFieldPunch(db: QueryClient, actor: Actor, input: Record<string, unknown>): Promise<{ receipt: PunchReceipt; flags: string[] }> {
  const { requestId, action, mock, browser = false } = input
  if (typeof requestId !== 'string' || !UUID.test(requestId) || (action !== 'IN' && action !== 'OUT') || typeof mock !== 'boolean' || typeof browser !== 'boolean') throw invalid()
  const latitude = num(input.latitude, -90, 90), longitude = num(input.longitude, -180, 180)
  const accuracyM = num(input.accuracyM, 0, Number.MAX_VALUE)
  if (typeof input.fixAt !== 'string' || Number.isNaN(Date.parse(input.fixAt))) throw invalid()
  const fixAt = new Date(input.fixAt).toISOString()
  if (mock) throw new HttpError(422, 'mock_location')

  if (!await fieldAccess(db, actor.employeeId)) throw new HttpError(403, 'field_not_allowed')
  const site = (await listActiveSiteAssignments(db, actor.employeeId))[0]
  if (!site) throw new HttpError(403, 'field_not_allowed')

  const receipt = await recordPunch(db, {
    deviceId: FIELD_DEVICE_ID, requestId, challengeId: requestId,
    proofDigest: digestPunchEvidence({ latitude, longitude, accuracyM, fixAt }),
    employeeId: actor.employeeId, siteId: site.siteId, action,
  })

  // Flags use the database clock; the previous rows exclude this punch on a first attempt.
  const age = Number((await db.query(`SELECT EXTRACT(EPOCH FROM clock_timestamp() - $1::timestamptz) AS s`, [fixAt])).rows[0]!.s)
  const prev = (await db.query(
    `SELECT f.latitude, f.longitude, f.fix_at FROM attendance_field_punches f
       JOIN attendance_punches p ON p.punch_id = f.punch_id
      WHERE p.employee_id = $1 AND p.punch_id <> $2 ORDER BY p.sequence DESC LIMIT 5`, [actor.employeeId, receipt.punchId])).rows
  const flags: string[] = []
  // Browser location (outside the ELT app, or an app build without EltLocation) cannot detect fake-GPS apps.
  if (browser) flags.push('BROWSER_LOCATION')
  if (age > 120 || age < -30) flags.push('STALE_FIX')
  if (accuracyM > 200) flags.push('LOW_ACCURACY')
  const last = prev[0]
  if (last) {
    const secs = Math.max((Date.parse(fixAt) - new Date(last.fix_at as string).getTime()) / 1000, 1)
    if (haversineM(Number(last.latitude), Number(last.longitude), latitude, longitude) / secs > 50) flags.push('IMPOSSIBLE_JUMP')
  }
  const key = (a: number, b: number) => a.toFixed(6) + ',' + b.toFixed(6)
  if (prev.some(p => key(Number(p.latitude), Number(p.longitude)) === key(latitude, longitude))) flags.push('REPEATED_FIX')

  await db.query(
    `INSERT INTO attendance_field_punches (punch_id, latitude, longitude, accuracy_m, fix_at, flags)
     VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (punch_id) DO NOTHING`,
    [receipt.punchId, latitude, longitude, accuracyM, fixAt, flags])
  const stored = await db.query(`SELECT flags FROM attendance_field_punches WHERE punch_id = $1`, [receipt.punchId])
  return { receipt, flags: stored.rows[0]!.flags as string[] }
}

export async function listFieldPunches(db: QueryClient, actor: Actor, query: { from?: string | null; to?: string | null }): Promise<FieldPunch[]> {
  const today = await istToday(db)
  const from = query.from ? validDate(query.from) : today, to = query.to ? validDate(query.to) : today
  if (to < from || dayDiff(from, to) > 62) throw invalid()
  const admin = actor.operatorRole === 'ADMIN'
  const r = await db.query(
    `SELECT p.punch_id, p.employee_id, e.display_name, p.action, p.recorded_at, f.latitude, f.longitude,
            f.accuracy_m, f.flags, f.reviewed_at
       FROM attendance_field_punches f
       JOIN attendance_punches p ON p.punch_id = f.punch_id
       JOIN access_employees e ON e.id = p.employee_id
      WHERE (p.recorded_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date
        AND (($3 AND e.company = access_company_of($4)) OR p.employee_id = $4)
      ORDER BY p.sequence DESC`, [from, to, admin, actor.employeeId])
  return r.rows.map(x => ({
    punchId: String(x.punch_id), employeeId: String(x.employee_id), displayName: String(x.display_name),
    action: x.action as PunchAction, recordedAt: new Date(x.recorded_at as string).toISOString(),
    latitude: Number(x.latitude), longitude: Number(x.longitude), accuracyM: Number(x.accuracy_m),
    flags: x.flags as string[], reviewedAt: x.reviewed_at ? new Date(x.reviewed_at as string).toISOString() : null,
  }))
}

export async function reviewFieldPunch(db: QueryClient, actor: Actor, punchId: string, note: unknown): Promise<{ ok: true }> {
  const admin = await authorizeAdmin(db, actor)
  if (typeof note !== 'string' || note.trim().length < 1 || note.length > 500) throw invalid()
  const r = await db.query(
    `UPDATE attendance_field_punches SET reviewed_by = $2, reviewed_at = clock_timestamp(), review_note = $3 WHERE punch_id = $1
        AND (SELECT company FROM access_employees WHERE id = (SELECT employee_id FROM attendance_punches WHERE punch_id = $1)) = $4`,
    [punchId, admin.employeeId, note.trim(), admin.company])
  if (!(r as { rowCount?: number }).rowCount) throw new HttpError(404, 'unknown_punch')
  return { ok: true }
}

const kindOf = (v: unknown): Kind => { if (v !== 'WFH' && v !== 'FIELD') throw new HttpError(400, 'invalid_kind'); return v }
const text = (v: unknown, code: string) => {
  const t = typeof v === 'string' ? v.trim() : ''
  if (!t || t.length > 500) throw new HttpError(400, code)
  return t
}
const enabledColumn = (kind: Kind) => kind === 'WFH' ? 'wfh_enabled' : 'field_enabled'

async function self(db: QueryClient, actor: Actor) {
  const me = await resolveAuthenticatedSubject(db, actor)
  if (me.employeeId !== actor.employeeId) throw new AccessDeniedError()
  return me
}
/** Serialises everything that spends or returns one person's credits. Not a row lock: sign-in reads that row FOR SHARE. */
const lock = (db: QueryClient, employeeId: string) => db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['field:' + employeeId])

/** Allocated minus held: an approved day is spent; a pending one holds its credit until its date has gone by. */
async function balanceOf(db: QueryClient, employeeId: string, kind: Kind): Promise<number> {
  const r = await db.query(
    `SELECT COALESCE((SELECT sum(amount) FROM attendance_field_credits WHERE employee_id = $1 AND kind = $2), 0)
          - (SELECT count(*) FROM attendance_field_requests WHERE employee_id = $1 AND kind = $2
              AND (status = 'APPROVED' OR (status = 'PENDING' AND work_date >= $3))) AS n`,
    [employeeId, kind, await istToday(db)])
  return Number(r.rows[0]!.n)
}

/** The switches of an active employee in the Admin's own company. */
async function switches(db: QueryClient, company: string, employeeId: string): Promise<Record<Kind, boolean>> {
  if (!UUID.test(employeeId)) throw invalid()
  const r = await db.query('SELECT wfh_enabled, field_enabled FROM access_employees WHERE id = $1 AND active AND company = $2', [employeeId, company])
  if (!r.rows.length) throw new HttpError(404, 'unknown_employee')
  return { WFH: r.rows[0]!.wfh_enabled === true, FIELD: r.rows[0]!.field_enabled === true }
}

export async function readFieldSettings(db: QueryClient, actor: Actor, employeeId: string): Promise<FieldSettings> {
  const admin = await authorizeAdmin(db, actor)
  const enabled = await switches(db, admin.company, employeeId)
  const ledger = (await db.query(
    `SELECT c.kind, c.amount, c.reference, c.created_at, e.display_name FROM attendance_field_credits c
       JOIN access_employees e ON e.id = c.granted_by WHERE c.employee_id = $1 ORDER BY c.id DESC LIMIT 20`, [employeeId])).rows
  return {
    enabled, balances: { WFH: await balanceOf(db, employeeId, 'WFH'), FIELD: await balanceOf(db, employeeId, 'FIELD') },
    ledger: ledger.map(x => ({ kind: x.kind as Kind, amount: Number(x.amount), reference: String(x.reference), by: String(x.display_name), at: new Date(x.created_at as string).toISOString() })),
  }
}

/** Admin only. Switching an option off rejects its pending and future requests, which returns their credits. */
export async function setFieldEnabled(db: QueryClient, actor: Actor, employeeId: string, input: Record<string, unknown>): Promise<FieldSettings> {
  const admin = await authorizeAdmin(db, actor)
  const kind = kindOf(input.kind)
  if (typeof input.enabled !== 'boolean') throw invalid()
  await lock(db, employeeId)
  if ((await switches(db, admin.company, employeeId))[kind] !== input.enabled) {
    await db.query(`UPDATE access_employees SET ${enabledColumn(kind)} = $2 WHERE id = $1`, [employeeId, input.enabled])
    if (!input.enabled) await db.query(
      `UPDATE attendance_field_requests SET status = 'REJECTED', decided_by = $3, decided_at = clock_timestamp(), reason = 'Option switched off by Admin'
        WHERE employee_id = $1 AND kind = $2 AND ((status = 'PENDING' AND work_date >= $4) OR (status = 'APPROVED' AND work_date > $4))`,
      [employeeId, kind, admin.employeeId, await istToday(db)])
    await db.query('INSERT INTO access_employee_audit (employee_id, actor_employee_id, action, detail) VALUES ($1,$2,$3,$4::jsonb)',
      [employeeId, admin.employeeId, input.enabled ? 'field.enable' : 'field.disable', JSON.stringify({ kind })])
  }
  return readFieldSettings(db, actor, employeeId)
}

/** Admin only: add (or take back) whole-day credits against a management approval. */
export async function allocateCredits(db: QueryClient, actor: Actor, employeeId: string, input: Record<string, unknown>): Promise<FieldSettings> {
  const admin = await authorizeAdmin(db, actor)
  const kind = kindOf(input.kind), amount = input.amount
  if (typeof amount !== 'number' || !Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 366) throw new HttpError(400, 'invalid_amount')
  const reference = text(input.reference, 'reference_required')
  await lock(db, employeeId)
  const enabled = await switches(db, admin.company, employeeId)
  if (amount > 0 && !enabled[kind]) throw new HttpError(403, 'not_enabled')
  if (await balanceOf(db, employeeId, kind) + amount < 0) throw new HttpError(409, 'balance_below_zero')
  await db.query('INSERT INTO attendance_field_credits (employee_id, kind, amount, reference, granted_by) VALUES ($1,$2,$3,$4,$5)',
    [employeeId, kind, amount, reference, admin.employeeId])
  return readFieldSettings(db, actor, employeeId)
}

export async function applyFieldRequest(db: QueryClient, actor: Actor, input: Record<string, unknown>): Promise<{ id: string }> {
  const me = await self(db, actor)
  const kind = kindOf(input.kind), workDate = validDate(input.workDate), note = text(input.note, 'note_required')
  const ahead = dayDiff(await istToday(db), workDate)
  if (ahead < 1 || ahead > REQUEST_WINDOW_DAYS) throw new HttpError(400, 'date_out_of_window')
  await lock(db, me.employeeId)
  const on = await db.query(`SELECT ${enabledColumn(kind)} AS enabled FROM access_employees WHERE id = $1`, [me.employeeId])
  if (on.rows[0]?.enabled !== true) throw new HttpError(403, 'not_enabled')
  if (!await isWorkingDay(db, me.employeeId, workDate)) throw new HttpError(400, 'not_working_day')
  const leave = await db.query(`SELECT 1 FROM leave_requests WHERE employee_id = $1 AND work_date = $2 AND status <> 'REJECTED' AND portion = 'FULL' AND leave_type <> 'SHORT'`, [me.employeeId, workDate])
  if (leave.rows.length) throw new HttpError(409, 'on_leave')
  const taken = await db.query(`SELECT 1 FROM attendance_field_requests WHERE employee_id = $1 AND work_date = $2 AND status IN ('PENDING','APPROVED')`, [me.employeeId, workDate])
  if (taken.rows.length) throw new HttpError(409, 'date_already_requested')
  if (await balanceOf(db, me.employeeId, kind) < 1) throw new HttpError(409, 'no_credits')
  const id = randomUUID()
  await db.query('INSERT INTO attendance_field_requests (id, employee_id, kind, work_date, note) VALUES ($1,$2,$3,$4,$5)', [id, me.employeeId, kind, workDate, note])
  return { id }
}

export async function cancelFieldRequest(db: QueryClient, actor: Actor, id: string): Promise<{ ok: true }> {
  const me = await self(db, actor)
  await lock(db, me.employeeId)
  const r = await db.query(`UPDATE attendance_field_requests SET status = 'CANCELLED' WHERE id = $1 AND employee_id = $2 AND status = 'PENDING' RETURNING id`, [id, me.employeeId])
  if (!r.rows.length) throw new HttpError(404, 'request_not_found')
  return { ok: true }
}

/**
 * The reporting manager decides a pending request. HR/Admin of the same company may too, with a reason, and may also
 * reject an approved day nobody has attended, which returns the credit.
 */
export async function decideFieldRequest(db: QueryClient, actor: Actor, id: string, input: Record<string, unknown>): Promise<{ ok: true }> {
  const me = await self(db, actor)
  const { decision } = input
  if (decision !== 'APPROVE' && decision !== 'REJECT') throw invalid()
  const reason = input.reason === undefined || input.reason === '' ? '' : text(input.reason, 'reason_required')
  const found = (await db.query('SELECT employee_id FROM attendance_field_requests WHERE id = $1', [id])).rows[0]
  if (!found) throw new HttpError(404, 'request_not_found')
  const employeeId = String(found.employee_id)
  if (employeeId === me.employeeId) throw new HttpError(403, 'self_decision_forbidden')
  await lock(db, employeeId)
  const who = (await db.query(
    `SELECT EXISTS (SELECT 1 FROM access_operator_roles WHERE employee_id = $1 AND active AND role IN ('HR','ADMIN') AND access_company_of($1) = access_company_of($2)) AS operator,
            EXISTS (SELECT 1 FROM access_manager_reports WHERE manager_id = $1 AND report_id = $2 AND active) AS manager`,
    [me.employeeId, employeeId])).rows[0]!
  const operator = who.operator === true && (me.operatorRole === 'ADMIN' || actor.aal === 'aal2')
  if (!operator && !who.manager) throw new AccessDeniedError()
  const row = (await db.query('SELECT status, work_date::text AS d FROM attendance_field_requests WHERE id = $1 FOR UPDATE', [id])).rows[0]!
  const revoking = operator && row.status === 'APPROVED' && decision === 'REJECT'
  if (row.status !== 'PENDING' && !revoking) throw new HttpError(409, 'already_decided')
  if (decision === 'APPROVE' && String(row.d) < await istToday(db)) throw new HttpError(409, 'date_passed')
  if (revoking) {
    const punched = await db.query(
      `SELECT 1 FROM attendance_field_punches f JOIN attendance_punches p ON p.punch_id = f.punch_id
        WHERE p.employee_id = $1 AND (p.recorded_at AT TIME ZONE 'Asia/Kolkata')::date = $2`, [employeeId, row.d])
    if (punched.rows.length) throw new HttpError(409, 'already_attended')
  }
  // A manager approving needs no words; rejections, and HR/Admin stepping in, do.
  if (!reason && (decision === 'REJECT' || !who.manager)) throw new HttpError(400, 'reason_required')
  await db.query('UPDATE attendance_field_requests SET status = $2, decided_by = $3, decided_at = clock_timestamp(), reason = $4 WHERE id = $1',
    [id, decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', me.employeeId, reason])
  return { ok: true }
}

/** Own requests, plus those of direct reports, plus the whole company for HR/Admin. Pending first. */
export async function listFieldRequests(db: QueryClient, actor: Actor): Promise<FieldRequest[]> {
  const me = await self(db, actor)
  const operator = me.operatorRole === 'ADMIN' || (me.operatorRole === 'HR' && actor.aal === 'aal2')
  const today = await istToday(db)
  const r = await db.query(
    `SELECT q.id, q.employee_id, e.display_name, q.kind, q.work_date::text AS d, q.note, q.status, q.reason, (m.manager_id IS NOT NULL) AS managed
       FROM attendance_field_requests q JOIN access_employees e ON e.id = q.employee_id
       LEFT JOIN access_manager_reports m ON m.manager_id = $1 AND m.report_id = q.employee_id AND m.active
      WHERE q.employee_id = $1 OR m.manager_id IS NOT NULL OR ($2 AND e.company = access_company_of($1))
      ORDER BY (q.status = 'PENDING') DESC, q.work_date DESC, q.created_at DESC LIMIT 300`, [me.employeeId, operator])
  return r.rows.map(x => {
    const mine = x.employee_id === me.employeeId, status = x.status as RequestStatus, workDate = String(x.d)
    return {
      id: String(x.id), employeeId: String(x.employee_id), displayName: String(x.display_name), kind: x.kind as Kind,
      workDate, note: String(x.note), status, reason: String(x.reason), mine,
      canDecide: !mine && (status === 'PENDING' || (operator && status === 'APPROVED' && workDate >= today)),
      needsReason: !x.managed,
    }
  })
}

/** What the employee's screens need: today's access, the enabled options with balances, and requests waiting on them as manager. */
export async function fieldMe(db: QueryClient, actor: Actor): Promise<FieldMe> {
  const me = await self(db, actor)
  const on = (await db.query('SELECT wfh_enabled, field_enabled FROM access_employees WHERE id = $1', [me.employeeId])).rows[0]!
  const options: FieldMe['options'] = []
  for (const kind of KINDS) if (on[enabledColumn(kind)] === true) options.push({ kind, balance: await balanceOf(db, me.employeeId, kind) })
  const waiting = await db.query(
    `SELECT count(*)::int AS n FROM attendance_field_requests q JOIN access_manager_reports m ON m.report_id = q.employee_id AND m.active
      WHERE m.manager_id = $1 AND q.status = 'PENDING' AND q.work_date >= $2`, [me.employeeId, await istToday(db)])
  return { access: await fieldAccess(db, me.employeeId), options, toDecide: Number(waiting.rows[0]!.n) }
}
