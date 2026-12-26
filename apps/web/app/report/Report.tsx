'use client'
// PURPOSE: Monthly attendance report card (shown at /report): payable days up front, the days as a table (newest first, the last 7 until opened),
// the few totals that matter (the rest only when not zero), a team list for HR, Admin and managers, and formatted Excel (.xlsx) downloads.
// The History tab reuses the month stepper, the download and the fold (`mine`) around its own drawing, history/MonthDays.tsx.
import Link from 'next/link'
import { Fragment, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { ApiError, Icon, api, useAuth } from '../AppShell'
import { hoursText } from '../dates'
import { useOnRefresh } from '../PullToRefresh'
import type { MonthReport, ReportDay, ReportTotals } from '../../../../features/reports/report.ts'
import { Fold } from '../admin/Fold'
import { downloadXlsx } from './xlsx'
import { MonthDays } from '../history/MonthDays'
import { markText, monthEnd, useFieldMarks } from '../field/marks'
import './report.css'

type TeamRow = Omit<MonthReport, 'days'>
type Trail = MonthReport['corrections'][number]
const CSTATUS: Record<Trail['status'], string> = { PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected' }
const at = (iso: string | null) => iso ? time.format(new Date(iso)) : ''
const stamp = (iso: string | null) => iso ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(iso)) : ''
/** Applied / approved / pending / rejected counts for a month's correction trail. */
const tally = (c: Trail[]) => ({ applied: c.length, approved: c.filter(x => x.status === 'APPROVED').length, pending: c.filter(x => x.status === 'PENDING').length, rejected: c.filter(x => x.status === 'REJECTED').length })
const TRAIL_HEAD = ['Date', 'Status', 'Kiosk in', 'Kiosk out', 'Corrected in', 'Corrected out', 'Reason', 'Filed on', 'Decided by', 'Decision note', 'Decided on']
const trailRow = (t: Trail) => [t.date, CSTATUS[t.status], at(t.originalIn), at(t.originalOut), at(t.proposedIn), at(t.proposedOut), t.reason, stamp(t.filedAt), t.decidedBy ?? '', t.decisionNote ?? '', stamp(t.decidedAt)]
const istMonth = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7)
const time = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const dayName = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const dayShort = new Intl.DateTimeFormat('en-IN', { weekday: 'short', timeZone: 'UTC' })
const monthName = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const shift = (month: string, by: number) => { const d = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1 + by, 1)); return d.toISOString().slice(0, 7) }
// A news strip on History while December's earlier punches are copied over from Zoho People. It stops showing after `until`.
const NOTICE = { until: '2026-12-31', text: 'We are moving attendance over from Zoho People. If days in early December (up to about the 15th) show as absent, nothing is lost: your punches are safe and will all be here before 31 December.' }
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const num = (n: number) => String(Math.round(n * 100) / 100)
const hours = (m: number | null) => m === null ? '' : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
const STATUS: Record<ReportDay['status'], string> = {
  PRESENT: 'Present', SHORT_HOURS: 'Short hours', HALF_DAY: 'Half day', ABSENT: 'Absent', MISSED_PUNCH: 'Missed punch',
  PAID_LEAVE: 'Paid leave', UNPAID_LEAVE: 'Leave without pay', HALF_PAID_LEAVE: 'Half paid leave', HALF_UNPAID_LEAVE: 'Half LWP', MIXED_LEAVE: 'Half paid, half LWP',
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

export function Report({ mine = false }: { mine?: boolean }) {
  const { token, requireMfa } = useAuth()
  const params = useSearchParams()
  const [month, setMonth] = useState(params.get('month') ?? istMonth())
  const employeeId = mine ? null : params.get('employeeId')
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
      employeeId || mine ? Promise.resolve(null) : api<{ reports: TeamRow[] }>('/api/reports/team?month=' + month, token, { signal }),
    ]).then(([one, all]) => { if (!signal.aborted) { setCard(one); if (all) setTeam(all.reports) } })
      .catch(e => {
        if (signal.aborted) return
        if (e instanceof ApiError && e.code === 'mfa_required') requireMfa()
        else setMessage(e instanceof ApiError && e.code === 'access_denied' ? 'You cannot see this report.' : 'Could not load the report. Pull down to try again.')
      })
    return () => c.abort()
  }, [token, month, employeeId, reload])

  // Excel downloads: full column names, one sheet per table, numbers as numbers.
  const exportCard = (r: MonthReport) => { const n = tally(r.corrections)
    downloadXlsx(`attendance-${r.employeeCode}-${r.month}.xlsx`, [
      { name: 'Summary', title: [`${r.displayName} (${r.employeeCode})`, `Attendance for ${monthName.format(new Date(r.month + '-01T00:00:00Z'))}`], head: ['Item', 'Value'], widths: [32, 12],
        rows: [...TOTALS.map(([k, label]) => [label, r.totals[k]]), ['Corrections applied', n.applied], ['Corrections approved', n.approved], ['Corrections pending', n.pending], ['Corrections rejected', n.rejected]] },
      { name: 'Days', title: [`${r.displayName} (${r.employeeCode})`, 'Every day of the month'],
        head: ['Date', 'Day', 'Status', 'In', 'Out', 'Worked', 'Late', 'Short hours', 'Short leave (h)', 'Absent (days)', 'Holiday', 'Correction'],
        rows: r.days.map(d => [d.date, dayShort.format(new Date(d.date + 'T00:00:00Z')), STATUS[d.status], at(d.in), at(d.out), d.workedMinutes === null ? '' : hours(d.workedMinutes),
          d.late ? 'Yes' : '', d.shortHours ? 'Yes' : '', d.shortLeaveHours ? Number(num(d.shortLeaveHours)) : '', d.absentDays || '', d.holidayName ?? '',
          r.corrections.filter(c => c.date === d.date).map(c => CSTATUS[c.status]).join(', ')]) },
      { name: 'Corrections', title: [`${r.displayName} (${r.employeeCode})`, 'Correction trail'], head: TRAIL_HEAD, rows: r.corrections.map(trailRow) },
    ]) }
  const exportTeam = (rows: TeamRow[]) => downloadXlsx(`attendance-team-${month}.xlsx`, [
    { name: 'Team', title: [`Attendance for ${monthName.format(new Date(month + '-01T00:00:00Z'))}`, `${rows.length} people`],
      head: ['Code', 'Employee', ...TOTALS.map(([, label]) => label), 'Corrections applied', 'Corrections approved', 'Corrections pending', 'Corrections rejected'],
      rows: rows.map(r => { const n = tally(r.corrections); return [r.employeeCode, r.displayName, ...TOTALS.map(([k]) => r.totals[k]), n.applied, n.approved, n.pending, n.rejected] }) },
    { name: 'Corrections', title: ['Correction trail', `${monthName.format(new Date(month + '-01T00:00:00Z'))}`], head: ['Code', 'Employee', ...TRAIL_HEAD],
      rows: rows.flatMap(r => r.corrections.map(t => [r.employeeCode, r.displayName, ...trailRow(t)])) },
  ])

  return <section className="report">
    <h1>{mine ? 'History' : 'Monthly report'}</h1>
    {mine && today() <= NOTICE.until && <p className="rp-news" role="note" aria-label={NOTICE.text}>
      <b>Notice</b><span><span aria-hidden="true">{NOTICE.text}</span><span aria-hidden="true">{NOTICE.text}</span></span></p>}
    <div className="rp-bar">
      <div className="rp-month" role="group" aria-label="Month">
        <button type="button" aria-label="Previous month" onClick={() => setMonth(m => shift(m, -1))}><Icon name="chevron" size={18} /></button>
        <strong aria-live="polite">{monthName.format(new Date(month + '-01T00:00:00Z'))}</strong>
        <button type="button" aria-label="Next month" disabled={month >= istMonth()} onClick={() => setMonth(m => shift(m, 1))}><Icon name="chevron" size={18} /></button>
      </div>
      {employeeId && <Link href={'/report?month=' + month}>All employees</Link>}
      {mine && card && <button type="button" className="rp-dl" aria-label="Download this month as an Excel file" onClick={() => exportCard(card)}><Icon name="download" size={18} /></button>}
    </div>
    {message && <p className="form-error" role="alert">{message}</p>}
    {!card && !message && <p className="muted">Loading…</p>}
    {!employeeId && team && team.length > 1 && <div className="card">
      <div className="rp-head"><h2>Everyone</h2><button type="button" className="rp-dl" aria-label="Download everyone as an Excel file" onClick={() => exportTeam(team)}><Icon name="download" size={18} /></button></div>
      <ul className="rp-team">{team.map(r => <li key={r.employeeId}><Link href={`/report?month=${month}&employeeId=${r.employeeId}`}>
        <span className="who"><b>{r.displayName}</b><small>{num(r.totals.present)} present · <span className={r.totals.lateCount > 3 ? 'warn' : undefined}>{r.totals.lateCount} late</span> · {num(r.totals.totalAbsentDays)} absent{r.corrections.length > 0 && ` · ${r.corrections.length} correction${r.corrections.length === 1 ? '' : 's'}`}</small></span>
        <span className="rp-pay"><b>{num(r.totals.payableDays)}</b><small>payable</small></span>
        <Icon name="chevron" size={16} />
      </Link></li>)}</ul>
    </div>}
    {card && (mine ? <><MonthDays key={card.month} card={card} /><DayRules /></> : <PersonCard card={card} onExport={() => exportCard(card)} />)}
  </section>
}

/** One person's month: payable days, the four totals that matter, the days with their times, and anything else that is not zero. */
function PersonCard({ card, onExport }: { card: MonthReport, onExport: () => void }) {
  const t = card.totals
  // Where each day was worked: approved work from home / field days from the WFH flow, office for a kiosk day.
  const field = useFieldMarks(card.month + '-01', monthEnd(card.month))
  const kinds = field.marks[card.employeeId] ?? {}, halves = field.halves[card.employeeId] ?? {}
  // Office is the default and is never marked: only approved work from home / field days are.
  const whereText = (d: ReportDay) => kinds[d.date] ? markText(kinds[d.date]!, halves[d.date]) : null
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
  // Newest first, up to today; the last week until "Show all" is tapped.
  const past = card.days.filter(d => d.date <= today && d.status !== 'NOT_JOINED').reverse()
  const [all, setAll] = useState(false)
  const leave = t.paidLeave + t.unpaidLeave + t.optionalHolidays
  // Each row: label, total, what it means, and the days behind it (opened on tap). Cuts list the days after the 3 free.
  const on = (...st: ReportDay['status'][]) => card.days.filter(d => st.includes(d.status))
  const late = card.days.filter(d => d.late), short = card.days.filter(d => d.shortHours)
  const breakdown: [string, number, string, ReportDay[]][] = ([
    ['Absent days', t.absent, 'No punches and no leave', on('ABSENT')],
    ['Half days', t.halfDays, 'Under 4.5 h worked: half a day absent', on('HALF_DAY')], ['Missed punches', t.missedPunches, 'One punch only: absent until corrected', on('MISSED_PUNCH')],
    ['Short-hours days', t.shortHoursDays, '4.5 to 9 h worked', short], ['Late arrivals', t.lateCount, 'After shift start + grace', late],
    ['Late cut', t.lateDeduction, 'Days, after the 3 free', late.slice(3)], ['Short-hours cut', t.shortHoursDeduction, 'Days, after the 3 free', short.slice(3)],
    ['Paid leave', t.paidLeave, '', on('PAID_LEAVE', 'HALF_PAID_LEAVE', 'MIXED_LEAVE')], ['Leave without pay', t.unpaidLeave, '', on('UNPAID_LEAVE', 'HALF_UNPAID_LEAVE', 'MIXED_LEAVE')],
    ['Optional holiday', t.optionalHolidays, '', on('OPTIONAL_HOLIDAY')], ['Holidays', t.holidays, '', on('HOLIDAY')], ['Weekly offs', t.weeklyOffs, '', on('WEEKLY_OFF')],
  ] as [string, number, string, ReportDay[]][]).filter(([, n]) => n > 0)
  /** What the times alone do not say, on a second line under the day. */
  const note = (d: ReportDay) => [whereText(d), (d.in || d.out) && !['PRESENT', 'TODAY'].includes(d.status) && STATUS[d.status], d.late && 'Late', d.shortHours && d.status !== 'SHORT_HOURS' && 'Short hours', (d.in || d.out) && d.holidayName,
    d.shortLeaveHours > 0 && `${hoursText(d.shortLeaveHours)} short leave`, (d.in || d.out) && d.absentDays > 0 && `counts as ${num(d.absentDays)} day absent`].filter(Boolean).join(' · ')
  return <div className="card">
    <div className="rp-head">
      <div className="who"><b>{card.displayName}</b><small className="employee-code">{card.employeeCode}</small></div>
      <button type="button" className="rp-dl" aria-label="Download this month as an Excel file" onClick={onExport}><Icon name="download" size={18} /></button>
    </div>
    <p className="rp-hero"><b>{num(t.payableDays)}</b><span>payable {t.payableDays === 1 ? 'day' : 'days'} of {t.calendarDays}</span></p>
    <dl className="rp-stats">
      <div><dd>{num(t.present)}</dd><dt>Present</dt></div>
      <div><dd className={t.totalAbsentDays ? 'bad' : undefined}>{num(t.totalAbsentDays)}</dd><dt>Absent</dt></div>
      <div><dd className={t.lateCount > 3 ? 'warn' : undefined}>{t.lateCount}</dd><dt>Late</dt></div>
      <div><dd>{num(leave)}</dd><dt>Leave</dt></div>
    </dl>
    {past.length > 0 && <table className="lf-days rp-days"><thead><tr><th scope="col">Date</th><th scope="col">In</th><th scope="col">Out</th><th scope="col">Hours</th></tr></thead>
      <tbody>{(all ? past : past.slice(0, 7)).map(d => { const more = note(d)
        return <Fragment key={d.date}><tr className={!d.in && !d.out && (d.status === 'WEEKLY_OFF' || d.status === 'HOLIDAY') ? 'off' : undefined}><th scope="row">{dayShort.format(new Date(d.date + 'T00:00:00Z'))}, {Number(d.date.slice(8))}</th>
          {d.in || d.out ? <><td>{at(d.in) || '—'}</td><td>{at(d.out) || '—'}</td>
            <td>{hours(d.workedMinutes) || '—'}</td></>
            : <td colSpan={3} className={d.status === 'ABSENT' ? 'bad' : undefined}>{d.status === 'TODAY' ? 'Not in yet' : STATUS[d.status]}{d.holidayName && ` · ${d.holidayName}`}</td>}</tr>
          {more && <tr className="note"><td /><td colSpan={3}>{more}</td></tr>}</Fragment> })}</tbody></table>}
    {past.length > 7 && <button type="button" className="hide rp-all" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show the last 7 days' : `Show all ${past.length} days`}</button>}
    {(breakdown.length > 0 || card.corrections.length > 0) && <div className="rp-bd">
      <h3>Breakdown</h3>
      {breakdown.map(([label, n, why, days]) => <details key={label}>
        <summary><span>{label}{why && <small>{why}</small>}</span><b>{num(n)}</b><Icon name="chevron" size={14} /></summary>
        <p className="rp-dates">{days.map(d => <span key={d.date}>{dayName.format(new Date(d.date + 'T00:00:00Z'))}</span>)}</p>
      </details>)}
      {card.corrections.length > 0 && (() => { const n = tally(card.corrections)
        return <details className="rp-trail">
          <summary><span>Corrections<small>{[n.approved && `${n.approved} approved`, n.pending && `${n.pending} pending`, n.rejected && `${n.rejected} rejected`].filter(Boolean).join(' · ')}</small></span><b>{n.applied}</b><Icon name="chevron" size={14} /></summary>
          <ul>{card.corrections.map(c => <li key={c.date + c.filedAt}>
            <p><b>{dayName.format(new Date(c.date + 'T00:00:00Z'))}</b><em className={c.status.toLowerCase()}>{CSTATUS[c.status]}</em></p>
            <p className="rp-change">{c.originalIn || c.originalOut ? `${at(c.originalIn) || '—'} – ${at(c.originalOut) || '—'}` : 'No kiosk punch'} <span aria-label="changed to">→</span> <b>{at(c.proposedIn) || '—'} – {at(c.proposedOut) || '—'}</b></p>
            <p className="muted">{c.reason}{c.decidedBy && ` · ${CSTATUS[c.status].toLowerCase()} by ${c.decidedBy}`}{c.decisionNote && c.decisionNote !== c.reason && `: ${c.decisionNote}`}</p>
          </li>)}</ul>
        </details> })()}
    </div>}
    <DayRules />
  </div>
}

const DayRules = () => <div className="rec-folds"><Fold title="How days are counted">
      <p className="muted small">Full day 9 h and half day 4.5 h on the General Shift; anyone with their own shift timings is measured from those (full day = start to end, half day = half). Three late arrivals and three short-hours days a month are allowed; each one after that is 0.25 day absent. Missed punches count as absent until a correction is approved. Payable days count from the joining date.</p>
    </Fold></div>
