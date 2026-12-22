'use client'
// PURPOSE: HR/Admin document tools: pending review queue and which document types are required.
import { useCallback, useEffect, useState } from 'react'
import { api, cached, useAuth, useLive } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import { ViewButton, docError, shortDate } from '../profile/Documents'
import type { DocumentType, ReviewDocument } from '../../../../features/documents/documents.ts'
import '../profile/documents.css'
import { Fold } from './Fold'

export function DocumentsReview() {
  const { token } = useAuth()
  const [queue, setQueue] = useState<ReviewDocument[]>(() => cached<{ documents: ReviewDocument[] }>('/api/documents/review')?.documents ?? [])
  const [types, setTypes] = useState<DocumentType[]>(() => cached<{ types: DocumentType[] }>('/api/documents/types')?.types ?? [])
  const [rejecting, setRejecting] = useState('')
  const [reason, setReason] = useState('')
  const [message, setMessage] = useState('')
  const load = useCallback(() => Promise.all([
    api<{ documents: ReviewDocument[] }>('/api/documents/review', token),
    api<{ types: DocumentType[] }>('/api/documents/types', token),
  ]).then(([r, t]) => { setQueue(r.documents); setTypes(t.types) }).catch(e => setMessage(docError(e))), [token])
  useEffect(() => { void load() }, [load])
  useOnRefresh(() => { void load() })
  useLive(['document'], () => { void load() })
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
    {(queue.length > 0 || message) && <Fold title="Documents to review" icon="check" group="people" sub={message || `${queue.length} waiting`}>
      {message && <p className="form-error" role="alert">{message}</p>}
      {queue.map(d => <div className="doc-row" key={d.id}>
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
    </Fold>}
    <Fold title="Required documents" icon="list" group="people" sub={`${types.filter(t => t.required).length} of ${types.length} required`}>
      {message && <p className="form-error" role="alert">{message}</p>}
      <p className="muted">Ticked documents count toward onboarding for every employee.</p>
      {types.map(t => <label className="doc-toggle" key={t.code}>
        <input type="checkbox" checked={t.required} onChange={e => void toggle(t.code, e.target.checked)} />
        <span>{t.label}{t.hrOnly && <span className="muted"> · HR uploads</span>}</span></label>)}
    </Fold>
  </>
}
