'use client'
// PURPOSE: Admin attendance records: a month list, one person's month (totals, days, leave, corrections), or one day for everyone.
import { useEffect, useState } from 'react'
import { api, useAuth } from '../AppShell'
import { duration } from '../Home'
import { dayText } from '../dates'
import { Avatar } from '../Avatar'
import { DayRow, worked, type EffectiveDay, type Receipt } from '../history/DayRow'
import { FieldIcon, markText, monthEnd, useFieldMarks } from '../field/marks'
import { istToday } from '../field/requests'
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
const PORTION: Record<string, string> = { FULL: 'Full day', FIRST_HALF: '1st half', SECOND_HALF: '2nd half' }
const TYPE: Record<string, string> = { PAID: 'Paid', UNPAID: 'Unpaid', OPTIONAL: 'Optional holiday', SHORT: 'Short' }
const STATUS: Record<string, string> = { PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected' }

function Person({ id, month, days, punches, kinds, halves }: { id: string, month: string, days: EffectiveDay[], punches: Receipt[], kinds: Record<string, 'WFH' | 'FIELD'> | undefined, halves: Record<string, 'FIRST_HALF' | 'SECOND_HALF'> | undefined }) {
  const { token } = useAuth()
  const [report, setReport] = useState<MonthReport | null>(null)
  const [leave, setLeave] = useState<Leave[] | null>(null)
  const [fixes, setFixes] = useState<Fix[] | null>(null)
  useEffect(() => {
    setReport(null); setLeave(null); setFixes(null)
    const c = new AbortController(), signal = c.signal, who = encodeURIComponent(id)
    api<MonthReport>(`/api/reports/month?employeeId=${who}&month=${month}`, token, { signal }).then(setReport).catch(() => {})
    api<{ requests: Leave[] }>(`/api/leave/requests?employeeId=${who}`, token, { signal }).then(r => setLeave(r.requests.filter(x => x.workDate.startsWith(month)).sort((a, b) => a.workDate.localeCompare(b.workDate)))).catch(() => { if (!signal.aborted) setLeave([]) })
    api<{ days: Fix[] }>(`/api/corrections/requests?scope=person&employeeId=${who}`, token, { signal }).then(r => setFixes(r.days.filter(x => x.date.startsWith(month)))).catch(() => { if (!signal.aborted) setFixes([]) })
    return () => c.abort()
  }, [token, id, month])
  const t = report?.totals
  const short = (report?.days ?? []).reduce((n, d) => n + d.shortLeaveHours, 0)
  const wfh = Object.keys(kinds ?? {}).filter(d => d.startsWith(month)).reduce((n, d) => n + (halves?.[d] ? 0.5 : 1), 0)
  const cells: [string, string][] = t ? [['Present', num(t.present)], ['Late', num(t.lateCount)], ['Paid leave', num(t.paidLeave)], ['Unpaid leave', num(t.unpaidLeave)],
    ['Optional holiday', num(t.optionalHolidays)], ['Short leave', num(short) + ' h'], ['Work from home', num(wfh)], ['Payable days', num(t.payableDays)]] : []
  return <>
    <h2>Totals</h2>
    {!t ? <p className="muted">Loading…</p> : <div className="rec-totals">{cells.map(([label, value]) => <div key={label}><span>{label}</span><b>{value}</b></div>)}</div>}
    <h2>Days</h2>
    {days.length ? <>
      <p className="muted small">{present(days)} · {total(days)} worked</p>
      <div className="day-rows">{days.map(d => <DayRow key={d.date} slim day={d} punches={punches} kind={kinds?.[d.date]} half={halves?.[d.date]} />)}</div>
    </> : <p className="muted">No attendance this month.</p>}
    <h2>Leave</h2>
    {leave === null || !t ? <p className="muted">Loading…</p> : <>
      <p className="muted small">Paid {num(t.paidLeave)} · Unpaid {num(t.unpaidLeave)} · Short {num(short)} h · Optional {num(t.optionalHolidays)}</p>
      {leave.length ? <ul className="rec-list">{leave.map(r => <li key={r.id}>
        <b>{dayText(r.workDate)}</b><span>{TYPE[r.leaveType] ?? r.leaveType} · {r.leaveType === 'SHORT' ? `${r.shortHours} h` : PORTION[r.portion] ?? r.portion}</span>
        <small className="muted">{[STATUS[r.status] ?? r.status, r.decidedBy && 'by ' + r.decidedBy, r.decisionReason].filter(Boolean).join(' · ')}</small>
      </li>)}</ul> : <p className="muted">No leave this month.</p>}
    </>}
    <h2>Corrections</h2>
    {fixes === null ? <p className="muted">Loading…</p> : fixes.length ? <ul className="rec-list">{fixes.map(f => <li key={f.dayId}>
      <b>{dayText(f.date)}</b><span>In {punch(f.original, 'IN')} → {punch(f.corrected, 'IN')} · Out {punch(f.original, 'OUT')} → {punch(f.corrected, 'OUT')}</span>
      <small className="muted">{[f.reason, STATUS[f.status] ?? f.status, f.decidedBy && 'by ' + f.decidedBy, f.decidedAt && when.format(new Date(f.decidedAt)), f.overrideReason && 'Note: ' + f.overrideReason].filter(Boolean).join(' · ')}</small>
    </li>)}</ul> : <p className="muted">No corrections this month.</p>}
  </>
}

export function AttendanceLookup({ roster, attendance, dir }: { roster: Employee[], attendance: Attendance | null, dir: Record<string, DirectoryEntry> }) {
  const [mode, setMode] = useState<'month' | 'employee' | 'day'>('month')
  const [month, setMonth] = useState(() => istToday().slice(0, 7))
  const [day, setDay] = useState(istToday)
  const [selected, setSelected] = useState('')
  const { marks, halves } = useFieldMarks(mode === 'day' ? day : month + '-01', mode === 'day' ? day : monthEnd(month), mode !== 'month')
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
      {mode === 'employee' && <label>Employee<select value={employee} onChange={e => setSelected(e.target.value)}>{roster.map(e => <option key={e.employeeId} value={e.employeeId}>{e.displayName}</option>)}</select></label>}
      {mode !== 'day' ? <label>Month<select value={month} onChange={e => setMonth(e.target.value)}>
        {months.map(m => <option key={m} value={m}>{monthShort.format(new Date(m + '-15T12:00:00+05:30'))}</option>)}
      </select></label>
        : <label>Day<input type="date" value={day} onChange={e => setDay(e.target.value)} /></label>}
    </div>
    {attendance === null ? <p className="muted">Loading…</p> : roster.length === 0 ? <p className="muted">No employees yet.</p>
      : mode === 'month' ? <ul className="recent">{roster.map(e => {
        const days = inMonth(e.employeeId)
        return <li key={e.employeeId} className="tappable"><button type="button" onClick={() => { setSelected(e.employeeId); setMode('employee') }}>
          <Avatar name={e.displayName} photoUrl={dir[e.employeeId]?.photoUrl} size={28} />
          <span className="day">{e.displayName}</span>
          <span className="range">{present(days)}</span>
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
