'use client'
// PURPOSE: Month calendar for the apply forms (work from home, leave): tap a day to give it the chosen mode; each picked day shows its mode
// by a solid (full day) or light (half day) tile and a word. Days that are off, holidays, on leave or already requested stay grey.
import { Icon } from '../AppShell'
import { useState, type ReactNode } from 'react'
import type { Portion } from '../../../../features/attendance/field.ts'
import { PORTION_CHIP, PORTION_LABEL } from './requests'

const monthName = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const addMonth = (month: string, n: number) => { const d = new Date(month + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7) }

type Look = { cls: string, label: string, name: string }
const portionLook = (p: string): Look => ({ cls: 'm-' + p + (p === 'FULL' ? '' : ' half'), label: PORTION_LABEL[p as Portion], name: PORTION_CHIP[p as Portion] })

/** `look` gives a mode its colour class, tile word and spoken name (default: the three day portions). `start` is the month shown first; `onMonth` reports a change of month, `foot` sits under the days (a colour key). */
export function DayPicker<M extends string>({ days, picked, mode, today, start = today, look = portionLook, foot, onMonth, onChange }: { days: { date: string, state: string }[], picked: Record<string, M>, mode: M, today: string, start?: string, look?: (mode: M, date: string) => Look, foot?: ReactNode, onMonth?: (month: string) => void, onChange: (picked: Record<string, M>) => void }) {
  const [month, setMonth] = useState(start.slice(0, 7))
  const go = (n: number) => { const next = addMonth(month, n); setMonth(next); onMonth?.(next) }
  const byDate = new Map(days.map(d => [d.date, d.state]))
  const first = days[0]?.date.slice(0, 7) ?? month, last = days.at(-1)?.date.slice(0, 7) ?? month
  // Monday first: Sunday is 7 so it lands in the last column.
  const lead = (new Date(month + '-01T00:00:00Z').getUTCDay() + 6) % 7
  const count = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate()
  // Not picked: take the current mode. Picked in the same mode: remove. Picked in another mode: switch to the current one.
  const tap = (date: string) => {
    const { [date]: was, ...rest } = picked
    onChange((was === mode ? rest : { ...rest, [date]: mode }) as Record<string, M>)
  }
  return <div>
    <div className="cal">
      <div className="cal-head">
        <button type="button" className="cal-nav" aria-label="Previous month" disabled={month <= first} onClick={() => go(-1)}><span style={{ display: 'grid', transform: 'rotate(180deg)' }}><Icon name="chevron" size={18} /></span></button>
        <span aria-live="polite">{monthName.format(new Date(month + '-01T00:00:00Z'))}</span>
        <button type="button" className="cal-nav" aria-label="Next month" disabled={month >= last} onClick={() => go(1)}><Icon name="chevron" size={18} /></button>
      </div>
      <div className="cal-grid">
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((l, i) => <b key={i} aria-hidden="true">{l}</b>)}
        {Array.from({ length: lead }, (_, i) => <span key={'b' + i} />)}
        {Array.from({ length: count }, (_, i) => {
          const date = `${month}-${String(i + 1).padStart(2, '0')}`, state = byDate.get(date)
          const sel = picked[date]
          return <button key={date} type="button" disabled={state !== 'open'} aria-pressed={!!sel}
            className={[sel && 'sel ' + look(sel, date).cls, date === today && 'today', state === 'holiday' && 'hol'].filter(Boolean).join(' ')}
            aria-label={new Date(date + 'T12:00:00Z').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }) + (sel ? ', ' + look(sel, date).name.toLowerCase() : '') + (state && state !== 'open' ? ', not available' : '')}
            onClick={() => tap(date)}>{sel && <i className="cal-mode" aria-hidden="true">{look(sel, date).label}</i>}{i + 1}</button>
        })}
      </div>
      {foot}
    </div>
  </div>
}
