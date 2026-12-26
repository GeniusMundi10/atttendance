'use client'
// PURPOSE: On a person's page: who reports to them, adding someone, and moving someone to another reporting manager (asked in a pop-up, the company's default manager first).
import { useEffect, useRef, useState } from 'react'
import { api, useAuth } from '../AppShell'
import { PersonPicker } from '../PersonPicker'
import { toast } from '../Toast'
import { Fold } from './Fold'
import type { EmployeeDetail } from './people-types'

type Member = EmployeeDetail['reports'][number]
const first = (p: { displayName: string }) => p.displayName.split(' ')[0]

/** Removing someone from a team always means naming who takes over, so their requests never wait with nobody. */
function MoveDialog({ member, from, people, suggested, busy, error, onMove, onClose }: { member: Member, from: string, people: Member[], suggested: string, busy: boolean, error: string, onMove: (managerId: string) => void, onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [to, setTo] = useState(suggested)
  useEffect(() => { ref.current?.showModal() }, [])
  return <dialog ref={ref} className="code-dialog move-dialog" aria-labelledby="move-title" onCancel={e => { e.preventDefault(); if (!busy) onClose() }}>
    <h2 id="move-title">Remove {member.displayName} from {from}’s team?</h2>
    <PersonPicker label="New reporting manager" people={people} value={to} disabled={busy} onPick={setTo} />
    <p className="muted small">{first(member)}’s requests go to them, including those already waiting.</p>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="undo asking"><button type="button" className="secondary" disabled={busy} onClick={onClose}>Cancel</button>
      <button type="button" disabled={busy || !to} onClick={() => onMove(to)}>{busy ? 'Moving…' : 'Remove and assign'}</button></div>
  </dialog>
}

export function TeamMembers({ emp, people, onChanged }: { emp: EmployeeDetail, people: Member[], onChanged: () => void }) {
  const { token } = useAuth()
  const [adding, setAdding] = useState('')
  const [moving, setMoving] = useState<Member | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const team = emp.reports, inTeam = new Set(team.map(p => p.employeeId)), who = first(emp)!
  const added = people.find(p => p.employeeId === adding)
  async function assign(member: Member, managerId: string, done: string) {
    if (busy) return
    setBusy(true); setError('')
    try {
      await api('/api/employees-admin/' + encodeURIComponent(member.employeeId), token, { method: 'POST', body: JSON.stringify({ managerId }) })
      setAdding(''); setMoving(null); toast(done); onChanged()
    } catch { setError('That did not go through. Try again.') } finally { setBusy(false) }
  }
  // Whoever could take over: anyone but the person themself and the manager they are leaving, the default manager on top.
  const next = moving ? people.filter(p => p.employeeId !== moving.employeeId && p.employeeId !== emp.employeeId)
    .sort((a, b) => Number(b.employeeId === emp.defaultManagerId) - Number(a.employeeId === emp.defaultManagerId)) : []
  return <Fold title="Team" icon="users" group="person" sub={team.length ? `${team.length} ${team.length === 1 ? 'person reports' : 'people report'} to ${who}` : `Nobody reports to ${who}`}>
    <div className="admins team">
      {team.length > 0 && <ul className="action-list">{team.map(p => <li key={p.employeeId}>
        <div><strong>{p.displayName}</strong><span className="muted">{p.employeeCode}</span></div>
        <button type="button" className="secondary" aria-label={`Remove ${p.displayName} from ${who}’s team`} disabled={busy || !people.length} onClick={() => { setAdding(''); setError(''); setMoving(p) }}>Remove</button></li>)}</ul>}
      <PersonPicker label="Add a person" people={people.filter(p => p.employeeId !== emp.employeeId && !inTeam.has(p.employeeId))} value={adding} disabled={busy || !people.length} onPick={id => { setError(''); setAdding(id) }} />
      {added && <div className="undo asking"><p>{added.displayName} will report to {who} instead of their current manager.</p>
        <button type="button" className="secondary" disabled={busy} onClick={() => setAdding('')}>Cancel</button><button type="button" disabled={busy} onClick={() => void assign(added, emp.employeeId, `${added.displayName} now reports to ${who}.`)}>Add</button></div>}
      {error && !moving && <p className="form-error" role="alert">{error}</p>}
    </div>
    {moving && <MoveDialog key={moving.employeeId} member={moving} from={who} people={next} busy={busy} error={error} onClose={() => { setMoving(null); setError('') }}
      suggested={next.some(p => p.employeeId === emp.defaultManagerId) ? emp.defaultManagerId! : ''}
      onMove={id => void assign(moving, id, `${moving.displayName} now reports to ${next.find(p => p.employeeId === id)?.displayName}.`)} />}
  </Fold>
}
