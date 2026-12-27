'use client'
// PURPOSE: The signed-in person's Profile tab: photo, details, this month's attendance, documents, face check-in help and sign out.
// Each part is folded under its heading and opens on tap.
import Link from 'next/link'
import { useEffect, useState, type FormEvent } from 'react'
import { ApiError, Icon, api, useAuth } from '../AppShell'
import { Avatar, DEPARTMENT_LABELS } from '../Avatar'
import { useOnRefresh } from '../PullToRefresh'
import type { EffectiveDay } from '../history/DayRow'
import type { Profile } from '../../../../features/access/profile.ts'
import Documents from './Documents'
import { Fold } from '../admin/Fold'
import { toast } from '../Toast'
import { CliqRow } from '../CliqConnect'
import { useTeam } from './useTeam'
import './profile.css'

type Leave = { employeeId: string, workDate: string, leaveType: 'PAID' | 'UNPAID', status: string }
type Fix = { date: string, status: string }
const istMonth = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7)
const longDate = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

type Face = { registered: boolean, approvalPending: boolean, reregistrationRequested: boolean }
const MAX_SIDE = 400
/** Shrinks a picked photo to at most 400 px on the long side and encodes it as JPEG, so the phone uploads a small file. */
async function shrink(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  return new Promise((done, fail) => canvas.toBlob(blob => blob ? done(blob) : fail(Error('encode')), 'image/jpeg', 0.85))
}
const photoErrors: Record<string, string> = { invalid_file: 'That photo is too large or not a JPEG or PNG image.', no_pending_photo: 'Try again.', storage_unavailable: 'Photo uploads are not set up yet. Tell HR.' }
const faceErrors: Record<string, string> = {
  FACE_NOT_REGISTERED: 'Your face is not registered yet, so there is nothing to reset.',
  INVALID_REREGISTRATION_REASON: 'Describe the problem in up to 1000 characters.',
}

export default function ProfilePage() {
  const { token, email, signOut, requireMfa } = useAuth()
  const [face, setFace] = useState<Face>()
  const [faceReason, setFaceReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [note, setNote] = useState('')
  const team = useTeam()
  const [data, setData] = useState<{ profile: Profile, present: number, paid: number, unpaid: number, fixes: number, limit: number } | null>(null)
  const [message, setMessage] = useState('')
  const [reload, setReload] = useState(0)
  useOnRefresh(() => setReload(n => n + 1))
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    const month = istMonth()
    api<Face>('/api/me/face-enrollment', token, { signal }).then(f => { if (!signal.aborted) setFace(f) }).catch(() => {})
    api<Profile>('/api/profile/me', token, { signal }).then(profile => Promise.all([
      api<{ days: EffectiveDay[] }>('/api/employees/' + encodeURIComponent(profile.employeeId) + '/punches', token, { signal }),
      api<{ requests: Leave[] }>('/api/leave/requests', token, { signal }),
      api<{ days: Fix[], limit: number }>('/api/corrections/requests?scope=mine', token, { signal }),
    ]).then(([punches, leave, fixes]) => {
      if (signal.aborted) return
      const mine = leave.requests.filter(r => r.employeeId === profile.employeeId && r.status === 'APPROVED' && r.workDate.startsWith(month))
      setData({
        profile, present: punches.days.filter(d => d.date.startsWith(month) && d.in).length,
        paid: mine.filter(r => r.leaveType === 'PAID').length, unpaid: mine.filter(r => r.leaveType === 'UNPAID').length,
        fixes: fixes.days.filter(d => d.date.startsWith(month) && (d.status === 'PENDING' || d.status === 'APPROVED')).length, limit: fixes.limit,
      })
    })).catch(error => {
      if (signal.aborted) return
      if (error instanceof ApiError && error.code === 'mfa_required') requireMfa()
      else setMessage('Could not load your profile. Try again.')
    })
    return () => controller.abort()
  }, [token, reload])
  const p = data?.profile
  async function uploadPhoto(file: File | undefined) {
    if (!file || busy || !data) return
    setBusy(true); setUploading(true); setNote('')
    try {
      if (!/^image\/(jpeg|png)$/.test(file.type)) throw new ApiError('invalid_file', {})
      const blob = await shrink(file)
      const { uploadUrl } = await api<{ uploadUrl: string }>('/api/profile/me/photo/upload-url', token, { method: 'POST', body: '{}' })
      const put = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: blob })
      if (!put.ok) throw new ApiError('upload_failed', {})
      const profile = await api<Profile>('/api/profile/me/photo/confirm', token, { method: 'POST', body: '{}' })
      setData(d => d && { ...d, profile }); toast('Photo updated.')
    } catch (error) { setNote(error instanceof ApiError && photoErrors[error.code] || 'Could not update the photo. Try again.') } finally { setBusy(false); setUploading(false) }
  }
  async function askFaceReset(event: FormEvent) {
    event.preventDefault()
    if (busy || !faceReason.trim()) return
    setBusy(true); setNote('')
    try {
      await api('/api/me/face-enrollment/reregistration', token, { method: 'POST', body: JSON.stringify({ requestId: crypto.randomUUID(), reason: faceReason.trim() }) })
      setFaceReason(''); toast('Request sent. Once HR resets your face, get a new code on the Home screen.'); setReload(n => n + 1)
    } catch (error) { setNote(error instanceof ApiError && faceErrors[error.code] ? faceErrors[error.code]! : 'Could not send the request. Try again.') } finally { setBusy(false) }
  }
  const faceText = !face ? '' : face.reregistrationRequested ? 'Reset requested' : face.registered ? 'Registered' : face.approvalPending ? 'Waiting for approval' : 'Not registered'
  return <section>
    <h1>Profile</h1>
    {message && <p className="form-error" role="alert">{message}</p>}
    {note && <p className="notice" role="status">{note}</p>}
    {!data || !p ? <p className="muted">Loading…</p> : <>
      <div className="card profile-head">
        {/* One tap on the photo opens the camera or gallery; it uploads as soon as one is picked. */}
        <label className="photo-pick" aria-busy={uploading || undefined} aria-label={p.photoUrl ? 'Change photo' : 'Add photo'}>
          <Avatar name={p.displayName} photoUrl={p.photoUrl} size={64} />
          <span>{uploading ? 'Uploading…' : p.photoUrl ? 'Change' : 'Add photo'}</span>
          <input type="file" className="sr-only" accept="image/jpeg,image/png" disabled={busy} onChange={e => { void uploadPhoto(e.target.files?.[0]); e.target.value = '' }} />
        </label>
        <div><strong>{p.displayName}</strong><span className="muted employee-code">{p.employeeCode}</span><span className="muted small">{email}</span></div>
      </div>

      <Fold title="Details" sub={[p.department && DEPARTMENT_LABELS[p.department], p.jobTitle].filter(Boolean).join(' · ') || 'Department, role, birth date'}>
        <dl className="profile-facts">
          <dt>Department</dt><dd>{p.department ? DEPARTMENT_LABELS[p.department] : 'Not set'}</dd>
          <dt>Role</dt><dd>{p.jobTitle ?? 'Not set'}</dd>
          <dt>Access</dt><dd>{team ? { ADMIN: 'Admin', HR: 'HR', MANAGER: 'Reporting manager', EMPLOYEE: 'Employee' }[team.role] : '…'}</dd>
          <dt>Reporting manager</dt><dd>{team ? team.manager ?? 'HR and Admins' : '…'}</dd>
          <dt>Birth date</dt><dd>{p.birthDate ? longDate.format(new Date(p.birthDate + 'T12:00:00Z')) : 'Not set'}</dd>
        </dl>
        <p className="muted small">HR keeps these up to date.</p>
      </Fold>
      <Fold title="This month" sub={`${data.present} ${data.present === 1 ? 'day' : 'days'} present`}>
        <dl className="profile-facts">
          <dt>Days present</dt><dd>{data.present}</dd>
          <dt>Leave availed</dt><dd>{data.paid} paid · {data.unpaid} unpaid</dd>
          <dt>Corrections used</dt><dd>{data.fixes} of {data.limit}</dd>
        </dl>
        <p className="profile-links"><Link href="/report">Monthly report card</Link><Link href="/history">Every day</Link></p>
      </Fold>
      <Fold title="Documents" sub="ID, bank and joining papers">
        <Documents employeeId={p.employeeId} operator={false} />
      </Fold>
      <Fold title="Face check-in" sub={faceText}>
        {!face ? <p className="muted">Loading…</p>
          : face.reregistrationRequested ? <p className="muted">HR will reset your face, then get a new code on the Home screen.</p>
          : !face.registered ? <p className="muted">{face.approvalPending ? 'Waiting for admin approval.' : 'Start from the Home screen.'}</p>
          : <form className="wide-form" onSubmit={askFaceReset}>
              <label>Kiosk not recognising you?<textarea rows={2} maxLength={1000} required placeholder="e.g. New glasses" value={faceReason} onChange={e => setFaceReason(e.target.value)} /></label>
              <button disabled={busy || !faceReason.trim()}>{busy ? 'Sending…' : 'Ask HR to reset my face'}</button>
            </form>}
      </Fold>
      <CliqRow />
    </>}
    {/* Always here: when the profile cannot load, signing in again is often the way out. */}
    <button type="button" className="secondary full sign-out" onClick={signOut}><Icon name="logout" size={18} />Sign out</button>
  </section>
}
