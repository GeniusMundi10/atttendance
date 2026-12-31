'use client'
// PURPOSE: The Monthly report (/report) and the History tab (`mine`): month stepper and Excel (.xlsx) downloads around one person's month, drawn by
// history/MonthDays.tsx. HR, Admin and managers first get everyone as a list, each with payable days and the month as a strip; a name opens that person.
import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { ApiError, Icon, api, useAuth } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import type { MonthReport, ReportDay, ReportTotals, TeamMonth as TeamRow } from '../../../../features/reports/report.ts'
import { downloadXlsx } from './xlsx'
import { DayRules, MonthDays, Strip, type View } from '../history/MonthDays'
import './report.css'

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

const VIEWS: [View, string, string][] = [['month', 'Monthly', 'The whole month in one list'], ['week', 'Weekly', 'Grouped by week']]
/** The button beside the download: the month as one list, or by week. */
function ViewMenu({ view, onPick }: { view: View, onPick: (view: View) => void }) {
  const [open, setOpen] = useState(false), button = useRef<HTMLButtonElement>(null)
  const close = () => { setOpen(false); button.current?.focus() }
  return <div className="rp-view" onKeyDown={e => { if (e.key === 'Escape' && open) close() }}>
    <button ref={button} type="button" className="rp-dl" aria-label={'Show: ' + VIEWS.find(v => v[0] === view)![1]} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="show" size={18} /></button>
    {open && <><div className="rp-veil" aria-hidden="true" onClick={close} />
      <div role="menu" aria-label="Show">{VIEWS.map(([key, name, hint]) => <button key={key} type="button" role="menuitemradio" aria-checked={view === key} autoFocus={view === key} onClick={() => { onPick(key); close() }}>
        <span><b>{name}</b><small>{hint}</small></span>{view === key && <Icon name="check" size={18} />}</button>)}</div></>}
  </div>
}

export function Report({ mine = false }: { mine?: boolean }) {
  const { token, requireMfa } = useAuth()
  const params = useSearchParams()
  const [month, setMonth] = useState(params.get('month') ?? istMonth())
  const employeeId = mine ? null : params.get('employeeId')
  const [team, setTeam] = useState<TeamRow[] | null>(null)
  const [card, setCard] = useState<MonthReport | null>(null)
  const [message, setMessage] = useState('')
  const [view, setView] = useState<View>('month')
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

  // A list only when there is more than oneself to see.
  const everyone = !employeeId && !mine && team && team.length > 1 ? team : null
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
    {employeeId ? <h1 className="rp-who"><Link href={'/report?month=' + month} aria-label="Back to everyone"><Icon name="chevron" size={20} /></Link><span>{card?.displayName ?? 'Monthly report'}{card && <small className="employee-code">{card.employeeCode}</small>}</span></h1>
      : <h1>{mine ? 'History' : 'Monthly report'}</h1>}
    {mine && today() <= NOTICE.until && <p className="rp-news" role="note" aria-label={NOTICE.text}>
      <b>Notice</b><span><span aria-hidden="true">{NOTICE.text}</span><span aria-hidden="true">{NOTICE.text}</span></span></p>}
    <div className="rp-bar">
      <div className="rp-month" role="group" aria-label="Month">
        <button type="button" aria-label="Previous month" onClick={() => setMonth(m => shift(m, -1))}><Icon name="chevron" size={18} /></button>
        <strong aria-live="polite">{monthName.format(new Date(month + '-01T00:00:00Z'))}</strong>
        <button type="button" aria-label="Next month" disabled={month >= istMonth()} onClick={() => setMonth(m => shift(m, 1))}><Icon name="chevron" size={18} /></button>
      </div>
      {card && <div className="rp-tools">{!everyone && <ViewMenu view={view} onPick={setView} />}<button type="button" className="rp-dl" aria-label={everyone ? 'Download everyone as an Excel file' : 'Download this month as an Excel file'} onClick={() => everyone ? exportTeam(everyone) : exportCard(card)}><Icon name="download" size={18} /></button></div>}
    </div>
    {message && <p className="form-error" role="alert">{message}</p>}
    {!card && !message && <p className="muted">Loading…</p>}
    {card && (everyone ? <ul className="hd hd-list rp-team">{everyone.map(r => <li key={r.employeeId}><Link href={`/report?month=${month}&employeeId=${r.employeeId}`}>
        <span className="rp-row"><b>{r.displayName}</b><span><b>{num(r.totals.payableDays)}</b> payable</span></span>
        <Strip columns={r.strip} />
        <small>{[[r.worked, 'worked'], [r.leave, 'leave'], [r.absent, 'absent']].filter(([n], i) => !i || n).map(([n, word]) => `${num(Number(n))} ${word}`).join(' · ')}</small>
      </Link></li>)}</ul>
      : <><MonthDays key={card.employeeId + card.month} card={card} mine={mine} view={view} /><DayRules days={card.days} /></>)}
  </section>
}
