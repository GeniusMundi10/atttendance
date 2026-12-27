'use client'
// PURPOSE: Choose a person from a searchable list. Leave and Corrections use it to act for someone (yourself first), Admin access to add an admin.
import { useEffect, useId, useRef, useState } from 'react'
import { Icon, api, cached, useAuth } from './AppShell'
import type { Person } from '../../../features/access/access.ts'

type Acting = { me: Person, people: Person[] }
/** Yourself and the people you may act for (Admin: the company; reporting manager: their team); null while loading. */
export function useActing(): Acting | null {
  const { token } = useAuth()
  const [acting, setActing] = useState<Acting | null>(() => cached<Acting>('/api/profile/acting') ?? null)
  useEffect(() => {
    if (!token) return
    const c = new AbortController()
    api<Acting>('/api/profile/acting', token, { signal: c.signal }).then(setActing).catch(() => {})
    return () => c.abort()
  }, [token])
  return acting
}

const MOST = 50 // rows drawn at once; searching narrows the rest
export function PersonPicker({ label, people, value, me, placeholder = 'Choose a person', disabled, onPick }: { label: string, people: Person[], value: string, me?: string, placeholder?: string, disabled?: boolean, onPick: (employeeId: string) => void }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const button = useRef<HTMLButtonElement>(null), id = useId()
  const name = (p: Person) => p.displayName + (p.employeeId === me ? ' (you)' : '')
  const current = people.find(p => p.employeeId === value), needle = query.trim().toLowerCase()
  const found = people.filter(p => (p.displayName + ' ' + p.employeeCode).toLowerCase().includes(needle))
  const close = () => { setOpen(false); setQuery(''); button.current?.focus() }
  return <div className="pp" onKeyDown={e => { if (e.key === 'Escape' && open) { e.stopPropagation(); close() } }}>
    <span id={id + 'l'} className="pp-label">{label}</span>
    <button ref={button} type="button" className="pp-current" disabled={disabled} aria-expanded={open} aria-labelledby={`${id}l ${id}v`} onClick={() => open ? close() : setOpen(true)}>
      <span id={id + 'v'} className={current ? undefined : 'muted'}>{current ? name(current) : placeholder}</span><Icon name="down" size={16} /></button>
    {open && <div className="pp-panel">
      <label className="search"><Icon name="search" size={18} /><input type="search" autoFocus placeholder="Search name or ID" aria-label="Search people" value={query} onChange={e => setQuery(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (found.length === 1) { onPick(found[0]!.employeeId); close() } } }} /></label>
      <ul>{found.slice(0, MOST).map(p => <li key={p.employeeId}><button type="button" aria-pressed={p.employeeId === value} onClick={() => { onPick(p.employeeId); close() }}>
        <b>{name(p)}</b><small>{p.employeeCode}</small></button></li>)}</ul>
      {!found.length && <p className="muted small">Nobody matches.</p>}
      {found.length > MOST && <p className="muted small">Type a name to see the other {found.length - MOST}.</p>}
    </div>}
  </div>
}
