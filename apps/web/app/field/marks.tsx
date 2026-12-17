'use client'
// PURPOSE: The small house (or pin) badge shown next to a person's name on a day they are approved for work from home or field work.
import { useEffect, useState } from 'react'
import { Icon, api, cached, useAuth, useLive } from '../AppShell'
import { PORTION_TEXT } from './requests'
import type { Kind, Portion } from '../../../../features/attendance/field.ts'

/** employeeId → date → kind, for approved days only. */
export type Marks = Record<string, Record<string, Kind>>
export type Half = Exclude<Portion, 'FULL'>
/** employeeId → date → which half, for approved half days only. A marked day that is not listed here is a whole day. */
export type Halves = Record<string, Record<string, Half>>

const addDays = (date: string, n: number) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10)
export const monthEnd = (month: string) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10) }
/** Last ~two months up to today, for lists that span days. */
export const recent = (today: string) => [addDays(today, -60), today] as const

const NONE = { marks: {} as Marks, halves: {} as Halves }
export function useFieldMarks(from: string, to = from, enabled = true): { marks: Marks, halves: Halves } {
  const { token } = useAuth()
  const path = `/api/field/marks?from=${from}&to=${to}`
  const [data, setData] = useState<{ marks: Marks, halves: Halves }>(() => { const c = cached<{ marks: Marks, halves?: Halves }>(path); return { marks: c?.marks ?? {}, halves: c?.halves ?? {} } })
  const [n, setN] = useState(0)
  useLive(['field'], () => setN(v => v + 1))
  useEffect(() => {
    if (!enabled) return
    const c = new AbortController()
    api<{ marks: Marks, halves?: Halves }>(path, token, { signal: c.signal }).then(d => setData({ marks: d.marks, halves: d.halves ?? {} })).catch(() => {})
    return () => c.abort()
  }, [token, path, n, enabled])
  return enabled ? data : NONE
}

export const MARK_TEXT: Record<Kind, string> = { WFH: 'Work from home', FIELD: 'Field work' }
/** "Work from home" or, for a half day, "Work from home · First half (morning)". */
export const markText = (kind: Kind, half?: Half) => MARK_TEXT[kind] + (half ? ' · ' + PORTION_TEXT[half] : '')

/** Bare icon for the hours pill of an attendance row. */
export function FieldIcon({ kind, half }: { kind: Kind, half?: Half }) {
  return <><Icon name={kind === 'FIELD' ? 'pin' : 'home'} size={12} /><span className="sr-only">{markText(kind, half)}</span></>
}

export function FieldMark({ kind, half }: { kind?: Kind, half?: Half }) {
  if (!kind) return null
  return <span className={'wfi' + (kind === 'FIELD' ? ' fd' : '')} title={markText(kind, half)}><Icon name={kind === 'FIELD' ? 'pin' : 'home'} size={10} /><span className="sr-only">{markText(kind, half)}</span></span>
}

/** Text version for people lists, profiles and request names: a small superscript WFH / FIELD, with ½ on a half day. */
export function FieldTag({ kind, half }: { kind?: Kind, half?: Half }) {
  if (!kind) return null
  return <sup className={'wf' + (kind === 'FIELD' ? ' fd' : '')} title={markText(kind, half)}>{kind}{half && '½'}</sup>
}
