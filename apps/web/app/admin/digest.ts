// PURPOSE: Sort the team into today's four groups for the Admin digest (not in yet, late, on time, on leave), and split the present ones by where they work.
import type { EffectiveDay } from '../history/DayRow'
import type { Halves, Half, Marks } from '../field/marks'
import type { TeamDay } from '../../../../features/schedule/schedule.ts'

export type Status = 'notin' | 'late' | 'in' | 'leave'
export type Row = { employeeId: string, name: string, at: string | null, minutesLate: number }
export type Place = 'office' | 'wfh'
/** `half` marks a half day of work from home; `field` marks office-side people who are out on approved field work. */
export type PlaceRow = Row & { half?: Half, field?: true }
type Person = { employeeId: string, displayName: string }
type Attendance = Record<string, { days: EffectiveDay[] }>

export const istMinutes = (iso: string) => {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso))
  const part = (type: string) => Number(parts.find(p => p.type === type)?.value)
  return part('hour') * 60 + part('minute')
}
/**
 * Splits present people into two places: work from home (an approved work from home day today) or the office (everyone else,
 * field work included, tagged `field`). One bucket each, so nobody is counted twice. A half day stays in work from home and
 * carries `half`: the other half is worked on site.
 */
export function splitPresent(rows: Row[], today: string, marks: Marks, halves: Halves): Record<Place, PlaceRow[]> {
  const out: Record<Place, PlaceRow[]> = { office: [], wfh: [] }
  for (const row of rows) {
    const kind = marks[row.employeeId]?.[today]
    const half = kind === 'WFH' ? halves[row.employeeId]?.[today] : undefined
    out[kind === 'WFH' ? 'wfh' : 'office'].push({ ...row, ...(half && { half }), ...(kind === 'FIELD' && { field: true as const }) })
  }
  return out
}
export function digest(roster: Person[], attendance: Attendance | null, onLeave: Set<string>, today: string, team: Record<string, TeamDay>): { off: boolean, groups: Record<Status, Row[]> } {
  const groups: Record<Status, Row[]> = { notin: [], late: [], in: [], leave: [] }
  let working = 0
  for (const person of roster) {
    const shift = team[person.employeeId]
    if (shift?.kind !== 'WORKING' || !shift.startTime) continue
    working++
    const start = Number(shift.startTime.slice(0, 2)) * 60 + Number(shift.startTime.slice(3))
    const at = attendance?.[person.employeeId]?.days.find(d => d.date === today)?.in?.recordedAt ?? null
    const row: Row = { employeeId: person.employeeId, name: person.displayName, at, minutesLate: at ? Math.max(0, istMinutes(at) - start) : 0 }
    // Someone who punched in is present even if a leave request covers the day.
    groups[at ? (row.minutesLate > shift.graceMinutes ? 'late' : 'in') : onLeave.has(person.employeeId) ? 'leave' : 'notin'].push(row)
  }
  const byTime = (a: Row, b: Row) => (a.at ?? '').localeCompare(b.at ?? '')
  groups.in.sort(byTime); groups.late.sort(byTime)
  for (const key of ['notin', 'leave'] as const) groups[key].sort((a, b) => a.name.localeCompare(b.name))
  return { off: working === 0, groups }
}
