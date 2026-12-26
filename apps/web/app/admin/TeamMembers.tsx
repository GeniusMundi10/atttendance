'use client'
// PURPOSE: Who reports to whom. TeamMembers (HR, Admin) sits on a manager's page: their people, add, remove. AddToTeam and HandOver are a reporting
// manager's own: take on someone without a manager, or hand one of their people over. Removing always asks who takes over, the company's default manager first.
import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { api, useAuth } from '../AppShell'
import { PersonPicker } from '../PersonPicker'
import { toast } from '../Toast'
import { Fold } from './Fold'
import type { EmployeeDetail } from './people-types'
import type { TeamChoices } from '../../../../features/access/employees.ts'

type Member = EmployeeDetail['reports'][number]
/** Everyone who could take over, the default manager on top. */
const nextManagers = (people: Member[], not: (string | undefined)[], top: string | null) => people.filter(p => !not.includes(p.employeeId))
  .sort((a, b) => Number(b.employeeId === top) - Number(a.employeeId === top))
const first = (p: { displayName: string }) => p.displayName.split(' ')[0]

/** Removing someone from a team always means naming who takes over, so their requests never wait with nobody. */
function MoveDialog({ member, from, people, suggested, busy, error, onMove, onClose }: { member: Member, from: string, people: Member[], suggested: string | null, busy: boolean, error: string, onMove: (managerId: string) => void, onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [to, setTo] = useState(people.some(p => p.employeeId === suggested) ? suggested! : '')
  useEffect(() => { ref.current?.showModal() }, [])
  return <dialog ref={ref} className="code-dialog move-dialog" aria-labelledby="move-title" onCancel={e => { e.preventDefault(); if (!busy) onClose() }}>
    <h2 id="move-title">Remove {member.displayName} from {from} team?</h2>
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
  const next = nextManagers(people, [moving?.employeeId, emp.employeeId], emp.defaultManagerId)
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
    {moving && <MoveDialog key={moving.employeeId} member={moving} from={who + '’s'} people={next} busy={busy} error={error} onClose={() => { setMoving(null); setError('') }}
      suggested={emp.defaultManagerId}
      onMove={id => void assign(moving, id, `${moving.displayName} now reports to ${next.find(p => p.employeeId === id)?.displayName}.`)} />}
  </Fold>
}

function useChoices() {
  const { token } = useAuth()
  const [choices, setChoices] = useState<TeamChoices | null>(null)
  const [n, setN] = useState(0)
  useEffect(() => {
    const c = new AbortController()
    api<TeamChoices>('/api/profile/team/choices', token, { signal: c.signal }).then(setChoices).catch(() => {})
    return () => c.abort()
  }, [token, n])
  const move = (id: string, managerId: string) => api('/api/profile/team/' + encodeURIComponent(id), token, { method: 'POST', body: JSON.stringify({ managerId }) })
  return { choices, move, reload: () => setN(v => v + 1) }
}

/** A manager takes on someone who has no reporting manager. */
export function AddToTeam({ onAdded }: { onAdded: () => void }) {
  const { me } = useAuth()
  const { choices, move, reload } = useChoices()
  const [adding, setAdding] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const added = choices?.free.find(p => p.employeeId === adding)
  async function add(person: Member) {
    if (busy || !me) return
    setBusy(true); setError('')
    try { await move(person.employeeId, me.employeeId); setAdding(''); toast(`${person.displayName} is in your team now.`); reload(); onAdded() }
    catch { setError('That did not go through. They may have a manager already.'); reload() } finally { setBusy(false) }
  }
  if (!choices) return null
  return <div className="card admins">
    {choices.free.length ? <PersonPicker label="Add a person" people={choices.free} value={adding} disabled={busy} onPick={id => { setError(''); setAdding(id) }} />
      : <p className="muted small">Nobody is without a manager. To take on someone else, ask their manager or an Admin.</p>}
    {added && <div className="undo asking"><p>{added.displayName} will report to you.</p>
      <button type="button" className="secondary" disabled={busy} onClick={() => setAdding('')}>Cancel</button><button type="button" disabled={busy} onClick={() => void add(added)}>Add</button></div>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>
}

/** On a person's page, for their own manager: hand them over. The page is theirs no longer, so it goes back Home. */
export function HandOver({ emp }: { emp: EmployeeDetail }) {
  const { me } = useAuth()
  const { choices, move } = useChoices()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const next = nextManagers(choices?.managers ?? [], [emp.employeeId, me?.employeeId], choices?.defaultManagerId ?? null)
  async function hand(to: string) {
    if (busy) return
    setBusy(true); setError('')
    try { await move(emp.employeeId, to); toast(`${emp.displayName} now reports to ${next.find(p => p.employeeId === to)?.displayName}.`); router.push('/') }
    catch { setError('That did not go through. Try again.'); setBusy(false) }
  }
  return <>
    <div className="admins team"><div className="undo"><button type="button" className="secondary" disabled={!choices} onClick={() => setOpen(true)}>Remove from my team</button></div></div>
    {open && <MoveDialog member={emp} from="your" people={next} suggested={choices?.defaultManagerId ?? null} busy={busy} error={error} onClose={() => { setOpen(false); setError('') }} onMove={to => void hand(to)} />}
  </>
}
