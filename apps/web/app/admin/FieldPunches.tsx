'use client'
// PURPOSE: Admin panels for field attendance: grant or revoke access, and review field punches with their location flags.
import { useEffect, useState, type FormEvent } from 'react'
import { ApiError, Icon, api, cached, useAuth } from '../AppShell'
import { Avatar } from '../Avatar'
import { dayRange } from '../dates'
import { useOnRefresh } from '../PullToRefresh'
import type { DirectoryEntry } from '../../../../features/access/profile.ts'
import '../field/field.css'

type Grant = { id: string, employeeId: string, displayName: string, startsOn: string, endsOn: string }
type Punch = { punchId: string, employeeId: string, displayName: string, action: 'IN' | 'OUT', recordedAt: string, latitude: number, longitude: number, accuracyM: number, flags: string[], reviewedAt: string | null }

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const when = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const FLAGS: Record<string, string> = { STALE_FIX: 'Old location', LOW_ACCURACY: 'Low accuracy', IMPOSSIBLE_JUMP: 'Impossible jump', REPEATED_FIX: 'Same spot repeated', BROWSER_LOCATION: 'Browser location (no fake-GPS check)' }

export function FieldPunches() {
  const { token } = useAuth()
  const [grants, setGrants] = useState<Grant[] | null>(() => cached<{ grants: Grant[] }>('/api/field/grants')?.grants ?? null)
  const [people, setPeople] = useState<DirectoryEntry[]>(() => cached<{ people: DirectoryEntry[] }>('/api/profile/directory')?.people ?? [])
  const [punches, setPunches] = useState<Punch[]>(() => cached<{ punches: Punch[] }>(`/api/field/punches?from=${today}&to=${today}`)?.punches ?? [])
  const [from, setFrom] = useState(today), [to, setTo] = useState(today)
  const [who, setWho] = useState(''), [starts, setStarts] = useState(today), [ends, setEnds] = useState(today)
  const [reviewing, setReviewing] = useState(''), [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [n, setN] = useState(0)
  const reload = () => setN(v => v + 1)
  useOnRefresh(reload)

  useEffect(() => {
    const c = new AbortController()
    api<{ grants: Grant[] }>('/api/field/grants', token, { signal: c.signal }).then(g => {
      setGrants(g.grants)
      return Promise.all([api<{ people: DirectoryEntry[] }>('/api/profile/directory', token, { signal: c.signal }),
        api<{ punches: Punch[] }>(`/api/field/punches?from=${from}&to=${to}`, token, { signal: c.signal })])
    }).then(([d, p]) => { setPeople(d.people); setPunches(p.punches) })
      .catch(e => { if (!c.signal.aborted && !(e instanceof ApiError && e.code === 'access_denied')) setError('Could not load field attendance.') })
    return () => c.abort()
  }, [token, from, to, n])

  async function post(path: string, body: object) {
    setError('')
    try { await api(path, token, { method: 'POST', body: JSON.stringify(body) }); reload(); return true }
    catch { setError('That did not save. Check the details and try again.'); return false }
  }
  const grant = (e: FormEvent) => { e.preventDefault(); if (who) void post('/api/field/grants', { employeeId: who, startsOn: starts, endsOn: ends }) }
  const review = async (e: FormEvent) => { e.preventDefault(); if (await post(`/api/field/punches/${reviewing}/review`, { note })) { setReviewing(''); setNote('') } }

  if (grants === null) return null // non-admin (403) or still loading: nothing to show
  return <>
    <div className="card">
      <h2><Icon name="pin" size={20} /> Field access</h2>
      {grants.length ? grants.map(g => <div key={g.id} className="field-row">
        <div><strong>{g.displayName}</strong><span className="muted">{dayRange(g.startsOn, g.endsOn)}</span></div>
        <button type="button" className="secondary" onClick={() => void post(`/api/field/grants/${g.id}/revoke`, {})}>Revoke</button>
      </div>) : <p className="muted">No active field access.</p>}
      <form className="field-form" onSubmit={grant}>
        <label>Employee<select value={who} onChange={e => setWho(e.target.value)} required><option value="">Choose</option>
          {people.map(p => <option key={p.employeeId} value={p.employeeId}>{p.displayName}</option>)}</select></label>
        <label>From<input type="date" value={starts} onChange={e => setStarts(e.target.value)} required /></label>
        <label>To<input type="date" value={ends} min={starts} onChange={e => setEnds(e.target.value)} required /></label>
        <button type="submit">Grant</button>
      </form>
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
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
