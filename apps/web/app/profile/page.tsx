'use client'
// PURPOSE: The signed-in employee's profile: photo, department, birth date and this month's attendance, leave and correction use.
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { ApiError, api, useAuth } from '../AppShell'
import { Avatar, DEPARTMENT_LABELS } from '../Avatar'
import { useOnRefresh } from '../PullToRefresh'
import type { EffectiveDay } from '../history/DayRow'
import type { Profile } from '../../../../features/access/profile.ts'
import Documents from './Documents'
import './profile.css'

type Leave = { employeeId: string, workDate: string, leaveType: 'PAID' | 'UNPAID', status: string }
type Fix = { date: string, status: string }
const istMonth = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7)
const longDate = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
// Same server rule as submitCorrections: pending and approved dates use one of three monthly slots.
const CORRECTION_LIMIT = 3

export default function ProfilePage() {
  const { token, requireMfa } = useAuth()
  const [data, setData] = useState<{ profile: Profile, present: number, paid: number, unpaid: number, fixes: number } | null>(null)
  const [message, setMessage] = useState('')
  const [reload, setReload] = useState(0)
  useOnRefresh(() => setReload(n => n + 1))
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    const month = istMonth()
    api<Profile>('/api/profile/me', token, { signal }).then(profile => Promise.all([
      api<{ days: EffectiveDay[] }>('/api/employees/' + encodeURIComponent(profile.employeeId) + '/punches', token, { signal }),
      api<{ requests: Leave[] }>('/api/leave/requests', token, { signal }),
      api<{ days: Fix[] }>('/api/corrections/requests?scope=mine', token, { signal }),
    ]).then(([punches, leave, fixes]) => {
      if (signal.aborted) return
      const mine = leave.requests.filter(r => r.employeeId === profile.employeeId && r.status === 'APPROVED' && r.workDate.startsWith(month))
      setData({
        profile, present: punches.days.filter(d => d.date.startsWith(month) && d.in).length,
        paid: mine.filter(r => r.leaveType === 'PAID').length, unpaid: mine.filter(r => r.leaveType === 'UNPAID').length,
        fixes: fixes.days.filter(d => d.date.startsWith(month) && (d.status === 'PENDING' || d.status === 'APPROVED')).length,
      })
    })).catch(error => {
      if (signal.aborted) return
      if (error instanceof ApiError && error.code === 'mfa_required') requireMfa()
      else setMessage('Could not load your profile. Try again.')
    })
    return () => controller.abort()
  }, [token, reload])
  const p = data?.profile
  return <section>
    <h1>Profile</h1>
    {message && <p className="form-error" role="alert">{message}</p>}
    {!data || !p ? <p className="muted">Loading…</p> : <>
      <div className="card">
        <div className="profile-head">
          <Avatar name={p.displayName} photoUrl={p.photoUrl} size={72} />
          <div><strong>{p.displayName}</strong><span className="muted employee-code">{p.employeeCode}</span></div>
        </div>
        <dl className="profile-facts">
          <dt>Department</dt><dd>{p.department ? DEPARTMENT_LABELS[p.department] : 'Not set'}</dd>
          <dt>Role</dt><dd>{p.jobTitle ?? 'Not set'}</dd>
          <dt>Birth date</dt><dd>{p.birthDate ? longDate.format(new Date(p.birthDate + 'T12:00:00Z')) : 'Not set'}</dd>
        </dl>
        <p><Link href="/settings">Change photo or birth date</Link></p>
      </div>
      <div className="card">
        <h2>This month</h2>
        <dl className="profile-facts">
          <dt>Days present</dt><dd>{data.present}</dd>
          <dt>Leave availed</dt><dd>{data.paid} paid · {data.unpaid} unpaid</dd>
          <dt>Corrections used</dt><dd>{data.fixes} of {CORRECTION_LIMIT}</dd>
        </dl>
      </div>
      <div className="card">
        <h2>Documents</h2>
        <Documents employeeId={p.employeeId} operator={false} />
      </div>
    </>}
  </section>
}
