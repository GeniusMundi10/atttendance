// PURPOSE: The words and the screen of a notification, as sent to the phone.
export type Topic = 'leave' | 'correction' | 'wfh' | 'field'
export type Event = 'REQUEST' | 'APPROVED' | 'REJECTED' | 'CHANGED' | 'CANCELLED'
export type Notice = { topic: Topic, event: Event, person: string, dates: string[] }

const ASKS: Record<Topic, string> = { leave: 'asked for leave', correction: 'asked for an attendance correction', wfh: 'asked to work from home', field: 'asked for field work' }
const YOURS: Record<Topic, string> = { leave: 'Your leave', correction: 'Your attendance correction', wfh: 'Your work from home', field: 'Your field work' }
const DONE: Record<Exclude<Event, 'REQUEST' | 'CANCELLED'>, string> = { APPROVED: 'is approved', REJECTED: 'is not approved', CHANGED: 'was changed' }
const day = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })

export function noticeText(n: Notice): { title: string, body: string } {
  const [first, ...rest] = n.dates
  return { title: n.event === 'REQUEST' ? `${n.person} ${ASKS[n.topic]}` : n.event === 'CANCELLED' ? `${n.person} cancelled their leave` : `${YOURS[n.topic]} ${DONE[n.event]}`,
    body: first ? day.format(new Date(first + 'T00:00:00Z')) + (rest.length ? ` and ${rest.length} more ${rest.length === 1 ? 'day' : 'days'}` : '') : '' }
}
export const noticeLink = (n: Pick<Notice, 'topic' | 'event'>) => n.event === 'REQUEST' || n.event === 'CANCELLED' ? '/team' : n.topic === 'leave' ? '/leave' : n.topic === 'correction' ? '/corrections' : '/field'
