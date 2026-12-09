'use client'
// PURPOSE: Home card that links to field attendance, shown only to employees with field or work-from-home access.
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Icon, api, useAuth } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import './field.css'

/** Next action from the employee's latest punch of any source (kiosk or field), read the way Home reads it. */
export async function nextAction(token: string, signal: AbortSignal): Promise<'IN' | 'OUT'> {
  const { employeeId } = await api<{ employeeId: string }>('/api/me/face-enrollment', token, { signal })
  const { punches } = await api<{ punches: { action: 'IN' | 'OUT', recordedAt: string }[] }>('/api/employees/' + encodeURIComponent(employeeId) + '/punches', token, { signal })
  const last = punches.reduce<typeof punches[number] | null>((a, p) => !a || p.recordedAt > a.recordedAt ? p : a, null)
  // Same rule as the server: a check-in from an earlier IST day no longer needs a check-out.
  const istDay = (at: string | Date) => new Date(at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  return last?.action === 'IN' && istDay(last.recordedAt) === istDay(new Date()) ? 'OUT' : 'IN'
}

export function FieldCard() {
  const { token } = useAuth()
  const [next, setNext] = useState<'IN' | 'OUT' | null>(null)
  const [label, setLabel] = useState('Field')
  const [n, setN] = useState(0)
  useOnRefresh(() => setN(v => v + 1))
  useEffect(() => {
    const c = new AbortController()
    ;(async () => {
      const me = await api<{ access: 'FIELD' | 'WFH' | null }>('/api/field/me', token, { signal: c.signal })
      if (!me.access) return setNext(null)
      setLabel(me.access === 'WFH' ? 'Work from home' : 'Field')
      setNext(await nextAction(token, c.signal))
    })().catch(() => { if (!c.signal.aborted) setNext(null) })
    return () => c.abort()
  }, [token, n])
  if (!next) return null
  return <Link href="/field" className="card quick-link">
    <Icon name="pin" size={24} />
    <span><strong>{label} attendance today</strong><br />{next === 'IN' ? 'Check in here' : 'Check out here'}</span>
    <Icon name="chevron" size={18} />
  </Link>
}
