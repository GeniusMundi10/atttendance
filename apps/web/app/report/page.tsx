'use client'
// PURPOSE: Monthly attendance report card (/report): one person's days and totals with late days in red, a team table for
// HR, Admin and managers, and Excel (CSV) downloads of both.
import Link from 'next/link'
import { Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { ApiError, api, useAuth } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import type { MonthReport, ReportDay, ReportTotals } from '../../../../features/reports/report.ts'
import { Fold } from '../admin/Fold'
import './report.css'

type TeamRow = Omit<MonthReport, 'days'>
const istMonth = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7)
const time = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const dayName = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const hours = (m: number | null) => m === null ? '' : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
const STATUS: Record<ReportDay['status'], string> = {
  PRESENT: 'Present', SHORT_HOURS: 'Short hours', HALF_DAY: 'Half day', ABSENT: 'Absent', MISSED_PUNCH: 'Missed punch',
  PAID_LEAVE: 'Paid leave', UNPAID_LEAVE: 'Leave without pay', HALF_PAID_LEAVE: 'Half paid leave', HALF_UNPAID_LEAVE: 'Half LWP',
  OPTIONAL_HOLIDAY: 'Optional holiday', HOLIDAY: 'Holiday', WEEKLY_OFF: 'Weekly off', TODAY: 'Today', UPCOMING: '', NOT_SCHEDULED: 'Not scheduled', NOT_JOINED: 'Before joining',
}
// [field, full name for the download, short label for the four-across tiles]
const TOTALS: [keyof ReportTotals, string, string][] = [
  ['workingDays', 'Working days', 'Working'], ['present', 'Present', 'Present'], ['absent', 'Absent', 'Absent'], ['payableDays', 'Payable days', 'Payable'],
  ['halfDays', 'Half days', 'Half days'], ['missedPunches', 'Missed punches', 'Missed'], ['paidLeave', 'Paid leave', 'Paid'], ['unpaidLeave', 'Leave without pay', 'Unpaid'],
  ['optionalHolidays', 'Optional holiday', 'Optional'], ['holidays', 'Holidays', 'Holidays'], ['weeklyOffs', 'Weekly offs', 'Weekly off'], ['totalAbsentDays', 'Total absent (days)', 'Total absent'],
  ['lateCount', 'Late arrivals', 'Late'], ['lateDeduction', 'Late deduction (days)', 'Late cut'], ['shortHoursDays', 'Short-hours days', 'Short hours'], ['shortHoursDeduction', 'Short-hours deduction (days)', 'Short cut'],
]

/** Excel opens UTF-8 CSV with a byte-order mark; quotes every cell so names with commas stay in one column. */
function download(name: string, rows: (string | number)[][]) {
  const csv = '﻿' + rows.map(r => r.map(c => `"${String(c).replaceAll('"', '""')}"`).join(',')).join('\r\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  a.download = name
  a.click()
  URL.revokeObjectURL(a.href)
}

function Report() {
  const { token, requireMfa } = useAuth()
  const params = useSearchParams()
  const [month, setMonth] = useState(params.get('month') ?? istMonth())
  const employeeId = params.get('employeeId')
  const [team, setTeam] = useState<TeamRow[] | null>(null)
  const [card, setCard] = useState<MonthReport | null>(null)
  const [message, setMessage] = useState('')
  const [reload, setReload] = useState(0)
  useOnRefresh(() => setReload(n => n + 1))
  useEffect(() => {
    const c = new AbortController(), signal = c.signal
    setCard(null); setMessage('')
    const who = employeeId ? '&employeeId=' + encodeURIComponent(employeeId) : ''
    Promise.all([
      api<MonthReport>('/api/reports/month?month=' + month + who, token, { signal }),
      employeeId ? Promise.resolve(null) : api<{ reports: TeamRow[] }>('/api/reports/team?month=' + month, token, { signal }),
    ]).then(([one, all]) => { if (!signal.aborted) { setCard(one); if (all) setTeam(all.reports) } })
      .catch(e => {
        if (signal.aborted) return
        if (e instanceof ApiError && e.code === 'mfa_required') requireMfa()
        else setMessage(e instanceof ApiError && e.code === 'access_denied' ? 'You cannot see this report.' : 'Could not load the report. Pull down to try again.')
      })
    return () => c.abort()
  }, [token, month, employeeId, reload])

  const exportCard = (r: MonthReport) => download(`attendance-${r.employeeCode}-${r.month}.csv`, [
    ['Employee', r.displayName], ['Code', r.employeeCode], ['Month', r.month], [],
    ['Date', 'Status', 'In', 'Out', 'Worked', 'Late', 'Short hours', 'Short leave (h)', 'Absent (days)', 'Holiday'],
    ...r.days.map(d => [d.date, STATUS[d.status], d.in ? time.format(new Date(d.in)) : '', d.out ? time.format(new Date(d.out)) : '',
      hours(d.workedMinutes), d.late ? 'Yes' : '', d.shortHours ? 'Yes' : '', d.shortLeaveHours || '', d.absentDays || '', d.holidayName ?? '']),
    [], ...TOTALS.map(([k, label]) => [label, r.totals[k]]),
  ])
  const exportTeam = (rows: TeamRow[]) => download(`attendance-team-${month}.csv`, [
    ['Code', 'Employee', ...TOTALS.map(([, label]) => label)],
    ...rows.map(r => [r.employeeCode, r.displayName, ...TOTALS.map(([k]) => r.totals[k])]),
  ])

  return <section className="report">
    <h1>Monthly report</h1>
    <div className="report-bar">
      <label>Month<input type="month" value={month} max={istMonth()} onChange={e => e.target.value && setMonth(e.target.value)} /></label>
      {employeeId && <Link href={'/report?month=' + month}>All employees</Link>}
    </div>
    {message && <p className="form-error" role="alert">{message}</p>}
    {!card && !message && <p className="muted">Loading…</p>}
    {!employeeId && team && team.length > 1 && <div className="card">
      <div className="report-head"><h2>Everyone</h2><button type="button" className="secondary" onClick={() => exportTeam(team)}>Download Excel</button></div>
      <table className="report-days">
        <thead><tr><th>Employee</th><th>Present</th><th>Late</th><th>Short</th><th>Absent</th><th>Payable</th></tr></thead>
        <tbody>{team.map(r => <tr key={r.employeeId} className={r.totals.lateCount > 3 ? 'late' : undefined}>
          <td><Link href={`/report?month=${month}&employeeId=${r.employeeId}`}>{r.displayName}</Link></td>
          <td>{r.totals.present}</td><td>{r.totals.lateCount}</td><td>{r.totals.shortHoursDays}</td><td>{r.totals.totalAbsentDays}</td><td>{r.totals.payableDays}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    {card && <div className="card">
      <div className="report-head">
        <div><strong>{card.displayName}</strong> <span className="muted">{card.employeeCode}</span></div>
        <button type="button" className="secondary" onClick={() => exportCard(card)}>Download Excel</button>
      </div>
      {card.totals.lateCount > 3 && <p className="late-alert" role="alert">{card.totals.lateCount} late arrivals this month: {card.totals.lateDeduction} day deducted.</p>}
      <dl className="report-totals">{TOTALS.map(([k, full, label]) => <div key={k} title={full}><dd>{card.totals[k]}</dd><dt>{label}</dt></div>)}</dl>
      <div className="rec-folds">
      <Fold title="Days" sub={`${card.days.filter(d => d.status !== 'UPCOMING').length} days so far`}>
      <table className="report-days">
        <thead><tr><th>Date</th><th>Status</th><th>In</th><th>Out</th><th>Worked</th></tr></thead>
        <tbody>{card.days.filter(d => d.status !== 'UPCOMING').map(d => <tr key={d.date} className={d.late ? 'late' : d.absentDays ? 'absent' : undefined}>
          <td>{dayName.format(new Date(d.date + 'T00:00:00Z'))}</td>
          <td>{STATUS[d.status]}{d.holidayName ? ` · ${d.holidayName}` : ''}{d.late ? ' · Late' : ''}{d.shortLeaveHours ? ` · ${d.shortLeaveHours} h short leave` : ''}</td>
          <td>{d.in ? time.format(new Date(d.in)) : ''}</td><td>{d.out ? time.format(new Date(d.out)) : ''}</td><td>{hours(d.workedMinutes)}</td>
        </tr>)}</tbody>
      </table>
      </Fold>
      <Fold title="How days are counted">
        <p className="muted small">Full day 9 h and half day 4.5 h on the General Shift; anyone with their own shift timings is measured from those (full day = start to end, half day = half). Three late arrivals and three short-hours days a month are allowed; each one after that is 0.25 day absent. Missed punches count as absent until a correction is approved.</p>
      </Fold>
      </div>
    </div>}
  </section>
}

export default function Page() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Report /></Suspense>
}
