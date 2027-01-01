'use client'
// PURPOSE: The month stepper and its "Monthly / Weekly" button, shared by History, the Monthly report and "My requests" on Leave and Regularize.
import { useRef, useState, type ReactNode } from 'react'
import { Icon } from './AppShell'
import './month-bar.css'

/** One list for the whole month, or the days folded by week. */
export type View = 'month' | 'week'
export const istMonth = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7)
export const monthName = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const shift = (month: string, by: number) => { const d = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1 + by, 1)); return d.toISOString().slice(0, 7) }

const VIEWS: [View, string, string][] = [['month', 'Monthly', 'The whole month in one list'], ['week', 'Weekly', 'Grouped by week']]
/** The month as one list, or by week. */
export function ViewMenu({ view, onPick }: { view: View, onPick: (view: View) => void }) {
  const [open, setOpen] = useState(false), button = useRef<HTMLButtonElement>(null)
  const close = () => { setOpen(false); button.current?.focus() }
  return <div className="rp-view" onKeyDown={e => { if (e.key === 'Escape' && open) close() }}>
    <button ref={button} type="button" className="rp-dl" aria-label={'Show: ' + VIEWS.find(v => v[0] === view)![1]} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="show" size={18} /></button>
    {open && <><div className="rp-veil" aria-hidden="true" onClick={close} />
      <div role="menu" aria-label="Show">{VIEWS.map(([key, name, hint]) => <button key={key} type="button" role="menuitemradio" aria-checked={view === key} autoFocus={view === key} onClick={() => { onPick(key); close() }}>
        <span><b>{name}</b><small>{hint}</small></span>{view === key && <Icon name="check" size={18} />}</button>)}</div></>}
  </div>
}

/** Steps from month to month, between `first` (if given) and `last` (this month unless given). Buttons that act on the month go in as children. */
export function MonthBar({ month, onMonth, first, last = istMonth(), children }: { month: string, onMonth: (month: string) => void, first?: string, last?: string, children?: ReactNode }) {
  return <div className="rp-bar">
    <div className="rp-month" role="group" aria-label="Month">
      <button type="button" aria-label="Previous month" disabled={!!first && month <= first} onClick={() => onMonth(shift(month, -1))}><Icon name="chevron" size={18} /></button>
      <strong aria-live="polite">{monthName.format(new Date(month + '-01T00:00:00Z'))}</strong>
      <button type="button" aria-label="Next month" disabled={month >= last} onClick={() => onMonth(shift(month, 1))}><Icon name="chevron" size={18} /></button>
    </div>
    <div className="rp-tools">{children}</div>
  </div>
}
