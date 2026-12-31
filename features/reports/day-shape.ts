// PURPOSE: How a day of the month report is drawn in History and the Monthly report: plain words, coloured parts of a bar (a full bar is a full day),
// what can still be done about it, and a whole month as a strip. Also runs in the browser, so it imports types only.
import type { DayLeave, ReportDay } from './report.ts'

/** A coloured part of the bar, in percent of the shift. What no part covers is time missing. */
export type Part = { kind: 'work' | 'paid' | 'unpaid' | 'wait', from: number, to: number }
export type Shape = {
  label: string, why: string, bad: boolean, parts: Part[]
  /** Shares of the day, adding up to 1 on a finished working day. */
  worked: number, leave: number, absent: number
  /** Minutes missing at the start and at the end of the shift. */
  gap: [number, number]
}
export type Fix = { text: string, href: string }

const HALF_LEAVE = { FIRST_HALF: 'First half', SECOND_HALF: 'Second half' }
const SHORT_MAX = 120, SHORT_MONTH = 480
const clock = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))
const ist = (iso: string) => Math.floor(((Date.parse(iso) + 330 * 60000) % 86400000) / 60000)
const hhmm = (minutes: number) => String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0')
/** 75 → "1h 15m", 45 → "45m". */
export const span = (m: number) => [m >= 60 && Math.floor(m / 60) + 'h', (m % 60 > 0 || m === 0) && (m % 60) + 'm'].filter(Boolean).join(' ')
const say = (minutes: number) => `${Math.floor(minutes / 60) % 12 || 12}:${String(minutes % 60).padStart(2, '0')} ${minutes < 720 ? 'am' : 'pm'}`

/** `now` is today's time in minutes, for a day still in progress. */
export function dayShape(d: ReportDay, now = 0): Shape {
  const start = clock(d.shiftStart ?? '09:30'), full = d.requiredMinutes || 540
  const pct = (m: number) => Math.min(100, Math.max(0, m / full * 100))
  const inAt = d.in ? ist(d.in) : null, outAt = d.out ? ist(d.out) : null
  const none: Shape = { label: '', why: '', bad: false, parts: [], worked: 0, leave: 0, absent: 0, gap: [0, 0] }
  const [approved, waiting] = [d.leaves.filter(l => !l.pending), d.leaves.filter(l => l.pending)]
  const tone = (type: string) => type === 'UNPAID' ? 'unpaid' as const : 'paid' as const
  const side = (portion: string): [number, number] => portion === 'FIRST_HALF' ? [0, 50] : portion === 'SECOND_HALF' ? [50, 100] : [0, 100]
  const whole = (kind: Part['kind'], portion = 'FULL'): Part => ({ kind, from: side(portion)[0], to: side(portion)[1] })
  const short = (l: { hours: number | null, start: string | null }, kind: Part['kind'], endGap: number): Part => {
    const size = pct((l.hours ?? 0) * 60), from = Math.min(l.start ? pct(clock(l.start) - start) : 0, 100 - pct(endGap) - size)
    return { kind, from: Math.max(0, from), to: Math.max(0, from) + size }
  }
  const wait = waiting.map(l => l.type === 'SHORT' ? short(l, 'wait', 0) : whole('wait', l.portion))
  const done = (s: Partial<Shape>): Shape => ({ ...none, ...s, parts: [...s.parts ?? [], ...wait] })

  switch (d.status) {
    case 'PAID_LEAVE': return done({ label: 'Paid leave', parts: [whole('paid')], leave: 1 })
    case 'UNPAID_LEAVE': return done({ label: 'Unpaid leave', parts: [whole('unpaid')], leave: 1 })
    case 'OPTIONAL_HOLIDAY': return done({ label: 'Optional holiday', parts: [whole('paid')], leave: 1 })
    case 'MIXED_LEAVE': {
      const first = approved.find(l => l.portion === 'FIRST_HALF')?.type === 'UNPAID' ? 'unpaid' as const : 'paid' as const, second = first === 'paid' ? 'unpaid' as const : 'paid' as const
      return done({ label: `Half ${first} · half ${second}`, parts: [whole(first, 'FIRST_HALF'), whole(second, 'SECOND_HALF')], leave: 1 })
    }
    case 'ABSENT': return done({ label: 'Absent', why: 'No check-in and no leave, so the day counts as absent.', bad: true, absent: 1 })
    case 'MISSED_PUNCH': return done({ label: d.in ? 'No check-out' : 'No check-in', why: 'The day counts as absent until this is regularized.', bad: true, absent: 1,
      parts: [d.in ? { kind: 'work', from: 0, to: 4 } : { kind: 'work', from: 96, to: 100 }] })
    case 'TODAY': { const from = pct((inAt ?? 0) - start)
      return done({ label: inAt === null ? 'Not in yet' : 'Checked in', parts: inAt === null ? [] : [{ kind: 'work', from, to: Math.max(from + 4, pct(now - start)) }] }) }
    case 'HALF_PAID_LEAVE': case 'HALF_UNPAID_LEAVE': {
      const l = approved.find(x => x.portion !== 'FULL'), portion = l?.portion === 'SECOND_HALF' ? 'SECOND_HALF' : 'FIRST_HALF'
      const other = portion === 'FIRST_HALF' ? 'SECOND_HALF' : 'FIRST_HALF', missed = d.absentDays > (l?.type === 'UNPAID' ? 0.5 : 0)
      const size = missed ? Math.min(45, pct(d.workedMinutes ?? 0)) : 50
      // A late arrival still counts towards the late cut, so the day must say it.
      const behind = d.late && inAt !== null ? Math.max(0, inAt - start) : 0, from = side(other)[0] + Math.min(45, pct(behind))
      return done({ label: `Half ${l?.type === 'UNPAID' ? 'unpaid' : 'paid'} leave` + (behind ? ` · late ${span(behind)}` : ''), bad: missed,
        why: missed ? `Not enough hours in the ${HALF_LEAVE[other].toLowerCase()}, so only the leave counts.` : '',
        parts: [whole(tone(l?.type ?? 'PAID'), portion), ...size ? [{ kind: 'work' as const, from, to: side(other)[0] + size }] : []], worked: missed ? 0 : 0.5, leave: 0.5, absent: missed ? 0.5 : 0 })
    }
    case 'HALF_DAY': {
      const half = missedHalf(d), size = Math.min(50, pct(d.workedMinutes ?? 0))
      return done({ label: 'Half day', bad: true, worked: 0.5, absent: 0.5,
        why: half === 'FIRST_HALF' ? `Came in at ${say(inAt!)}, so it counts as a half day.` : `Left at ${say(outAt!)}, so it counts as a half day.`,
        parts: [half === 'FIRST_HALF' ? { kind: 'work', from: 100 - size, to: 100 } : { kind: 'work', from: 0, to: size }] })
    }
    case 'PRESENT': case 'SHORT_HOURS': {
      const l = approved.find(x => x.type === 'SHORT'), cover = (l?.hours ?? 0) * 60, atStart = !!l && (!l.start || clock(l.start) <= start), covers = atStart && !d.late
      const missing = d.shortHours ? Math.max(0, full - (d.workedMinutes ?? 0) - cover) : 0, behind = Math.max(0, (inAt ?? start) - start - (covers ? cover : 0))
      const first = d.late ? behind : Math.min(missing, behind), last = Math.max(0, missing - first)
      const early = outAt !== null && outAt < start + full
      const text = [first > 0 && (d.late ? `Late ${span(first)}` : `Worked ${span(first)} less`), last > 0 && (early ? `${first ? 'left' : 'Left'} ${span(last)} early` : `${first ? 'worked' : 'Worked'} ${span(last)} less`)].filter(Boolean).join(' · ')
      return done({ label: text || (l ? `Short leave ${span(Math.round(cover))}` : 'Full day'), worked: 1, gap: [first, last],
        parts: [{ kind: 'work', from: pct(first + (covers ? cover : 0)), to: 100 - pct(last) }, ...l ? [short(l, 'paid', last)] : []] })
    }
  }
  return none
}

/** One column of the month strip: percent worked, on paid leave, on unpaid leave. All zero is an absent day; null is a day off or not reached. */
export type Column = [number, number, number] | null
export type MonthMarks = { strip: Column[], worked: number, leave: number, absent: number }
export function monthMarks(days: ReportDay[], today: string, now = 0): MonthMarks {
  const out: MonthMarks = { strip: [], worked: 0, leave: 0, absent: 0 }
  for (const d of days) {
    const s = d.date <= today ? dayShape(d, now) : null
    const size = (kind: Part['kind']) => Math.round((s?.parts ?? []).reduce((n, p) => p.kind === kind ? n + p.to - p.from : n, 0))
    const paid = size('paid'), unpaid = size('unpaid'), work = Math.min(size('work'), 100 - paid - unpaid)
    out.strip.push(!s || !s.label || (d.status === 'TODAY' && !work) ? null : s.absent === 1 ? [0, 0, 0] : [work, paid, unpaid])
    if (s) { out.worked += s.worked; out.leave += s.leave; out.absent += s.absent }
  }
  return out
}

/** Work done on a weekly off or holiday, on the same bar as a working day. */
export function offParts(d: ReportDay): Part[] {
  if (!d.in || !d.out) return []
  const start = clock(d.shiftStart ?? '09:30'), full = d.requiredMinutes || 540, pct = (iso: string) => Math.min(100, Math.max(0, (ist(iso) - start) / full * 100))
  return [{ kind: 'work', from: pct(d.in), to: pct(d.out) }]
}

/** Leave on a day in words: "Short leave, 5:20 pm to 6:30 pm", "Paid leave, first half". */
export function leaveText(l: DayLeave): string {
  const minutes = Math.round((l.hours ?? 0) * 60)
  if (l.type === 'SHORT') return 'Short leave' + (l.start ? `, ${say(clock(l.start))} to ${say(clock(l.start) + minutes)}` : ' ' + span(minutes))
  return { PAID: 'Paid leave', UNPAID: 'Leave without pay', OPTIONAL: 'Optional holiday' }[l.type] + (l.portion === 'FULL' ? '' : ', ' + HALF_LEAVE[l.portion].toLowerCase())
}

/** With no leave the app only knows the times: in after noon means the first half was missed, otherwise the second. */
const missedHalf = (d: ReportDay) => d.in && ist(d.in) >= 720 ? 'FIRST_HALF' as const : 'SECOND_HALF' as const

/** What can still be done about a past day: `main` is the one button, `times` the smaller "Times are wrong?" link. */
export function dayFix(d: ReportDay, o: { leaveFrom: string, shortUsed: number, away?: boolean }): { main: Fix | null, times: string } {
  const times = '/corrections?' + new URLSearchParams({ date: d.date, in: d.in ? hhmm(ist(d.in)) : '', out: d.out ? hhmm(ist(d.out)) : '' })
  const leave = (text: string, more: Record<string, string> = {}): Fix => ({ text, href: '/leave?' + new URLSearchParams({ date: d.date, ...more }) })
  const half = (portion: 'FIRST_HALF' | 'SECOND_HALF') => leave(`Apply leave for ${HALF_LEAVE[portion].toLowerCase()}`, { type: 'PAID', portion })
  // On an approved work from home or field day (`away`) only the times can be missing, so leave is never the answer.
  if (d.status === 'MISSED_PUNCH' || (o.away && d.status === 'ABSENT')) return { main: { text: 'Regularize this day', href: times }, times }
  if (o.away) return { main: null, times }
  // Leave goes back to the 1st of last month. Short leave shares a day with nothing, and there is one a day.
  if (d.date < o.leaveFrom || d.leaves.some(l => l.portion === 'FULL')) return { main: null, times }
  if (d.status === 'ABSENT') return { main: leave('Apply leave'), times }
  if (d.status === 'HALF_DAY') return { main: half(missedHalf(d)), times }
  if (d.leaves.length) return { main: d.leaves.length === 1 && dayShape(d).absent ? half(d.leaves[0]!.portion === 'FIRST_HALF' ? 'SECOND_HALF' : 'FIRST_HALF') : null, times }
  const [first, last] = dayShape(d).gap
  // More than 2 h missing on one side: only half-day leave covers that.
  if (Math.max(first, last) > SHORT_MAX) return { main: half(first >= last ? 'FIRST_HALF' : 'SECOND_HALF'), times }
  // Short leave never covers a late arrival, and a person's own cannot start before their check-in: it is offered only for the time after check-out.
  if (!last) return { main: null, times }
  if (o.shortUsed + last > SHORT_MONTH) return { main: half('SECOND_HALF'), times }
  const from = ist(d.out!), to = from + last
  return { main: leave(`Cover ${say(from)} to ${say(to)} with short leave`, { type: 'SHORT', start: hhmm(from), end: hhmm(to) }), times }
}
