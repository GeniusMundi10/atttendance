'use client'
// PURPOSE: The Present list of the Admin digest, split into Office and Work from home: a count per place, each opening to its people.
import { useState, type CSSProperties } from 'react'
import { Icon } from '../AppShell'
import { Avatar, DEPARTMENT_LABELS } from '../Avatar'
import { PORTION_TEXT } from '../field/requests'
import type { Halves, Marks } from '../field/marks'
import type { Department, DirectoryEntry } from '../../../../features/access/profile.ts'
import { splitPresent, type Place, type PlaceRow, type Row } from './digest'

const PLACES: { key: Place, label: string, icon: 'users' | 'home' }[] = [
  { key: 'office', label: 'Office', icon: 'users' }, { key: 'wfh', label: 'Work from home', icon: 'home' },
]
const SHOWN = 6

export function PresentBreakdown({ rows, today, marks, halves, dir, stamp }: { rows: Row[], today: string, marks: Marks, halves: Halves, dir: Record<string, DirectoryEntry>, stamp: (iso: string) => string }) {
  const [open, setOpen] = useState<Place | null>('office')
  const [expanded, setExpanded] = useState<Set<Place>>(() => new Set())
  const split = splitPresent(rows, today, marks, halves)
  const toggleAll = (place: Place) => setExpanded(current => { const next = new Set(current); if (!next.delete(place)) next.add(place); return next })

  const person = (r: PlaceRow, index: number) => {
    const entry = dir[r.employeeId]
    const sub = [r.field && 'Field work', r.half && PORTION_TEXT[r.half], entry?.department && DEPARTMENT_LABELS[entry.department as Department], entry?.jobTitle].filter(Boolean).join(' · ')
    return <li key={r.employeeId} style={{ '--i': index } as CSSProperties}>
      <Avatar name={r.name} photoUrl={entry?.photoUrl} size={30} />
      <span className="who"><b>{r.name}</b>{sub && <small>{sub}</small>}</span>
      <span className="when"><b>{r.at ? stamp(r.at) : '—'}</b><em className="pill in">On time</em></span>
    </li>
  }

  return <div className="place-list">{PLACES.map(({ key, label, icon }) => {
    const list = split[key]
    const isOpen = open === key
    const all = expanded.has(key)
    const visible = all ? list : list.slice(0, SHOWN)
    return <section key={key} className="place">
      <button type="button" className="place-head" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : key)}>
        <span className="tile"><Icon name={icon} size={18} /></span>
        <span className="who"><b>{label}</b><small>{list.length === 1 ? '1 employee' : `${list.length} employees`}</small></span>
        <span key={list.length} className="place-count">{list.length}</span>
        <span className="chev" style={{ transform: isOpen ? 'rotate(180deg)' : undefined }}><Icon name="down" size={16} /></span>
      </button>
      <div className={'fold' + (isOpen ? ' open' : '')} inert={!isOpen}><div>
        {list.length === 0 ? <p className="muted place-none">Nobody here.</p> : <ul className="people-rows">
          {visible.map(person)}
          {list.length > SHOWN && <li className="more"><button type="button" onClick={() => toggleAll(key)}>{all ? 'Show less' : `Show ${list.length - SHOWN} more`}</button></li>}
        </ul>}
      </div></div>
    </section>
  })}</div>
}
