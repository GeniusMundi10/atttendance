'use client'
// PURPOSE: Home card "Getting started: N of 6 done" with a progress bar, shown only while onboarding is on and unfinished.
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { api, useAuth } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import type { OnboardingStatus, StepId } from '../../../../features/onboarding/onboarding.ts'
import './onboarding.css'

/** Plain wording for each step, shared by the employee page and Admin. */
export const STEP_WORDS: Record<StepId, string> = {
  details: 'Fill in your details', documents: 'Upload your documents', photo: 'Add your photo',
  face: 'Register your face', policy: 'Accept the policy', complete: 'HR confirms you are done',
}

export function useOnboarding() {
  const { token } = useAuth()
  const [status, setStatus] = useState<OnboardingStatus | null | undefined>(undefined)
  const load = useCallback(() => api<{ onboarding: OnboardingStatus | null }>('/api/onboarding/me', token)
    .then(d => setStatus(d.onboarding)).catch(() => setStatus(null)), [token])
  useEffect(() => { void load() }, [load])
  useOnRefresh(() => { void load() })
  return { status, load, token }
}

export function OnboardingProgress() {
  const { status } = useOnboarding()
  if (!status || status.completedAt) return null
  return <div className="card onb-card">
    <strong>Getting started: {status.doneCount} of {status.total} done</strong>
    <div className="onb-bar" role="progressbar" aria-label="Onboarding progress" aria-valuemin={0} aria-valuemax={status.total} aria-valuenow={status.doneCount}>
      <span style={{ width: `${(status.doneCount / status.total) * 100}%` }} />
    </div>
    <Link href="/onboarding">See what&apos;s left</Link>
  </div>
}
