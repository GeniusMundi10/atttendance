'use client'
// PURPOSE: HR/Admin document tools: pending review queue, any employee's files, and which document types are required.
import { useCallback, useEffect, useState } from 'react'
import { api, useAuth } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import Documents, { ViewButton, docError, shortDate } from '../profile/Documents'
import type { DocumentType, ReviewDocument } from '../../../../features/documents/documents.ts'
import type { DirectoryEntry } from '../../../../features/access/profile.ts'
import '../profile/documents.css'

export function DocumentsReview() {
  const { token } = useAuth()
  const [queue, setQueue] = useState<ReviewDocument[]>([])
  const [types, setTypes] = useState<DocumentType[]>([])
  const [people, setPeople] = useState<DirectoryEntry[]>([])
  const [picked, setPicked] = useState('')
  const [rejecting, setRejecting] = useState('')
  const [reason, setReason] = useState('')
  const [message, setMessage] = useState('')
  const load = useCallback(() => Promise.all([
    api<{ documents: ReviewDocument[] }>('/api/documents/review', token),
    api<{ types: DocumentType[] }>('/api/documents/types', token),
    api<{ people: DirectoryEntry[] }>('/api/profile/directory', token),
  ]).then(([r, t, p]) => { setQueue(r.documents); setTypes(t.types); setPeople(p.people) }).catch(e => setMessage(docError(e))), [token])
  useEffect(() => { void load() }, [load])
  useOnRefresh(() => { void load() })
  const labelOf = (code: string) => types.find(t => t.code === code)?.label ?? code

  async function decide(id: string, status: 'VERIFIED' | 'REJECTED') {
    setMessage('')
    try {
      await api('/api/documents/' + id + '/decision', token, { method: 'POST', body: JSON.stringify({ status, reason: status === 'REJECTED' ? reason.trim() : undefined }) })
      setRejecting(''); setReason(''); await load()
    } catch (e) { setMessage(docError(e)) }
  }
  async function toggle(code: string, required: boolean) {
    setMessage('')
    try { await api('/api/documents/types/' + encodeURIComponent(code), token, { method: 'POST', body: JSON.stringify({ required }) }); await load() }
    catch (e) { setMessage(docError(e)) }
  }

  return <>
    {message && <p className="form-error" role="alert">{message}</p>}
    <div className="card">
      <h2>Documents to review</h2>
      {!queue.length ? <p className="muted">Nothing waiting.</p> : queue.map(d => <div className="doc-row" key={d.id}>
        <div className="doc-head"><strong>{d.displayName}</strong><span className="muted">{labelOf(d.type)} · {shortDate(d.createdAt)}</span></div>
        <div className="doc-actions">
          <ViewButton id={d.id} />
          <button type="button" onClick={() => void decide(d.id, 'VERIFIED')}>Verify</button>
          <button type="button" className="secondary" onClick={() => { setRejecting(d.id); setReason('') }}>Reject</button>
        </div>
        {rejecting === d.id && <div className="doc-actions">
          <input type="text" aria-label="Reason for rejecting" placeholder="Reason (required)" value={reason} onChange={e => setReason(e.target.value)} />
          <button type="button" disabled={!reason.trim()} onClick={() => void decide(d.id, 'REJECTED')}>Send</button>
        </div>}
      </div>)}
    </div>
    <div className="card doc-picker">
      <h2>Employee documents</h2>
      <select aria-label="Employee" value={picked} onChange={e => setPicked(e.target.value)}>
        <option value="">Choose an employee</option>
        {people.map(p => <option key={p.employeeId} value={p.employeeId}>{p.displayName} ({p.employeeCode})</option>)}
      </select>
      {picked && <Documents key={picked} employeeId={picked} operator />}
    </div>
    <div className="card">
      <h2>Required documents</h2>
      <p className="muted">Ticked documents count toward onboarding for every employee.</p>
      {types.map(t => <label className="doc-toggle" key={t.code}>
        <input type="checkbox" checked={t.required} onChange={e => void toggle(t.code, e.target.checked)} />
        <span>{t.label}{t.hrOnly && <span className="muted"> · HR uploads</span>}</span></label>)}
    </div>
  </>
}
