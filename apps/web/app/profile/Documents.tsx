'use client'
// PURPOSE: One person's HR documents: status per type, view, and upload (employees: own non-HR types; HR: every type).
import { useCallback, useEffect, useState } from 'react'
import { api, ApiError, useAuth } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import { dayText } from '../dates'
import type { DocumentType, EmployeeDocument } from '../../../../features/documents/documents.ts'
import './documents.css'

const MAX_BYTES = 5 * 1024 * 1024, KINDS = ['application/pdf', 'image/jpeg', 'image/png']
// Only these can lapse (a rental agreement, a one-off paper); HR may note when. Aadhaar, PAN, passbook and letters never expire.
const CAN_EXPIRE = new Set(['ADDRESS_PROOF', 'OTHER'])
export const shortDate = dayText
const ERRORS: Record<string, string> = {
  invalid_file: "That file isn't a PDF, JPEG or PNG under 5 MB.", note_required: 'Add a short note.', invalid_type: 'Unknown document type.',
  not_pending: 'That document was already handled. Pull down to see it.', access_denied: "You can't do that.", forbidden: "You can't do that.",
  upload_failed: 'The upload did not finish. Try again.', invalid_expiry: 'Check the expiry date.', mfa_required: 'Sign in again with your security code.',
  storage_unavailable: 'File uploads are not set up yet. Tell HR.',
}
export const docError = (e: unknown) => e instanceof ApiError ? ERRORS[e.code] ?? 'Something went wrong. Try again.' : 'Something went wrong. Try again.'

/** Opens a short-lived signed link in a new tab; the link goes nowhere else. */
export function ViewButton({ id }: { id: string }) {
  const { token } = useAuth()
  const [err, setErr] = useState('')
  async function open() {
    setErr('')
    const tab = window.open('', '_blank')
    if (tab) tab.opener = null
    try {
      const { url } = await api<{ url: string }>('/api/documents/' + id + '/view', token, { method: 'POST', body: '{}' })
      if (tab) tab.location.href = url; else setErr('Allow pop-ups to view files.')
    } catch (e) { tab?.close(); setErr(docError(e)) }
  }
  return <><button type="button" className="secondary" onClick={() => void open()}>View</button>{err && <span className="form-error" role="alert">{err}</span>}</>
}

function Status({ doc }: { doc?: EmployeeDocument }) {
  if (!doc) return <span className="muted">Not uploaded</span>
  const cls = doc.status === 'VERIFIED' ? 'in' : doc.status === 'REJECTED' ? 'bad' : 'pending'
  return <>
    <span className={'pill ' + cls}>{doc.status === 'VERIFIED' ? 'Verified' : doc.status === 'REJECTED' ? 'Rejected' : 'Pending'}</span>
    {doc.status === 'REJECTED' && doc.reason && <span className="muted"> {doc.reason}</span>}
    {doc.expiresOn && <span className="muted"> Expires {shortDate(doc.expiresOn)}</span>}
  </>
}

export default function Documents({ employeeId, operator }: { employeeId: string, operator: boolean }) {
  const { token } = useAuth()
  const [types, setTypes] = useState<DocumentType[]>([])
  const [docs, setDocs] = useState<EmployeeDocument[]>([])
  const [loaded, setLoaded] = useState(false)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState('')
  const [expiry, setExpiry] = useState<Record<string, string>>({})
  const [note, setNote] = useState<Record<string, string>>({})
  const load = useCallback(() => Promise.all([
    api<{ types: DocumentType[] }>('/api/documents/types', token),
    api<{ documents: EmployeeDocument[] }>(operator ? '/api/documents/employee/' + encodeURIComponent(employeeId) : '/api/documents/me', token),
  ]).then(([t, d]) => { setTypes(t.types); setDocs(d.documents); setLoaded(true) }).catch(() => setMessage('Could not load documents. Try again.')), [token, employeeId, operator])
  useEffect(() => { setLoaded(false); void load() }, [load])
  useOnRefresh(() => { void load() })

  async function upload(type: string, f: File, verified: boolean) {
    if (!KINDS.includes(f.type) || f.size > MAX_BYTES) { setMessage(ERRORS.invalid_file!); return }
    if (verified && !note[type]?.trim()) { setMessage('Add a short note about why you are replacing this verified document.'); return }
    setBusy(type); setMessage('')
    try {
      const body = { employeeId, type, ...(expiry[type] ? { expiresOn: expiry[type] } : {}), ...(verified ? { replaceNote: note[type]!.trim() } : {}) }
      const { documentId, uploadUrl } = await api<{ documentId: string, uploadUrl: string }>('/api/documents/uploads', token, { method: 'POST', body: JSON.stringify(body) })
      const put = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': f.type }, body: f })
      if (!put.ok) throw new ApiError('upload_failed', {})
      await api('/api/documents/' + documentId + '/confirm', token, { method: 'POST', body: '{}' })
      setNote(s => ({ ...s, [type]: '' })); setExpiry(s => ({ ...s, [type]: '' }))
      await load()
    } catch (e) { setMessage(docError(e)) } finally { setBusy('') }
  }

  return <div>
    {message && <p className="form-error" role="alert">{message}</p>}
    {!loaded ? <p className="muted">Loading…</p> : types.map(t => {
      const mine = docs.filter(d => d.type === t.code && d.status !== 'REPLACED')
      const current = mine[0]
      const canUpload = operator || !t.hrOnly
      return <div className="doc-row" key={t.code}>
        <div className="doc-head"><strong>{t.label}</strong>{t.required && <span className="pill pending">Required</span>}</div>
        <div><Status doc={current} /></div>
        {t.code === 'AADHAAR' && canUpload && <p className="muted">Upload a masked Aadhaar (only the last 4 digits visible).</p>}
        {mine.map(d => <div className="doc-file" key={d.id}><ViewButton id={d.id} /><span className="muted">{shortDate(d.createdAt)} · {d.fileKind.toUpperCase()}</span></div>)}
        {canUpload && (() => {
          const verified = current?.status === 'VERIFIED'
          const blocked = busy === t.code || (verified && !note[t.code]?.trim())
          return <div className="doc-actions">
            {operator && CAN_EXPIRE.has(t.code) && <label className="doc-expiry">Expires on (optional)
              <input type="date" value={expiry[t.code] ?? ''} onChange={e => setExpiry(s => ({ ...s, [t.code]: e.target.value }))} /></label>}
            {verified && <input type="text" aria-label="Why are you replacing it?" placeholder="Why are you replacing it?" value={note[t.code] ?? ''}
              onChange={e => setNote(s => ({ ...s, [t.code]: e.target.value }))} />}
            {/* One tap: the button opens the file picker and the upload starts as soon as a file is chosen. */}
            <label className={'file-button' + (current ? ' secondary' : '')} aria-busy={busy === t.code || undefined} aria-disabled={blocked || undefined}>
              {busy === t.code ? 'Uploading…' : current ? 'Replace file' : 'Upload'}
              <input type="file" className="sr-only" accept="application/pdf,image/jpeg,image/png" disabled={blocked}
                onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; setMessage(''); if (f) void upload(t.code, f, verified) }} />
            </label>
            <span className="muted doc-hint">PDF, JPG or PNG, up to 5 MB</span>
          </div>
        })()}
      </div>
    })}
  </div>
}
