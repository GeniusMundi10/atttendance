'use client'
// PURPOSE: Account details, biometric issues (ask HR to reset the registered face), and sign out.
import { useEffect, useState, type FormEvent } from 'react'
import { ApiError, api, useAuth } from '../AppShell'
import { Avatar } from '../Avatar'
import { useOnRefresh } from '../PullToRefresh'
import type { Profile } from '../../../../features/access/profile.ts'
import '../profile/profile.css'

type Status = { displayName: string, registered: boolean, approvalPending: boolean, reregistrationRequested: boolean, employeeCode: string | null }
const labels: Record<string, string> = {
  FACE_NOT_REGISTERED: 'Your face is not registered yet, so there is nothing to reset.',
  INVALID_REREGISTRATION_REASON: 'Describe the problem in up to 1000 characters.',
}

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
const photoErrors: Record<string, string> = { invalid_file: 'That photo is too large or not a JPEG or PNG image.', no_pending_photo: 'Try again.' }

export default function SettingsPage() {
  const { token, email, signOut, requireMfa } = useAuth()
  const [status, setStatus] = useState<Status>()
  const [reason, setReason] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [reload, setReload] = useState(0)
  const [profile, setProfile] = useState<Profile>()
  const [birthDate, setBirthDate] = useState('')
  const [profileMessage, setProfileMessage] = useState('')
  useOnRefresh(() => setReload(n => n + 1))
  useEffect(() => {
    const controller = new AbortController()
    api<Status>('/api/me/face-enrollment', token, { signal: controller.signal })
      .then(next => { if (!controller.signal.aborted) setStatus(next) })
      .catch(error => {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.code === 'mfa_required') requireMfa()
        else setMessage('Settings are temporarily unavailable. Try again.')
      })
    api<Profile>('/api/profile/me', token, { signal: controller.signal })
      .then(next => { if (!controller.signal.aborted) { setProfile(next); setBirthDate(next.birthDate ?? '') } })
      .catch(() => { if (!controller.signal.aborted) setProfileMessage('Profile is temporarily unavailable. Try again.') })
    return () => controller.abort()
  }, [token, reload])
  async function uploadPhoto(file: File | undefined) {
    if (!file || busy) return
    setBusy(true); setUploading(true); setProfileMessage('')
    try {
      if (!/^image\/(jpeg|png)$/.test(file.type)) throw new ApiError('invalid_file', {})
      const blob = await shrink(file)
      const { uploadUrl } = await api<{ uploadUrl: string }>('/api/profile/me/photo/upload-url', token, { method: 'POST', body: '{}' })
      const put = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: blob })
      if (!put.ok) throw new ApiError('upload_failed', {})
      setProfile(await api<Profile>('/api/profile/me/photo/confirm', token, { method: 'POST', body: '{}' }))
    } catch (error) { setProfileMessage(error instanceof ApiError && photoErrors[error.code] || 'Could not update the photo. Try again.') } finally { setBusy(false); setUploading(false) }
  }
  async function saveBirthDate(event: FormEvent) {
    event.preventDefault()
    if (busy || !birthDate) return
    setBusy(true); setProfileMessage('')
    try {
      setProfile(await api<Profile>('/api/profile/me', token, { method: 'POST', body: JSON.stringify({ birthDate }) }))
      setProfileMessage('Birth date saved.')
    } catch (error) { setProfileMessage(error instanceof ApiError && error.code === 'invalid_birth_date' ? 'Enter a valid birth date (you must be at least 15).' : 'Could not save the birth date. Try again.') } finally { setBusy(false) }
  }
  async function requestReregistration(event: FormEvent) {
    event.preventDefault()
    if (busy || !reason.trim()) return
    setBusy(true)
    try {
      await api('/api/me/face-enrollment/reregistration', token, { method: 'POST', body: JSON.stringify({ requestId: crypto.randomUUID(), reason: reason.trim() }) })
      setReason(''); setMessage('Request sent. Once HR resets your face, get a new code on the Home screen.'); setReload(n => n + 1)
    } catch (error) { setMessage(error instanceof ApiError && labels[error.code] ? labels[error.code]! : 'Could not send the request. Try again.') } finally { setBusy(false) }
  }
  return <section>
    <h1>Settings</h1>
    <div className="card account">
      <div><span className="muted">Name</span><strong>{status?.displayName ?? '…'}</strong></div>
      <div><span className="muted">Employee ID</span><strong className="employee-code">{status?.employeeCode ?? '…'}</strong></div>
      <div><span className="muted">Email</span><strong>{email}</strong></div>
    </div>

    <div className="card">
      <h2>Profile photo</h2>
      <div className="photo-row">
        <Avatar name={profile?.displayName ?? status?.displayName ?? ''} photoUrl={profile?.photoUrl} size={72} />
        {/* One tap: opens the camera or gallery, and the photo uploads as soon as it is picked. */}
        <label className={'file-button' + (profile?.photoUrl ? ' secondary' : '')} aria-busy={uploading || undefined} aria-disabled={busy || undefined}>
          {uploading ? 'Uploading…' : profile?.photoUrl ? 'Change photo' : 'Add photo'}
          <input type="file" className="sr-only" accept="image/jpeg,image/png" disabled={busy} onChange={e => { void uploadPhoto(e.target.files?.[0]); e.target.value = '' }} />
        </label>
      </div>
      <form className="wide-form" onSubmit={saveBirthDate}>
        <label>Birth date<input type="date" required value={birthDate} onChange={e => setBirthDate(e.target.value)} /></label>
        <p className="muted small">Others see only the day and month.</p>
        <button disabled={busy || !birthDate || birthDate === profile?.birthDate}>Save birth date</button>
      </form>
      {profileMessage && <p className="notice" role="status">{profileMessage}</p>}
    </div>

    <div className="card">
      <h2>Biometric issues</h2>
      <p className="muted">Kiosk not recognising you (new glasses, beard, injury, or a wrong registration)? Ask HR to reset your face so you can register again.</p>
      {!status ? <p className="muted">Loading…</p>
        : status.reregistrationRequested ? <p className="notice" role="status">Re-registration requested. HR will reset your face, then get a new code on the Home screen.</p>
        : !status.registered ? <p className="muted">{status.approvalPending ? 'Your face registration is waiting for admin approval.' : 'Your face is not registered yet. Start from the Home screen.'}</p>
        : <form className="wide-form" onSubmit={requestReregistration}>
            <label>What is going wrong?<textarea rows={3} maxLength={1000} required value={reason} onChange={e => setReason(e.target.value)} /></label>
            <button disabled={busy || !reason.trim()}>{busy ? 'Sending…' : 'Request face re-registration'}</button>
          </form>}
      {message && <p className="notice" role="status">{message}</p>}
    </div>

    <button className="secondary full" onClick={signOut}>Sign out</button>
  </section>
}
