'use client'
// PURPOSE: HR/ADMIN workspace: today's digest and open requests in two expandable strips, then people, access and attendance records.
import { ViewTransition, startTransition, useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import Link from 'next/link'
import './polish.css'
import { ApiError, Icon, api, cached, useAuth, useLive } from '../AppShell'
import { duration } from '../Home'
import { dayText } from '../dates'
import { LeaveRequests, type LeaveRequest } from '../leave/LeavePortal'
import { Avatar, DEPARTMENT_LABELS } from '../Avatar'
import { Birthdays } from './Birthdays'
import { DocumentsReview } from './DocumentsReview'
import { ExpiringDocs } from './ExpiringDocs'
import { FieldPunches } from './FieldPunches'
import { Fold, RequestCard } from './Cards'
import { FieldHistory, FieldQueue } from './FieldQueue'
import { OnboardingRow } from './OnboardingRow'
import { PeopleList } from './PeopleList'
import { PolicyEditor } from './PolicyEditor'
import { PresentBreakdown } from './PresentBreakdown'
import { useOnRefresh } from '../PullToRefresh'
import { DayRow, worked, type EffectiveDay, type Receipt } from '../history/DayRow'
import { clockText, digest, type Status } from './digest'
import type { TeamDay } from '../../../../features/schedule/schedule.ts'
import type { Department, DirectoryEntry } from '../../../../features/access/profile.ts'
import type { FieldRequest } from '../../../../features/attendance/field.ts'
import { toast } from '../Toast'
import { FieldIcon, markText, monthEnd, useFieldMarks } from '../field/marks'

type Person = { employeeId: string, employeeCode: string, displayName: string }
type Queue = { pendingApprovals: Person[], reregistrationRequests: (Person & { requestId: string, reason: string, createdAt: string })[] }
type Signup = { requestId: string, email: string, displayName: string, createdAt: string }
type AdminCandidate = { employeeId: string, employeeCode: string, displayName: string, email: string | null, role: 'HR' | 'ADMIN' | null }
type Employee = { employeeId: string, displayName: string }
type Correction = { dayId: string, employeeId: string, date: string, proposedIn: string | null, proposedOut: string | null, reason: string, revision: number }
type ReqKey = 'leave' | 'fixes' | 'face' | 'accounts' | 'wfh'
type Dir = Record<string, DirectoryEntry>
type View = 'home' | 'people' | 'records' | 'fieldhistory'
type Mode = 'month' | 'employee' | 'day'
type Attendance = Record<string, { days: EffectiveDay[], punches: Receipt[] }>

const monthShort = new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const dateChip = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
const timeOnly = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
let lastUpdated = '' // when the queues last loaded, so a revisit shows it at once
const REQ: { key: ReqKey, label: string, icon: 'leave' | 'fix' | 'face' | 'userplus' | 'home' }[] = [
  { key: 'leave', label: 'Leave', icon: 'leave' }, { key: 'fixes', label: 'Corrections', icon: 'fix' },
  { key: 'face', label: 'Face reset', icon: 'face' }, { key: 'accounts', label: 'Accounts', icon: 'userplus' },
  { key: 'wfh', label: 'WFH/Field', icon: 'home' },
]
const ATT: { key: Status, label: string }[] = [{ key: 'notin', label: 'Not in yet' }, { key: 'late', label: 'Late' }, { key: 'in', label: 'Present' }, { key: 'leave', label: 'On leave' }]
/** Waiting more than two days since it was submitted. */
const isStale = (iso?: string | null) => !!iso && Date.now() - new Date(iso).getTime() > 2 * 24 * 60 * 60 * 1000
const present = (days: EffectiveDay[]) => { const n = days.filter(d => d.in).length; return `${n} ${n === 1 ? 'day' : 'days'} present` }

function DepartmentFilter({ value, onChange }: { value: string, onChange: (value: string) => void }) {
  return <label className="dept-filter">Department<select value={value} onChange={e => onChange(e.target.value)}>
    <option value="">All departments</option>
    {Object.entries(DEPARTMENT_LABELS).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
  </select></label>
}

function AttendanceLookup({ roster, attendance, dir }: { roster: Employee[], attendance: Attendance | null, dir: Dir }) {
  const [mode, setMode] = useState<Mode>('month')
  const [month, setMonth] = useState(() => istToday().slice(0, 7))
  const [day, setDay] = useState(istToday)
  const [selected, setSelected] = useState('')
  const { marks, halves } = useFieldMarks(mode === 'day' ? day : month + '-01', mode === 'day' ? day : monthEnd(month), mode !== 'month')
  const employee = selected || roster[0]?.employeeId || ''
  const inMonth = (id: string) => (attendance?.[id]?.days ?? []).filter(d => d.date.startsWith(month))
  // Months that have any attendance, plus the current one, newest first.
  const months = [...new Set([istToday().slice(0, 7), ...Object.values(attendance ?? {}).flatMap(a => a.days.map(d => d.date.slice(0, 7)))])].sort().reverse()
  const total = (days: EffectiveDay[]) => duration(days.reduce((sum, d) => sum + worked(d), 0))

  return <>
    <div className="segmented" role="tablist" aria-label="Lookup by">
      {(['month', 'employee', 'day'] as const).map(m => <button key={m} role="tab" aria-selected={mode === m} className={mode === m ? 'on' : undefined} onClick={() => setMode(m)}>
        {m === 'month' ? 'Month' : m === 'employee' ? 'Employee' : 'Day'}</button>)}
    </div>
    <div className="lookup-controls">
      {mode === 'employee' && <label>Employee<select value={employee} onChange={e => setSelected(e.target.value)}>{roster.map(e => <option key={e.employeeId} value={e.employeeId}>{e.displayName}</option>)}</select></label>}
      {mode !== 'day' ? <label>Month<select value={month} onChange={e => setMonth(e.target.value)}>
        {months.map(m => <option key={m} value={m}>{monthShort.format(new Date(m + '-15T12:00:00+05:30'))}</option>)}
      </select></label>
        : <label>Day<input type="date" value={day} onChange={e => setDay(e.target.value)} /></label>}
    </div>
    {attendance === null ? <p className="muted">Loading…</p> : roster.length === 0 ? <p className="muted">No employees yet.</p>
      : mode === 'month' ? <ul className="recent">{roster.map(e => {
        const days = inMonth(e.employeeId)
        return <li key={e.employeeId} className="tappable"><button type="button" onClick={() => { setSelected(e.employeeId); setMode('employee') }}>
          <Avatar name={e.displayName} photoUrl={dir[e.employeeId]?.photoUrl} size={28} />
          <span className="day">{e.displayName}</span>
          <span className="range">{present(days)}</span>
          <span className="hours">{total(days)}</span>
        </button></li>
      })}</ul>
      : mode === 'employee' ? (() => {
        const days = inMonth(employee)
        return days.length ? <>
          <p className="muted small">{present(days)} · {total(days)} worked</p>
          <div className="day-rows">{days.map(d => <DayRow key={d.date} slim day={d} punches={attendance[employee]?.punches ?? []} kind={marks[employee]?.[d.date]} half={halves[employee]?.[d.date]} />)}</div>
        </> : <p className="muted">No attendance this month.</p>
      })()
      : <div className="day-rows">{roster.map(e => {
        const d = attendance[e.employeeId]?.days.find(x => x.date === day)
        const m = marks[e.employeeId]?.[day], h = halves[e.employeeId]?.[day], notYet = m && day === istToday()
        return d ? <DayRow key={e.employeeId} slim day={d} punches={attendance[e.employeeId]!.punches} name={e.displayName} kind={m} half={h} />
          : <div key={e.employeeId} className="day-row slim absent-row">
            <span className="slim-label">{e.displayName}</span>
            <span className="slim-times muted">{notYet ? 'Not in yet' : 'No punch'}</span>
            <b className={'slim-hours ' + (notYet ? 'soon' : 'absent') + (m ? ' wf' + (m === 'FIELD' ? ' fd' : '') : '')} title={m ? markText(m, h) : undefined}>{m && <FieldIcon kind={m} half={h} />}{notYet ? 'Not in' : 'Absent'}</b>
          </div>
      })}</div>}
  </>
}

/** Four options in one thin strip; the white pill slides under the open one and hides when none is open. */
function Strip({ items, current, shown, onPick, label }: { items: { key: string, label: string, count: number, icon?: 'leave' | 'fix' | 'face' | 'userplus' | 'home', stale?: boolean }[], current: string, shown: boolean, onPick: (key: string) => void, label: string }) {
  const index = Math.max(0, items.findIndex(i => i.key === current))
  // The count is keyed so React remounts it on change and the pop animation replays.
  return <div className="strip" role="group" aria-label={label} style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
    <span className="strip-pill" aria-hidden="true" style={{ left: `calc(3px + ${index} * (100% - 6px) / ${items.length})`, width: `calc((100% - 6px) / ${items.length})`, opacity: shown ? 1 : 0 }} />
    {items.map(item => <button key={item.key} type="button" aria-expanded={shown && current === item.key} className={shown && current === item.key ? 'on' : undefined} onClick={() => onPick(item.key)}>
      {item.icon ? <><Icon name={item.icon} size={20} /><span className="strip-label">{item.label}</span>{item.count > 0 && <span key={item.count} className="strip-badge">{item.count}</span>}
          {item.stale && <><span className="stale-dot" aria-hidden="true" /><span className="sr-only">waiting over 2 days</span></>}</>
        : <><span key={item.count} className="strip-num">{item.count}</span><span className="strip-label">{item.label}</span></>}
    </button>)}
  </div>
}

function PanelHead({ title, sub, onHide, onHistory }: { title: string, sub: string, onHide: () => void, onHistory?: () => void }) {
  return <div className="panel-head"><div><b>{title}</b><span> · {sub}</span></div><span className="tools">{onHistory && <button type="button" className="hide" onClick={onHistory}><Icon name="history" size={14} /> History</button>}<button type="button" className="hide" onClick={onHide}>Hide <Icon name="up" size={14} /></button></span></div>
}

export default function AdminPage() {
  const { token, operator, operatorRole, requireMfa } = useAuth()
  // Every section starts from its last answer in memory (see AppShell's cache), so a revisit paints filled in.
  const [signups, setSignups] = useState<Signup[]>(() => cached<{ signups: Signup[] }>('/api/hr/signups')?.signups ?? [])
  const [adminCandidates, setAdminCandidates] = useState<AdminCandidate[]>(() => cached<{ candidates: AdminCandidate[] }>('/api/admin/candidates')?.candidates ?? [])
  const [promotionTarget, setPromotionTarget] = useState('')
  const [queue, setQueue] = useState<Queue | null>(() => cached<Queue>('/api/hr/face-enrollment/queue') ?? null)
  const [roster, setRoster] = useState<Employee[]>(() => cached<{ employees: Employee[] }>('/api/employees')?.employees ?? [])
  const [attendance, setAttendance] = useState<Attendance | null>(() => cached<{ attendance: Attendance }>('/api/employees/attendance')?.attendance ?? null)
  const [team, setTeam] = useState<Record<string, TeamDay>>(() => cached<{ team: Record<string, TeamDay> }>('/api/schedule/today?date=' + istToday())?.team ?? {})
  const [graceShifts, setGraceShifts] = useState<{ shiftId: string, name: string, startTime: string, graceMinutes: number }[]>(() => cached<{ shifts: { shiftId: string, name: string, startTime: string, graceMinutes: number }[] }>('/api/schedule/grace')?.shifts ?? [])
  const [graceDraft, setGraceDraft] = useState<Record<string, string>>({})
  const [corrections, setCorrections] = useState<Correction[]>(() => cached<{ days: Correction[] }>('/api/corrections/requests?scope=review')?.days ?? [])
  const [leave, setLeave] = useState<LeaveRequest[]>(() => cached<{ requests: LeaveRequest[] }>('/api/leave/requests')?.requests ?? [])
  const [field, setField] = useState<FieldRequest[]>(() => cached<{ requests: FieldRequest[] }>('/api/field/requests?scope=pending')?.requests ?? [])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [reload, setReload] = useState(0)
  // Live signals reload one section each, quietly; `reload` stays for the initial load, pull-to-refresh and decisions.
  const [liveSignup, setLiveSignup] = useState(0)
  const [liveFace, setLiveFace] = useState(0)
  const [liveCorrection, setLiveCorrection] = useState(0)
  const [liveField, setLiveField] = useState(0)
  const [livePunch, setLivePunch] = useState(0)
  const [updatedAt, setUpdatedAt] = useState(lastUpdated)
  const [view, setView] = useState<View>('home')
  // Which strip is open ('req' or 'att'); the chosen option of each is remembered so its panel keeps content while it folds shut.
  const [openStrip, setOpenStrip] = useState<'req' | 'att' | null>(null)
  const [reqKey, setReqKey] = useState<ReqKey>('leave')
  const [attKey, setAttKey] = useState<Status>('notin')
  const [openCard, setOpenCard] = useState<string | null>(null)
  // Cards decided in this visit: they collapse before the list reloads. Cleared whenever the lists reload.
  const [leaving, setLeaving] = useState<Set<string>>(() => new Set())
  useEffect(() => { setLeaving(new Set()) }, [corrections, signups, queue])
  const [showAll, setShowAll] = useState(false)
  const [decisionReasons, setDecisionReasons] = useState<Record<string, string>>({})
  const [query, setQuery] = useState('')
  const [directory, setDirectory] = useState<DirectoryEntry[]>(() => cached<{ people: DirectoryEntry[] }>('/api/profile/directory')?.people ?? [])
  const [deptToday, setDeptToday] = useState('')
  const [deptRecords, setDeptRecords] = useState('')
  // Today's approved work from home / field days, for splitting the Present list; it reloads on the live 'field' signal.
  const { marks: todayMarks, halves: todayHalves } = useFieldMarks(istToday())
  useOnRefresh(() => setReload(n => n + 1))
  useLive(['signup'], () => setLiveSignup(n => n + 1))
  useLive(['face'], () => setLiveFace(n => n + 1))
  useLive(['correction'], () => setLiveCorrection(n => n + 1))
  useLive(['field'], () => setLiveField(n => n + 1))
  useLive(['punch'], () => setLivePunch(n => n + 1), 15000) // the heaviest call

  function fail(error: unknown, fallback: string) {
    if (error instanceof ApiError && error.code === 'mfa_required') requireMfa()
    else setMessage(error instanceof ApiError && error.code === 'access_denied' ? 'This needs an HR or admin account.' : fallback)
  }
  useEffect(() => {
    if (!operator) return
    const controller = new AbortController()
    const signal = controller.signal
    const fromMemory = cached('/api/hr/signups') !== undefined // the stamp moves only when the queues really reloaded
    Promise.all([
      api<{ signups: Signup[] }>('/api/hr/signups', token, { signal }),
      api<Queue>('/api/hr/face-enrollment/queue', token, { signal }),
      api<{ employees: Employee[] }>('/api/employees', token, { signal }),
      // No fallback: an empty team would show everyone as off duty.
      api<{ team: Record<string, TeamDay> }>('/api/schedule/today?date=' + istToday(), token, { signal }),
      api<{ shifts: typeof graceShifts }>('/api/schedule/grace', token, { signal }).catch(() => ({ shifts: [] as typeof graceShifts })),
      operatorRole === 'ADMIN' ? api<{ candidates: AdminCandidate[] }>('/api/admin/candidates', token, { signal }) : Promise.resolve({ candidates: [] }),
      // A reviewer without access sees an empty corrections list instead of losing the whole page.
      api<{ days: Correction[] }>('/api/corrections/requests?scope=review', token, { signal }).catch(error => {
        if (error instanceof ApiError && error.code === 'mfa_required') throw error
        return { days: [] as Correction[] }
      }),
      api<{ people: DirectoryEntry[] }>('/api/profile/directory', token, { signal }).catch(() => ({ people: [] as DirectoryEntry[] })),
      api<{ requests: FieldRequest[] }>('/api/field/requests?scope=pending', token, { signal }).catch(() => ({ requests: [] as FieldRequest[] })),
    ]).then(([s, q, e, t, g, a, c, d, f]) => {
      if (signal.aborted) return
      setSignups(s.signups); setQueue(q); setRoster(e.employees); setTeam(t.team); setGraceShifts(g.shifts); setGraceDraft({}); setAdminCandidates(a.candidates); setCorrections(c.days); setDirectory(d.people); setField(f.requests)
      if (!fromMemory || !lastUpdated) lastUpdated = timeOnly.format(new Date())
      setUpdatedAt(lastUpdated)
    }).catch(error => { if (!signal.aborted) fail(error, 'Could not load the admin queues.') })
    return () => controller.abort()
  }, [token, operator, operatorRole, reload])
  // Each live section re-reads only itself; current content stays until the new data arrives.
  useEffect(() => {
    if (!operator || !liveSignup) return
    const controller = new AbortController()
    api<{ signups: Signup[] }>('/api/hr/signups', token, { signal: controller.signal })
      .then(s => { if (!controller.signal.aborted) setSignups(s.signups) }).catch(() => {})
    return () => controller.abort()
  }, [liveSignup])
  useEffect(() => {
    if (!operator || !liveFace) return
    const controller = new AbortController()
    api<Queue>('/api/hr/face-enrollment/queue', token, { signal: controller.signal })
      .then(q => { if (!controller.signal.aborted) setQueue(q) }).catch(() => {})
    return () => controller.abort()
  }, [liveFace])
  useEffect(() => {
    if (!operator || !liveCorrection) return
    const controller = new AbortController()
    api<{ days: Correction[] }>('/api/corrections/requests?scope=review', token, { signal: controller.signal })
      .then(c => { if (!controller.signal.aborted) setCorrections(c.days) }).catch(() => {})
    return () => controller.abort()
  }, [liveCorrection])
  useEffect(() => {
    if (!operator || !liveField) return
    const controller = new AbortController()
    api<{ requests: FieldRequest[] }>('/api/field/requests?scope=pending', token, { signal: controller.signal })
      .then(f => { if (!controller.signal.aborted) setField(f.requests) }).catch(() => {})
    return () => controller.abort()
  }, [liveField])
  // Any leave change (a decision here, a live signal) can change who is on leave today.
  const [liveLeave, setLiveLeave] = useState(0)
  useLive(['leave'], () => setLiveLeave(n => n + 1))
  useEffect(() => {
    if (!operator || (!liveLeave && !leave.length)) return
    const controller = new AbortController()
    api<{ team: Record<string, TeamDay> }>('/api/schedule/today?date=' + istToday(), token, { signal: controller.signal })
      .then(t => { if (!controller.signal.aborted) setTeam(t.team) }).catch(() => {})
    return () => controller.abort()
  }, [leave, liveLeave])
  useEffect(() => {
    if (!roster.length) return
    const controller = new AbortController()
    api<{ attendance: Attendance }>('/api/employees/attendance', token, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setAttendance(data.attendance) })
      .catch(error => { if (!controller.signal.aborted) fail(error, 'Could not load attendance.') })
    return () => controller.abort()
    // Keyed on the roster alone: a token renewal reloads the roster first, so this runs once, not twice.
  }, [roster, livePunch])

  async function act(path: string, done: (result: Record<string, unknown>) => string, body?: unknown, leavingId?: string): Promise<boolean> {
    if (busy) return false
    setBusy(true)
    setMessage('')
    try {
      const result = await api<Record<string, unknown>>(path, token, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) })
      toast(done(result))
      // A decided card collapses for 250 ms, then the list reloads without it.
      if (leavingId) { setLeaving(ids => new Set(ids).add(leavingId)); setTimeout(() => setReload(n => n + 1), 250) }
      else setReload(n => n + 1)
      return true
    } catch (error) { fail(error, 'That action did not go through. Try again.'); return false } finally { setBusy(false) }
  }
  async function confirmPromotion() {
    const target = adminCandidates.find(candidate => candidate.employeeId === promotionTarget)
    if (!target || target.role === 'ADMIN') return
    if (await act('/api/admin/employees/' + encodeURIComponent(target.employeeId) + '/promote', () => `${target.displayName} is now an admin. They see it after they pull down or reopen the app.`)) setPromotionTarget('')
  }
  if (!operator) return <section><h1>Admin</h1><p className="muted">This area is for HR and admin accounts.</p></section>
  const faceCount = (queue?.pendingApprovals.length ?? 0) + (queue?.reregistrationRequests.length ?? 0)
  const promotee = adminCandidates.find(candidate => candidate.employeeId === promotionTarget)
  const dir: Dir = Object.fromEntries(directory.map(d => [d.employeeId, d]))
  const nameOf = (id: string) => roster.find(e => e.employeeId === id)?.displayName ?? 'Employee'

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
  // From the server for the whole company: the leave list holds only this person's own team.
  const onLeave = new Set(Object.keys(team).filter(id => team[id]!.onLeave))
  const { off, groups } = digest(roster, attendance, onLeave, today, team)
  // HR without a second factor gets only their own requests back; those are not theirs to decide.
  const fieldQueue = field.filter(r => r.canDecide)
  const counts: Record<ReqKey, number> = {
    leave: new Set(leave.filter(r => r.status === 'PENDING' && (r.canDecide || r.canOverride)).map(r => r.batchId ?? r.id)).size,
    fixes: corrections.length, face: faceCount, accounts: signups.length, wfh: fieldQueue.length,
  }
  // Corrections carry only the day they are about, not a submitted date, so they never get the stale dot.
  const stale: Record<ReqKey, boolean> = {
    leave: leave.some(r => r.status === 'PENDING' && (r.canDecide || r.canOverride) && isStale(r.createdAt)),
    fixes: false,
    face: (queue?.reregistrationRequests ?? []).some(r => isStale(r.createdAt)),
    accounts: signups.some(s => isStale(s.createdAt)),
    wfh: false,
  }
  const pickReq = (key: string) => { const same = openStrip === 'req' && reqKey === key; setReqKey(key as ReqKey); setOpenCard(null); setOpenStrip(same ? null : 'req') }
  const pickAtt = (key: string) => { const same = openStrip === 'att' && attKey === key; setAttKey(key as Status); setShowAll(false); setOpenStrip(same ? null : 'att') }
  const hide = () => setOpenStrip(null)
  const toggleCard = (id: string) => setOpenCard(current => current === id ? null : id)
  const stamp = (iso: string) => timeOnly.format(new Date(iso))

  const reqPanels: Record<ReqKey, ReactNode> = {
    leave: <LeaveRequests mine={false} onLoaded={setLeave} />,
    fixes: corrections.length ? <ul className="rq-list">{corrections.map((day, index) => <RequestCard key={day.dayId} icon="fix" name={nameOf(day.employeeId)} sub={dateChip.format(new Date(day.date + 'T12:00:00+05:30'))} tag="Pending" index={index} open={openCard === day.dayId} leaving={leaving.has(day.dayId)} stale={false} onToggle={() => toggleCard(day.dayId)}>
      <p>{day.reason}</p>
      <p className="muted small">In: {day.proposedIn ? stamp(day.proposedIn) : 'No change'} · Out: {day.proposedOut ? stamp(day.proposedOut) : 'No change'}</p>
      <label>Decision reason<input maxLength={1000} value={decisionReasons[day.dayId] ?? ''} onChange={e => setDecisionReasons(c => ({ ...c, [day.dayId]: e.target.value }))} /></label>
      <div className="decide-buttons">
        <button disabled={busy || !decisionReasons[day.dayId]?.trim()} onClick={() => void act(`/api/corrections/days/${day.dayId}/decision`, () => `${dayText(day.date)} approved.`, { decision: 'APPROVE', expectedRevision: day.revision, overrideReason: decisionReasons[day.dayId] ?? '' }, day.dayId)}>Approve</button>
        <button className="secondary" disabled={busy || !decisionReasons[day.dayId]?.trim()} onClick={() => void act(`/api/corrections/days/${day.dayId}/decision`, () => `${dayText(day.date)} rejected.`, { decision: 'REJECT', expectedRevision: day.revision, overrideReason: decisionReasons[day.dayId] ?? '' }, day.dayId)}>Reject</button>
      </div>
    </RequestCard>)}</ul> : <p className="muted empty">No correction requests are waiting.</p>,
    face: faceCount ? <ul className="rq-list">
      {queue?.pendingApprovals.map((p, index) => <RequestCard key={p.employeeId} icon="face" name={p.displayName} sub={p.employeeCode} tag="Approval" index={index} open={openCard === 'a' + p.employeeId} leaving={leaving.has('a' + p.employeeId)} stale={false} onToggle={() => toggleCard('a' + p.employeeId)}>
        <p>Waiting for approval to register a face.</p>
        <div className="decide-buttons"><button disabled={busy} onClick={() => void act('/api/hr/employees/' + encodeURIComponent(p.employeeId) + '/face-enrollment/approve', () => `${p.displayName} can now get an enrollment code.`, undefined, 'a' + p.employeeId)}>Approve</button></div>
      </RequestCard>)}
      {queue?.reregistrationRequests.map((r, index) => <RequestCard key={r.requestId} icon="face" name={r.displayName} sub={r.employeeCode} tag="Reset" index={index} open={openCard === 'r' + r.requestId} leaving={false} stale={isStale(r.createdAt)} onToggle={() => toggleCard('r' + r.requestId)}>
        <p>{r.reason}</p>
        <div className="decide-buttons"><Link className="link-btn" href={'/admin/employee?id=' + encodeURIComponent(r.employeeId) + '&reset=1'}>Prepare reset</Link></div>
      </RequestCard>)}
    </ul> : <p className="muted empty">No face requests are waiting.</p>,
    accounts: signups.length ? <ul className="rq-list">{signups.map((s, index) => <RequestCard key={s.requestId} icon="userplus" name={s.displayName} sub={s.email} tag="New" index={index} open={openCard === s.requestId} leaving={leaving.has(s.requestId)} stale={isStale(s.createdAt)} onToggle={() => toggleCard(s.requestId)}>
      <p>Requests access to the portal. An Employee ID is issued on approval.</p>
      <div className="decide-buttons"><button disabled={busy} onClick={() => void act('/api/hr/signups/' + encodeURIComponent(s.requestId) + '/approve', r => `${s.displayName} approved as ${String(r.employeeCode)}. They can register their face now.`, undefined, s.requestId)}>Approve</button></div>
    </RequestCard>)}</ul> : <p className="muted empty">No accounts are waiting.</p>,
    wfh: <FieldQueue requests={fieldQueue} onChanged={() => setReload(n => n + 1)} />,
  }

  // Admin's sections switch inside one route, so they animate like a page change.
  const go = (next: View) => startTransition(() => setView(next))
  const page = (node: ReactNode) => <ViewTransition key={view} enter="page-in" exit="page-out" default="none">{node}</ViewTransition>

  if (view === 'people') return page(<section className="admin">
    <button type="button" className="back" onClick={() => go('home')}><Icon name="chevron" size={16} />Admin</button>
    <h1>People and access</h1>
    {message && <p className="notice" role="status">{message}</p>}
    <PeopleList />
    {graceShifts.length > 0 && <div className="card">
      <h2>Late grace</h2>
      <ul className="action-list">{graceShifts.map(s => <li key={s.shiftId}>
        <div><strong>{s.name}</strong><span className="muted">Starts {s.startTime}</span></div>
        <form className="controls" onSubmit={e => { e.preventDefault(); void act('/api/schedule/shifts/' + encodeURIComponent(s.shiftId) + '/grace', () => `${s.name}: late after ${graceDraft[s.shiftId]} min.`, { graceMinutes: Number(graceDraft[s.shiftId]) }) }}>
          <label>Late after <input type="number" min={0} max={120} step={1} required style={{ width: '4.5em' }} value={graceDraft[s.shiftId] ?? String(s.graceMinutes)} onChange={e => setGraceDraft(d => ({ ...d, [s.shiftId]: e.target.value }))} /> min</label>
          <button type="submit" disabled={busy || graceDraft[s.shiftId] === undefined}>Save</button>
        </form>
      </li>)}</ul>
    </div>}
    <div className="card"><h2>Onboarding</h2><OnboardingRow /></div>
    <PolicyEditor />
    <DocumentsReview />
    {operatorRole === 'ADMIN' && <details className="card fold-card" open={!!promotionTarget}>
      {/* Promotion is rare, so the card stays folded and lists only the current admins. */}
      <summary><h2>Admin access</h2><span className="muted">{adminCandidates.filter(c => c.role === 'ADMIN').map(c => c.displayName).join(', ') || 'Only you'}</span></summary>
      <label htmlFor="promote-employee">Give admin access to<select id="promote-employee" value={promotionTarget} onChange={e => setPromotionTarget(e.target.value)}>
        <option value="">Choose a person</option>
        {adminCandidates.filter(c => c.role !== 'ADMIN').map(c => <option key={c.employeeId} value={c.employeeId}>{c.displayName} · {c.employeeCode}{c.role === 'HR' ? ' · HR' : ''}</option>)}
      </select></label>
      {promotee && promotee.role !== 'ADMIN' && <div className="reset-confirmation">
        <h3>Give {promotee.displayName} admin access?</h3>
        <p>{promotee.employeeCode}{promotee.email ? ` · ${promotee.email}` : ''} will be able to approve accounts and manage attendance, leave, and face registration without an authenticator.</p>
        <div className="controls"><button disabled={busy} onClick={() => void confirmPromotion()}>Confirm admin access</button><button className="secondary" disabled={busy} onClick={() => setPromotionTarget('')}>Cancel</button></div>
      </div>}
    </details>}
  </section>)

  if (view === 'fieldhistory') return page(<section className="admin">
    <button type="button" className="back" onClick={() => go('home')}><Icon name="chevron" size={16} />Admin</button>
    <h1>WFH / Field history</h1>
    <FieldHistory />
  </section>)

  if (view === 'records') {
    const needle = query.trim().toLowerCase()
    return page(<section className="admin">
      <button type="button" className="back" onClick={() => go('home')}><Icon name="chevron" size={16} />Admin</button>
      <h1>Attendance records</h1>
      <label className="search"><Icon name="search" size={18} /><input type="search" placeholder="Search employee, day or month" aria-label="Search employees" value={query} onChange={e => setQuery(e.target.value)} /></label>
      <div className="card">
        <DepartmentFilter value={deptRecords} onChange={setDeptRecords} />
        <AttendanceLookup roster={roster.filter(e => (!needle || e.displayName.toLowerCase().includes(needle)) && (!deptRecords || dir[e.employeeId]?.department === deptRecords))} attendance={attendance} dir={dir} />
      </div>
      <FieldPunches />
    </section>)
  }

  const rows = groups[attKey].filter(r => !deptToday || dir[r.employeeId]?.department === deptToday)
  const visible = showAll ? rows : rows.slice(0, 6)
  return page(<section className="admin">
    <h1>Admin</h1>
    <div className="stamp">
      <span className="date-chip"><Icon name="leave" size={14} />{dateChip.format(new Date(today + 'T12:00:00+05:30'))}</span>
      {updatedAt && <span className="live"><i />Updated {updatedAt}</span>}
    </div>
    {message && <p className="notice" role="status">{message}</p>}

    <div className="digest">
      <p className="digest-cap">Awaiting your approval</p>
      <Strip label="Requests" items={REQ.map(r => ({ ...r, count: counts[r.key], stale: stale[r.key] }))} current={reqKey} shown={openStrip === 'req'} onPick={pickReq} />
      <Fold open={openStrip === 'req'}>
        <div className="panel">
          <PanelHead title={REQ.find(r => r.key === reqKey)!.label + ' requests'} sub={counts[reqKey] ? counts[reqKey] + ' waiting' : 'all clear'} onHide={hide} onHistory={reqKey === 'wfh' ? () => go('fieldhistory') : undefined} />
          {REQ.map(r => <div key={r.key} hidden={r.key !== reqKey}>{reqPanels[r.key]}</div>)}
        </div>
      </Fold>
      <hr />
      <p className="digest-cap">Today · {roster.length} employees</p>
      <Strip label="Today's attendance" items={ATT.map(a => ({ ...a, count: groups[a.key].length }))} current={attKey} shown={openStrip === 'att'} onPick={pickAtt} />
      <Fold open={openStrip === 'att'}>
        <div className="panel">
          <PanelHead title={ATT.find(a => a.key === attKey)!.label} sub={off ? 'weekly off today' : `${rows.length} of ${roster.length} employees`} onHide={hide} />
          <DepartmentFilter value={deptToday} onChange={setDeptToday} />
          {attendance === null ? <p className="muted empty">Loading…</p> : off ? <p className="muted empty">Today is a weekly off, so nobody is expected.</p>
            : rows.length === 0 ? <p className="muted empty">Nobody here.</p>
              : attKey === 'in' ? <PresentBreakdown rows={rows} today={today} marks={todayMarks} halves={todayHalves} dir={dir} stamp={stamp} />
              : <ul className="people-rows">
              {visible.map((r, index) => <li key={r.employeeId} style={{ '--i': index } as CSSProperties}>
                <Avatar name={r.name} photoUrl={dir[r.employeeId]?.photoUrl} />
                <span className="who"><b>{r.name}</b>{(dir[r.employeeId]?.department || dir[r.employeeId]?.jobTitle) && <small>{[dir[r.employeeId]!.department && DEPARTMENT_LABELS[dir[r.employeeId]!.department as Department], dir[r.employeeId]!.jobTitle].filter(Boolean).join(' · ')}</small>}</span>
                <span className="when"><b>{r.at ? stamp(r.at) : attKey === 'leave' ? 'Today' : 'Expected ' + clockText(r.start)}</b>
                  <em className={'pill ' + attKey}>{attKey === 'late' ? `${r.minutesLate} min late` : attKey === 'leave' ? 'On leave' : 'Not in yet'}</em></span>
              </li>)}
              {rows.length > visible.length && <li className="more"><button type="button" onClick={() => setShowAll(true)}>Show {rows.length - visible.length} more</button></li>}
            </ul>}
        </div>
      </Fold>
    </div>

    <Birthdays people={directory} />
    <ExpiringDocs />

    <div className="nav-rows">
      <button type="button" onClick={() => go('people')}><span className="tile"><Icon name="users" size={18} /></span><span className="who"><b>People and access</b><small>Find anyone, edit details, onboarding, activate or deactivate</small></span><Icon name="chevron" size={16} /></button>
      <button type="button" onClick={() => go('records')}><span className="tile"><Icon name="leave" size={18} /></span><span className="who"><b>Attendance records</b><small>Search and open any employee, day or month</small></span><Icon name="chevron" size={16} /></button>
      <Link href="/report"><span className="tile"><Icon name="history" size={18} /></span><span className="who"><b>Monthly report</b><small>Late, short hours, deductions and payable days; Excel export</small></span><Icon name="chevron" size={16} /></Link>
    </div>
  </section>)
}
