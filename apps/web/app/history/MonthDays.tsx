'use client'
// PURPOSE: One person's month, for History (`mine`) and the Monthly report (payable days up front, nothing to fix): a dark summary (one column a day), what needs fixing, the days by week as bars
// (a full bar is a full day), a sheet for a tapped day with its one fix, and how days are counted, drawn with the same bars. The drawing rules are in dayShape.ts.
import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { Icon } from '../AppShell'
import { timeText } from '../dates'
import { Fold } from '../admin/Fold'
import { FieldIcon, markText, monthEnd, useFieldMarks } from '../field/marks'
import type { MonthReport, ReportDay } from '../../../../features/reports/report.ts'
import { dayFix, dayShape, monthMarks, span, type Column, type Part } from '../../../../features/reports/day-shape.ts'
import './history.css'

const at = (date: string) => new Date(date + 'T00:00:00Z')
const weekday = new Intl.DateTimeFormat('en-IN', { weekday: 'short', timeZone: 'UTC' })
const long = new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
const dayMonth = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const num = (n: number) => String(Math.round(n * 100) / 100)
const add = (date: string, n: number) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10)
/** The Monday of a date's week. */
const monday = (date: string) => add(date, -((at(date).getUTCDay() + 6) % 7))
const OFF: Partial<Record<ReportDay['status'], string>> = { WEEKLY_OFF: 'Weekly off', HOLIDAY: 'Holiday', NOT_SCHEDULED: 'Not scheduled' }
const TRAIL = { PENDING: 'Correction waiting for approval', APPROVED: 'Corrected', REJECTED: 'Correction rejected' }

const Bar = ({ parts, plain }: { parts: Part[], plain?: boolean }) => <span className={'hd-bar' + (plain ? ' plain' : '')} aria-hidden="true">
  {parts.map((p, i) => <i key={i} className={p.kind} style={{ left: p.from + '%', width: p.to - p.from + '%' }} />)}</span>

/** A month at a glance: one column a day, a dot when absent, a stub on days off. */
export const Strip = ({ columns, label }: { columns: Column[], label?: string }) => <span className="hd-month" {...label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true }}>
  {columns.map((c, i) => <span key={i}>{!c ? <i className="none" /> : !c.some(Boolean) ? <i className="dot" />
    : c.map((h, k) => h > 0 && <i key={k} className={(['work', 'paid', 'unpaid'] as const)[k]} style={{ height: h + '%' }} />)}</span>)}</span>

export function MonthDays({ card, mine }: { card: MonthReport, mine: boolean }) {
  const field = useFieldMarks(card.month + '-01', monthEnd(card.month))
  const kinds = field.marks[card.employeeId] ?? {}, halves = field.halves[card.employeeId] ?? {}
  const now = new Date(Date.now() + 330 * 60000), today = now.toISOString().slice(0, 10), minutes = now.getUTCHours() * 60 + now.getUTCMinutes()
  const [open, setOpen] = useState<string | null>(null)
  const [fixing, setFixing] = useState(false)
  const t = card.totals
  // Leave can be applied back to the 1st of last month; short leave is 8 h a month, waiting requests included.
  const leaveFrom = monthStartBefore(today)
  const shortUsed = card.days.flatMap(d => d.leaves).reduce((n, l) => n + (l.type === 'SHORT' ? (l.hours ?? 0) * 60 : 0), 0)
  const days = card.days.filter(d => d.date <= today && d.status !== 'NOT_JOINED').reverse().map(d => {
    const shape = dayShape(d, minutes), trail = card.corrections.filter(c => c.date === d.date), waiting = d.leaves.some(l => l.pending) || trail.some(c => c.status === 'PENDING')
    // Nothing to do on a day still running, one worked from home or in the field, or one already waiting for an answer.
    const fix = mine && d.date < today && !kinds[d.date] && !waiting && !OFF[d.status] ? dayFix(d, { leaveFrom, shortUsed }) : null
    return { d, shape, trail, waiting, fix }
  })
  type Day = typeof days[number]
  const marks = monthMarks(card.days, today, minutes)
  const toFix = days.filter(x => x.fix?.main), shown = days.find(x => x.d.date === open)
  const weeks = [...new Set(days.map(x => monday(x.d.date)))].map(start => ({ start, days: days.filter(x => monday(x.d.date) === start) }))

  const row = ({ d, shape, waiting }: Day) => {
    const off = OFF[d.status]
    if (off) return <li key={d.date} className="hd-off">{weekday.format(at(d.date))} {Number(d.date.slice(8))} · {d.status === 'HOLIDAY' && d.holidayName ? d.holidayName : off}{d.in && ` · in ${timeText(d.in)}${d.out ? `, out ${timeText(d.out)}` : ''}`}</li>
    return <li key={d.date}><button type="button" className="hd-day" aria-haspopup="dialog" onClick={() => setOpen(d.date)}>
      <span className="hd-date"><b>{Number(d.date.slice(8))}</b><small>{weekday.format(at(d.date))}</small></span>
      <span className="hd-main">
        <span className="hd-line"><b className={shape.bad ? 'bad' : undefined}>{shape.label}</b>{kinds[d.date] && <FieldIcon kind={kinds[d.date]!} half={halves[d.date]} />}<span>{d.workedMinutes !== null && span(d.workedMinutes)}</span></span>
        <Bar parts={shape.parts} plain={d.status === 'TODAY'} />
        {(d.in || d.out || waiting) && <span className="hd-line small"><span>{d.in ? timeText(d.in) : d.out && 'Not recorded'}</span>{waiting && <em>Waiting for approval</em>}<span>{d.out ? timeText(d.out) : d.in && d.status !== 'TODAY' && 'Not recorded'}</span></span>}
      </span></button></li>
  }

  return <div className="hd">
    <div className="hd-top">
      {mine ? <p><b>{num(marks.worked)}</b> {marks.worked === 1 ? 'day' : 'days'} worked</p> : <p><b>{num(t.payableDays)}</b> payable {t.payableDays === 1 ? 'day' : 'days'} of {t.calendarDays}</p>}
      <Strip columns={marks.strip} label={`${num(marks.worked)} days worked, ${num(marks.leave)} on leave, ${num(marks.absent)} absent`} />
      <p className="hd-key">{!mine && <span><i className="work" />{num(marks.worked)} worked</span>}<span><i className="paid" />{num(marks.leave)} leave</span><span><i className="dot" />{num(marks.absent)} absent</span></p>
    </div>
    {toFix.length > 0 && <button type="button" className="hd-fix" aria-pressed={fixing} onClick={() => setFixing(!fixing)}>
      <span>{toFix.length} {toFix.length === 1 ? 'day needs' : 'days need'} fixing</span><span>{fixing ? 'Show all days' : 'Fix'}{!fixing && <Icon name="chevron" size={14} />}</span></button>}
    {fixing && toFix.length > 0 ? <ul className="hd-list">{toFix.map(row)}</ul>
      : weeks.map((w, i) => { const n = w.days.filter(x => x.fix?.main).length, first = w.days.at(-1)!.d.date, last = w.days[0]!.d.date
        return <details key={w.start} className="hd-week" open={i === 0}>
          <summary><span>{w.start === monday(today) ? 'This week' : first === last ? dayMonth.format(at(first)) : `${first.slice(0, 7) === last.slice(0, 7) ? Number(first.slice(8)) : dayMonth.format(at(first))} to ${dayMonth.format(at(last))}`}</span>
            {n > 0 && <small>{n} to fix</small>}<Icon name="chevron" size={16} /></summary>
          <ul className="hd-list">{w.days.map(row)}</ul></details> })}
    {mine && <p className="hd-pay"><span>Payable days</span><b>{num(t.payableDays)} of {t.calendarDays}</b></p>}
    {t.lateDeduction > 0 && <p className="hd-pay"><span>Cut for {t.lateCount} late days (3 are free)</span><b>{num(t.lateDeduction)} day</b></p>}
    {t.shortHoursDeduction > 0 && <p className="hd-pay"><span>Cut for {t.shortHoursDays} short days (3 are free)</span><b>{num(t.shortHoursDeduction)} day</b></p>}
    {shown && <Sheet key={shown.d.date} day={shown} where={kinds[shown.d.date] && markText(kinds[shown.d.date]!, halves[shown.d.date])} onClose={() => setOpen(null)} />}
  </div>
}

/** The counting rules as sample days, in the hours of the person's own shift. */
export function DayRules({ days }: { days: ReportDay[] }) {
  const full = days.findLast(d => d.requiredMinutes)?.requiredMinutes ?? 540, half = span(full / 2)
  const rows: [string, string, string, Part[]][] = [
    ['Full day', `${span(full)} or more`, '1 day', [{ kind: 'work', from: 0, to: 100 }]],
    ['Short day', `${half} to ${span(full)}`, '1 day', [{ kind: 'work', from: 0, to: 75 }]],
    ['Half day', `Less than ${half}`, '½ day', [{ kind: 'work', from: 0, to: 35 }]],
    ['Paid leave', '', '1 day', [{ kind: 'paid', from: 0, to: 100 }]],
    ['Unpaid leave', '', '0', [{ kind: 'unpaid', from: 0, to: 100 }]],
    ['Absent', 'Or a missed punch, until corrected', '0', []],
  ]
  return <div className="rec-folds hd"><Fold title="How days are counted">
    <ul className="hd-rules">{rows.map(([name, when, counts, parts]) => <li key={name}>
      <span><b>{name}</b>{when && <small>{when}</small>}</span><Bar parts={parts} /><b>{counts}</b></li>)}</ul>
    <div className="hd-free">
      <b>Late days and short days</b>
      <p aria-hidden="true">{[1, 2, 3].map(n => <i key={n}>Free</i>)}{[4, 5].map(n => <i key={n} className="cut">−¼</i>)}</p>
      <small>Each month 3 late days and 3 short days are free. Every one after that cuts ¼ day. A day with less than {half} is never also late.</small>
    </div>
    <small>Weekly offs and holidays are paid. Days count from the joining date.</small>
  </Fold></div>
}

const monthStartBefore = (today: string) => new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 2, 1)).toISOString().slice(0, 10)

/** One day, from the bottom of the screen: what happened, the two halves, the times and the one thing to do about it. */
function Sheet({ day: { d, shape, trail, waiting, fix }, where, onClose }: {
  day: { d: ReportDay, shape: ReturnType<typeof dayShape>, trail: MonthReport['corrections'], waiting: boolean, fix: ReturnType<typeof dayFix> | null }, where?: string, onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  const [first, last] = shape.gap, short = fix?.main?.href.includes('type=SHORT')
  const why = shape.why || (short ? first && last ? 'One short leave can cover the bigger gap.' : 'Use short leave to cover the missing time.' : fix?.main ? 'Short leave cannot cover this. Half day leave can.' : '')
  return <dialog ref={ref} className="sheet hd-sheet" aria-labelledby="hd-title" onClose={onClose} onClick={e => { if (e.target === ref.current) ref.current.close() }}>
    <div>
      <p className="hd-when">{long.format(at(d.date))}<button type="button" aria-label="Close" onClick={() => ref.current?.close()}><Icon name="plus" size={20} /></button></p>
      <h2 id="hd-title">{shape.label}</h2>
      {why && !waiting && <p>{why}</p>}
      {where && <p>{where}</p>}
      <p className="hd-halves"><span>First half</span><span>Second half</span></p>
      <Bar parts={shape.parts} plain={d.status === 'TODAY'} />
      {(d.in || d.out) && <dl><div><dt>In</dt><dd>{d.in ? timeText(d.in) : '—'}</dd></div><div><dt>Out</dt><dd>{d.out ? timeText(d.out) : '—'}</dd></div><div><dt>Worked</dt><dd>{d.workedMinutes === null ? '—' : span(d.workedMinutes)}</dd></div></dl>}
      {d.leaves.some(l => l.pending) && <p className="hd-note">Leave waiting for approval</p>}
      {trail.map(c => <p key={c.filedAt} className="hd-note"><b>{TRAIL[c.status]}</b>{c.decidedBy && ` by ${c.decidedBy}`}{/* An approved one is already the In and Out above. */}{c.status !== 'APPROVED' && ': ' + [c.proposedIn && `in ${timeText(c.proposedIn)}`, c.proposedOut && `out ${timeText(c.proposedOut)}`].filter(Boolean).join(', ')}
        <small>Recorded: {c.originalIn ? timeText(c.originalIn) : 'no check-in'}, {c.originalOut ? timeText(c.originalOut) : 'no check-out'}. Reason: {c.reason}{c.decisionNote && c.decisionNote !== c.reason && `. Reply: ${c.decisionNote}`}</small></p>)}
      {fix?.main && <Link className="hd-go" href={fix.main.href}>{fix.main.text}</Link>}
      {fix && fix.main?.href !== fix.times && <Link className="hd-times" href={fix.times}>Times are wrong? Correct them</Link>}
    </div>
  </dialog>
}
