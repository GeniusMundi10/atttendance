'use client'
// PURPOSE: Admin attendance records: a month list, one person's month (totals, days, leave, corrections), or one day for everyone.
import { useEffect, useState, type ReactNode } from 'react'
import { api, useAuth } from '../AppShell'
import { duration } from '../Home'
import { dayText } from '../dates'
import { Avatar } from '../Avatar'
import { DayRow, worked, type EffectiveDay, type Receipt } from '../history/DayRow'
import { FieldIcon, markText, monthEnd, useFieldMarks } from '../field/marks'
import { istToday } from '../field/requests'
import { Fold } from './Fold'
import type { DirectoryEntry } from '../../../../features/access/profile.ts'
import type { MonthReport } from '../../../../features/reports/report.ts'

type Employee = { employeeId: string, displayName: string }
type Attendance = Record<string, { days: EffectiveDay[], punches: Receipt[] }>
type Leave = { id: string, workDate: string, leaveType: string, portion: string, shortHours: number | null, status: string, decidedBy: string, decisionReason: string }
type Fix = { dayId: string, date: string, reason: string, status: string, overrideReason: string | null, decidedBy: string | null, decidedAt: string | null, original: { action: string, at: string }[], corrected: { action: string, at: string }[] }

const monthShort = new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
const hm = new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' })
const when = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const present = (days: EffectiveDay[]) => { const n = days.filter(d => d.in).length; return `${n} ${n === 1 ? 'day' : 'days'} present` }
const total = (days: EffectiveDay[]) => duration(days.reduce((sum, d) => sum + worked(d), 0))
const num = (n: number) => String(Math.round(n * 100) / 100)
const punch = (list: { action: string, at: string }[], action: string) => { const p = list.find(x => x.action === action); return p ? hm.format(new Date(p.at)) : '—' }
/** "09:28" when a punch was added, "09:40 → 09:28" when one was changed. */
const change = (f: { original: { action: string, at: string }[], corrected: { action: string, at: string }[] }, action: string) => { const was = punch(f.original, action), now = punch(f.corrected, action); return was === '—' || was === now ? now : `${was} → ${now}` }
/** A period is a month ("2026-12") or a whole year ("2026"): the current year runs to today. Each month in it, in order. */
const monthsOf = (period: string) => {
  if (period.length === 7) return [period]
  const last = period === istToday().slice(0, 4) ? Number(istToday().slice(5, 7)) : 12
  return Array.from({ length: last }, (_, i) => `${period}-${String(i + 1).padStart(2, '0')}`)
}
const periodEnd = (period: string) => period.length === 7 ? monthEnd(period) : period === istToday().slice(0, 4) ? istToday() : period + '-12-31'
/** Adds up month reports into one for a year (or passes one month through). */
const sumReports = (list: MonthReport[]): MonthReport => list.length === 1 ? list[0]! : {
  ...list[0]!, days: list.flatMap(r => r.days),
  totals: Object.fromEntries(Object.keys(list[0]!.totals).map(k => [k, list.reduce((n, r) => n + r.totals[k as keyof MonthReport['totals']], 0)])) as MonthReport['totals'],
}
const PORTION: Record<string, string> = { FULL: 'Full day', FIRST_HALF: '1st half', SECOND_HALF: '2nd half' }
const TYPE: Record<string, string> = { PAID: 'Paid', UNPAID: 'Unpaid', OPTIONAL: 'Optional holiday', SHORT: 'Short' }
const STATUS: Record<string, string> = { PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected', CANCELLED: 'Rolled back' }

function Person({ id, month, days, punches, kinds, halves }: { id: string, month: string, days: EffectiveDay[], punches: Receipt[], kinds: Record<string, 'WFH' | 'FIELD'> | undefined, halves: Record<string, 'FIRST_HALF' | 'SECOND_HALF'> | undefined }) {
  const { token } = useAuth()
  const [report, setReport] = useState<MonthReport | null>(null)
  const [leave, setLeave] = useState<Leave[] | null>(null)
  const [fixes, setFixes] = useState<Fix[] | null>(null)
  useEffect(() => {
    setReport(null); setLeave(null); setFixes(null)
    const c = new AbortController(), signal = c.signal, who = encodeURIComponent(id)
    Promise.all(monthsOf(month).map(m => api<MonthReport>(`/api/reports/month?employeeId=${who}&month=${m}`, token, { signal }))).then(list => setReport(sumReports(list))).catch(() => {})
    api<{ requests: Leave[] }>(`/api/leave/requests?employeeId=${who}`, token, { signal }).then(r => setLeave(r.requests.filter(x => x.workDate.startsWith(month)).sort((a, b) => a.workDate.localeCompare(b.workDate)))).catch(() => { if (!signal.aborted) setLeave([]) })
    api<{ days: Fix[] }>(`/api/corrections/requests?scope=person&employeeId=${who}`, token, { signal }).then(r => setFixes(r.days.filter(x => x.date.startsWith(month)))).catch(() => { if (!signal.aborted) setFixes([]) })
    return () => c.abort()
  }, [token, id, month])
  const t = report?.totals
  const short = (report?.days ?? []).reduce((n, d) => n + d.shortLeaveHours, 0)
  const wfh = Object.keys(kinds ?? {}).filter(d => d.startsWith(month)).reduce((n, d) => n + (halves?.[d] ? 0.5 : 1), 0)
  const cells: [string, string][] = t ? [['Present', num(t.present)], ['Late', num(t.lateCount)], ['Paid', num(t.paidLeave)], ['Unpaid', num(t.unpaidLeave)],
    ['Optional', num(t.optionalHolidays)], ['Short', num(short) + ' h'], ['WFH', num(wfh)], ['Payable', num(t.payableDays)]] : []
  const n = (count: number, one: string) => `${count} ${count === 1 ? one : one + 's'}`
  return <>
    {!t ? <p className="muted">Loading…</p> : <div className="rec-totals">{cells.map(([label, value]) => <div key={label}><b>{value}</b><span>{label}</span></div>)}</div>}
    <div className="rec-folds">
    <Fold title="Days" sub={days.length ? `${total(days)} worked · ${n(days.length, 'day')}` : 'No attendance'}>
    {days.length ? <>
      <div className="day-rows">{days.map(d => <DayRow key={d.date} slim day={d} punches={punches} kind={kinds?.[d.date]} half={halves?.[d.date]} />)}</div>
    </> : <p className="muted">No attendance this month.</p>}
    </Fold>
    <Fold title="Leave" sub={leave === null ? '' : leave.length ? n(leave.length, 'request') : 'None'}>
    {leave === null || !t ? <p className="muted">Loading…</p> : <>
      {leave.length ? <ul className="rec-list">{leave.map(r => <li key={r.id}>
        <b>{dayText(r.workDate)}</b><span>{TYPE[r.leaveType] ?? r.leaveType} · {r.leaveType === 'SHORT' ? `${r.shortHours} h` : PORTION[r.portion] ?? r.portion}</span>
        <small className="muted">{[STATUS[r.status] ?? r.status, r.decidedBy && 'by ' + r.decidedBy, r.decisionReason].filter(Boolean).join(' · ')}</small>
      </li>)}</ul> : <p className="muted">No leave this month.</p>}
    </>}
    </Fold>
    <Fold title="Corrections" sub={fixes === null ? '' : fixes.length ? n(fixes.length, 'date') : 'None'}>
    {fixes === null ? <p className="muted">Loading…</p> : fixes.length ? <ul className="rec-list">{fixes.map(f => <li key={f.dayId}>
      <b>{dayText(f.date)}</b><span>In {change(f, 'IN')} · Out {change(f, 'OUT')}</span>
      <small className="muted">{[f.reason, STATUS[f.status] ?? f.status, f.decidedBy && 'by ' + f.decidedBy, f.decidedAt && when.format(new Date(f.decidedAt)), f.overrideReason && f.overrideReason !== f.reason && 'Note: ' + f.overrideReason].filter(Boolean).join(' · ')}</small>
    </li>)}</ul> : <p className="muted">No corrections this month.</p>}
    </Fold>
    </div>
  </>
}

/** `filter` (the department picker) sits in the same row as the month or day picker. */
export function AttendanceLookup({ roster, attendance, dir, filter }: { roster: Employee[], attendance: Attendance | null, dir: Record<string, DirectoryEntry>, filter?: ReactNode }) {
  const [mode, setMode] = useState<'month' | 'employee' | 'day'>('month')
  const [month, setMonth] = useState(() => istToday().slice(0, 7))
  const [day, setDay] = useState(istToday)
  const [selected, setSelected] = useState('')
  const { marks, halves } = useFieldMarks(mode === 'day' ? day : monthsOf(month)[0] + '-01', mode === 'day' ? day : periodEnd(month), mode !== 'month')
  const employee = selected || roster[0]?.employeeId || ''
  const inMonth = (id: string) => (attendance?.[id]?.days ?? []).filter(d => d.date.startsWith(month))
  // Months that have any attendance, plus the current one, newest first.
  const months = [...new Set([istToday().slice(0, 7), ...Object.values(attendance ?? {}).flatMap(a => a.days.map(d => d.date.slice(0, 7)))])].sort().reverse()

  return <>
    <div className="segmented" role="tablist" aria-label="Lookup by">
      {(['month', 'employee', 'day'] as const).map(m => <button key={m} role="tab" aria-selected={mode === m} className={mode === m ? 'on' : undefined} onClick={() => setMode(m)}>
        {m === 'month' ? 'Month' : m === 'employee' ? 'Employee' : 'Day'}</button>)}
    </div>
    <div className="lookup-controls">
      {filter}
      {mode === 'employee' && <label><span className="sr-only">Employee</span><select value={employee} onChange={e => setSelected(e.target.value)}>{roster.map(e => <option key={e.employeeId} value={e.employeeId}>{e.displayName}</option>)}</select></label>}
      {mode !== 'day' ? <label><span className="sr-only">Month</span><select value={month} onChange={e => setMonth(e.target.value)}>
        {[...new Set(months.map(m => m.slice(0, 4)))].map(y => <option key={y} value={y}>{y === istToday().slice(0, 4) ? `Till date ${y}` : `All of ${y}`}</option>)}
        {months.map(m => <option key={m} value={m}>{monthShort.format(new Date(m + '-15T12:00:00+05:30'))}</option>)}
      </select></label>
        : <label><span className="sr-only">Day</span><input type="date" value={day} onChange={e => setDay(e.target.value)} /></label>}
    </div>
    {attendance === null ? <p className="muted">Loading…</p> : roster.length === 0 ? <p className="muted">No employees yet.</p>
      : mode === 'month' ? <ul className="recent">{roster.map(e => {
        const days = inMonth(e.employeeId)
        return <li key={e.employeeId} className="tappable"><button type="button" onClick={() => { setSelected(e.employeeId); setMode('employee') }}>
          <Avatar name={e.displayName} photoUrl={dir[e.employeeId]?.photoUrl} size={28} />
          <span className="who"><b>{e.displayName}</b><small>{present(days)}</small></span>
          <span className="hours">{total(days)}</span>
        </button></li>
      })}</ul>
      : mode === 'employee' ? <Person id={employee} month={month} days={inMonth(employee)} punches={attendance[employee]?.punches ?? []} kinds={marks[employee]} halves={halves[employee]} />
      : <div className="day-rows">{roster.map(e => {
        const d = attendance[e.employeeId]?.days.find(x => x.date === day)
        const m = marks[e.employeeId]?.[day], h = halves[e.employeeId]?.[day], notYet = m && day === istToday()
        return d ? <DayRow key={e.employeeId} slim day={d} punches={attendance[e.employeeId]!.punches} name={e.displayName} kind={m} half={h} />
          : <div key={e.employeeId} className="day-row slim absent-row">
            <span className="slim-label">{e.displayName}</span>
            <span className="slim-times muted">{notYet ? 'Not in yet' : 'No punch'}</span>
            <b className={'slim-hours ' + (notYet ? 'soon' : 'absent') + (m ? ' wf' + (m === 'FIELD' ? ' fd' : '') : '')} title={m ? markText(m, h) : undefined}>{m && <FieldIcon kind={m} half={h} />}{notYet ? 'Not in' : 'Absent'}</b>
          </div>
      })}</div>}
  </>
}
