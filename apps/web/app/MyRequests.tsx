'use client'
// PURPOSE: "My requests" on Leave and Regularize: one line per request (days, what, answer) for a month, in one list or by week. A line opens to its reason, the answer and what can still be done.
import { useState, type ReactNode } from 'react'
import { Icon } from './AppShell'
import { addDays, monday, weekTitle } from './dates'
import { MonthBar, ViewMenu, istMonth, monthName, type View } from './MonthBar'

/** `date` is the request's first day: it decides the month and the week the line is in. */
export type OwnRequest = { id: string, date: string, when: string, what: string, status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED', body: ReactNode }
const STATUS = { PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected', CANCELLED: 'Cancelled' }

/** `month` is '' until someone picks one: this month then, or the latest one with a request when this month has none. */
export function MyRequests({ rows, month, onMonth }: { rows: OwnRequest[], month: string, onMonth: (month: string) => void }) {
  const [view, setView] = useState<View>('month')
  if (!rows.length) return null
  const now = istMonth(), months = rows.map(r => r.date.slice(0, 7)).sort(), last = months.at(-1)!
  const shown = month || (months.includes(now) ? now : last)
  const list = rows.filter(r => r.date.startsWith(shown)).sort((a, b) => b.date.localeCompare(a.date))
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
  const lines = (items: OwnRequest[]) => <ul className="mr-list">{items.map(r => <li key={r.id}><details>
    <summary><span><b>{r.when}</b> · {r.what}</span><b className={'mr-' + r.status.toLowerCase()}>{STATUS[r.status]}</b><Icon name="chevron" size={14} /></summary>
    <div className="rq-body">{r.body}</div></details></li>)}</ul>
  return <div className="rq-slim mine">
    <h2 className="mr-title">My requests</h2>
    <MonthBar month={shown} onMonth={onMonth} first={months[0]! < now ? months[0] : now} last={last > now ? last : now}><ViewMenu view={view} onPick={setView} /></MonthBar>
    {!list.length ? <p className="mr-none">No requests in {monthName.format(new Date(shown + '-01T00:00:00Z'))}.</p> : view === 'month' ? lines(list)
      : [...new Set(list.map(r => monday(r.date)))].map((start, i) => {
        // A week is named by its own days inside the month: a list of requests has gaps.
        const end = addDays(start, 6), monthEnd = addDays(new Date(Date.UTC(+shown.slice(0, 4), +shown.slice(5), 1)).toISOString().slice(0, 10), -1)
        return <details key={start} className="mr-week" open={i === 0}><summary><span>{weekTitle(start < shown + '-01' ? shown + '-01' : start, end > monthEnd ? monthEnd : end, today)}</span><Icon name="chevron" size={16} /></summary>
          {lines(list.filter(r => monday(r.date) === start))}</details> })}
  </div>
}
