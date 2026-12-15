'use client'
// PURPOSE: The small house (or pin) badge shown next to a person's name on a day they are approved for work from home or field work.
import { useEffect, useState } from 'react'
import { Icon, api, cached, useAuth, useLive } from '../AppShell'
import type { Kind } from '../../../../features/attendance/field.ts'

/** employeeId → date → kind, for approved days only. */
export type Marks = Record<string, Record<string, Kind>>

const addDays = (date: string, n: number) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10)
export const monthEnd = (month: string) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10) }
/** Last ~two months up to today, for lists that span days. */
export const recent = (today: string) => [addDays(today, -60), today] as const

const NONE: Marks = {}
export function useFieldMarks(from: string, to = from, enabled = true): Marks {
  const { token } = useAuth()
  const path = `/api/field/marks?from=${from}&to=${to}`
  const [marks, setMarks] = useState<Marks>(() => cached<{ marks: Marks }>(path)?.marks ?? {})
  const [n, setN] = useState(0)
  useLive(['field'], () => setN(v => v + 1))
  useEffect(() => {
    if (!enabled) return
    const c = new AbortController()
    api<{ marks: Marks }>(path, token, { signal: c.signal }).then(d => setMarks(d.marks)).catch(() => {})
    return () => c.abort()
  }, [token, path, n, enabled])
  return enabled ? marks : NONE
}

export const MARK_TEXT: Record<Kind, string> = { WFH: 'Work from home', FIELD: 'Field work' }

/** Bare icon for the hours pill of an attendance row. */
export function FieldIcon({ kind }: { kind: Kind }) {
  return <><Icon name={kind === 'FIELD' ? 'pin' : 'home'} size={12} /><span className="sr-only">{MARK_TEXT[kind]}</span></>
}

export function FieldMark({ kind }: { kind?: Kind }) {
  if (!kind) return null
  return <span className={'wfi' + (kind === 'FIELD' ? ' fd' : '')} title={MARK_TEXT[kind]}><Icon name={kind === 'FIELD' ? 'pin' : 'home'} size={10} /><span className="sr-only">{MARK_TEXT[kind]}</span></span>
}

/** Text version for people lists, profiles and request names: a small superscript WFH / FIELD. */
export function FieldTag({ kind }: { kind?: Kind }) {
  if (!kind) return null
  return <sup className={'wf' + (kind === 'FIELD' ? ' fd' : '')} title={MARK_TEXT[kind]}>{kind}</sup>
}
