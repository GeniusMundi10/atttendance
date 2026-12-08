// PURPOSE: Record field punches with location evidence and flags, and manage field-attendance grants and review.
import { randomUUID } from 'node:crypto'
import { authorizeAdmin, listActiveSiteAssignments } from '../access/access.ts'
import type { Actor, QueryClient } from '../access/access.ts'
import { HttpError } from '../../platform/http.ts'
import { digestPunchEvidence, recordPunch } from './attendance.ts'
import type { PunchAction, PunchReceipt } from './attendance.ts'

export const FIELD_DEVICE_ID = '0f1e1d00-0000-4000-8000-00000000f1e1'

export interface FieldPunch {
  punchId: string; employeeId: string; displayName: string; action: PunchAction
  recordedAt: string; latitude: number; longitude: number; accuracyM: number
  flags: string[]; reviewedAt: string | null
}
export interface Grant { id: string; startsOn: string; endsOn: string }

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

export async function currentGrant(db: QueryClient, employeeId: string): Promise<Grant | null> {
  const today = await istToday(db)
  const r = await db.query(
    `SELECT id, starts_on::text AS s, ends_on::text AS e FROM attendance_field_grants
      WHERE employee_id = $1 AND revoked_at IS NULL AND starts_on <= $2 AND ends_on >= $2
      ORDER BY ends_on DESC LIMIT 1`, [employeeId, today])
  const row = r.rows[0]
  return row ? { id: String(row.id), startsOn: String(row.s), endsOn: String(row.e) } : null
}

/** FIELD and WFH employees may always punch from the app; others need an active dated grant. */
export async function fieldAccess(db: QueryClient, employeeId: string): Promise<{ grant: Grant | null; workType: string; access: 'FIELD' | 'WFH' | null }> {
  const grant = await currentGrant(db, employeeId)
  const workType = String((await db.query(`SELECT work_type FROM access_employees WHERE id = $1`, [employeeId])).rows[0]?.work_type ?? 'OFFICE')
  return { grant, workType, access: workType === 'FIELD' || workType === 'WFH' ? workType : grant ? 'FIELD' : null }
}

export async function recordFieldPunch(db: QueryClient, actor: Actor, input: Record<string, unknown>): Promise<{ receipt: PunchReceipt; flags: string[] }> {
  const { requestId, action, mock, browser = false } = input
  if (typeof requestId !== 'string' || !UUID.test(requestId) || (action !== 'IN' && action !== 'OUT') || typeof mock !== 'boolean' || typeof browser !== 'boolean') throw invalid()
  const latitude = num(input.latitude, -90, 90), longitude = num(input.longitude, -180, 180)
  const accuracyM = num(input.accuracyM, 0, Number.MAX_VALUE)
  if (typeof input.fixAt !== 'string' || Number.isNaN(Date.parse(input.fixAt))) throw invalid()
  const fixAt = new Date(input.fixAt).toISOString()
  if (mock) throw new HttpError(422, 'mock_location')

  if (!(await fieldAccess(db, actor.employeeId)).access) throw new HttpError(403, 'field_not_allowed')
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

export async function createGrant(db: QueryClient, actor: Actor, input: Record<string, unknown>): Promise<Grant> {
  const admin = await authorizeAdmin(db, actor)
  if (typeof input.employeeId !== 'string' || !UUID.test(input.employeeId)) throw invalid()
  const startsOn = validDate(input.startsOn), endsOn = validDate(input.endsOn)
  if (endsOn < startsOn || dayDiff(await istToday(db), endsOn) > 366) throw invalid()
  const emp = await db.query(`SELECT 1 FROM access_employees WHERE id = $1 AND active AND company = $2`, [input.employeeId, admin.company])
  if (!emp.rows.length) throw new HttpError(404, 'unknown_employee')
  const id = randomUUID()
  await db.query(
    `INSERT INTO attendance_field_grants (id, employee_id, starts_on, ends_on, granted_by) VALUES ($1,$2,$3,$4,$5)`,
    [id, input.employeeId, startsOn, endsOn, admin.employeeId])
  return { id, startsOn, endsOn }
}

export async function listGrants(db: QueryClient, actor: Actor): Promise<(Grant & { employeeId: string; displayName: string })[]> {
  const admin = await authorizeAdmin(db, actor)
  const r = await db.query(
    `SELECT g.id, g.employee_id, e.display_name, g.starts_on::text AS s, g.ends_on::text AS e
       FROM attendance_field_grants g JOIN access_employees e ON e.id = g.employee_id
      WHERE g.revoked_at IS NULL AND g.ends_on >= $1::date AND e.company = $2 ORDER BY g.starts_on, e.display_name`, [await istToday(db), admin.company])
  return r.rows.map(x => ({ id: String(x.id), employeeId: String(x.employee_id), displayName: String(x.display_name), startsOn: String(x.s), endsOn: String(x.e) }))
}

export async function revokeGrant(db: QueryClient, actor: Actor, id: string): Promise<{ ok: true }> {
  const admin = await authorizeAdmin(db, actor)
  const r = await db.query(`UPDATE attendance_field_grants SET revoked_at = clock_timestamp() WHERE id = $1 AND revoked_at IS NULL
    AND (SELECT company FROM access_employees WHERE id = employee_id) = $2`, [id, admin.company])
  if (!(r as { rowCount?: number }).rowCount) throw new HttpError(404, 'unknown_grant')
  return { ok: true }
}
