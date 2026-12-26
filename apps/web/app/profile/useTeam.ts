'use client'
// PURPOSE: The signed-in person's own role and reporting manager, for Profile.
import { useEffect, useState } from 'react'
import { api, cached, useAuth, useLive } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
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
