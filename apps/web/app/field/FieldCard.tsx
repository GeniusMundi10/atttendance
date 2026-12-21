'use client'
// PURPOSE: Home card for work from home and field work: on an approved day the check-in or check-out itself, otherwise a link to apply.
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Icon, api, cached, useAuth, useLive } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import { KINDS_TEXT, istToday } from './requests'
import { useFieldPunch } from './usePunch'
import { TodayCard, nextAction, type DayPunch } from './TodayCard'
import './field.css'
import type { FieldMe, FieldRequest } from '../../../../features/attendance/field.ts'

export const KIND_LABELS = KINDS_TEXT
export { nextAction, type DayPunch }

/** Today's punches (IST) from any source (kiosk or app), oldest first. */
export async function todayPunches(token: string, signal: AbortSignal): Promise<DayPunch[]> {
  const { employeeId } = await api<{ employeeId: string }>('/api/me/face-enrollment', token, { signal })
  const { punches } = await api<{ punches: DayPunch[] }>('/api/employees/' + encodeURIComponent(employeeId) + '/punches', token, { signal })
  const istDay = (at: string | Date) => new Date(at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  const today = istDay(new Date())
  return punches.filter(p => istDay(p.recordedAt) === today).sort((a, b) => a.recordedAt.localeCompare(b.recordedAt))
}

/** True when today is an approved work from home / field day, so Home can leave out the kiosk line. */
export function useFieldToday(): boolean {
  const { token } = useAuth()
  const [on, setOn] = useState(() => (cached<FieldMe>('/api/field/me')?.access ?? null) !== null)
  const [n, setN] = useState(0)
  useLive(['field'], () => setN(v => v + 1)) // an approval flips the card without polling
  useEffect(() => {
    const c = new AbortController()
    api<FieldMe>('/api/field/me', token, { signal: c.signal }).then(m => { if (!c.signal.aborted) setOn(m.access !== null) }).catch(() => {})
    return () => c.abort()
  }, [token, n])
  return on
}

type Loaded = { me: FieldMe, requests: FieldRequest[], punches: DayPunch[] }

export function FieldCard() {
  const { token } = useAuth()
  const [data, setData] = useState<Loaded | null>(null)
  const [n, setN] = useState(0)
  const reload = () => setN(v => v + 1)
  const check = useFieldPunch(reload)
  useOnRefresh(reload)
  useLive(['field', 'punch'], reload)
  useEffect(() => {
    const c = new AbortController()
    ;(async () => {
      const me = await api<FieldMe>('/api/field/me', token, { signal: c.signal })
      // People with no work from home option have nothing to show: one request, not three.
      const requests = me.access || me.options.length ? (await api<{ requests: FieldRequest[] }>('/api/field/requests?scope=open', token, { signal: c.signal })).requests.filter(r => r.mine) : []
      setData({ me, requests, punches: me.access ? await todayPunches(token, c.signal) : [] })
    })().catch(() => { if (!c.signal.aborted) setData(null) })
    return () => c.abort()
  }, [token, n])
  if (!data) return null
  const { me, requests, punches } = data
  const today = istToday()

  if (me.access) {
    const approver = requests.find(r => r.days.some(d => d.date === today && d.status === 'APPROVED'))?.decidedBy ?? ''
    return <TodayCard kind={me.access} portion={me.portion} punches={punches} approvedBy={approver} check={check} />
  }
  const waiting = requests.some(r => r.days.some(d => d.date === today && d.status === 'PENDING'))
  if (!waiting && !me.options.length) return null
  const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'} left`
  // One option: its name on top, days below. Both: a short name before each count.
  const [only, both] = me.options
  return <Link href="/field" className="link-row wfh-link">
    <span className="tile wfh-tile"><Icon name={only?.kind === 'FIELD' && !both ? 'pin' : 'home'} size={18} /></span>
    <span className="who"><b>{both || !only ? 'WFH & field work' : KIND_LABELS[only.kind]}</b>
      <small>{both ? me.options.map(o => `${o.kind === 'WFH' ? 'WFH' : 'Field'} ${o.balance}`).join(' · ') + ' days left' : only ? days(only.balance) : 'Today'}</small></span>
    {waiting ? <span className="status pending">Waiting</span> : <span className="wfh-apply">Apply</span>}
    <Icon name="chevron" size={16} />
  </Link>
}
