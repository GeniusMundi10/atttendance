'use client'
// PURPOSE: Home card that links to field attendance, shown only to employees with a field grant today.
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Icon, api, useAuth } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import './field.css'

export function FieldCard() {
  const { token } = useAuth()
  const [next, setNext] = useState<'IN' | 'OUT' | null>(null)
  const [n, setN] = useState(0)
  useOnRefresh(() => setN(v => v + 1))
  useEffect(() => {
    const c = new AbortController()
    ;(async () => {
      const me = await api<{ grant: unknown }>('/api/field/me', token, { signal: c.signal })
      if (!me.grant) return setNext(null)
      const { punches } = await api<{ punches: { action: 'IN' | 'OUT' }[] }>('/api/field/punches', token, { signal: c.signal })
      setNext(punches[0]?.action === 'IN' ? 'OUT' : 'IN') // newest first
    })().catch(() => { if (!c.signal.aborted) setNext(null) })
    return () => c.abort()
  }, [token, n])
  if (!next) return null
  return <Link href="/field" className="card quick-link">
    <Icon name="pin" size={24} />
    <span><strong>Field attendance today</strong><br />{next === 'IN' ? 'Check in here' : 'Check out here'}</span>
    <Icon name="chevron" size={18} />
  </Link>
}
