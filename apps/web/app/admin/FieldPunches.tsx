'use client'
// PURPOSE: Admin home panels for work from home and field work: a link to the requests, and (Admin) review of
// location-stamped punches with their flags.
import { useEffect, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { Icon, api, cached, useAuth } from '../AppShell'
import { Avatar } from '../Avatar'
import { useOnRefresh } from '../PullToRefresh'
import type { DirectoryEntry } from '../../../../features/access/profile.ts'
import '../field/field.css'

type Punch = { punchId: string, employeeId: string, displayName: string, action: 'IN' | 'OUT', recordedAt: string, latitude: number, longitude: number, accuracyM: number, flags: string[], reviewedAt: string | null }

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const when = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const FLAGS: Record<string, string> = { STALE_FIX: 'Old location', LOW_ACCURACY: 'Low accuracy', IMPOSSIBLE_JUMP: 'Impossible jump', REPEATED_FIX: 'Same spot repeated', BROWSER_LOCATION: 'Browser location (no fake-GPS check)' }

/** `link` adds the shortcut card to the work from home page (left out where Home already has those requests). */
export function FieldPunches({ link = true }: { link?: boolean }) {
  const { token, operatorRole } = useAuth()
  const admin = operatorRole === 'ADMIN'
  const [people, setPeople] = useState<DirectoryEntry[]>(() => cached<{ people: DirectoryEntry[] }>('/api/profile/directory')?.people ?? [])
  const [punches, setPunches] = useState<Punch[]>(() => cached<{ punches: Punch[] }>(`/api/field/punches?from=${today}&to=${today}`)?.punches ?? [])
  const [from, setFrom] = useState(today), [to, setTo] = useState(today)
  const [reviewing, setReviewing] = useState(''), [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [n, setN] = useState(0)
  const reload = () => setN(v => v + 1)
  useOnRefresh(reload)

  useEffect(() => {
    if (!admin) return
    const c = new AbortController()
    Promise.all([api<{ people: DirectoryEntry[] }>('/api/profile/directory', token, { signal: c.signal }),
      api<{ punches: Punch[] }>(`/api/field/punches?from=${from}&to=${to}`, token, { signal: c.signal })])
      .then(([d, p]) => { setPeople(d.people); setPunches(p.punches) })
      .catch(() => { if (!c.signal.aborted) setError('Could not load field attendance.') })
    return () => c.abort()
  }, [token, admin, from, to, n])

  async function post(path: string, body: object) {
    setError('')
    try { await api(path, token, { method: 'POST', body: JSON.stringify(body) }); reload(); return true }
    catch { setError('That did not save. Check the details and try again.'); return false }
  }
  const review = async (e: FormEvent) => { e.preventDefault(); if (await post(`/api/field/punches/${reviewing}/review`, { note })) { setReviewing(''); setNote('') } }

  const requests = <Link href="/field" className="card quick-link">
    <Icon name="pin" size={24} />
    <span><strong>Work from home &amp; field work</strong><br />Requests and approvals</span>
    <Icon name="chevron" size={18} />
  </Link>
  if (!admin) return link ? requests : null
  return <>
    {link && requests}
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="card">
      <h2><Icon name="pin" size={20} /> Field punches</h2>
      <div className="field-form">
        <label>From<input type="date" value={from} max={to} onChange={e => e.target.value && setFrom(e.target.value)} /></label>
        <label>To<input type="date" value={to} min={from} onChange={e => e.target.value && setTo(e.target.value)} /></label>
      </div>
      {punches.length ? punches.map(p => <div key={p.punchId} className="field-row" style={{ alignItems: 'flex-start' }}>
        <Avatar name={p.displayName} photoUrl={people.find(x => x.employeeId === p.employeeId)?.photoUrl} />
        <div>
          <strong>{p.displayName}</strong>
          <span>{p.action} · {when.format(new Date(p.recordedAt))} <span className="field-tag">Field</span></span>
          <span className="muted">Accuracy {Math.round(p.accuracyM)} m · <a href={`https://www.openstreetmap.org/?mlat=${p.latitude}&mlon=${p.longitude}#map=17/${p.latitude}/${p.longitude}`} target="_blank" rel="noopener noreferrer"><Icon name="pin" size={14} /> Map</a></span>
          {p.flags.length > 0 && <span className="field-chips">{p.flags.map(f => <span key={f} className="field-chip warn">{FLAGS[f] ?? f}</span>)}</span>}
          {p.reviewedAt ? <span className="field-chip">Reviewed</span>
            : p.flags.length > 0 && (reviewing === p.punchId
              ? <form className="field-form" onSubmit={e => void review(e)}><label>Note<input value={note} maxLength={500} required onChange={e => setNote(e.target.value)} /></label><button type="submit">Save review</button></form>
              : <button type="button" className="secondary" onClick={() => { setReviewing(p.punchId); setNote('') }}>Review</button>)}
        </div>
      </div>) : <p className="muted">No field punches in this range.</p>}
    </div>
  </>
}
