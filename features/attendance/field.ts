// PURPOSE: Work from home and field work: Admin-allocated credits, requests the reporting manager approves, and the
// location-stamped check-in/out that an approved day opens.
import { randomUUID } from 'node:crypto'
import { AccessDeniedError, authorizeAdmin, authorizeAdminFor, listActiveSiteAssignments, manages, resolveAuthenticatedSubject } from '../access/access.ts'
import type { Actor, QueryClient } from '../access/access.ts'
import { HttpError } from '../../platform/http.ts'
import { scheduleDays } from '../schedule/schedule.ts'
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
/** Same names as leave: the whole day, or its first half (morning) or second half (afternoon). */
export const PORTIONS = ['FULL', 'FIRST_HALF', 'SECOND_HALF'] as const
export type Portion = typeof PORTIONS[number]
/** Credits one day of this portion uses: 1 for a whole day, half for a half day. */
export const creditsOf = (portion: Portion) => portion === 'FULL' ? 1 : 0.5
export type DayStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'
/** PARTIAL: some days approved, some not. */
export type RequestStatus = DayStatus | 'PARTIAL'
export interface FieldDay { date: string; status: DayStatus; portion: Portion }
/** One application. `id` is the batch id: it is what decision and cancel take. */
export interface FieldRequest {
  id: string; employeeId: string; displayName: string; kind: Kind; note: string; days: FieldDay[]
  status: RequestStatus; reason: string; decidedBy: string; mine: boolean; canDecide: boolean
}
export type RequestScope = 'pending' | 'open' | 'history' | 'decided' | 'person'
/** What a calendar needs per day: 'open' can be requested. */
export interface DayInfo { date: string; state: 'open' | 'off' | 'holiday' | 'leave' | 'requested' }
/** `access` is today's approved kind; `portion` is which part of today it covers. */
export interface FieldMe { access: Kind | null; portion: Portion | null; options: { kind: Kind; balance: number }[]; toDecide: number }
export interface FieldSettings {
  enabled: Record<Kind, boolean>; balances: Record<Kind, number>
  ledger: { kind: Kind; amount: number; reference: string; by: string; at: string }[]
}
/** How far ahead a day may be requested (same window as leave); today itself is allowed. */
export const REQUEST_WINDOW_DAYS = 60
/** Days in one application. */
export const MAX_REQUEST_DAYS = 31
/** A decision stays in the employee's open list this long, so a rejection is seen without opening History. */
const DECISION_STAYS_HOURS = 48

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

/** Today's approved request (IST) with the part of the day it covers, or null. A half day opens the app check-in like a whole day. */
async function todayAccess(db: QueryClient, employeeId: string): Promise<{ kind: Kind; portion: Portion } | null> {
  const r = await db.query(`SELECT kind, portion FROM attendance_field_requests WHERE employee_id = $1 AND work_date = $2 AND status = 'APPROVED'`,
    [employeeId, await istToday(db)])
  return r.rows[0] ? { kind: r.rows[0].kind as Kind, portion: r.rows[0].portion as Portion } : null
}

/** The kind of an approved request for today (IST), or null: the only thing that opens a check-in from the app. */
export async function fieldAccess(db: QueryClient, employeeId: string): Promise<Kind | null> {
  return (await todayAccess(db, employeeId))?.kind ?? null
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

/** Allocated minus held: an approved day is spent (a half day half); a pending one holds its credit until its date has gone by. */
async function balanceOf(db: QueryClient, employeeId: string, kind: Kind): Promise<number> {
  const r = await db.query(
    `SELECT COALESCE((SELECT sum(amount) FROM attendance_field_credits WHERE employee_id = $1 AND kind = $2), 0)
          - COALESCE((SELECT sum(CASE WHEN portion = 'FULL' THEN 1 ELSE 0.5 END) FROM attendance_field_requests WHERE employee_id = $1 AND kind = $2
              AND (status = 'APPROVED' OR (status = 'PENDING' AND work_date >= $3))), 0) AS n`,
    [employeeId, kind, await istToday(db)])
  return Number(r.rows[0]!.n)
}

/** The switches of an active employee in the actor's own company. */
async function switches(db: QueryClient, company: string, employeeId: string): Promise<Record<Kind, boolean>> {
  if (!UUID.test(employeeId)) throw invalid()
  const r = await db.query('SELECT wfh_enabled, field_enabled FROM access_employees WHERE id = $1 AND active AND company = $2', [employeeId, company])
  if (!r.rows.length) throw new HttpError(404, 'unknown_employee')
  return { WFH: r.rows[0]!.wfh_enabled === true, FIELD: r.rows[0]!.field_enabled === true }
}

export async function readFieldSettings(db: QueryClient, actor: Actor, employeeId: string): Promise<FieldSettings> {
  const admin = await authorizeAdminFor(db, actor, employeeId)
  const enabled = await switches(db, admin.company, employeeId)
  const ledger = (await db.query(
    `SELECT c.kind, c.amount, c.reference, c.created_at, e.display_name FROM attendance_field_credits c
       JOIN access_employees e ON e.id = c.granted_by WHERE c.employee_id = $1 ORDER BY c.id DESC LIMIT 20`, [employeeId])).rows
  return {
    enabled, balances: { WFH: await balanceOf(db, employeeId, 'WFH'), FIELD: await balanceOf(db, employeeId, 'FIELD') },
    ledger: ledger.map(x => ({ kind: x.kind as Kind, amount: Number(x.amount), reference: String(x.reference), by: String(x.display_name), at: new Date(x.created_at as string).toISOString() })),
  }
}

/** An Admin, or the person's reporting manager. Switching an option off rejects its pending and future requests, which returns their credits. */
export async function setFieldEnabled(db: QueryClient, actor: Actor, employeeId: string, input: Record<string, unknown>): Promise<FieldSettings> {
  const admin = await authorizeAdminFor(db, actor, employeeId)
  const kind = kindOf(input.kind)
  if (typeof input.enabled !== 'boolean') throw invalid()
  await lock(db, employeeId)
  if ((await switches(db, admin.company, employeeId))[kind] !== input.enabled) {
    await db.query(`UPDATE access_employees SET ${enabledColumn(kind)} = $2 WHERE id = $1`, [employeeId, input.enabled])
    if (!input.enabled) await db.query(
      `UPDATE attendance_field_requests SET status = 'REJECTED', decided_by = $3, decided_at = clock_timestamp(), reason = 'Option switched off'
        WHERE employee_id = $1 AND kind = $2 AND ((status = 'PENDING' AND work_date >= $4) OR (status = 'APPROVED' AND work_date > $4))`,
      [employeeId, kind, admin.employeeId, await istToday(db)])
    await db.query('INSERT INTO access_employee_audit (employee_id, actor_employee_id, action, detail) VALUES ($1,$2,$3,$4::jsonb)',
      [employeeId, admin.employeeId, input.enabled ? 'field.enable' : 'field.disable', JSON.stringify({ kind })])
  }
  return readFieldSettings(db, actor, employeeId)
}

/** An Admin, or the person's reporting manager: add (or take back) whole-day credits against a management approval. */
export async function allocateCredits(db: QueryClient, actor: Actor, employeeId: string, input: Record<string, unknown>): Promise<FieldSettings> {
  const admin = await authorizeAdminFor(db, actor, employeeId)
  const kind = kindOf(input.kind), amount = input.amount
  if (typeof amount !== 'number' || !Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 366) throw new HttpError(400, 'invalid_amount')
  const reference = text(input.reference, 'reference_required')
  await lock(db, employeeId)
  const enabled = await switches(db, admin.company, employeeId)
  if (amount > 0 && !enabled[kind]) throw new HttpError(403, 'not_enabled')
  // Adding days is always fine: an override may have taken the balance below zero.
  if (amount < 0 && await balanceOf(db, employeeId, kind) + amount < 0) throw new HttpError(409, 'balance_below_zero')
  await db.query('INSERT INTO attendance_field_credits (employee_id, kind, amount, reference, granted_by) VALUES ($1,$2,$3,$4,$5)',
    [employeeId, kind, amount, reference, admin.employeeId])
  return readFieldSettings(db, actor, employeeId)
}

/** `days:[{date, portion}]`, or the older `workDates` (+ one `portion` for all, default FULL), as one sorted list. */
function daysOf(input: Record<string, unknown>): { date: string; portion: Portion }[] {
  const portionOf = (v: unknown) => { if (!PORTIONS.includes(v as Portion)) throw new HttpError(400, 'invalid_portion'); return v as Portion }
  let out: { date: string; portion: Portion }[]
  if (input.days !== undefined) {
    if (!Array.isArray(input.days)) throw invalid()
    out = input.days.map(d => {
      if (typeof d !== 'object' || d === null) throw invalid()
      return { date: validDate((d as Record<string, unknown>).date), portion: portionOf((d as Record<string, unknown>).portion) }
    })
    if (new Set(out.map(d => d.date)).size !== out.length) throw new HttpError(400, 'duplicate_date')
  } else {
    const portion = portionOf(input.portion === undefined ? 'FULL' : input.portion)
    out = [...new Set((Array.isArray(input.workDates) ? input.workDates : [input.workDate]).map(validDate))].map(date => ({ date, portion }))
  }
  if (!out.length || out.length > MAX_REQUEST_DAYS) throw invalid()
  return out.sort((x, y) => x.date.localeCompare(y.date))
}

/** Whole-day leave (two halves included) blocks any portion; one half-day leave blocks only the half it covers. `leave`: that day's rows. */
const leaveBlocks = (leave: Record<string, unknown>[], portion: string) =>
  leave.length > 1 || leave.some(l => l.portion === 'FULL' || (portion !== 'FULL' && l.portion === portion))

/**
 * Apply for one or more days (`days`, one portion each; the older `workDates` + `portion` still works). All days or none; today is allowed.
 * A first or second half holds half a credit. An ADMIN may send `forEmployeeId` + `reason` (same company): the days are then
 * approved at once by the Admin, outside the date window and even when the option is off or no credits are left. Credits are still
 * counted, so the balance can go below zero until the Admin adds more.
 */
export async function applyFieldRequest(db: QueryClient, actor: Actor, input: Record<string, unknown>): Promise<{ id: string }> {
  const me = await self(db, actor)
  const kind = kindOf(input.kind), note = text(input.note, 'note_required')
  const days = daysOf(input), dates = days.map(d => d.date)
  let employeeId = me.employeeId, onBehalf = ''
  if (input.forEmployeeId !== undefined) {
    if (typeof input.forEmployeeId !== 'string' || !UUID.test(input.forEmployeeId)) throw invalid()
    if (me.operatorRole !== 'ADMIN' && !await manages(db, me.employeeId, input.forEmployeeId)) throw new HttpError(403, 'admin_only')
    const admin = await authorizeAdminFor(db, actor, input.forEmployeeId)
    if (input.forEmployeeId === me.employeeId) throw new HttpError(403, 'self_decision_forbidden')
    if (typeof input.reason !== 'string' || !input.reason.trim()) throw new HttpError(400, 'reason_required')
    if (input.reason.trim().length > 500) throw invalid()
    const target = await db.query('SELECT 1 FROM access_employees WHERE id = $1 AND active AND company = $2', [input.forEmployeeId, admin.company])
    if (!target.rows.length) throw new AccessDeniedError()
    employeeId = input.forEmployeeId; onBehalf = input.reason.trim()
  }
  const today = await istToday(db)
  if (!onBehalf) for (const d of dates) { const ahead = dayDiff(today, d); if (ahead < 0 || ahead > REQUEST_WINDOW_DAYS) throw new HttpError(400, 'date_out_of_window') }
  await lock(db, employeeId)
  const on = await db.query(`SELECT ${enabledColumn(kind)} AS enabled FROM access_employees WHERE id = $1`, [employeeId])
  if (!onBehalf && on.rows[0]?.enabled !== true) throw new HttpError(403, 'not_enabled')
  const schedule = await scheduleDays(db, employeeId, dates[0]!, dates.at(-1)!)
  if (dates.some(d => schedule.find(s => s.date === d)?.kind !== 'WORKING')) throw new HttpError(400, 'not_working_day')
  const leave = (await db.query(`SELECT work_date::text AS d, portion FROM leave_requests WHERE employee_id = $1 AND work_date = ANY($2::date[]) AND status IN ('PENDING','APPROVED') AND leave_type <> 'SHORT'`, [employeeId, dates])).rows
  if (days.some(d => leaveBlocks(leave.filter(l => l.d === d.date), d.portion))) throw new HttpError(409, 'on_leave')
  const taken = await db.query(`SELECT 1 FROM attendance_field_requests WHERE employee_id = $1 AND work_date = ANY($2::date[]) AND status IN ('PENDING','APPROVED')`, [employeeId, dates])
  if (taken.rows.length) throw new HttpError(409, 'date_already_requested')
  if (!onBehalf && await balanceOf(db, employeeId, kind) < days.reduce((n, d) => n + creditsOf(d.portion), 0)) throw new HttpError(409, 'no_credits')
  const batch = randomUUID()
  for (const [i, d] of days.entries()) await db.query(
    `INSERT INTO attendance_field_requests (id, batch_id, employee_id, kind, work_date, note, portion, status, decided_by, decided_at, reason)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,CASE WHEN $9::uuid IS NULL THEN NULL ELSE clock_timestamp() END,$10)`,
    [days.length === 1 || i === 0 ? batch : randomUUID(), batch, employeeId, kind, d.date, note, d.portion,
      onBehalf ? 'APPROVED' : 'PENDING', onBehalf ? me.employeeId : null, onBehalf])
  return { id: batch }
}

/** Cancels the days of a request that are still pending. */
export async function cancelFieldRequest(db: QueryClient, actor: Actor, id: string): Promise<{ ok: true }> {
  const me = await self(db, actor)
  await lock(db, me.employeeId)
  const r = await db.query(`UPDATE attendance_field_requests SET status = 'CANCELLED' WHERE batch_id = $1 AND employee_id = $2 AND status = 'PENDING' RETURNING id`, [id, me.employeeId])
  if (!r.rows.length) throw new HttpError(404, 'request_not_found')
  return { ok: true }
}

/**
 * Decide the pending days of one application (`id` is the batch id). The reporting manager may, and HR/Admin of the
 * same company. APPROVE approves every pending day except those in `skip`, which are rejected (a message is then required).
 * REJECT rejects every pending day (a message is required). HR/Admin may also reject approved days nobody has attended
 * (all of them, or those in `dates`), which returns the credits.
 */
export async function decideFieldRequest(db: QueryClient, actor: Actor, id: string, input: Record<string, unknown>): Promise<{ ok: true }> {
  const me = await self(db, actor)
  const { decision } = input
  if (decision !== 'APPROVE' && decision !== 'REJECT') throw invalid()
  const listOf = (v: unknown) => { if (v === undefined) return []; if (!Array.isArray(v)) throw invalid(); return [...new Set(v.map(validDate))] }
  const skip = listOf(input.skip), only = listOf(input.dates)
  const reason = input.reason === undefined || input.reason === '' ? '' : text(input.reason, 'reason_required')
  const found = (await db.query('SELECT employee_id FROM attendance_field_requests WHERE batch_id = $1 LIMIT 1', [id])).rows[0]
  if (!found) throw new HttpError(404, 'request_not_found')
  const employeeId = String(found.employee_id)
  if (employeeId === me.employeeId) throw new HttpError(403, 'self_decision_forbidden')
  await lock(db, employeeId)
  const who = (await db.query(
    `SELECT EXISTS (SELECT 1 FROM access_operator_roles WHERE employee_id = $1 AND active AND role IN ('HR','ADMIN') AND access_company_of($1) = access_company_of($2)) AS operator,
            access_reviews($1, $2) AS manager`,
    [me.employeeId, employeeId])).rows[0]!
  const operator = who.operator === true && (me.operatorRole === 'ADMIN' || actor.aal === 'aal2')
  if (!operator && !who.manager) throw new AccessDeniedError()
  const days = (await db.query('SELECT status, work_date::text AS d FROM attendance_field_requests WHERE batch_id = $1 ORDER BY work_date FOR UPDATE', [id])).rows
    .map(r => ({ status: String(r.status), date: String(r.d) }))
  const pending = days.filter(d => d.status === 'PENDING').map(d => d.date)
  // A waiting request belongs to the reporting manager; an Admin who is not that manager uses the override.
  if (pending.length && !who.manager) throw new AccessDeniedError()
  const today = await istToday(db)
  let approve: string[] = [], reject: string[] = []
  if (decision === 'APPROVE') {
    if (!pending.length) throw new HttpError(409, 'already_decided')
    if (skip.some(d => !pending.includes(d)) || skip.length >= pending.length) throw invalid()
    approve = pending.filter(d => !skip.includes(d)); reject = skip
    if (approve.some(d => d < today)) throw new HttpError(409, 'date_passed')
  } else if (pending.length) reject = pending
  else {
    // Revoking approved days: HR/Admin only, nothing attended.
    if (!operator) throw new HttpError(409, 'already_decided')
    reject = days.filter(d => d.status === 'APPROVED' && d.date >= today && (!only.length || only.includes(d.date))).map(d => d.date)
    if (!reject.length) throw new HttpError(409, 'already_decided')
    const punched = await db.query(
      `SELECT 1 FROM attendance_field_punches f JOIN attendance_punches p ON p.punch_id = f.punch_id
        WHERE p.employee_id = $1 AND (p.recorded_at AT TIME ZONE 'Asia/Kolkata')::date = ANY($2::date[])`, [employeeId, reject])
    if (punched.rows.length) throw new HttpError(409, 'already_attended')
  }
  if (reject.length && !reason) throw new HttpError(400, 'reason_required')
  const set = (status: string, dates: string[]) => dates.length ? db.query(
    'UPDATE attendance_field_requests SET status = $2, decided_by = $3, decided_at = clock_timestamp(), reason = $4 WHERE batch_id = $1 AND work_date = ANY($5::date[])',
    [id, status, me.employeeId, status === 'REJECTED' ? reason : '', dates]) : null
  await set('APPROVED', approve); await set('REJECTED', reject)
  return { ok: true }
}

/**
 * An ADMIN (their company) or reporting manager (their own people) settles ONE day (`date`) of someone's application, whatever was decided before: past, attended or without
 * credits left. Punches stay as recorded. Credits are counted as usual, so the balance can go below zero. Kept in the person's change history.
 */
export async function overrideFieldDay(db: QueryClient, actor: Actor, id: string, input: Record<string, unknown>): Promise<{ ok: true }> {
  if (input.decision !== 'APPROVE' && input.decision !== 'REJECT') throw invalid()
  const date = validDate(input.date), reason = text(input.reason, 'reason_required'), to = input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED'
  const found = (await db.query('SELECT employee_id, access_company_of(employee_id) AS company FROM attendance_field_requests WHERE batch_id = $1 LIMIT 1', [id])).rows[0]
  if (!found) throw new HttpError(404, 'request_not_found')
  const employeeId = String(found.employee_id)
  const admin = await authorizeAdminFor(db, actor, employeeId)
  if (found.company !== admin.company) throw new AccessDeniedError()
  if (employeeId === admin.employeeId) throw new HttpError(403, 'self_decision_forbidden')
  await lock(db, employeeId)
  const day = (await db.query('SELECT id, kind, portion, status FROM attendance_field_requests WHERE batch_id = $1 AND work_date = $2 FOR UPDATE', [id, date])).rows[0]
  if (!day) throw new HttpError(404, 'request_not_found')
  if (day.status === 'CANCELLED') throw new HttpError(409, 'request_cancelled')
  if (day.status === to) throw new HttpError(409, 'already_decided')
  if (day.status === 'REJECTED') {
    const taken = await db.query("SELECT 1 FROM attendance_field_requests WHERE employee_id = $1 AND work_date = $2 AND status IN ('PENDING','APPROVED')", [employeeId, date])
    if (taken.rows.length) throw new HttpError(409, 'date_already_requested')
  }
  if (to === 'APPROVED') {
    const leave = (await db.query("SELECT portion FROM leave_requests WHERE employee_id = $1 AND work_date = $2 AND status IN ('PENDING','APPROVED') AND leave_type <> 'SHORT'", [employeeId, date])).rows
    if (leaveBlocks(leave, String(day.portion))) throw new HttpError(409, 'on_leave')
  }
  await db.query('UPDATE attendance_field_requests SET status = $2, decided_by = $3, decided_at = clock_timestamp(), reason = $4 WHERE id = $1', [day.id, to, admin.employeeId, reason])
  await db.query('INSERT INTO access_employee_audit (employee_id, actor_employee_id, action, detail) VALUES ($1,$2,$3,$4::jsonb)',
    [employeeId, admin.employeeId, 'override.field', JSON.stringify({ date, kind: day.kind, from: day.status, to, reason })])
  return { ok: true }
}

const worstOf = (days: FieldDay[]): RequestStatus => {
  const live = days.filter(d => d.status !== 'CANCELLED'), has = (s: DayStatus) => live.some(d => d.status === s)
  if (!live.length) return 'CANCELLED'
  if (has('PENDING')) return 'PENDING'
  return has('APPROVED') ? has('REJECTED') ? 'PARTIAL' : 'APPROVED' : 'REJECTED'
}

/**
 * Applications, one per batch. Own, direct reports', and for HR/Admin the whole company.
 * 'pending' (the Admin queue): has a pending day. 'open' (the employee's list): pending, approved days still ahead, or
 * decided in the last two days. 'history': the rest, from the last 90 days. Pending first, then by date.
 * 'person' (ADMIN, same company; or their reporting manager): everything `employeeId` ever applied for, newest first.
 */
export async function listFieldRequests(db: QueryClient, actor: Actor, scope: RequestScope = 'open', employeeId?: string | null): Promise<FieldRequest[]> {
  if (scope !== 'pending' && scope !== 'open' && scope !== 'history' && scope !== 'decided' && scope !== 'person') throw invalid()
  const me = await self(db, actor)
  const person = scope === 'person' ? employeeId ?? '' : null
  if (person !== null) {
    if (!UUID.test(person)) throw invalid()
    const admin = await authorizeAdminFor(db, actor, person)
    if (!(await db.query('SELECT 1 FROM access_employees WHERE id = $1 AND company = $2', [person, admin.company])).rows.length) throw new AccessDeniedError()
  }
  const operator = me.operatorRole === 'ADMIN' || (me.operatorRole === 'HR' && actor.aal === 'aal2')
  const today = await istToday(db)
  const r = await db.query(
    `WITH team AS MATERIALIZED (SELECT id FROM access_employees WHERE access_reviews($1, id))
     SELECT q.batch_id, q.employee_id, e.display_name, q.kind, q.work_date::text AS d, q.portion, q.note, q.status, q.reason, dec.display_name AS decided_by,
            (q.decided_at > clock_timestamp() - make_interval(hours => $3)) AS fresh, (m.id IS NOT NULL) AS managed
       FROM attendance_field_requests q JOIN access_employees e ON e.id = q.employee_id
       LEFT JOIN access_employees dec ON dec.id = q.decided_by
       LEFT JOIN team m ON m.id = q.employee_id
      WHERE (q.employee_id = $1 OR m.id IS NOT NULL OR ($2 AND $5 <> 'pending' AND e.company = access_company_of($1)))
        AND ($6::uuid IS NULL OR q.employee_id = $6)
        AND (q.status = 'PENDING' OR q.work_date >= $4::date - 90 OR $6 IS NOT NULL)
        AND ($5 <> 'pending' OR q.batch_id IN (SELECT batch_id FROM attendance_field_requests WHERE status = 'PENDING'))
      ORDER BY q.work_date DESC, q.created_at LIMIT 1500`, [me.employeeId, operator, DECISION_STAYS_HOURS, today, scope, person])
  const batches = new Map<string, { row: Record<string, unknown>, days: FieldDay[], fresh: boolean, reason: string, by: string }>()
  for (const x of r.rows) {
    const key = String(x.batch_id)
    const b = batches.get(key) ?? { row: x, days: [], fresh: false, reason: '', by: '' }
    b.days.push({ date: String(x.d), status: x.status as DayStatus, portion: x.portion as Portion })
    b.fresh ||= x.fresh === true && x.status !== 'CANCELLED'
    b.reason ||= String(x.reason)
    if (x.status === 'APPROVED' || !b.by) b.by ||= String(x.decided_by ?? '')
    batches.set(key, b)
  }
  const out = [...batches.entries()].map(([id, { row, days, fresh, reason, by }]): FieldRequest & { _open: boolean } => {
    days.sort((x, y) => x.date.localeCompare(y.date)) // the query is newest first, a request reads oldest first
    const mine = row.employee_id === me.employeeId, status = worstOf(days)
    const ahead = days.some(d => d.status === 'APPROVED' && d.date >= today)
    return {
      id, employeeId: String(row.employee_id), displayName: String(row.display_name), kind: row.kind as Kind, note: String(row.note),
      days, status, reason, decidedBy: by, mine, canDecide: !mine && (status === 'PENDING' ? row.managed === true : operator && ahead),
      _open: status === 'PENDING' || ahead || fresh,
    }
  }).filter(b => scope === 'pending' ? b.status === 'PENDING' : scope === 'open' ? b._open : scope === 'decided' ? b.status !== 'PENDING' : scope === 'person' || !b._open)
    .sort((a, b) => scope === 'history' || scope === 'decided' || scope === 'person' ? b.days[0]!.date.localeCompare(a.days[0]!.date) : Number(b.status === 'PENDING') - Number(a.status === 'PENDING') || a.days[0]!.date.localeCompare(b.days[0]!.date))
  return out.map(({ _open, ...request }) => request).slice(0, 300)
}

/**
 * Who is on approved work from home or field work, per day, for the badge next to names. Scope matches the request list:
 * an operator sees the company, a manager their reports, everyone else only themselves.
 * `halves` lists only the half days (employee → date → portion); a day with a mark and no entry there is a whole day.
 */
export async function fieldMarks(db: QueryClient, actor: Actor, query: { from?: string | null; to?: string | null }): Promise<{ marks: Record<string, Record<string, Kind>>; halves: Record<string, Record<string, Exclude<Portion, 'FULL'>>> }> {
  const today = await istToday(db)
  const from = query.from ? validDate(query.from) : today, to = query.to ? validDate(query.to) : from
  if (to < from || dayDiff(from, to) > 62) throw invalid()
  const me = await self(db, actor)
  const operator = me.operatorRole === 'ADMIN' || (me.operatorRole === 'HR' && actor.aal === 'aal2')
  const r = await db.query(
    `SELECT q.employee_id, q.kind, q.portion, q.work_date::text AS d
       FROM attendance_field_requests q JOIN access_employees e ON e.id = q.employee_id
      WHERE q.status = 'APPROVED' AND q.work_date BETWEEN $3::date AND $4::date
        AND (q.employee_id = $1 OR access_manager_of(q.employee_id) = $1 OR ($2 AND e.company = access_company_of($1)))`, [me.employeeId, operator, from, to])
  const marks: Record<string, Record<string, Kind>> = {}
  const halves: Record<string, Record<string, Exclude<Portion, 'FULL'>>> = {}
  for (const x of r.rows) {
    (marks[String(x.employee_id)] ??= {})[String(x.d)] = x.kind as Kind
    if (x.portion !== 'FULL') (halves[String(x.employee_id)] ??= {})[String(x.d)] = x.portion as Exclude<Portion, 'FULL'>
  }
  return { marks, halves }
}

/**
 * The next 60 days for the apply calendar: which can be requested, and why not. An ADMIN (same company) or their reporting manager may pass `employeeId`
 * to read another person's calendar for applying on their behalf; that one also reaches 210 days back.
 */
export async function fieldDays(db: QueryClient, actor: Actor, forEmployeeId?: string | null): Promise<DayInfo[]> {
  const me = await self(db, actor)
  let employeeId = me.employeeId, back = 0
  if (forEmployeeId) {
    if (!UUID.test(forEmployeeId)) throw invalid()
    const admin = await authorizeAdminFor(db, actor, forEmployeeId)
    if (!(await db.query('SELECT 1 FROM access_employees WHERE id = $1 AND active AND company = $2', [forEmployeeId, admin.company])).rows.length) throw new AccessDeniedError()
    employeeId = forEmployeeId; back = 210
  }
  const today = await istToday(db), day = (n: number) => new Date(Date.parse(today) + n * 86400000).toISOString().slice(0, 10)
  const from = day(-back), to = day(REQUEST_WINDOW_DAYS)
  const schedule = await scheduleDays(db, employeeId, from, to)
  const set = async (sql: string) => new Set((await db.query(sql, [employeeId, from, to])).rows.map(x => String(x.d)))
  const leave = await set(`SELECT work_date::text AS d FROM leave_requests WHERE employee_id = $1 AND work_date BETWEEN $2 AND $3 AND status IN ('PENDING','APPROVED') AND leave_type <> 'SHORT'
    GROUP BY work_date HAVING bool_or(portion = 'FULL') OR count(*) > 1`)
  const taken = await set(`SELECT work_date::text AS d FROM attendance_field_requests WHERE employee_id = $1 AND work_date BETWEEN $2 AND $3 AND status IN ('PENDING','APPROVED')`)
  return schedule.map(s => ({ date: s.date, state: s.kind === 'HOLIDAY' ? 'holiday' : s.kind !== 'WORKING' ? 'off' : leave.has(s.date) ? 'leave' : taken.has(s.date) ? 'requested' : 'open' }))
}

/** What the employee's screens need: today's access, the enabled options with balances, and requests waiting on them as manager. */
export async function fieldMe(db: QueryClient, actor: Actor): Promise<FieldMe> {
  const me = await self(db, actor)
  const on = (await db.query('SELECT wfh_enabled, field_enabled FROM access_employees WHERE id = $1', [me.employeeId])).rows[0]!
  const options: FieldMe['options'] = []
  for (const kind of KINDS) if (on[enabledColumn(kind)] === true) options.push({ kind, balance: await balanceOf(db, me.employeeId, kind) })
  const waiting = await db.query(
    `SELECT count(DISTINCT q.batch_id)::int AS n FROM attendance_field_requests q
      WHERE access_reviews($1, q.employee_id) AND q.status = 'PENDING' AND q.work_date >= $2`, [me.employeeId, await istToday(db)])
  const access = await todayAccess(db, me.employeeId)
  return { access: access?.kind ?? null, portion: access?.portion ?? null, options, toDecide: Number(waiting.rows[0]!.n) }
}
