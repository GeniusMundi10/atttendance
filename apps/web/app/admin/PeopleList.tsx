'use client'
// PURPOSE: Searchable, paged list of employees for Admin (a reporting manager's own people); each row opens that person's page.
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Icon, api, cached, useAuth } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import { Avatar, DEPARTMENT_LABELS } from '../Avatar'
import { FieldTag, useFieldMarks } from '../field/marks'
import { type EmployeeRow } from './people-types'
import './people.css'

export const ROLE = { ADMIN: 'Admin', HR: 'HR', MANAGER: 'Manager' }
const STATUSES = [['active', 'Active'], ['inactive', 'Inactive'], ['all', 'All']] as const

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())

export function PeopleList() {
  const { token, manager } = useAuth()
  const { marks, halves } = useFieldMarks(today)
  const [input, setInput] = useState('')
  const [q, setQ] = useState('')
  const [status, setStatus] = useState<'active' | 'inactive' | 'all'>('active')
  const [department, setDepartment] = useState('')
  const [filters, setFilters] = useState(false)
  // The default list (no search, Active, every department) comes back from memory on a revisit.
  const first = cached<{ employees: EmployeeRow[], total: number }>('/api/employees-admin/?' + new URLSearchParams({ q: '', status: 'active', department: '', offset: '0' }))
  const [rows, setRows] = useState<EmployeeRow[] | null>(first?.employees ?? null)
  const [total, setTotal] = useState(first?.total ?? 0)
  const [message, setMessage] = useState('')
  const [n, setN] = useState(0)
  useEffect(() => { const t = setTimeout(() => setQ(input.trim()), 300); return () => clearTimeout(t) }, [input])
  const url = useCallback((offset: number) => '/api/employees-admin/?' + new URLSearchParams({ q, status, department, offset: String(offset) }), [q, status, department])
  useEffect(() => {
    const c = new AbortController()
    api<{ employees: EmployeeRow[], total: number }>(url(0), token, { signal: c.signal })
      .then(r => { setRows(r.employees); setTotal(r.total); setMessage('') })
      .catch(() => { if (!c.signal.aborted) setMessage('Could not load people. Pull down to try again.') })
    return () => c.abort()
  }, [url, token, n])
  useOnRefresh(() => setN(v => v + 1))
  async function more() {
    try { const r = await api<{ employees: EmployeeRow[], total: number }>(url(rows?.length ?? 0), token); setRows(c => [...(c ?? []), ...r.employees]); setTotal(r.total) }
    catch { setMessage('Could not load more people.') }
  }

  return <div className="card">
    {!manager && <h2>People</h2>}
    <div className="pl-controls">
      <div className="pl-top"><label className="search"><Icon name="search" size={18} /><input type="search" placeholder="Search name, code, email or number" aria-label="Search people" value={input} onChange={e => setInput(e.target.value)} /></label>
        <button type="button" className={'pl-filter' + (status !== 'active' || department ? ' on' : '')} aria-label="Filters" aria-expanded={filters} onClick={() => setFilters(f => !f)}><Icon name="filter" size={18} /></button></div>
      {filters && <>
      {!manager && <div className="segmented" role="group" aria-label="Status">
        {STATUSES.map(([key, label]) => <button key={key} type="button" aria-pressed={status === key} className={status === key ? 'on' : undefined} onClick={() => setStatus(key)}>{label}</button>)}
      </div>}
      <select aria-label="Department" value={department} onChange={e => setDepartment(e.target.value)}>
        <option value="">All departments</option>
        {Object.entries(DEPARTMENT_LABELS).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
      </select></>}
    </div>
    {message && <p className="form-error" role="alert">{message}</p>}
    {rows && <p className="muted small">{total} {total === 1 ? 'person' : 'people'}</p>}
    {rows && (rows.length ? <ul className="pl-list">{rows.map(p => <li key={p.employeeId}>
      <Link href={'/admin/employee?id=' + encodeURIComponent(p.employeeId)}>
        <Avatar name={p.displayName} photoUrl={p.photoUrl} />
        <span className="who"><b>{p.displayName}<FieldTag kind={marks[p.employeeId]?.[today]} half={halves[p.employeeId]?.[today]} /></b><small>{p.employeeCode}{(p.department || p.jobTitle) && ' · ' + [p.department && DEPARTMENT_LABELS[p.department], p.jobTitle].filter(Boolean).join(' · ')}</small></span>
        {p.role && <span className="chip">{ROLE[p.role]}</span>}{!p.active && <span className="chip warn">Inactive</span>}<Icon name="chevron" size={14} />
      </Link></li>)}</ul> : <p className="muted empty">No one matches.</p>)}
    {rows && rows.length < total && <button type="button" className="secondary pl-more" onClick={() => void more()}>Show more</button>}
  </div>
}
