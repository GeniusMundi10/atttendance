'use client'
// PURPOSE: My team, for a reporting manager: the leave, correction and work from home requests waiting for them, and the people under them.
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Icon, api, useAuth, useLive } from '../AppShell'
import { Avatar } from '../Avatar'
import { Fold } from '../admin/Fold'
import { FieldQueue } from '../admin/FieldQueue'
import { FixQueue } from '../admin/FixQueue'
import { LeaveRequests } from '../leave/LeavePortal'
import { useOnRefresh } from '../PullToRefresh'
import '../admin/people.css'
import type { Team } from '../../../../features/access/team.ts'
import type { CorrectionDay } from '../../../../features/corrections/corrections.ts'
import type { FieldRequest } from '../../../../features/attendance/field.ts'

export default function Page() {
  const { token } = useAuth()
  const [team, setTeam] = useState<Team | null>(null)
  const [fixes, setFixes] = useState<CorrectionDay[]>([])
  const [field, setField] = useState<FieldRequest[]>([])
  const [error, setError] = useState('')
  const [n, setN] = useState(0)
  const reload = () => setN(v => v + 1)
  useOnRefresh(reload)
  useLive(['notification', 'leave', 'correction', 'field'], reload)
  useEffect(() => {
    const c = new AbortController(), init = { signal: c.signal }
    Promise.all([api<Team>('/api/profile/team', token, init), api<{ days: CorrectionDay[] }>('/api/corrections/requests?scope=review', token, init),
      api<{ requests: FieldRequest[] }>('/api/field/requests?scope=pending', token, init)])
      .then(([t, f, w]) => { setTeam(t); setFixes(f.days); setField(w.requests.filter(r => r.canDecide)); setError('') })
      .catch(() => { if (!c.signal.aborted) setError('Could not load your team. Pull down to try again.') })
    return () => c.abort()
  }, [token, n])

  return <section className="home">
    <Link href="/" className="back"><Icon name="chevron" size={16} />Home</Link>
    <h1>My team</h1>
    {error && <p className="form-error" role="alert">{error}</p>}
    {!team ? !error && <p className="muted">Loading…</p> : !team.people.length ? <p className="muted">Nobody reports to you. An Admin sets reporting managers.</p> : <>
      {/* `refresh` re-reads the leave list with the rest; a decision there reaches the counts through its own reload. */}
      <LeaveRequests mine={false} title="Leave" refresh={n} />
      {fixes.length > 0 && <div className="rq-slim"><div className="section-head"><h2>Corrections</h2></div><FixQueue days={fixes} onChanged={reload} /></div>}
      {field.length > 0 && <div className="rq-slim"><div className="section-head"><h2>Work from home and field</h2></div><FieldQueue requests={field} onChanged={reload} /></div>}
      <Fold title="People" icon="users" sub={`${team.people.length} ${team.people.length === 1 ? 'person reports' : 'people report'} to you`}>
        <ul className="pl-list">{team.people.map(p => <li key={p.employeeId}><div className="pl-row"><Avatar name={p.displayName} photoUrl={p.photoUrl} />
          <span className="who"><b>{p.displayName}</b><small>{[p.employeeCode, p.jobTitle].filter(Boolean).join(' · ')}</small></span>
          {p.waiting > 0 && <span className="status pending">{p.waiting} waiting</span>}</div></li>)}</ul>
      </Fold>
    </>}
  </section>
}
