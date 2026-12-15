'use client'
// PURPOSE: Home card for work from home and field work: today's check-in, applying, or requests waiting for this manager.
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Icon, api, useAuth, useLive } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import './field.css'
import type { FieldMe } from '../../../../features/attendance/field.ts'

export const KIND_LABELS = { WFH: 'Work from home', FIELD: 'Field work' }

export type DayPunch = { action: 'IN' | 'OUT', recordedAt: string }

/** Today's punches (IST) from any source (kiosk or app), oldest first. */
export async function todayPunches(token: string, signal: AbortSignal): Promise<DayPunch[]> {
  const { employeeId } = await api<{ employeeId: string }>('/api/me/face-enrollment', token, { signal })
  const { punches } = await api<{ punches: DayPunch[] }>('/api/employees/' + encodeURIComponent(employeeId) + '/punches', token, { signal })
  const istDay = (at: string | Date) => new Date(at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  const today = istDay(new Date())
  return punches.filter(p => istDay(p.recordedAt) === today).sort((a, b) => a.recordedAt.localeCompare(b.recordedAt))
}
/** Same rule as the server: a check-in from an earlier IST day no longer needs a check-out. */
export const nextAction = (punches: DayPunch[]): 'IN' | 'OUT' => punches.at(-1)?.action === 'IN' ? 'OUT' : 'IN'

export function FieldCard() {
  const { token } = useAuth()
  const [card, setCard] = useState<{ title: string, line: string } | null>(null)
  const [n, setN] = useState(0)
  useOnRefresh(() => setN(v => v + 1))
  useLive(['field'], () => setN(v => v + 1))
  useEffect(() => {
    const c = new AbortController()
    ;(async () => {
      const me = await api<FieldMe>('/api/field/me', token, { signal: c.signal })
      const team = me.toDecide ? `${me.toDecide} team ${me.toDecide === 1 ? 'request' : 'requests'} to decide` : ''
      if (me.access) return setCard({ title: `${KIND_LABELS[me.access]} today`, line: nextAction(await todayPunches(token, c.signal)) === 'IN' ? 'Check in here' : 'Check out here' })
      if (team) return setCard({ title: 'Work from home & field work', line: team })
      setCard(me.options.length ? { title: me.options.map(o => KIND_LABELS[o.kind]).join(' & '), line: me.options.map(o => `${o.balance} ${o.balance === 1 ? 'credit' : 'credits'}`).join(' · ') + ' · Apply' } : null)
    })().catch(() => { if (!c.signal.aborted) setCard(null) })
    return () => c.abort()
  }, [token, n])
  if (!card) return null
  return <Link href="/field" className="card quick-link">
    <Icon name="pin" size={24} />
    <span><strong>{card.title}</strong><br />{card.line}</span>
    <Icon name="chevron" size={18} />
  </Link>
}
