'use client'
// PURPOSE: Month calendar for the apply form: tap the days wanted. Days that are off, holidays, on leave or already requested stay grey.
import { Icon } from '../AppShell'
import { useState } from 'react'
import type { DayInfo } from '../../../../features/attendance/field.ts'

const monthName = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const addMonth = (month: string, n: number) => { const d = new Date(month + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7) }

export function DayPicker({ days, picked, today, onChange, legend = 'Tap the days you need. Grey days are weekly offs, holidays, leave, past, or already requested.' }: { legend?: string, days: DayInfo[], picked: string[], today: string, onChange: (dates: string[]) => void }) {
  const [month, setMonth] = useState(today.slice(0, 7))
  const byDate = new Map(days.map(d => [d.date, d.state]))
  const first = days[0]?.date.slice(0, 7) ?? month, last = days.at(-1)?.date.slice(0, 7) ?? month
  // Monday first: Sunday is 7 so it lands in the last column.
  const lead = (new Date(month + '-01T00:00:00Z').getUTCDay() + 6) % 7
  const count = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate()
  const toggle = (date: string) => onChange(picked.includes(date) ? picked.filter(d => d !== date) : [...picked, date].sort())
  return <div>
    <div className="cal">
      <div className="cal-head">
        <button type="button" className="cal-nav" aria-label="Previous month" disabled={month <= first} onClick={() => setMonth(addMonth(month, -1))}><span style={{ display: 'grid', transform: 'rotate(180deg)' }}><Icon name="chevron" size={18} /></span></button>
        <span aria-live="polite">{monthName.format(new Date(month + '-01T00:00:00Z'))}</span>
        <button type="button" className="cal-nav" aria-label="Next month" disabled={month >= last} onClick={() => setMonth(addMonth(month, 1))}><Icon name="chevron" size={18} /></button>
      </div>
      <div className="cal-grid">
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((l, i) => <b key={i} aria-hidden="true">{l}</b>)}
        {Array.from({ length: lead }, (_, i) => <span key={'b' + i} />)}
        {Array.from({ length: count }, (_, i) => {
          const date = `${month}-${String(i + 1).padStart(2, '0')}`, state = byDate.get(date)
          const sel = picked.includes(date)
          return <button key={date} type="button" disabled={state !== 'open'} aria-pressed={sel}
            className={[sel && 'sel', date === today && 'today', state === 'holiday' && 'hol'].filter(Boolean).join(' ')}
            aria-label={new Date(date + 'T12:00:00Z').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }) + (state && state !== 'open' ? ', not available' : '')}
            onClick={() => toggle(date)}>{i + 1}</button>
        })}
      </div>
    </div>
    <p className="cal-legend">{legend}</p>
  </div>
}
