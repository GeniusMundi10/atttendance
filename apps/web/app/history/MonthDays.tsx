'use client'
// PURPOSE: One person's month, for History (`mine`) and the Monthly report (payable days up front, nothing to regularize): a summary card (figures, one
// column a day, and the incomplete days with their one button), the days as bars in one list or by week (`view`), a sheet for a tapped day, and how
// days are counted, drawn with the same bars. A full bar is a full day. The words and drawing rules are in features/reports/day-shape.ts.
import Link from 'next/link'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from '../AppShell'
import { timeText } from '../dates'
import { Fold } from '../admin/Fold'
import { FieldIcon, markText, monthEnd, useFieldMarks } from '../field/marks'
import type { MonthReport, ReportDay } from '../../../../features/reports/report.ts'
import { dayFix, dayShape, leaveText, monthMarks, offParts, span, type Column, type Fix, type Part } from '../../../../features/reports/day-shape.ts'
import './history.css'

/** One list for the whole month, or the days folded by week. */
export type View = 'month' | 'week'

const at = (date: string) => new Date(date + 'T00:00:00Z')
const weekday = new Intl.DateTimeFormat('en-IN', { weekday: 'short', timeZone: 'UTC' })
const long = new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
const dayMonth = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const num = (n: number) => String(Math.round(n * 100) / 100)
const add = (date: string, n: number) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10)
/** The Monday of a date's week. */
const monday = (date: string) => add(date, -((at(date).getUTCDay() + 6) % 7))
const istDate = (iso: string) => new Date(Date.parse(iso) + 330 * 60000).toISOString().slice(0, 10)
const OFF: Partial<Record<ReportDay['status'], string>> = { WEEKLY_OFF: 'Weekly off', HOLIDAY: 'Holiday', NOT_SCHEDULED: 'Not scheduled' }
const TRAIL = { PENDING: 'Regularization waiting for approval', APPROVED: 'Regularized', REJECTED: 'Regularization rejected' }

const Bar = ({ parts, tone = '' }: { parts: Part[], tone?: 'plain' | 'off' | '' }) => <span className={'hd-bar ' + tone} aria-hidden="true">
  {parts.map((p, i) => <i key={i} className={p.kind} style={{ left: p.from + '%', width: p.to - p.from + '%' }} />)}</span>

/** A month at a glance: one column a day, a dot when absent, a stub on days off. */
export const Strip = ({ columns, label }: { columns: Column[], label?: string }) => <span className="hd-month" {...label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true }}>
  {columns.map((c, i) => <span key={i}>{!c ? <i className="none" /> : !c.some(Boolean) ? <i className="dot" />
    : c.map((h, k) => h > 0 && <i key={k} className={(['work', 'paid', 'unpaid'] as const)[k]} style={{ height: h + '%' }} />)}</span>)}</span>

/** What a day row and its sheet show. `prompt` is the short link under the row, `fix.main.text` the full button in the sheet. */
type Day = { d: ReportDay, label: string, why: string, bad: boolean, off: boolean, parts: Part[], tone: 'plain' | 'off' | '', trail: MonthReport['corrections'], waiting: boolean,
  fix: { main: Fix | null, times: string } | null, prompt: string, where: string }

export function MonthDays({ card, mine, view }: { card: MonthReport, mine: boolean, view: View }) {
  const field = useFieldMarks(card.month + '-01', monthEnd(card.month))
  const kinds = field.marks[card.employeeId] ?? {}, halves = field.halves[card.employeeId] ?? {}
  const now = new Date(Date.now() + 330 * 60000), today = now.toISOString().slice(0, 10), minutes = now.getUTCHours() * 60 + now.getUTCMinutes()
  const [open, setOpen] = useState<string | null>(null)
  const [fixing, setFixing] = useState(false)
  useEffect(() => setFixing(false), [view])
  const t = card.totals
  // Leave can be applied back to the 1st of last month; short leave is 8 h a month, waiting requests included.
  const leaveFrom = monthStartBefore(today)
  const shortUsed = card.days.flatMap(d => d.leaves).reduce((n, l) => n + (l.type === 'SHORT' ? (l.hours ?? 0) * 60 : 0), 0)
  const days = card.days.filter(d => d.date <= today && d.status !== 'NOT_JOINED').reverse().map((d): Day => {
    const shape = dayShape(d, minutes), trail = card.corrections.filter(c => c.date === d.date), waiting = d.leaves.some(l => l.pending) || trail.some(c => c.status === 'PENDING')
    const kind = kinds[d.date], off = OFF[d.status], lost = !!kind && d.status === 'ABSENT'
    // Nothing to do on a day still running, a day off, or one already waiting for an answer. A work from home or field day only ever misses its times.
    const asked = mine && d.date < today && !waiting && !off ? dayFix(d, { leaveFrom, shortUsed, away: !!kind }) : null
    const fix = asked && (!kind || asked.main) ? asked : null, text = fix?.main?.text ?? '', short = text.startsWith('Cover')
    const why = lost ? 'The day counts as absent until its times are regularized.' : shape.why || (short ? shape.gap[0] ? 'Short leave can cover the time after check-out only.' : 'Use short leave to cover the missing time.'
      : fix?.main ? 'Short leave cannot cover this. Half day leave can.' : fix && d.late ? 'Short leave cannot cover a late arrival.' : '')
    return { d, trail, waiting, fix, why, bad: shape.bad, off: !!off, where: kind ? markText(kind, halves[d.date]) : '',
      label: lost ? 'No check-in or check-out' : off ? (d.status === 'HOLIDAY' && d.holidayName ? d.holidayName + ' · Holiday' : off) + (d.in ? ' · worked' : '') : shape.label,
      parts: off ? offParts(d) : shape.parts, tone: off ? 'off' : d.status === 'TODAY' ? 'plain' : '',
      prompt: short ? 'Apply short leave' : text.replace(/ for (first|second) half$| this day$/, '') }
  })
  const marks = monthMarks(card.days, today, minutes)
  const toFix = days.filter(x => x.fix?.main), shown = days.find(x => x.d.date === open)
  const weeks = [...new Set(days.map(x => monday(x.d.date)))].map(start => ({ start, days: days.filter(x => monday(x.d.date) === start) }))
  // Late days past the 3 free ones are the figure that costs pay, so it alone takes the warning ink.
  const stats: [string, string, string?][] = [...mine ? [] : [['Payable', num(t.payableDays)] as [string, string]], ['Worked', num(marks.worked), 'work'], ['Leave', num(marks.leave), 'paid'], ['Absent', num(marks.absent), 'dot'],
    ...mine ? [['Late', String(t.lateCount)] as [string, string]] : []]
  const list = (items: Day[]) => <ul className="hd-list">{items.map(x => <Row key={x.d.date} x={x} icon={kinds[x.d.date] && <FieldIcon kind={kinds[x.d.date]!} half={halves[x.d.date]} />} field={kinds[x.d.date] === 'FIELD'} onOpen={() => setOpen(x.d.date)} />)}</ul>

  return <div className="hd">
    <div className="hd-top">
      <dl className="hd-stats">{stats.map(([name, value, dot]) => <div key={name}><dt>{dot && <i className={dot} />}{name}</dt><dd className={name === 'Late' && t.lateCount > 3 ? 'bad' : undefined}>{value}</dd></div>)}</dl>
      <Strip columns={marks.strip} label={`${num(marks.worked)} days worked, ${num(marks.leave)} on leave, ${num(marks.absent)} absent`} />
      <p className="hd-ends" aria-hidden="true"><span>1</span><span>{card.days.length}</span></p>
      {toFix.length > 0 && <button type="button" className="hd-fix" aria-pressed={fixing} onClick={() => setFixing(!fixing)}>
        <Icon name="alert" size={18} /><span>{toFix.length} incomplete {toFix.length === 1 ? 'day' : 'days'}</span><b>{fixing ? 'Show all' : 'Regularize'}</b></button>}
    </div>
    {fixing && toFix.length > 0 ? list(toFix) : view === 'month' ? list(days)
      : weeks.map((w, i) => { const n = w.days.filter(x => x.fix?.main).length, first = w.days.at(-1)!.d.date, last = w.days[0]!.d.date
        return <details key={w.start} className="hd-week" open={i === 0}>
          <summary><span>{w.start === monday(today) ? 'This week' : first === last ? dayMonth.format(at(first)) : `${first.slice(0, 7) === last.slice(0, 7) ? Number(first.slice(8)) : dayMonth.format(at(first))} to ${dayMonth.format(at(last))}`}</span>
            {n > 0 && <small>{n} to regularize</small>}<Icon name="chevron" size={16} /></summary>
          {list(w.days)}</details> })}
    {!mine && t.lateDeduction > 0 && <p className="hd-pay"><span>{t.lateCount} late days</span><b>−{num(t.lateDeduction)} day</b></p>}
    {!mine && t.shortHoursDeduction > 0 && <p className="hd-pay"><span>{t.shortHoursDays} days with fewer hours</span><b>−{num(t.shortHoursDeduction)} day</b></p>}
    {shown && <Sheet key={shown.d.date} x={shown} punches={card.punches.filter(p => istDate(p.at) === shown.d.date)} onClose={() => setOpen(null)} />}
  </div>
}

/** One day: the date, what it was, the bar with its times under the ends of the work, and what can be done about it. A day off nobody worked is not a button. */
function Row({ x: { d, label, bad, off, parts, tone, waiting, fix, prompt }, icon, field, onOpen }: { x: Day, icon?: ReactNode, field: boolean, onOpen: () => void }) {
  const work = parts.filter(p => p.kind === 'work'), leave = !bad && /LEAVE|OPTIONAL/.test(d.status) ? d.status.includes('UNPAID') ? 'unpaid-ink' : 'paid-ink' : ''
  const body = <><span className="hd-date"><b>{Number(d.date.slice(8))}</b><small>{weekday.format(at(d.date))}</small></span>
    <span className="hd-main">
      <span className="hd-line"><b className={bad ? 'bad' : leave || undefined}>{label}</b>{icon && <i className={'hd-kind' + (field ? ' fd' : '')}>{icon}</i>}{d.workedMinutes !== null && <span>{span(d.workedMinutes)}</span>}</span>
      <Bar parts={parts} tone={tone} />
      {(d.in || d.out) && <span className="hd-times-line"><i style={{ flex: `0 1 ${d.in ? work[0]?.from ?? 0 : 0}%` }} /><span>{d.in ? timeText(d.in) : 'Not recorded'}</span><i className="mid" />
        <span>{d.out ? timeText(d.out) : d.status !== 'TODAY' && 'Not recorded'}</span><i style={{ flex: `0 1 ${d.out ? 100 - (work.at(-1)?.to ?? 100) : 0}%` }} /></span>}
      {waiting && <span className="hd-wait">Waiting for approval</span>}
    </span></>
  if (off && !d.in) return <li><div className="hd-day off">{body}</div></li>
  return <li><button type="button" className={'hd-day' + (off ? ' off' : '') + (prompt ? ' asks' : '')} aria-haspopup="dialog" onClick={onOpen}>{body}</button>
    {fix?.main && <Link className="hd-prompt" href={fix.main.href}>{prompt}<Icon name="chevron" size={12} /></Link>}</li>
}

/** The counting rules as sample days, in the hours of the person's own shift. */
export function DayRules({ days }: { days: ReportDay[] }) {
  const full = days.findLast(d => d.requiredMinutes)?.requiredMinutes ?? 540
  const rows: [string, string, string, Part[]][] = [
    ['Full day', span(full), '1 day', [{ kind: 'work', from: 0, to: 100 }]],
    ['Fewer hours', 'Still a full day. Short leave covers the time after check-out', '1 day', [{ kind: 'work', from: 0, to: 80 }, { kind: 'paid', from: 80, to: 100 }]],
    ['Half day', span(full / 2), '½ day', [{ kind: 'work', from: 0, to: 50 }]],
    ['Paid leave', '', '1 day', [{ kind: 'paid', from: 0, to: 100 }]],
    ['Unpaid leave', '', '0', [{ kind: 'unpaid', from: 0, to: 100 }]],
    ['Absent', 'Or a missed punch, until regularized', '0', []],
  ]
  return <div className="rec-folds hd"><Fold title="How days are counted">
    <ul className="hd-rules">{rows.map(([name, when, counts, parts]) => <li key={name}>
      <span><b>{name}</b>{when && <small>{when}</small>}</span><Bar parts={parts} /><b>{counts}</b></li>)}</ul>
    <div className="hd-free">
      <b>Late days</b>
      <p aria-hidden="true">{[1, 2, 3].map(n => <i key={n}>Free</i>)}{[4, 5].map(n => <i key={n} className="cut">−¼</i>)}</p>
      <small>Any late day after 3 in a month cuts ¼ day, and short leave cannot cover it. Days with fewer hours and no short leave are counted the same way, separately.</small>
    </div>
    <small>Weekly offs and holidays are paid. Days count from the joining date.</small>
  </Fold></div>
}

const monthStartBefore = (today: string) => new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 2, 1)).toISOString().slice(0, 10)

/** One day, from the bottom of the screen: what happened, the two halves, the times, every punch (folded) and the one thing to do about it. */
function Sheet({ x: { d, label, why, parts, tone, trail, waiting, fix, where }, punches, onClose }: { x: Day, punches: MonthReport['punches'], onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return <dialog ref={ref} className="sheet hd-sheet" aria-labelledby="hd-title" onClose={onClose} onClick={e => { if (e.target === ref.current) ref.current.close() }}>
    <div>
      <p className="hd-when">{long.format(at(d.date))}<button type="button" aria-label="Close" onClick={() => ref.current?.close()}><Icon name="plus" size={20} /></button></p>
      <h2 id="hd-title">{label}</h2>
      {why && !waiting && <p>{why}</p>}
      {where && <p>{where}</p>}
      <p className="hd-halves"><span>First half</span><span>Second half</span></p>
      <Bar parts={parts} tone={tone} />
      {(d.in || d.out) && <dl><div><dt>In</dt><dd>{d.in ? timeText(d.in) : '—'}</dd></div><div><dt>Worked</dt><dd>{d.workedMinutes === null ? '—' : span(d.workedMinutes)}</dd></div><div><dt>Out</dt><dd>{d.out ? timeText(d.out) : '—'}</dd></div></dl>}
      {d.leaves.map((l, i) => <p key={i} className="hd-note">{leaveText(l)}{l.pending && ' · waiting for approval'}</p>)}
      {trail.map(c => <p key={c.filedAt} className="hd-note"><b>{TRAIL[c.status]}</b>{c.decidedBy && ` by ${c.decidedBy}`}{/* An approved one is already the In and Out above. */}{c.status !== 'APPROVED' && ': ' + [c.proposedIn && `in ${timeText(c.proposedIn)}`, c.proposedOut && `out ${timeText(c.proposedOut)}`].filter(Boolean).join(', ')}
        <small>Recorded: {c.originalIn ? timeText(c.originalIn) : 'no check-in'}, {c.originalOut ? timeText(c.originalOut) : 'no check-out'}. Reason: {c.reason}{c.decisionNote && c.decisionNote !== c.reason && `. Reply: ${c.decisionNote}`}</small></p>)}
      {punches.length > 0 && <details className="hd-punches"><summary><Icon name="kiosk" size={18} /><span>All punches ({punches.length})</span><Icon name="chevron" size={16} /></summary>
        <ul>{punches.map(p => <li key={p.at}><i className={'punch-icon ' + (p.action === 'IN' ? 'in' : 'out')}><Icon name={p.action === 'IN' ? 'checkin' : 'logout'} size={14} /></i><b>{p.action === 'IN' ? 'Check-in' : 'Check-out'}</b><b>{timeText(p.at)}</b></li>)}</ul></details>}
      {fix?.main && <Link className="hd-go" href={fix.main.href}>{fix.main.text}</Link>}
      {fix && fix.main?.href !== fix.times && <Link className="hd-times" href={fix.times}>Times are wrong? Regularize them</Link>}
    </div>
  </dialog>
}
