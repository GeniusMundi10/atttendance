'use client'
// PURPOSE: Admin list of people being onboarded: progress, next step, missing documents, Mark complete and Stop.
import { useCallback, useEffect, useState } from 'react'
import { ApiError, api, cached, useAuth, useLive } from '../AppShell'
import { Avatar } from '../Avatar'
import { useOnRefresh } from '../PullToRefresh'
import { STEP_WORDS } from '../onboarding/OnboardingProgress'
import type { OnboardingStatus } from '../../../../features/onboarding/onboarding.ts'
import type { DirectoryEntry } from '../../../../features/access/profile.ts'
import '../onboarding/onboarding.css'

export function OnboardingRow({ onCount }: { onCount?: (n: number) => void }) {
  const { token } = useAuth()
  const [people, setPeople] = useState<OnboardingStatus[] | null>(() => cached<{ people: OnboardingStatus[] }>('/api/onboarding/people')?.people ?? null)
  const [photos, setPhotos] = useState<Record<string, string | null>>(() =>
    Object.fromEntries((cached<{ people: DirectoryEntry[] }>('/api/profile/directory')?.people ?? []).map(p => [p.employeeId, p.photoUrl])))
  const [message, setMessage] = useState('')
  const load = useCallback(() => Promise.all([
    api<{ people: OnboardingStatus[] }>('/api/onboarding/people', token),
    api<{ people: DirectoryEntry[] }>('/api/profile/directory', token).catch(() => ({ people: [] as DirectoryEntry[] })),
  ]).then(([o, d]) => { setPeople(o.people); setPhotos(Object.fromEntries(d.people.map(p => [p.employeeId, p.photoUrl]))); onCount?.(o.people.length) })
    .catch(() => { setPeople(null); onCount?.(0) }), [token, onCount])
  useEffect(() => { void load() }, [load])
  useOnRefresh(() => { void load() })
  useLive(['onboarding', 'document', 'face'], () => { void load() })

  async function act(p: OnboardingStatus, action: 'complete' | 'stop') {
    setMessage('')
    try { await api(`/api/onboarding/${p.employeeId}/${action}`, token, { method: 'POST', body: '{}' }); await load() }
    catch (e) { setMessage(e instanceof ApiError && e.code === 'steps_incomplete' ? 'Steps 1–5 must be done first' : 'That did not go through. Try again.') }
  }

  if (!people) return null
  if (!people.length) return <p className="muted empty">Nobody is being onboarded.</p>
  return <>
    {message && <p className="notice" role="status">{message}</p>}
    <ul className="action-list">{people.map(p => {
      const next = p.steps.find(s => !s.done)
      return <li key={p.employeeId}>
        <Avatar name={p.displayName} photoUrl={photos[p.employeeId]} />
        <div><strong>{p.displayName}</strong>
          <span className="muted">{p.doneCount} of {p.total}{next && ` · ${STEP_WORDS[next.id]}`}{next?.id === 'documents' && p.missingDocuments.length > 0 && `: ${p.missingDocuments.join(', ')}`}</span></div>
        <div className="controls">
          <button onClick={() => void act(p, 'complete')}>Mark complete</button>
          <button className="secondary" onClick={() => void act(p, 'stop')}>Stop</button>
        </div>
      </li>
    })}</ul>
  </>
}
