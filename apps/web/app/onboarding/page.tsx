'use client'
// PURPOSE: /onboarding: the six setup steps with done state, where to do each, and policy acceptance.
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ApiError, api } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import { STEP_WORDS, useOnboarding } from './OnboardingProgress'
import type { OnboardingStatus } from '../../../../features/onboarding/onboarding.ts'
import './onboarding.css'

type Policy = { version: number, body: string }

function Where({ id, status }: { id: string, status: OnboardingStatus }) {
  if (id === 'details') return <span className="muted">Add your birth date in <Link href="/settings">Settings</Link>. HR sets your department.</span>
  if (id === 'documents') return <span className="muted">Upload in <Link href="/profile">Profile</Link>{status.missingDocuments.length > 0 && <>. Still needed: {status.missingDocuments.join(', ')}</>}.</span>
  if (id === 'photo') return <span className="muted">Add one in <Link href="/settings">Settings</Link>.</span>
  if (id === 'face') return <span className="muted">Follow the face registration steps on <Link href="/">Home</Link>.</span>
  if (id === 'complete') return <span className="muted">HR/Admin will confirm.</span>
  return null
}

export default function OnboardingPage() {
  const { status, load, token } = useOnboarding()
  const [policy, setPolicy] = useState<Policy | null>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const loadPolicy = () => api<{ policy: Policy | null }>('/api/onboarding/policy', token).then(d => setPolicy(d.policy)).catch(() => setPolicy(null))
  useEffect(() => { void loadPolicy() }, [token]) // eslint-disable-line react-hooks/exhaustive-deps
  useOnRefresh(() => { void loadPolicy() })

  async function accept() {
    if (!policy || busy) return
    setBusy(true); setMessage('')
    try {
      await api('/api/onboarding/me/accept-policy', token, { method: 'POST', body: JSON.stringify({ version: policy.version }) })
      await load()
    } catch (error) {
      if (error instanceof ApiError && error.code === 'policy_changed') { await loadPolicy(); setMessage('The policy changed. Please read it again before accepting.') }
      else setMessage('Could not save that. Try again.')
    } finally { setBusy(false) }
  }

  return <section>
    <h1>Getting started</h1>
    {status === undefined ? <p className="muted">Loading…</p> : status === null ? <p className="muted">Nothing to set up right now.</p>
      : <div className="card">
        <p><strong>{status.doneCount} of {status.total} done</strong></p>
        {message && <p className="notice" role="status">{message}</p>}
        <ol className="onb-steps">{status.steps.map((s, i) => <li key={s.id}>
          <span className={'onb-mark' + (s.done ? ' done' : '')} aria-hidden="true">{s.done ? '✓' : i + 1}</span>
          <div>
            <strong>{STEP_WORDS[s.id]}</strong> <span className="sr-only">{s.done ? '(done)' : '(not done)'}</span>
            <div><Where id={s.id} status={status} /></div>
            {s.id === 'policy' && (policy ? <>
              <p className="onb-policy">{policy.body}</p>
              {!s.done && <button disabled={busy} onClick={() => void accept()}>I have read and accept</button>}
            </> : <span className="muted">No policy has been published yet.</span>)}
          </div>
        </li>)}</ol>
      </div>}
  </section>
}
