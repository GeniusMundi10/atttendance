// PURPOSE: Monthly attendance report card under the Attendance & Leave Policy: each day's status, late and
// short-hours counts with their 0.25-day deductions after three free occasions each, month totals, and the month's correction trail.
import { AccessDeniedError, authorizeReceiptRead, listReadableEmployees, resolveAuthenticatedSubject, TEAM_LIMIT } from '../access/access.ts'
import type { Actor, QueryClient } from '../access/access.ts'
import { listEffectiveDaysByEmployee, type EffectiveDay } from '../corrections/corrections.ts'
import { scheduleDays, type ScheduleDay } from '../schedule/schedule.ts'
import { monthMarks, type MonthMarks } from './day-shape.ts'
import { HttpError } from '../../platform/http.ts'

/** Occasions a month that carry no deduction, and the absent fraction for each one after that (policy). */
export const FREE_OCCASIONS = 3, DEDUCTION_PER_OCCASION = 0.25
/** Payable days in a full month, for every month. */
export const PAY_DAYS = 30

export type DayStatus = 'PRESENT' | 'SHORT_HOURS' | 'HALF_DAY' | 'ABSENT' | 'MISSED_PUNCH' | 'PAID_LEAVE' | 'UNPAID_LEAVE'
  | 'HALF_PAID_LEAVE' | 'HALF_UNPAID_LEAVE' | 'MIXED_LEAVE' | 'OPTIONAL_HOLIDAY' | 'HOLIDAY' | 'WEEKLY_OFF' | 'TODAY' | 'UPCOMING' | 'NOT_SCHEDULED' | 'NOT_JOINED'
/** `appliedAt` is when the request was made (ISO); `byAdmin` is true when an Admin filed it for the person (created already approved). */
export type ApprovedLeave = { workDate: string, leaveType: 'PAID' | 'UNPAID' | 'OPTIONAL' | 'SHORT', portion: 'FULL' | 'FIRST_HALF' | 'SECOND_HALF', shortHours: number | null, shortStart: string | null,
  appliedAt: string | null, byAdmin: boolean }
/** Leave on a day, as the screen draws it: what kind, which half, and for short leave how long and from when. `pending` leave never counts yet. */
export type DayLeave = { type: ApprovedLeave['leaveType'], portion: ApprovedLeave['portion'], hours: number | null, start: string | null, pending: boolean }
export type ReportDay = {
  date: string, status: DayStatus, holidayName: string | null, in: string | null, out: string | null,
  workedMinutes: number | null, late: boolean, shortHours: boolean, shortLeaveHours: number, absentDays: number
  /** The person's own shift that day: start (HH:MM) and full-day minutes. */
  shiftStart: string | null, requiredMinutes: number | null, leaves: DayLeave[]
}
export type ReportTotals = {
  calendarDays: number, workingDays: number, present: number, shortHoursDays: number, halfDays: number, absent: number,
  missedPunches: number, paidLeave: number, unpaidLeave: number, optionalHolidays: number, holidays: number, weeklyOffs: number,
  lateCount: number, lateDeduction: number, shortHoursDeduction: number, totalAbsentDays: number, payableDays: number
}
/** One correction date in the month, whatever its status: what the kiosk had, what was asked, why, and who decided. */
export type CorrectionTrail = {
  date: string, status: 'PENDING' | 'APPROVED' | 'REJECTED', originalIn: string | null, originalOut: string | null,
  proposedIn: string | null, proposedOut: string | null, reason: string, filedAt: string,
  decidedBy: string | null, decisionNote: string | null, decidedAt: string | null
}
/** One person on the team list: totals, corrections and the month as a strip instead of every day. */
export type TeamMonth = Omit<MonthReport, 'days' | 'punches'> & MonthMarks
export type MonthReport = { employeeId: string, employeeCode: string, displayName: string, month: string, days: ReportDay[], totals: ReportTotals, corrections: CorrectionTrail[]
  /** Every punch of the month as recorded, oldest first; `days` holds the first in and last out with approved corrections applied. */
  punches: { action: 'IN' | 'OUT', at: string }[] }

const dayLeave = (l: ApprovedLeave, pending: boolean): DayLeave => ({ type: l.leaveType, portion: l.portion, hours: l.shortHours, start: l.shortStart, pending })
const istMinutes = (iso: string) => Math.floor(((Date.parse(iso) + 330 * 60000) % 86400000) / 60000)
const clockMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

/**
 * Pure policy rules for one employee's month. On a working day before today (today counts once both punches exist):
 * - optional holiday or full paid leave: not absent; full unpaid leave: 1 absent day (leave without pay). Two half days are a full one;
 *   one paid and one unpaid half: 0.5 absent;
 * - half-day leave covers half; the other half needs 4.5 h of work, otherwise that half is absent;
 * - both punches: 4.5 h or more is present, and under 9 h is also a short-hours occasion; under 4.5 h is a half day;
 * - one punch only: missed punch, absent until a correction is approved; no punch: absent;
 * - a day with a half counted absent is never late as well (owner's decision, 27 Dec 2026);
 * - late when check-in is after shift start + grace; short leave hours always add to worked time, but never cover a late arrival after
 *   the fact: they move the late cut-off only when the leave starts at or before shift start (or has no start time: older requests)
 *   AND it was applied before that day's check-in, or an Admin filed it for the person.
 * Holidays and weekly offs are never absent. Restricted holidays are working days unless an optional holiday is approved.
 */
export function buildMonth(month: string, today: string, schedule: ScheduleDay[], effective: EffectiveDay[],
  leave: ApprovedLeave[], graceByShift: Map<string, number>, joinedOn: string | null = null): { days: ReportDay[], totals: ReportTotals } {
  const byDate = new Map(effective.map(d => [d.date, d]))
  const leaveByDate = new Map<string, ApprovedLeave[]>()
  for (const l of leave) leaveByDate.set(l.workDate, [...leaveByDate.get(l.workDate) ?? [], l])
  const days = schedule.map((s): ReportDay => {
    const e = byDate.get(s.date), onDate = leaveByDate.get(s.date) ?? []
    const l = onDate.length > 1 ? { ...onDate[0]!, portion: 'FULL' as const } : onDate[0]
    const inAt = e?.in?.recordedAt ?? null, outAt = e?.out?.recordedAt ?? null
    const day: ReportDay = { date: s.date, status: 'PRESENT', holidayName: s.holidayName ?? s.restrictedHoliday, in: inAt, out: outAt,
      workedMinutes: inAt && outAt ? Math.max(0, Math.round((Date.parse(outAt) - Date.parse(inAt)) / 60000)) : null,
      late: false, shortHours: false, shortLeaveHours: l?.leaveType === 'SHORT' ? l.shortHours ?? 0 : 0, absentDays: 0,
      shiftStart: s.startTime, requiredMinutes: s.requiredMinutes, leaves: onDate.map(x => dayLeave(x, false)) }
    // Before the joining date nothing counts: not absent, not payable.
    if (joinedOn && s.date < joinedOn) return { ...day, status: 'NOT_JOINED' }
    if (s.kind === 'HOLIDAY') return { ...day, status: 'HOLIDAY' }
    if (s.kind === 'WEEKLY_OFF') return { ...day, status: 'WEEKLY_OFF' }
    if (s.kind !== 'WORKING' || !s.startTime || !s.requiredMinutes || !s.halfDayMinutes) return { ...day, status: 'NOT_SCHEDULED' }
    // Approved full-day leave shows even ahead of time.
    if (l?.leaveType === 'OPTIONAL') return { ...day, status: 'OPTIONAL_HOLIDAY' }
    if (onDate.length > 1 && onDate[0]!.leaveType !== onDate[1]!.leaveType) return { ...day, status: 'MIXED_LEAVE', absentDays: 0.5 }
    if (l && l.leaveType !== 'SHORT' && l.portion === 'FULL') return { ...day, status: l.leaveType === 'PAID' ? 'PAID_LEAVE' : 'UNPAID_LEAVE', absentDays: l.leaveType === 'PAID' ? 0 : 1 }
    if (s.date > today) return { ...day, status: 'UPCOMING' }
    if (s.date === today && !(inAt && outAt)) return { ...day, status: 'TODAY' }
    const half = l && l.leaveType !== 'SHORT' ? l : null
    const extra = day.shortLeaveHours * 60
    // Applied at the very moment of check-in or later, or with no known time: not beforehand, so the day stays late.
    const excused = l?.leaveType === 'SHORT' && !!inAt && (l.shortStart === null || clockMinutes(l.shortStart) <= clockMinutes(s.startTime))
      && (l.byAdmin || (l.appliedAt !== null && Date.parse(l.appliedAt) < Date.parse(inAt)))
    const lateExtra = excused ? extra : 0
    // Arriving in the afternoon after a morning half-day leave is not late.
    day.late = !!inAt && half?.portion !== 'FIRST_HALF' && istMinutes(inAt) > clockMinutes(s.startTime) + (graceByShift.get(s.shiftId ?? '') ?? 0) + lateExtra
    const worked = day.workedMinutes === null ? null : day.workedMinutes + extra
    if (half) {
      const leavePart = half.leaveType === 'UNPAID' ? 0.5 : 0
      const workedHalf = worked !== null && worked >= s.halfDayMinutes
      return { ...day, late: day.late && workedHalf, status: half.leaveType === 'PAID' ? 'HALF_PAID_LEAVE' : 'HALF_UNPAID_LEAVE', absentDays: leavePart + (workedHalf ? 0 : 0.5) }
    }
    if (worked === null) return { ...day, status: inAt || outAt ? 'MISSED_PUNCH' : 'ABSENT', absentDays: 1 }
    if (worked < s.halfDayMinutes) return { ...day, status: 'HALF_DAY', late: false, absentDays: 0.5 }
    if (worked < s.requiredMinutes) return { ...day, status: 'SHORT_HOURS', shortHours: true }
    return day
  })
  const count = (...st: DayStatus[]) => days.filter(d => st.includes(d.status)).length
  const lateCount = days.filter(d => d.late).length, shortCount = days.filter(d => d.shortHours).length
  const lateDeduction = Math.max(0, lateCount - FREE_OCCASIONS) * DEDUCTION_PER_OCCASION
  const shortHoursDeduction = Math.max(0, shortCount - FREE_OCCASIONS) * DEDUCTION_PER_OCCASION
  const totalAbsentDays = days.reduce((a, d) => a + d.absentDays, 0) + lateDeduction + shortHoursDeduction
  const monthDays = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate()
  // Every full month is paid on 30 days, whatever its length. Joining mid-month counts the actual days from the joining date, never over 30.
  const lastDate = month + '-' + String(monthDays).padStart(2, '0')
  const calendarDays = !joinedOn || joinedOn <= month + '-01' ? PAY_DAYS : joinedOn > lastDate ? 0 : Math.min(PAY_DAYS, monthDays - Number(joinedOn.slice(8, 10)) + 1)
  return { days, totals: {
    calendarDays, workingDays: days.filter(d => !['HOLIDAY', 'WEEKLY_OFF', 'NOT_SCHEDULED', 'NOT_JOINED'].includes(d.status)).length,
    present: count('PRESENT', 'SHORT_HOURS'), shortHoursDays: shortCount, halfDays: count('HALF_DAY'), absent: count('ABSENT'),
    missedPunches: count('MISSED_PUNCH'), paidLeave: count('PAID_LEAVE') + count('HALF_PAID_LEAVE', 'MIXED_LEAVE') / 2,
    unpaidLeave: count('UNPAID_LEAVE') + count('HALF_UNPAID_LEAVE', 'MIXED_LEAVE') / 2, optionalHolidays: count('OPTIONAL_HOLIDAY'),
    holidays: count('HOLIDAY'), weeklyOffs: count('WEEKLY_OFF'), lateCount, lateDeduction, shortHoursDeduction, totalAbsentDays,
    // Weekly offs and holidays are paid.
    payableDays: Math.max(0, calendarDays - totalAbsentDays),
  } }
}

function monthOf(value: unknown): string {
  if (typeof value !== 'string' || !/^20\d\d-(0[1-9]|1[0-2])$/.test(value)) throw new HttpError(400, 'invalid_month')
  return value
}
const lastDay = (month: string) => month + '-' + String(new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate()).padStart(2, '0')

async function monthReports(client: QueryClient, people: { id: string, code: string, name: string, joinedOn: string | null }[], month: string): Promise<Omit<MonthReport, 'punches'>[]> {
  const from = month + '-01', to = lastDay(month)
  const today = String((await client.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') AS d`)).rows[0]!.d)
  const grace = new Map((await client.query<{ id: string, grace_minutes: number }>('SELECT id, grace_minutes FROM schedule_shifts')).rows.map(r => [r.id, Number(r.grace_minutes)]))
  const ids = people.map(p => p.id)
  const effective = await listEffectiveDaysByEmployee(client, ids, { from, to })
  // by_admin: an Admin applying for someone writes the request and its override decision in one transaction, so both carry the same now().
  // ponytail: told apart by that timestamp; add a filed_by column if a request and its first decision are ever written separately.
  const leave = (await client.query<{ employee_id: string, status: string, work_date: string, leave_type: ApprovedLeave['leaveType'], portion: ApprovedLeave['portion'], short_hours: number | null, short_start: string | null, created_at: Date, by_admin: boolean }>(
    `SELECT r.employee_id, r.status, to_char(r.work_date,'YYYY-MM-DD') AS work_date, r.leave_type, r.portion, r.short_hours::float8 AS short_hours, to_char(r.short_start,'HH24:MI') AS short_start, r.created_at,
        EXISTS (SELECT 1 FROM leave_decisions d WHERE d.request_id = r.id AND d.is_override AND d.from_status = 'PENDING' AND d.to_status = 'APPROVED' AND d.decided_at = r.created_at) AS by_admin
      FROM leave_requests r WHERE r.status IN ('APPROVED','PENDING') AND r.employee_id = ANY($1::uuid[]) AND r.work_date BETWEEN $2::date AND $3::date`, [ids, from, to])).rows
  const iso = (v: unknown) => v ? new Date(v as string).toISOString() : null
  const trail = (await client.query(
    `SELECT d.employee_id, to_char(d.work_date,'YYYY-MM-DD') AS work_date, d.status, d.proposed_in_at, d.proposed_out_at, r.reason, r.created_at,
        e.display_name AS decided_by, d.decision_reason, d.decided_at,
        (SELECT min(p.recorded_at) FROM attendance_punches p WHERE p.employee_id = d.employee_id AND p.action = 'IN'
           AND (p.recorded_at AT TIME ZONE 'Asia/Kolkata')::date = d.work_date) AS original_in,
        (SELECT max(p.recorded_at) FROM attendance_punches p WHERE p.employee_id = d.employee_id AND p.action = 'OUT'
           AND (p.recorded_at AT TIME ZONE 'Asia/Kolkata')::date = d.work_date) AS original_out
      FROM correction_days d JOIN correction_requests r ON r.request_id = d.request_id LEFT JOIN access_employees e ON e.id = d.decided_by
      WHERE d.employee_id = ANY($1::uuid[]) AND d.work_date BETWEEN $2::date AND $3::date ORDER BY d.work_date, r.created_at`, [ids, from, to])).rows
  const out: Omit<MonthReport, 'punches'>[] = []
  for (const p of people) {
    const leaveOf = (status: string) => leave.filter(l => l.employee_id === p.id && l.status === status).map((l): ApprovedLeave => ({ workDate: l.work_date, leaveType: l.leave_type, portion: l.portion, shortHours: l.short_hours, shortStart: l.short_start, appliedAt: iso(l.created_at), byAdmin: l.by_admin }))
    const built = buildMonth(month, today, await scheduleDays(client, p.id, from, to), effective.get(p.id) ?? [], leaveOf('APPROVED'), grace, p.joinedOn)
    // Leave still waiting is only shown: it is added after the month is counted.
    for (const l of leaveOf('PENDING')) built.days.find(d => d.date === l.workDate)?.leaves.push(dayLeave(l, true))
    const corrections: CorrectionTrail[] = trail.filter(t => t.employee_id === p.id).map(t => ({
      date: String(t.work_date), status: t.status as CorrectionTrail['status'], originalIn: iso(t.original_in), originalOut: iso(t.original_out),
      proposedIn: iso(t.proposed_in_at), proposedOut: iso(t.proposed_out_at), reason: String(t.reason), filedAt: iso(t.created_at)!,
      decidedBy: t.decided_by ? String(t.decided_by) : null, decisionNote: t.decision_reason ? String(t.decision_reason) : null, decidedAt: iso(t.decided_at) }))
    out.push({ employeeId: p.id, employeeCode: p.code, displayName: p.name, month, ...built, corrections })
  }
  return out
}

async function people(client: QueryClient, ids: string[]) {
  const r = await client.query<{ id: string, employee_code: string, display_name: string, joined_on: string | null }>(
    `SELECT id, employee_code, display_name, to_char(joined_on,'YYYY-MM-DD') AS joined_on FROM access_employees WHERE id = ANY($1::uuid[]) ORDER BY display_name, id`, [ids])
  return r.rows.map(x => ({ id: x.id, code: x.employee_code, name: x.display_name, joinedOn: x.joined_on }))
}

/** One person's month: themselves, their manager, or HR/Admin. */
export async function readMonthReport(client: QueryClient, actor: Actor, input: { employeeId: string, month: unknown }): Promise<MonthReport> {
  const month = monthOf(input.month)
  await authorizeReceiptRead(client, { actor, employeeId: input.employeeId })
  const [report] = await monthReports(client, await people(client, [input.employeeId]), month)
  if (!report) throw new HttpError(404, 'unknown_employee')
  const punches = (await client.query<{ action: 'IN' | 'OUT', recorded_at: Date }>(
    `SELECT action, recorded_at FROM attendance_punches WHERE employee_id = $1
      AND (recorded_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $2::date AND $3::date ORDER BY recorded_at, sequence`, [input.employeeId, month + '-01', lastDay(month)])).rows
  return { ...report, punches: punches.map(p => ({ action: p.action, at: new Date(p.recorded_at).toISOString() })) }
}

/** Everyone the caller may read (HR/Admin: all active staff; managers: their reports), totals and the month strip, for the team list and export. */
export async function readTeamMonth(client: QueryClient, actor: Actor, input: { month: unknown }): Promise<TeamMonth[]> {
  const month = monthOf(input.month)
  const me = await resolveAuthenticatedSubject(client, actor)
  if (me.employeeId !== actor.employeeId) throw new AccessDeniedError()
  const now = new Date(Date.now() + 330 * 60000) // Indian time
  const readable = (await listReadableEmployees(client, actor, { limit: TEAM_LIMIT })).map(r => r.employeeId)
  return (await monthReports(client, await people(client, readable), month)).map(({ days, ...rest }) => ({ ...rest, ...monthMarks(days, now.toISOString().slice(0, 10), now.getUTCHours() * 60 + now.getUTCMinutes()) }))
}
