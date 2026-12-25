'use client'
// PURPOSE: One decided-requests list (last 90 days, who decided, when, why) for every Admin request panel; each panel supplies its own loader.
import { useEffect, useState } from 'react'
import { Icon, api } from '../AppShell'
import { dayText, hoursText } from '../dates'
import { STATUS, sizeText, span } from '../field/requests'
import '../field/field.css'
import type { FieldRequest } from '../../../../features/attendance/field.ts'

export type HistoryRow = { id: string, who: string, what: string, status: string, decidedBy: string | null, decidedAt: string | null, reason: string }
export type Load = (signal: AbortSignal) => Promise<HistoryRow[]>

const stamp = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const tone = (status: string) => /reject|expired/i.test(status) ? 'no' : /approv|issued/i.test(status) ? 'ok' : 'part'
const clock = (iso: string) => new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date(iso))
const cut = (rows: HistoryRow[]) => rows.filter(r => !r.decidedAt || Date.now() - Date.parse(r.decidedAt) < 90 * 86400000)

/** The loader for one Admin request panel, or null where no decided list exists yet. */
export function historyLoader(key: string, token: string, nameOf: (id: string) => string): Load | null {
  const get = <T,>(path: string, signal: AbortSignal) => api<T>(path, token, { signal })
  if (key === 'leave') return async s => cut((await get<{ requests: { id: string, employeeName: string, workDate: string, leaveType: string, portion: string, shortHours: number | null, status: string, decidedBy: string, decisionReason: string, updatedAt: string }[] }>('/api/leave/requests', s)).requests
    .filter(r => r.status !== 'PENDING').map(r => ({ id: r.id, who: r.employeeName, what: `${dayText(r.workDate)} · ${r.leaveType === 'SHORT' ? `Short leave · ${hoursText(r.shortHours ?? 0)}` : r.leaveType[0] + r.leaveType.slice(1).toLowerCase() + (r.portion === 'FULL' ? '' : ' · ' + (r.portion === 'FIRST_HALF' ? '1st half' : '2nd half'))}`,
      status: STATUS_TEXT[r.status] ?? r.status, decidedBy: r.decidedBy || null, decidedAt: r.updatedAt, reason: r.decisionReason })))
  if (key === 'fixes') return async s => cut((await get<{ days: { dayId: string, employeeId: string, date: string, corrected: { action: string, at: string }[], status: string, overrideReason: string | null, decidedBy: string | null, decidedAt: string | null }[] }>('/api/corrections/requests?scope=review&decided=1', s)).days
    .map(d => ({ id: d.dayId, who: nameOf(d.employeeId), what: `${dayText(d.date)} · ${d.corrected.map(c => `${c.action === 'IN' ? 'In' : 'Out'} ${clock(c.at)}`).join(' · ') || 'Correction'}`,
      status: STATUS_TEXT[d.status] ?? d.status, decidedBy: d.decidedBy, decidedAt: d.decidedAt, reason: d.overrideReason ?? '' })))
  if (key === 'wfh') return async s => (await get<{ requests: FieldRequest[] }>('/api/field/requests?scope=decided', s)).requests.map(r => {
    const live = r.days.filter(d => d.status !== 'CANCELLED'), ok = live.filter(d => d.status === 'APPROVED').length
    return { id: r.id, who: r.displayName, what: `${r.kind === 'FIELD' ? 'Field' : 'WFH'} · ${span(r.days)} · ${sizeText(r.days, true)}`,
      status: r.status === 'PARTIAL' ? `${ok} of ${live.length} days` : STATUS[r.status].text, decidedBy: r.decidedBy ?? null, decidedAt: null, reason: '' }
  })
  if (key === 'reset') return async s => (await get<{ requests: { id: string, displayName: string, employeeCode: string, email: string | null, status: string, decidedAt: string | null, decidedBy: string | null }[] }>('/api/password-reset/requests?scope=decided', s)).requests
    .map(r => ({ id: r.id, who: r.displayName, what: [r.employeeCode, r.email].filter(Boolean).join(' · '), status: STATUS_TEXT[r.status] ?? r.status[0] + r.status.slice(1).toLowerCase(), decidedBy: r.decidedBy, decidedAt: r.decidedAt, reason: '' }))
  return null
}
const STATUS_TEXT: Record<string, string> = { APPROVED: 'Approved', REJECTED: 'Rejected', ISSUED: 'Code issued', EXPIRED: 'Expired', CANCELLED: 'Cancelled' }

export function RequestHistory({ load, hint }: { load: Load | null, hint?: string }) {
  const [rows, setRows] = useState<HistoryRow[] | null>(null)
  const [query, setQuery] = useState('')
  useEffect(() => {
    if (!load) return
    const c = new AbortController()
    load(c.signal).then(setRows).catch(() => { if (!c.signal.aborted) setRows([]) })
    return () => c.abort()
    // Runs once per mount (the screen keys it by panel): `load` is rebuilt on every render of the parent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  if (!load) return <p className="muted">History for this panel comes later.</p>
  const shown = (rows ?? []).filter(r => r.who.toLowerCase().includes(query.trim().toLowerCase()))
  return <>
    <label className="search"><Icon name="search" size={18} /><input type="search" placeholder="Search employee" aria-label="Search employees" value={query} onChange={e => setQuery(e.target.value)} /></label>
    {rows === null ? <p className="muted">Loading…</p> : shown.length === 0 ? <p className="muted">Nothing decided in the last 90 days.</p>
      : <ul className="rq-list" style={{ background: 'var(--surface)' }}>{shown.map(r => <li key={r.id} className="rq"><div className="rq-head" style={{ cursor: 'default' }}>
        <span className="who"><b>{r.who}</b><small>{r.what}</small>
          <small>{[r.decidedBy && `${r.decidedBy.split(' ')[0]}`, r.decidedAt && stamp.format(new Date(r.decidedAt)), r.reason].filter(Boolean).join(' · ')}</small></span>
        <span className={'pill ' + tone(r.status)}>{r.status}</span>
      </div></li>)}</ul>}
    <p className="hint" style={{ margin: '12px 4px' }}>{hint ?? 'Last 90 days.'}</p>
  </>
}
