'use client'
// PURPOSE: Compact "Expiring soon" card for HR: documents that expire within 30 days. Renders nothing when empty or not permitted.
import { useCallback, useEffect, useState } from 'react'
import { api, cached, useAuth } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import { ViewButton, shortDate } from '../profile/Documents'
import type { DocumentType, ReviewDocument } from '../../../../features/documents/documents.ts'
import '../profile/documents.css'

export function ExpiringDocs() {
  const { token } = useAuth()
  const [docs, setDocs] = useState<ReviewDocument[]>(() => cached<{ documents: ReviewDocument[] }>('/api/documents/expiring?days=30')?.documents ?? [])
  const [labels, setLabels] = useState<Record<string, string>>(() =>
    Object.fromEntries((cached<{ types: DocumentType[] }>('/api/documents/types')?.types ?? []).map(x => [x.code, x.label])))
  const load = useCallback(() => Promise.all([
    api<{ documents: ReviewDocument[] }>('/api/documents/expiring?days=30', token),
    api<{ types: DocumentType[] }>('/api/documents/types', token),
  ]).then(([d, t]) => { setDocs(d.documents); setLabels(Object.fromEntries(t.types.map(x => [x.code, x.label]))) }).catch(() => setDocs([])), [token])
  useEffect(() => { void load() }, [load])
  useOnRefresh(() => { void load() })
  if (!docs.length) return null
  return <div className="card">
    <h2>Expiring soon</h2>
    {docs.map(d => <div className="doc-row" key={d.id}>
      <div className="doc-head"><strong>{d.displayName}</strong><span className="muted">{labels[d.type] ?? d.type} · {d.expiresOn ? shortDate(d.expiresOn) : ''}</span></div>
      <div className="doc-file"><ViewButton id={d.id} /></div>
    </div>)}
  </div>
}
