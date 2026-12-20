'use client'
// PURPOSE: Monthly attendance report card (shown at /report): payable days up front, the month as a calendar coloured by day status,
// the few totals that matter (the rest only when not zero), a team list for HR, Admin and managers, and formatted Excel (.xlsx) downloads.
// The History tab reuses it (`mine`): the signed-in person's own month, with Regularize on a missed punch.
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { ApiError, Icon, api, useAuth } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import type { MonthReport, ReportDay, ReportTotals } from '../../../../features/reports/report.ts'
import { Fold } from '../admin/Fold'
import { downloadXlsx } from './xlsx'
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
/** Calendar colour group for a day: present, leave, absent, part (half day / short hours / missed punch), off, or none yet. */
const TONE: Partial<Record<ReportDay['status'], string>> = {
  PRESENT: 'ok', SHORT_HOURS: 'part', HALF_DAY: 'part', MISSED_PUNCH: 'part', ABSENT: 'bad', UNPAID_LEAVE: 'bad', HALF_UNPAID_LEAVE: 'part',
  PAID_LEAVE: 'leave', HALF_PAID_LEAVE: 'leave', OPTIONAL_HOLIDAY: 'leave', HOLIDAY: 'off', WEEKLY_OFF: 'off',
}
const hhmm = (iso: string | null) => iso ? new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date(iso)) : ''
/** What a Breakdown row offers on each of its days in your own History. */
type Act = 'fix' | 'leave' | 'half' | 'short'
const ACT: Record<Act, [string, string]> = {
  fix: ['Tap a date to regularize it', 'You’ll be taken to Corrections, with the date and times filled in.'],
  leave: ['Tap a date to apply leave', 'You’ll be taken to Leave, with the date filled in.'],
  half: ['Tap a date to apply for a half day', 'You’ll be taken to Leave with a half day picked, so the day is covered.'],
  short: ['Tap a date to apply short leave', 'You’ll be taken to Leave with Short picked: choose the time and add a reason.'],
}
// A news strip on History while December's earlier punches are copied over from Zoho People. It stops showing after `until`.
const NOTICE = { until: '2026-12-31', text: 'We are moving attendance over from Zoho People. If days in early December (up to about the 15th) show as absent, nothing is lost: your punches are safe and will all be here before 31 December.' }
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const num = (n: number) => String(Math.round(n * 100) / 100)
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
          d.late ? 'Yes' : '', d.shortHours ? 'Yes' : '', d.shortLeaveHours || '', d.absentDays || '', d.holidayName ?? '',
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
    {card && <PersonCard card={card} mine={mine} onExport={() => exportCard(card)} />}
  </section>
}

/** One person's month: payable days, the four totals that matter, the month as a calendar, and anything else that is not zero. */
function PersonCard({ card, mine, onExport }: { card: MonthReport, mine: boolean, onExport: () => void }) {
  const t = card.totals
  // Where each day was worked: approved work from home / field days from the WFH flow, office for a kiosk day.
  const field = useFieldMarks(card.month + '-01', monthEnd(card.month))
  const kinds = field.marks[card.employeeId] ?? {}, halves = field.halves[card.employeeId] ?? {}
  // Office is the default and is never marked. Work from home / field show only for people who have it: in your own
  // History, what your profile has switched on; for someone else, the kinds they have approved days of this month.
  const { token } = useAuth()
  const [mineKinds, setMineKinds] = useState<string[]>([])
  useEffect(() => {
    if (!mine) return
    const c = new AbortController()
    api<{ options: { kind: string }[] }>('/api/field/me', token, { signal: c.signal }).then(m => setMineKinds(m.options.map(o => o.kind))).catch(() => {})
    return () => c.abort()
  }, [mine, token])
  const shownKinds = mine ? mineKinds : [...new Set(Object.values(kinds))]
  const where = (d: ReportDay) => !shownKinds.length || !kinds[d.date] ? null : kinds[d.date] === 'FIELD' ? 'pin' : 'home'
  const whereText = (d: ReportDay) => where(d) ? markText(kinds[d.date]!, halves[d.date]) : null
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
  // Opens on today (or the month's last day so far), so the day table is never empty.
  const latest = () => [...card.days].reverse().find(d => d.date <= today)?.date ?? card.days[0]?.date ?? null
  const [picked, setPicked] = useState<string | null>(latest)
  useEffect(() => setPicked(latest()), [card])
  const first = new Date(card.month + '-01T00:00:00Z'), lead = (first.getUTCDay() + 6) % 7
  const day = card.days.find(d => d.date === picked)
  const leave = t.paidLeave + t.unpaidLeave + t.optionalHolidays
  const cut = t.lateDeduction + t.shortHoursDeduction
  // Each row: label, total, what it means, and the days behind it (opened on tap). Cuts list the days after the 3 free.
  const on = (...st: ReportDay['status'][]) => card.days.filter(d => st.includes(d.status))
  const late = card.days.filter(d => d.late), short = card.days.filter(d => d.shortHours)
  // Leave can be applied back to the 1st of last month, no further.
  const leaveFrom = shift(today.slice(0, 7), -1) + '-01'
  // The last field is the call to action on each past day (own History only): fix the punches, or apply leave.
  const breakdown: [string, number, string, ReportDay[], Act?][] = ([
    ['Absent days', t.absent, 'No punches and no leave', on('ABSENT'), 'leave'],
    ['Half days', t.halfDays, 'Under 4.5 h worked: half a day absent', on('HALF_DAY'), 'half'], ['Missed punches', t.missedPunches, 'One punch only: absent until corrected', on('MISSED_PUNCH'), 'fix'],
    ['Short-hours days', t.shortHoursDays, '4.5 to 9 h worked', short, 'short'], ['Late arrivals', t.lateCount, 'After shift start + grace', late, 'fix'],
    ['Late cut', t.lateDeduction, 'Days, after the 3 free', late.slice(3)], ['Short-hours cut', t.shortHoursDeduction, 'Days, after the 3 free', short.slice(3)],
    ['Paid leave', t.paidLeave, '', on('PAID_LEAVE', 'HALF_PAID_LEAVE')], ['Leave without pay', t.unpaidLeave, '', on('UNPAID_LEAVE', 'HALF_UNPAID_LEAVE')],
    ['Optional holiday', t.optionalHolidays, '', on('OPTIONAL_HOLIDAY')], ['Holidays', t.holidays, '', on('HOLIDAY')], ['Weekly offs', t.weeklyOffs, '', on('WEEKLY_OFF')],
  ] as [string, number, string, ReportDay[], Act?][]).filter(([, n]) => n > 0)
  const tones: [string, string][] = [['ok', 'Present'], ['part', 'Part day'], ['bad', 'Absent'], ['leave', 'Leave'], ['off', 'Off']]
  const toneCount = (tone: string) => card.days.filter(d => TONE[d.status] === tone).length
  const detail = (d: ReportDay) => [dayName.format(new Date(d.date + 'T00:00:00Z')), STATUS[d.status] || 'Upcoming', d.holidayName,
    d.in && d.out ? `${time.format(new Date(d.in))} – ${time.format(new Date(d.out))}` : d.in ? `In ${time.format(new Date(d.in))}` : null,
    whereText(d), d.workedMinutes !== null ? hours(d.workedMinutes) : null, d.late ? 'Late' : null, d.shortLeaveHours ? `${d.shortLeaveHours} h short leave` : null].filter(Boolean).join(' · ')
  return <div className="card">
    <div className="rp-head">
      <div className="who"><b>{card.displayName}</b><small className="employee-code">{card.employeeCode}</small></div>
      <button type="button" className="rp-dl" aria-label="Download this month as an Excel file" onClick={onExport}><Icon name="download" size={18} /></button>
    </div>
    <p className="rp-hero"><b>{num(t.payableDays)}</b><span>payable {t.payableDays === 1 ? 'day' : 'days'} of {t.calendarDays}</span></p>
    {cut > 0 && <p className="rp-cut">Includes {num(cut)} {cut === 1 ? 'day' : 'days'} cut: {[t.lateDeduction && `${t.lateCount} late arrivals`, t.shortHoursDeduction && `${t.shortHoursDays} short-hours days`].filter(Boolean).join(' and ')} (3 of each are free).</p>}
    <dl className="rp-stats">
      <div><dd>{num(t.present)}</dd><dt>Present</dt></div>
      <div><dd className={t.totalAbsentDays ? 'bad' : undefined}>{num(t.totalAbsentDays)}</dd><dt>Absent</dt></div>
      <div><dd className={t.lateCount > 3 ? 'warn' : undefined}>{t.lateCount}</dd><dt>Late</dt></div>
      <div><dd>{num(leave)}</dd><dt>Leave</dt></div>
    </dl>
    <div className="rp-cal" role="grid" aria-label={'Days of ' + monthName.format(first)}>
      {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((l, i) => <b key={i} aria-hidden="true">{l}</b>)}
      {Array.from({ length: lead }, (_, i) => <span key={'b' + i} />)}
      {card.days.map(d => <button key={d.date} type="button" aria-pressed={picked === d.date} aria-label={detail(d)}
        className={[TONE[d.status] ?? 'none', d.date === today && 'today', d.late && 'late'].filter(Boolean).join(' ')}
        onClick={() => setPicked(p => p === d.date ? null : d.date)}>{Number(d.date.slice(8))}{where(d) && <span className="rp-where" aria-hidden="true"><Icon name={where(d)!} size={10} /></span>}</button>)}
    </div>
    {shownKinds.length > 0 && <p className="rp-wkey">{shownKinds.includes('WFH') && <span><Icon name="home" size={11} />Work from home</span>}{shownKinds.includes('FIELD') && <span><Icon name="pin" size={11} />Field</span>}</p>}
    <ul className="rp-key">{tones.map(([tone, label]) => <li key={tone}><i className={tone} />{label}<b>{toneCount(tone)}</b></li>)}</ul>
    {/* The picked day, drawn like a day in History and Attendance records: one line, punch icons and times, then hours. */}
    {day && <div className="day-row slim absent-row rp-dayline" aria-live="polite" aria-label={detail(day)}>
      <span className="slim-label"><i className={'rp-dot ' + (TONE[day.status] ?? 'none')} aria-hidden="true" /><b>{Number(day.date.slice(8))}</b>{dayShort.format(new Date(day.date + 'T00:00:00Z'))}</span>
      <span className="slim-times">
        <i className="punch-icon in"><Icon name="checkin" size={13} /></i>{day.in ? time.format(new Date(day.in)) : '—'}
        <i className="punch-icon out"><Icon name="logout" size={13} /></i>{day.out ? time.format(new Date(day.out)) : '—'}
      </span>
      {mine && !kinds[day.date] && day.status === 'MISSED_PUNCH' && day.date < today
        ? <Link className="regularize" href={'/corrections?' + new URLSearchParams({ date: day.date, in: hhmm(day.in), out: hhmm(day.out) })}>Regularize</Link>
        : <b className={'slim-hours' + (day.absentDays ? ' absent' : '') + (where(day) ? ' wf' + (kinds[day.date] === 'FIELD' ? ' fd' : '') : '')}>{where(day) && <Icon name={where(day)!} size={12} />}{day.workedMinutes !== null ? hours(day.workedMinutes) : STATUS[day.status] || 'Upcoming'}</b>}
    </div>}
    {day && (where(day) || day.late || day.holidayName || day.shortLeaveHours > 0 || day.absentDays > 0 || day.workedMinutes !== null) &&
      <p className="rp-daynote">{[whereText(day), day.workedMinutes !== null && STATUS[day.status], day.late && 'Late', day.holidayName, day.shortLeaveHours > 0 && `${day.shortLeaveHours} h short leave`, day.absentDays > 0 && `counts as ${num(day.absentDays)} day absent`].filter(Boolean).join(' · ')}</p>}
    {(breakdown.length > 0 || card.corrections.length > 0) && <div className="rp-bd">
      <h3>Breakdown</h3>
      {breakdown.map(([label, n, why, days, act]) => <details key={label}>
        <summary><span>{label}{why && <small>{why}</small>}</span><b>{num(n)}</b><Icon name="chevron" size={14} /></summary>
        {/* Own History: each date that can be acted on is itself the link (one hint line, no button per date). */}
        {(() => {
          const href = (d: ReportDay) => !mine || !act || d.date >= today || kinds[d.date] || (act !== 'fix' && d.date < leaveFrom) ? null
            : act === 'fix' ? '/corrections?' + new URLSearchParams({ date: d.date, in: hhmm(d.in), out: hhmm(d.out) })
            // A half day: arrived after noon → the morning was missed (first half), otherwise the afternoon (second half).
            : act === 'half' ? '/leave?' + new URLSearchParams({ date: d.date, type: 'PAID', portion: hhmm(d.in) >= '12:00' ? 'FIRST_HALF' : 'SECOND_HALF' })
            : act === 'short' ? '/leave?' + new URLSearchParams({ date: d.date, type: 'SHORT' })
            : '/leave?' + new URLSearchParams({ date: d.date })
          const label = (d: ReportDay) => dayName.format(new Date(d.date + 'T00:00:00Z'))
          return <>
            {days.some(href) && <p className="rp-hint"><svg aria-hidden="true"><rect width="100%" height="100%" pathLength="100" /></svg>
              <b>{ACT[act!][0]}</b><span>{ACT[act!][1]}</span></p>}
            <p className="rp-dates">{days.map(d => { const to = href(d)
              return to ? <Link key={d.date} className="act" href={to}>{label(d)}<Icon name="chevron" size={12} /></Link>
                : <button key={d.date} type="button" onClick={() => setPicked(d.date)}>{label(d)}</button> })}</p>
          </>
        })()}
      </details>)}
      {card.corrections.length > 0 && (() => { const n = tally(card.corrections)
        return <details className="rp-trail">
          <summary><span>Corrections<small>{[n.approved && `${n.approved} approved`, n.pending && `${n.pending} pending`, n.rejected && `${n.rejected} rejected`].filter(Boolean).join(' · ')}</small></span><b>{n.applied}</b><Icon name="chevron" size={14} /></summary>
          <ul>{card.corrections.map(c => <li key={c.date + c.filedAt}>
            <p><button type="button" onClick={() => setPicked(c.date)}>{dayName.format(new Date(c.date + 'T00:00:00Z'))}</button><em className={c.status.toLowerCase()}>{CSTATUS[c.status]}</em></p>
            <p className="rp-change">{c.originalIn || c.originalOut ? `${at(c.originalIn) || '—'} – ${at(c.originalOut) || '—'}` : 'No kiosk punch'} <span aria-label="changed to">→</span> <b>{at(c.proposedIn) || '—'} – {at(c.proposedOut) || '—'}</b></p>
            <p className="muted">{c.reason}{c.decidedBy && ` · ${CSTATUS[c.status].toLowerCase()} by ${c.decidedBy}`}{c.decisionNote && c.decisionNote !== c.reason && `: ${c.decisionNote}`}</p>
          </li>)}</ul>
        </details> })()}
    </div>}
    <div className="rec-folds"><Fold title="How days are counted">
      <p className="muted small">Full day 9 h and half day 4.5 h on the General Shift; anyone with their own shift timings is measured from those (full day = start to end, half day = half). Three late arrivals and three short-hours days a month are allowed; each one after that is 0.25 day absent. Missed punches count as absent until a correction is approved. Payable days count from the joining date.</p>
    </Fold></div>
  </div>
}
