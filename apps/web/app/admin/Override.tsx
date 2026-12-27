'use client'
// PURPOSE: Change any leave, correction or work from home / field day someone already asked for (even decided or past ones). ChangeList is the list
// on its own (Leave and Corrections show it for the person being acted for); Override is the Admin section on the person page, which also
// links to applying for them. Every change needs a reason and lands in the person's History.
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ApiError, Icon, api, useAuth, useLive } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import { toast } from '../Toast'
import { dayText, hoursText, timeText } from '../dates'
import { KINDS_TEXT, PORTION_CHIP } from '../field/requests'
import { Fold } from './Fold'
import './people.css'
import type { LeaveRequest } from '../../../../features/leave/leave.ts'
import type { CorrectionDay } from '../../../../features/corrections/corrections.ts'
import type { FieldRequest, Kind, Portion } from '../../../../features/attendance/field.ts'

type Area = 'leave' | 'fix' | 'field'
type Status = 'PENDING' | 'APPROVED' | 'REJECTED'
/** One day of one request. `path` and `body` say how to override it; `times` only on corrections. */
type Item = { key: string, date: string, what: string, note: string, status: Status, path: string, body: object, paid?: 'PAID' | 'UNPAID', times?: { in: string, out: string } }

const AREAS: { key: Area, label: string, long: string, icon: 'leave' | 'fix' | 'home', href: string }[] = [
  { key: 'leave', label: 'Leave', long: 'Leave', icon: 'leave', href: '/leave?for=' },
  { key: 'fix', label: 'Corrections', long: 'Attendance correction', icon: 'fix', href: '/corrections?for=' },
  { key: 'field', label: 'WFH / Field', long: 'Work from home or field work', icon: 'home', href: '/field?for=' },
]
const STATUS: Record<Status, string> = { PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected' }
const TYPE = { PAID: 'Paid', UNPAID: 'Unpaid', OPTIONAL: 'Optional holiday', SHORT: 'Short leave' }
const ERRORS: Record<string, string> = {
  self_decision_forbidden: 'You cannot override your own requests.',
  no_paid_day_available: 'The paid day of that month is already used. Approve it as unpaid, or free the paid day first.',
  date_already_requested: 'Another request for that date is open or approved. Reject that one first.',
  correction_date_unavailable: 'Another correction for that date is open or approved. Reject that one first.',
  on_leave: 'They are on leave that day. Cancel the leave first.',
  invalid_proposed_order: 'Out must be after In.',
  proposed_time_required: 'Enter an In or an Out time.',
  already_decided: 'It already has that status. The list shows the latest.',
  request_cancelled: 'They cancelled this request themselves. Apply for them instead.',
  stale_correction_revision: 'This date just changed. The list shows the latest.',
  admin_only: 'Only an Admin or their reporting manager can do this.', access_denied: 'Only an Admin or their reporting manager can do this.',
}
const PAGE = 8
const hhmm = (iso: string | null) => iso ? new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }).format(new Date(iso)) : ''

async function load(area: Area, id: string, token: string, signal: AbortSignal): Promise<Item[]> {
  const who = encodeURIComponent(id)
  if (area === 'leave') return (await api<{ requests: LeaveRequest[] }>('/api/leave/requests?employeeId=' + who, token, { signal })).requests
    .filter(r => r.status !== 'CANCELLED').map((r): Item => ({
      key: r.id, date: r.workDate, status: r.status as Status, note: r.note, path: `/api/leave/requests/${r.id}/override`, body: {},
      what: TYPE[r.leaveType] + (r.leaveType === 'SHORT' ? ` · ${hoursText(r.shortHours ?? 0)}` : r.leaveType === 'OPTIONAL' ? '' : ' · ' + PORTION_CHIP[r.portion]),
      paid: r.leaveType === 'PAID' || r.leaveType === 'UNPAID' ? r.leaveType : undefined }))
  if (area === 'fix') return (await api<{ days: CorrectionDay[] }>('/api/corrections/requests?scope=person&employeeId=' + who, token, { signal })).days
    .map((d): Item => ({ key: d.dayId, date: d.date, status: d.status, note: d.reason, path: `/api/corrections/days/${d.dayId}/override`, body: { expectedRevision: d.revision },
      what: [d.proposedIn && 'In ' + timeText(d.proposedIn), d.proposedOut && 'Out ' + timeText(d.proposedOut)].filter(Boolean).join(' · '),
      times: { in: hhmm(d.proposedIn), out: hhmm(d.proposedOut) } }))
  return (await api<{ requests: FieldRequest[] }>('/api/field/requests?scope=person&employeeId=' + who, token, { signal })).requests
    .flatMap(r => r.days.filter(d => d.status !== 'CANCELLED').map((d): Item => ({ key: r.id + d.date, date: d.date, status: d.status as Status, note: r.note,
      path: `/api/field/requests/${r.id}/override`, body: { date: d.date }, what: `${KINDS_TEXT[r.kind as Kind]} · ${PORTION_CHIP[d.portion as Portion]}` })))
}

/** The open row: a reason, then only the changes that make sense from the current status. */
function Change({ item, busy, onSend }: { item: Item, busy: boolean, onSend: (body: object, done: string) => void }) {
  const [reason, setReason] = useState('')
  const [times, setTimes] = useState(item.times ?? { in: '', out: '' })
  const utc = (t: string) => t ? new Date(`${item.date}T${t}:00+05:30`).toISOString() : null
  const edited = !!item.times && (times.in !== item.times.in || times.out !== item.times.out)
  const approved = item.status === 'APPROVED', day = dayText(item.date)
  // Only a time that was edited is sent, so an untouched one keeps its seconds.
  const approve = { decision: 'APPROVE', ...(item.times && times.in !== item.times.in ? { proposedIn: utc(times.in) } : {}), ...(item.times && times.out !== item.times.out ? { proposedOut: utc(times.out) } : {}) }
  const actions: { label: string, body: object, done: string, plain?: boolean, off?: boolean }[] = [
    ...(item.paid ? (['PAID', 'UNPAID'] as const).filter(t => !approved || t !== item.paid).map(t => ({
      label: `${approved ? 'Change to' : 'Approve as'} ${t.toLowerCase()}`, body: { decision: 'APPROVE', leaveType: t }, done: `${day} is now ${t.toLowerCase()} leave.`, plain: !approved && t !== item.paid }))
      : item.times && approved ? [{ label: 'Save new times', body: approve, done: `${day} times changed.`, off: !edited || (!times.in && !times.out) }]
      : approved ? [] : [{ label: 'Approve', body: approve, done: `${day} approved.`, off: !!item.times && !times.in && !times.out }]),
    ...(item.status === 'REJECTED' ? [] : [{ label: approved ? 'Cancel this day' : 'Reject', body: { decision: 'REJECT' }, done: `${day} ${approved ? 'cancelled' : 'rejected'}.`, plain: true }]),
  ]
  return <div className="ov-edit">
    {item.note && <p className="muted small">Their reason: {item.note}</p>}
    {item.times && <div className="ov-times">
      <label>In<input type="time" value={times.in} onChange={e => setTimes(t => ({ ...t, in: e.target.value }))} /></label>
      <label>Out<input type="time" value={times.out} onChange={e => setTimes(t => ({ ...t, out: e.target.value }))} /></label>
    </div>}
    <label>Your reason<input maxLength={500} placeholder="Why you are changing it" value={reason} onChange={e => setReason(e.target.value)} /></label>
    <div className="ov-actions">{actions.map(a => <button key={a.label} type="button" className={a.plain ? 'secondary' : undefined} disabled={busy || !reason.trim() || a.off}
      onClick={() => onSend({ ...item.body, ...a.body, reason: reason.trim() }, a.done)}>{a.label}</button>)}</div>
  </div>
}

/** One person's days of one kind, newest first; tap a day to change it. Key it by person and area. `refresh` reloads when it changes. */
export function ChangeList({ area, employeeId, refresh = 0, onChanged }: { area: Area, employeeId: string, refresh?: number, onChanged?: () => void }) {
  const { token } = useAuth()
  const [items, setItems] = useState<Item[] | null>(null)
  const [open, setOpen] = useState('')
  const [shown, setShown] = useState(PAGE)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [n, setN] = useState(0)
  const reload = () => setN(v => v + 1)
  useOnRefresh(reload)
  useLive(['leave', 'correction', 'field'], reload)
  useEffect(() => {
    const c = new AbortController()
    load(area, employeeId, token, c.signal).then(list => setItems(list.sort((a, b) => b.date.localeCompare(a.date))))
      .catch(() => { if (!c.signal.aborted) { setItems([]); setError('Could not load the list. Pull down to try again.') } })
    return () => c.abort()
  }, [area, employeeId, token, n, refresh])
  async function send(item: Item, body: object, done: string) {
    if (busy) return
    setBusy(true); setError('')
    try { await api(item.path, token, { method: 'POST', body: JSON.stringify(body) }); toast(done); setOpen(''); onChanged?.() }
    catch (e) { setError((e instanceof ApiError && ERRORS[e.code]) || 'That did not go through. Try again.') }
    finally { setBusy(false); reload() }
  }
  return <>
      {error && <p className="form-error" role="alert">{error}</p>}
      {items === null ? <p className="muted">Loading…</p> : !items.length ? !error && <p className="muted ov-empty">Nothing here yet.</p> : <ul className="ov-list">{items.slice(0, shown).map(item => <li key={item.key}>
        <button type="button" className="ov-row" aria-expanded={open === item.key} onClick={() => { setOpen(o => o === item.key ? '' : item.key); setError('') }}>
          <span className="who"><b>{dayText(item.date)}</b><small>{item.what}</small></span>
          <span className={'status ' + item.status.toLowerCase()}>{STATUS[item.status]}</span><Icon name="chevron" size={14} />
        </button>
        {open === item.key && <Change item={item} busy={busy} onSend={(body, done) => void send(item, body, done)} />}
      </li>)}</ul>}
      {items && items.length > shown && <button type="button" className="hide" onClick={() => setShown(s => s + PAGE)}><Icon name="down" size={14} /> Show {Math.min(PAGE, items.length - shown)} more</button>}
  </>
}

export function Override({ employeeId, name, onChanged }: { employeeId: string, name: string, onChanged: () => void }) {
  const [mode, setMode] = useState<'change' | 'apply'>('change')
  const [area, setArea] = useState<Area>('leave')
  const first = name.split(' ')[0]

  return <Fold title="Override" icon="settings" group="person" sub="Change a decision, or apply for them">
    <div className="segmented two" role="radiogroup" aria-label="What to do">
      {([['change', 'Change a decision'], ['apply', 'Apply for them']] as const).map(([key, label]) =>
        <button key={key} type="button" role="radio" aria-checked={mode === key} className={mode === key ? 'on' : undefined} onClick={() => setMode(key)}>{label}</button>)}
    </div>
    <p className="muted small ov-hint">{mode === 'change' ? `Approve, reject or edit anything ${first} asked for, even past days.` : `Add something new for ${first}. It is approved straight away.`}</p>
    {mode === 'apply' ? <ul className="ov-list">{AREAS.map(a => <li key={a.key}><Link className="ov-row" href={a.href + encodeURIComponent(employeeId)}>
      <span className="tile"><Icon name={a.icon} size={16} /></span><span className="who"><b>{a.long}</b></span><Icon name="chevron" size={14} /></Link></li>)}</ul>
    : <>
      <div className="segmented" role="radiogroup" aria-label="Kind of request">
        {AREAS.map(a => <button key={a.key} type="button" role="radio" aria-checked={area === a.key} className={area === a.key ? 'on' : undefined} onClick={() => setArea(a.key)}>{a.label}</button>)}
      </div>
      <ChangeList key={area} area={area} employeeId={employeeId} onChanged={onChanged} />
    </>}
  </Fold>
}
