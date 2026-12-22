'use client'
// PURPOSE: The History tab: the signed-in person's own month as the attendance report (calendar, day line, breakdown), with Regularize on a missed punch.
import { Suspense } from 'react'
import { Report } from '../report/Report'

export default function HistoryPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Report mine /></Suspense>
}
