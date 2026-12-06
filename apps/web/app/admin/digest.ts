// PURPOSE: Sort the team into today's four groups for the Admin digest: not in yet, late, on time, on leave.
import type { EffectiveDay } from '../history/DayRow'

export type Status = 'notin' | 'late' | 'in' | 'leave'
export type Row = { employeeId: string, name: string, at: string | null, minutesLate: number }
type Person = { employeeId: string, displayName: string }
type Attendance = Record<string, { days: EffectiveDay[] }>

export const SHIFT_START = 9 * 60 + 30 // General Shift, minutes after midnight IST
export const GRACE = 10 // kept in the admin view only; the server-side grace setting replaces this
// ponytail: General Shift only and Sundays-off only; per-employee shifts and holidays come from the schedule API later.

export const istMinutes = (iso: string) => {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso))
  const part = (type: string) => Number(parts.find(p => p.type === type)?.value)
  return part('hour') * 60 + part('minute')
}
export const isWeeklyOff = (date: string) => new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', weekday: 'short' }).format(new Date(date + 'T12:00:00+05:30')) === 'Sun'

export function digest(roster: Person[], attendance: Attendance | null, onLeave: Set<string>, today: string): { off: boolean, groups: Record<Status, Row[]> } {
  const groups: Record<Status, Row[]> = { notin: [], late: [], in: [], leave: [] }
  if (isWeeklyOff(today)) return { off: true, groups }
  for (const person of roster) {
    const at = attendance?.[person.employeeId]?.days.find(d => d.date === today)?.in?.recordedAt ?? null
    const row: Row = { employeeId: person.employeeId, name: person.displayName, at, minutesLate: at ? Math.max(0, istMinutes(at) - SHIFT_START) : 0 }
    // Someone who punched in is present even if a leave request covers the day.
    groups[at ? (row.minutesLate > GRACE ? 'late' : 'in') : onLeave.has(person.employeeId) ? 'leave' : 'notin'].push(row)
  }
  const byTime = (a: Row, b: Row) => (a.at ?? '').localeCompare(b.at ?? '')
  groups.in.sort(byTime); groups.late.sort(byTime)
  for (const key of ['notin', 'leave'] as const) groups[key].sort((a, b) => a.name.localeCompare(b.name))
  return { off: false, groups }
}
