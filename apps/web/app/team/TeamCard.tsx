'use client'
// PURPOSE: Home row for a reporting manager without an operator role: opens My team and shows how many requests wait (operators see theirs on Admin Home).
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Icon, api, cached, useAuth, useLive } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import '../field/field.css'
import type { Team } from '../../../../features/access/team.ts'

const TEAM = '/api/profile/team'
export function useTeam(): Team | null {
  const { token } = useAuth()
  const [team, setTeam] = useState<Team | null>(() => cached<Team>(TEAM) ?? null)
  const [n, setN] = useState(0)
  useOnRefresh(() => setN(v => v + 1))
  useLive(['notification'], () => setN(v => v + 1))
  useEffect(() => {
    const c = new AbortController()
    api<Team>(TEAM, token, { signal: c.signal }).then(setTeam).catch(() => {})
    return () => c.abort()
  }, [token, n])
  return team
}

export function TeamCard() {
  const team = useTeam()
  if (team?.role !== 'MANAGER') return null
  return <Link href="/team" className="link-row wfh-link">
    <span className="tile wfh-tile"><Icon name="users" size={18} /></span>
    <span className="who"><b>My team</b><small>{team.people.length} {team.people.length === 1 ? 'person' : 'people'}</small></span>
    {team.waiting > 0 && <span className="status pending">{team.waiting} waiting</span>}
    <Icon name="chevron" size={16} />
  </Link>
}
