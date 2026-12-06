// PURPOSE: Sort the team into today's four groups for the Admin digest: not in yet, late, on time, on leave.
import type { EffectiveDay } from '../history/DayRow'
import type { TeamDay } from '../../../../features/schedule/schedule.ts'

export type Status = 'notin' | 'late' | 'in' | 'leave'
export type Row = { employeeId: string, name: string, at: string | null, minutesLate: number }
type Person = { employeeId: string, displayName: string }
type Attendance = Record<string, { days: EffectiveDay[] }>

export const istMinutes = (iso: string) => {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso))
  const part = (type: string) => Number(parts.find(p => p.type === type)?.value)
  return part('hour') * 60 + part('minute')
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
