// PURPOSE: Shared bits of the work from home / field work screens: day wording, day chips, and the request rows.
import { Icon } from '../AppShell'
import type { FieldDay, FieldRequest, Portion, RequestStatus } from '../../../../features/attendance/field.ts'

export const KINDS_TEXT = { WFH: 'Work from home', FIELD: 'Field work' }
/** What the employee picks, and what everyone reads. FIRST_HALF is the morning, SECOND_HALF the afternoon. */
export const PORTION_TEXT: Record<Portion, string> = { FULL: 'Full day', FIRST_HALF: 'First half (morning)', SECOND_HALF: 'Second half (afternoon)' }
/** Mode names on the apply screen and in day chips; PORTION_LABEL is the word on a calendar tile. */
export const PORTION_CHIP: Record<Portion, string> = { FULL: 'Full day', FIRST_HALF: '1st half', SECOND_HALF: '2nd half' }
export const PORTION_LABEL: Record<Portion, string> = { FULL: 'Full', FIRST_HALF: '1st half', SECOND_HALF: '2nd half' }
/** Credits one day of this portion uses; the same rule as `creditsOf` on the server, which a screen cannot import. */
export const unitsOf = (portion: Portion) => portion === 'FULL' ? 1 : 0.5
/** "Half day", "1 day", "2.5 days". */
export const unitsText = (n: number) => n === 0.5 ? 'Half day' : `${n} ${n === 1 ? 'day' : 'days'}`
const PORTION_BRIEF: Record<Exclude<Portion, 'FULL'>, string> = { FIRST_HALF: 'Morning half', SECOND_HALF: 'Afternoon half' }
/** The half a request covers when its live days all share one; null for whole days. */
const halfOf = (days: FieldDay[]) => {
  const live = [...new Set(days.filter(d => d.status !== 'CANCELLED').map(d => d.portion))]
  return live.length === 1 && live[0] !== 'FULL' ? live[0]! : null
}
const part = (date: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IN', { ...opts, timeZone: 'Asia/Kolkata' }).format(new Date(date + 'T12:00:00+05:30'))
export const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
/** "Mon 21" */
export const dayShort = (date: string) => part(date, { weekday: 'short', day: 'numeric' }).replace(',', '')
/** "Mon, 21 Dec" */
export const dayLong = (date: string) => part(date, { weekday: 'short', day: 'numeric', month: 'short' })
/** "21 Dec", "21 – 24 Dec" or "30 Dec – 2 Jan" for the live days of a request. */
export function span(days: FieldDay[]): string {
  const live = days.filter(d => d.status !== 'CANCELLED').map(d => d.date)
  const [first, last] = [live[0] ?? days[0]!.date, live.at(-1) ?? days[0]!.date]
  const m = (d: string) => part(d, { month: 'short' }), n = (d: string) => part(d, { day: 'numeric' })
  if (first === last) return `${n(first)} ${m(first)}`
  return m(first) === m(last) ? `${n(first)} – ${n(last)} ${m(last)}` : `${n(first)} ${m(first)} – ${n(last)} ${m(last)}`
}
/** The live days of a request in credits: half days count half. */
export const dayCount = (days: FieldDay[]) => unitsText(days.filter(d => d.status !== 'CANCELLED').reduce((n, d) => n + unitsOf(d.portion), 0))
/** How big a request is, in one phrase: "3 days", or for half days the half ("First half (morning)", "Morning half × 2 days" when brief). */
export function sizeText(days: FieldDay[], brief = false): string {
  const half = halfOf(days)
  if (!half) return dayCount(days)
  const live = days.filter(d => d.status !== 'CANCELLED').length
  return (brief ? PORTION_BRIEF[half] : PORTION_TEXT[half]) + (live > 1 ? ` × ${live} days` : '')
}

const monthOf = new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' })
/** Sorted dates as "23, 24, 25 Dec · 2 Jan": days grouped under their month. */
const dateList = (days: string[]) => {
  const groups: [string, number[]][] = []
  for (const d of days) {
    const m = monthOf.format(new Date(d + 'T12:00:00Z')), last = groups.at(-1)
    if (last?.[0] === m) last[1].push(Number(d.slice(8))); else groups.push([m, [Number(d.slice(8))]])
  }
  return groups.map(([m, ds]) => `${ds.join(', ')} ${m}`).join(' · ')
}
/** What was picked on the apply calendar, for leave and work from home alike: one row per mode, then the total when there is more than one. */
export function PickSummary({ rows, over = false }: { rows: { key: string, cls: string, label: string, portion: Portion, dates: string[] }[], over?: boolean }) {
  const shown = rows.filter(r => r.dates.length), days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`
  const dates = shown.reduce((n, r) => n + r.dates.length, 0)
  if (!dates) return null
  return <table className="wfh-sum" aria-live="polite">
    <thead><tr><th scope="col">Mode</th><th scope="col">Dates</th><th scope="col">Uses</th></tr></thead>
    <tbody>{shown.map(r => <tr key={r.key} className={r.cls}><th scope="row"><i className={'wfh-dot ' + r.portion} />{r.label}</th><td>{dateList(r.dates)}</td><td>{days(r.dates.length * unitsOf(r.portion))}</td></tr>)}</tbody>
    {(shown.length > 1 || over) && <tfoot><tr className={over ? 'over' : undefined}><th scope="row">Total</th><td>{dates} {dates === 1 ? 'date' : 'dates'}</td><td>{days(shown.reduce((n, r) => n + r.dates.length * unitsOf(r.portion), 0))}</td></tr></tfoot>}
  </table>
}

export const STATUS: Record<RequestStatus, { text: string, cls: string }> = {
  PENDING: { text: 'Pending', cls: 'pending' }, APPROVED: { text: 'Approved', cls: 'approved' }, REJECTED: { text: 'Rejected', cls: 'rejected' },
  PARTIAL: { text: 'Partly approved', cls: 'part' }, CANCELLED: { text: 'Cancelled', cls: 'cancelled' },
}
const CHIP = { APPROVED: 'ok', PENDING: 'wait', REJECTED: 'no', CANCELLED: '' } as const

/** One chip per day, only when the row above (dates, size, status) does not already say it all: mixed halves or answers, or days missing in between. */
export function DayChips({ days }: { days: FieldDay[] }) {
  const live = days.filter(d => d.status !== 'CANCELLED'), mixed = new Set(live.map(d => d.portion)).size > 1
  const gaps = live.length > 0 && (Date.parse(live.at(-1)!.date) - Date.parse(live[0]!.date)) / 864e5 + 1 !== live.length
  if (!mixed && !gaps && new Set(live.map(d => d.status)).size < 2) return null
  return <div className="dchips" style={{ marginTop: 0 }}>{live.map(d =>
    <span key={d.date} className={'dchip m-' + d.portion + ' ' + CHIP[d.status]} title={PORTION_TEXT[d.portion]}>{d.status === 'APPROVED' && <Icon name="check" size={12} />}{dayShort(d.date)}
      {(d.portion !== 'FULL' || mixed) && <><i className={'wfh-dot ' + d.portion} /><span className="sr-only">{PORTION_CHIP[d.portion]}</span></>}</span>)}</div>
}

/** The employee's own request rows: day chips per day, the Admin's message when a day was not approved, Cancel while pending. */
export function MyRequests({ requests, busy, onCancel }: { requests: FieldRequest[], busy: boolean, onCancel?: (id: string) => void }) {
  return <ul className="rq-list">{requests.map(r => {
    const skipped = r.days.filter(d => d.status === 'REJECTED').map(d => dayShort(d.date)).join(', ')
    return <li key={r.id} className="rq">
      <div className="rq-head" style={{ cursor: 'default' }}>
        <span className="tile"><Icon name={r.kind === 'FIELD' ? 'pin' : 'home'} size={18} /></span>
        <span className="who"><b>{span(r.days)}</b><small>{KINDS_TEXT[r.kind]} · {sizeText(r.days)}</small></span>
        <span className={'status ' + STATUS[r.status].cls}>{STATUS[r.status].text}</span>
      </div>
      <div className="rq-body field-rq">
        <DayChips days={r.days} />
        {skipped && <p className="leave-note rejected note-rej"><b>Not approved: {skipped}</b>{r.reason}</p>}
        {onCancel && r.days.some(d => d.status === 'PENDING') && <button type="button" className="secondary" disabled={busy} onClick={() => onCancel(r.id)}>Cancel request</button>}
      </div>
    </li>
  })}</ul>
}
