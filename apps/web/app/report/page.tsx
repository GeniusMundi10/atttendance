'use client'
// PURPOSE: /report: the monthly report (team list for HR, Admin and managers, one person's card); the view lives in Report.tsx.
import { Suspense } from 'react'
import { Report } from './Report'

export default function Page() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Report /></Suspense>
}
