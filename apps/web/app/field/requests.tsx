// PURPOSE: Shared bits of the work from home / field work screens: day wording, day chips, and the request rows.
import { Icon } from '../AppShell'
import type { FieldDay, FieldRequest, RequestStatus } from '../../../../features/attendance/field.ts'

export const KINDS_TEXT = { WFH: 'Work from home', FIELD: 'Field work' }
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
export const dayCount = (days: FieldDay[]) => { const n = days.filter(d => d.status !== 'CANCELLED').length; return `${n} ${n === 1 ? 'day' : 'days'}` }

export const STATUS: Record<RequestStatus, { text: string, cls: string }> = {
  PENDING: { text: 'Pending', cls: 'pending' }, APPROVED: { text: 'Approved', cls: 'approved' }, REJECTED: { text: 'Rejected', cls: 'rejected' },
  PARTIAL: { text: 'Partly approved', cls: 'part' }, CANCELLED: { text: 'Cancelled', cls: 'cancelled' },
}
const CHIP = { APPROVED: 'ok', PENDING: 'wait', REJECTED: 'no', CANCELLED: '' } as const

export function DayChips({ days }: { days: FieldDay[] }) {
  return <div className="dchips" style={{ marginTop: 0 }}>{days.filter(d => d.status !== 'CANCELLED').map(d =>
    <span key={d.date} className={'dchip ' + CHIP[d.status]}>{d.status === 'APPROVED' && <Icon name="check" size={12} />}{dayShort(d.date)}</span>)}</div>
}

/** The employee's own request rows: day chips per day, the Admin's message when a day was not approved, Cancel while pending. */
export function MyRequests({ requests, busy, onCancel }: { requests: FieldRequest[], busy: boolean, onCancel?: (id: string) => void }) {
  return <ul className="rq-list">{requests.map(r => {
    const skipped = r.days.filter(d => d.status === 'REJECTED').map(d => dayShort(d.date)).join(', ')
    return <li key={r.id} className="rq">
      <div className="rq-head" style={{ cursor: 'default' }}>
        <span className="tile"><Icon name={r.kind === 'FIELD' ? 'pin' : 'home'} size={18} /></span>
        <span className="who"><b>{span(r.days)}</b><small>{KINDS_TEXT[r.kind]} · {dayCount(r.days)}</small></span>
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
