'use client'
// PURPOSE: HR/ADMIN workspace: today's digest and open requests in two expandable strips, then people, access and attendance records.
import { useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import './polish.css'
import { ApiError, Icon, api, useAuth } from '../AppShell'
import { duration } from '../Home'
import { LeaveRequests, type LeaveRequest } from '../leave/LeavePortal'
import { Avatar, DEPARTMENT_LABELS } from '../Avatar'
import { Birthdays } from './Birthdays'
import { DocumentsReview } from './DocumentsReview'
import { ExpiringDocs } from './ExpiringDocs'
import { FieldPunches } from './FieldPunches'
import { OnboardingRow } from './OnboardingRow'
import { PolicyEditor } from './PolicyEditor'
import { useOnRefresh } from '../PullToRefresh'
import { DayRow, worked, type EffectiveDay, type Receipt } from '../history/DayRow'
import { digest, type Status } from './digest'
import type { TeamDay } from '../../../../features/schedule/schedule.ts'
import type { Department, DirectoryEntry } from '../../../../features/access/profile.ts'

type Person = { employeeId: string, employeeCode: string, displayName: string }
type Queue = { pendingApprovals: Person[], reregistrationRequests: (Person & { requestId: string, reason: string, createdAt: string })[] }
type Signup = { requestId: string, email: string, displayName: string, createdAt: string }
type AdminCandidate = { employeeId: string, employeeCode: string, displayName: string, email: string | null, role: 'HR' | 'ADMIN' | null }
type Employee = { employeeId: string, displayName: string }
type Correction = { dayId: string, employeeId: string, date: string, proposedIn: string | null, proposedOut: string | null, reason: string, revision: number }
type ReqKey = 'leave' | 'fixes' | 'face' | 'accounts' | 'onboarding'
type Dir = Record<string, DirectoryEntry>
type View = 'home' | 'people' | 'records'
type Mode = 'month' | 'employee' | 'day'
type Attendance = Record<string, { days: EffectiveDay[], punches: Receipt[] }>

const monthShort = new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const dateChip = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
const timeOnly = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const REQ: { key: ReqKey, label: string, icon: 'leave' | 'fix' | 'face' | 'userplus' | 'list' }[] = [
  { key: 'leave', label: 'Leave', icon: 'leave' }, { key: 'fixes', label: 'Corrections', icon: 'fix' },
  { key: 'face', label: 'Face reset', icon: 'face' }, { key: 'accounts', label: 'Accounts', icon: 'userplus' },
  { key: 'onboarding', label: 'Onboarding', icon: 'list' },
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
          <div className="day-rows">{days.map(d => <DayRow key={d.date} slim day={d} punches={attendance[employee]?.punches ?? []} />)}</div>
        </> : <p className="muted">No attendance this month.</p>
      })()
      : <div className="day-rows">{roster.map(e => {
        const d = attendance[e.employeeId]?.days.find(x => x.date === day)
        return d ? <DayRow key={e.employeeId} slim day={d} punches={attendance[e.employeeId]!.punches} name={e.displayName} />
          : <div key={e.employeeId} className="day-row slim absent-row">
            <span className="slim-label">{e.displayName}</span>
            <span className="slim-times muted">No punch</span>
            <b className="slim-hours absent">Absent</b>
          </div>
      })}</div>}
  </>
}

/** Folds open and shut; its contents are skipped by Tab and screen readers while shut. */
function Fold({ open, children }: { open: boolean, children: ReactNode }) {
  return <div className={'fold' + (open ? ' open' : '')} inert={!open}><div>{children}</div></div>
}

/** Four options in one thin strip; the white pill slides under the open one and hides when none is open. */
function Strip({ items, current, shown, onPick, label }: { items: { key: string, label: string, count: number, icon?: 'leave' | 'fix' | 'face' | 'userplus' | 'list', stale?: boolean }[], current: string, shown: boolean, onPick: (key: string) => void, label: string }) {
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

function PanelHead({ title, sub, onHide }: { title: string, sub: string, onHide: () => void }) {
  return <div className="panel-head"><div><b>{title}</b><span> · {sub}</span></div><button type="button" className="hide" onClick={onHide}>Hide <Icon name="up" size={14} /></button></div>
}

/** One request: a row that opens to its details and decision buttons. */
function RequestCard({ icon, name, sub, tag, index, open, leaving, stale, onToggle, children }: { icon: 'leave' | 'fix' | 'face' | 'userplus', name: string, sub: string, tag: string, index: number, open: boolean, leaving: boolean, stale: boolean, onToggle: () => void, children: ReactNode }) {
  return <li className={'rq' + (leaving ? ' leaving' : '')} style={{ '--i': index } as CSSProperties}>
    <button type="button" className="rq-head" aria-expanded={open} onClick={onToggle}>
      <span className="tile"><Icon name={icon} size={18} /></span>
      <span className="who"><b>{name}</b><small>{sub}</small></span>
      <span className="pill pending">{tag}</span>
      {stale && <><span className="stale-dot" aria-hidden="true" /><span className="sr-only">waiting over 2 days</span></>}
      <span className="chev" style={{ transform: open ? 'rotate(180deg)' : undefined }}><Icon name="down" size={16} /></span>
    </button>
    <Fold open={open}><div className="rq-body">{children}</div></Fold>
  </li>
}

export default function AdminPage() {
  const { token, operator, operatorRole, requireMfa } = useAuth()
  const [signups, setSignups] = useState<Signup[]>([])
  const [adminCandidates, setAdminCandidates] = useState<AdminCandidate[]>([])
  const [promotionTarget, setPromotionTarget] = useState('')
  const [queue, setQueue] = useState<Queue | null>(null)
  const [roster, setRoster] = useState<Employee[]>([])
  const [attendance, setAttendance] = useState<Attendance | null>(null)
  const [team, setTeam] = useState<Record<string, TeamDay>>({})
  const [graceShifts, setGraceShifts] = useState<{ shiftId: string, name: string, startTime: string, graceMinutes: number }[]>([])
  const [graceDraft, setGraceDraft] = useState<Record<string, string>>({})
  const [corrections, setCorrections] = useState<Correction[]>([])
  const [leave, setLeave] = useState<LeaveRequest[]>([])
  const [resetEmployee, setResetEmployee] = useState('')
  const [resetReason, setResetReason] = useState('')
  const [resetConfirmation, setResetConfirmation] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [reload, setReload] = useState(0)
  const [updatedAt, setUpdatedAt] = useState('')
  const [view, setView] = useState<View>('home')
  // Which strip is open ('req' or 'att'); the chosen option of each is remembered so its panel keeps content while it folds shut.
  const [openStrip, setOpenStrip] = useState<'req' | 'att' | null>(null)
  const [onboardingCount, setOnboardingCount] = useState(0)
  const [reqKey, setReqKey] = useState<ReqKey>('leave')
  const [attKey, setAttKey] = useState<Status>('notin')
  const [openCard, setOpenCard] = useState<string | null>(null)
  // Cards decided in this visit: they collapse before the list reloads. Cleared whenever the lists reload.
  const [leaving, setLeaving] = useState<Set<string>>(() => new Set())
  useEffect(() => { setLeaving(new Set()) }, [corrections, signups, queue])
  const [showAll, setShowAll] = useState(false)
  const [decisionReasons, setDecisionReasons] = useState<Record<string, string>>({})
  const [query, setQuery] = useState('')
  const [directory, setDirectory] = useState<DirectoryEntry[]>([])
  const [deptToday, setDeptToday] = useState('')
  const [deptRecords, setDeptRecords] = useState('')
  const [profileDraft, setProfileDraft] = useState<Record<string, { department?: string, jobTitle?: string, birthDate?: string }>>({})
  useOnRefresh(() => setReload(n => n + 1))

  function fail(error: unknown, fallback: string) {
    if (error instanceof ApiError && error.code === 'mfa_required') requireMfa()
    else setMessage(error instanceof ApiError && error.code === 'access_denied' ? 'This needs an HR or admin account.' : fallback)
  }
  useEffect(() => {
    if (!operator) return
    const controller = new AbortController()
    const signal = controller.signal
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
    ]).then(([s, q, e, t, g, a, c, d]) => {
      if (signal.aborted) return
      setSignups(s.signups); setQueue(q); setRoster(e.employees); setTeam(t.team); setGraceShifts(g.shifts); setGraceDraft({}); setAdminCandidates(a.candidates); setCorrections(c.days); setDirectory(d.people); setProfileDraft({})
      setUpdatedAt(timeOnly.format(new Date()))
    }).catch(error => { if (!signal.aborted) fail(error, 'Could not load the admin queues.') })
    return () => controller.abort()
  }, [token, operator, operatorRole, reload])
  useEffect(() => {
    if (!roster.length) return
    const controller = new AbortController()
    api<{ attendance: Attendance }>('/api/employees/attendance', token, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setAttendance(data.attendance) })
      .catch(error => { if (!controller.signal.aborted) fail(error, 'Could not load attendance.') })
    return () => controller.abort()
    // Keyed on the roster alone: a token renewal reloads the roster first, so this runs once, not twice.
  }, [roster])

  async function act(path: string, done: (result: Record<string, unknown>) => string, body?: unknown, leavingId?: string): Promise<boolean> {
    if (busy) return false
    setBusy(true)
    setMessage('')
    try {
      const result = await api<Record<string, unknown>>(path, token, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) })
      setMessage(done(result))
      // A decided card collapses for 250 ms, then the list reloads without it.
      if (leavingId) { setLeaving(ids => new Set(ids).add(leavingId)); setTimeout(() => setReload(n => n + 1), 250) }
      else setReload(n => n + 1)
      return true
    } catch (error) { fail(error, 'That action did not go through. Try again.'); return false } finally { setBusy(false) }
  }
  async function confirmPromotion() {
    const target = adminCandidates.find(candidate => candidate.employeeId === promotionTarget)
    if (!target || target.role === 'ADMIN') return
    if (await act('/api/admin/employees/' + encodeURIComponent(target.employeeId) + '/promote', () => `${target.displayName} is now an admin. Ask them to refresh or sign in again.`)) setPromotionTarget('')
  }
  function reviewReset(event: FormEvent) {
    event.preventDefault()
    if (resetEmployee && resetReason.trim()) setResetConfirmation(true)
  }
  async function confirmReset() {
    await act('/api/hr/employees/' + encodeURIComponent(resetEmployee) + '/face-registration/reset', () => 'Face registration reset. The employee can get a new code on their Home screen.',
      { requestId: crypto.randomUUID(), reason: resetReason.trim() })
    setResetConfirmation(false); setResetEmployee(''); setResetReason('')
  }
  if (!operator) return <section><h1>Admin</h1><p className="muted">This area is for HR and admin accounts.</p></section>
  const resetEmployeeName = roster.find(e => e.employeeId === resetEmployee)?.displayName
    ?? queue?.reregistrationRequests.find(r => r.employeeId === resetEmployee)?.displayName ?? resetEmployee
  const faceCount = (queue?.pendingApprovals.length ?? 0) + (queue?.reregistrationRequests.length ?? 0)
  const promotee = adminCandidates.find(candidate => candidate.employeeId === promotionTarget)
  const dir: Dir = Object.fromEntries(directory.map(d => [d.employeeId, d]))
  const nameOf = (id: string) => roster.find(e => e.employeeId === id)?.displayName ?? 'Employee'

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
  const onLeave = new Set(leave.filter(r => r.status === 'APPROVED' && r.workDate === today).map(r => r.employeeId))
  const { off, groups } = digest(roster, attendance, onLeave, today, team)
  const counts: Record<ReqKey, number> = {
    leave: leave.filter(r => r.status === 'PENDING' && (r.canDecide || r.canOverride)).length,
    fixes: corrections.length, face: faceCount, accounts: signups.length, onboarding: onboardingCount,
  }
  // Corrections carry only the day they are about, not a submitted date, so they never get the stale dot.
  const stale: Record<ReqKey, boolean> = {
    leave: leave.some(r => r.status === 'PENDING' && (r.canDecide || r.canOverride) && isStale(r.createdAt)),
    fixes: false,
    face: (queue?.reregistrationRequests ?? []).some(r => isStale(r.createdAt)),
    accounts: signups.some(s => isStale(s.createdAt)),
    onboarding: false,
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
        <button disabled={busy || !decisionReasons[day.dayId]?.trim()} onClick={() => void act(`/api/corrections/days/${day.dayId}/decision`, () => `${day.date} approved.`, { decision: 'APPROVE', expectedRevision: day.revision, overrideReason: decisionReasons[day.dayId] ?? '' }, day.dayId)}>Approve</button>
        <button className="secondary" disabled={busy || !decisionReasons[day.dayId]?.trim()} onClick={() => void act(`/api/corrections/days/${day.dayId}/decision`, () => `${day.date} rejected.`, { decision: 'REJECT', expectedRevision: day.revision, overrideReason: decisionReasons[day.dayId] ?? '' }, day.dayId)}>Reject</button>
      </div>
    </RequestCard>)}</ul> : <p className="muted empty">No correction requests are waiting.</p>,
    face: faceCount ? <ul className="rq-list">
      {queue?.pendingApprovals.map((p, index) => <RequestCard key={p.employeeId} icon="face" name={p.displayName} sub={p.employeeCode} tag="Approval" index={index} open={openCard === 'a' + p.employeeId} leaving={leaving.has('a' + p.employeeId)} stale={false} onToggle={() => toggleCard('a' + p.employeeId)}>
        <p>Waiting for approval to register a face.</p>
        <div className="decide-buttons"><button disabled={busy} onClick={() => void act('/api/hr/employees/' + encodeURIComponent(p.employeeId) + '/face-enrollment/approve', () => `${p.displayName} can now get an enrollment code.`, undefined, 'a' + p.employeeId)}>Approve</button></div>
      </RequestCard>)}
      {queue?.reregistrationRequests.map((r, index) => <RequestCard key={r.requestId} icon="face" name={r.displayName} sub={r.employeeCode} tag="Reset" index={index} open={openCard === 'r' + r.requestId} leaving={false} stale={isStale(r.createdAt)} onToggle={() => toggleCard('r' + r.requestId)}>
        <p>{r.reason}</p>
        <div className="decide-buttons"><button onClick={() => { setResetEmployee(r.employeeId); setResetReason('Employee request: ' + r.reason); setResetConfirmation(false); setView('people') }}>Prepare reset</button></div>
      </RequestCard>)}
    </ul> : <p className="muted empty">No face requests are waiting.</p>,
    accounts: signups.length ? <ul className="rq-list">{signups.map((s, index) => <RequestCard key={s.requestId} icon="userplus" name={s.displayName} sub={s.email} tag="New" index={index} open={openCard === s.requestId} leaving={leaving.has(s.requestId)} stale={isStale(s.createdAt)} onToggle={() => toggleCard(s.requestId)}>
      <p>Requests access to the portal. An Employee ID is issued on approval.</p>
      <div className="decide-buttons"><button disabled={busy} onClick={() => void act('/api/hr/signups/' + encodeURIComponent(s.requestId) + '/approve', r => `${s.displayName} approved as ${String(r.employeeCode)}. They can register their face now.`, undefined, s.requestId)}>Approve</button></div>
    </RequestCard>)}</ul> : <p className="muted empty">No accounts are waiting.</p>,
    onboarding: <OnboardingRow onCount={setOnboardingCount} />,
  }

  if (view === 'people') return <section className="admin">
    <button type="button" className="back" onClick={() => setView('home')}><Icon name="chevron" size={16} />Admin</button>
    <h1>People and access</h1>
    {message && <p className="notice" role="status">{message}</p>}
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
    <div className="card">
      <h2>Department, role and birth date</h2>
      <ul className="action-list">{roster.map(e => {
        const entry = dir[e.employeeId]
        const draft = profileDraft[e.employeeId] ?? {}
        const department = draft.department ?? entry?.department ?? ''
        const jobTitle = draft.jobTitle ?? entry?.jobTitle ?? ''
        const birthDate = draft.birthDate ?? ''
        return <li key={e.employeeId}>
          <Avatar name={e.displayName} photoUrl={entry?.photoUrl} />
          <div><strong>{e.displayName}</strong>
            <form className="controls" onSubmit={ev => { ev.preventDefault(); void act('/api/profile/' + encodeURIComponent(e.employeeId), () => `${e.displayName}: profile saved.`, { ...(department && { department }), ...(draft.jobTitle !== undefined && { jobTitle }), ...(birthDate && { birthDate }) }) }}>
              <label>Department<select value={department} onChange={ev => setProfileDraft(d => ({ ...d, [e.employeeId]: { ...draft, department: ev.target.value } }))}>
                <option value="">Not set</option>
                {Object.entries(DEPARTMENT_LABELS).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </select></label>
              <label>Role<input maxLength={80} placeholder="e.g. Sales Executive" value={jobTitle} onChange={ev => setProfileDraft(d => ({ ...d, [e.employeeId]: { ...draft, jobTitle: ev.target.value } }))} /></label>
              <label>Birth date<input type="date" value={birthDate} onChange={ev => setProfileDraft(d => ({ ...d, [e.employeeId]: { ...draft, birthDate: ev.target.value } }))} /></label>
              <button type="submit" disabled={busy || (!draft.department && draft.jobTitle === undefined && !draft.birthDate)}>Save</button>
              <button type="button" className="secondary" disabled={busy} onClick={() => void act('/api/onboarding/' + encodeURIComponent(e.employeeId) + '/start', () => `${e.displayName}: onboarding started.`, {})}>Start onboarding</button>
            </form></div>
        </li>
      })}</ul>
    </div>
    <PolicyEditor />
    <DocumentsReview />
    <div className="card">
      <h2>Reset a face registration</h2>
      <form className="wide-form" onSubmit={reviewReset}>
        <label htmlFor="reset-employee">Reset face for<select id="reset-employee" value={resetEmployee} onChange={e => { setResetEmployee(e.target.value); setResetConfirmation(false) }} required>
          <option value="">Choose an employee</option>
          {roster.map(e => <option key={e.employeeId} value={e.employeeId}>{e.displayName}</option>)}
          {resetEmployee && !roster.some(e => e.employeeId === resetEmployee) && <option value={resetEmployee}>{resetEmployeeName}</option>}
        </select></label>
        <label htmlFor="reset-reason">Reason (kept for audit)<textarea id="reset-reason" rows={2} required value={resetReason} onChange={e => { setResetReason(e.target.value); setResetConfirmation(false) }} /></label>
        <button type="submit" className="secondary" disabled={!resetEmployee || !resetReason.trim() || busy}>Review reset</button>
      </form>
      {resetConfirmation && <div className="reset-confirmation">
        <h3>Reset face registration for {resetEmployeeName}?</h3>
        <p>This will retire the employee’s face templates across all sites and invalidate pending enrollment codes and claims. Attendance, corrections, and leave history stay unchanged.</p>
        <div className="controls"><button onClick={() => void confirmReset()} disabled={busy}>{busy ? 'Resetting…' : 'Confirm reset'}</button><button className="secondary" onClick={() => setResetConfirmation(false)} disabled={busy}>Cancel</button></div>
      </div>}
    </div>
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
  </section>

  if (view === 'records') {
    const needle = query.trim().toLowerCase()
    return <section className="admin">
      <button type="button" className="back" onClick={() => setView('home')}><Icon name="chevron" size={16} />Admin</button>
      <h1>Attendance records</h1>
      <label className="search"><Icon name="search" size={18} /><input type="search" placeholder="Search employee, day or month" aria-label="Search employees" value={query} onChange={e => setQuery(e.target.value)} /></label>
      <div className="card">
        <DepartmentFilter value={deptRecords} onChange={setDeptRecords} />
        <AttendanceLookup roster={roster.filter(e => (!needle || e.displayName.toLowerCase().includes(needle)) && (!deptRecords || dir[e.employeeId]?.department === deptRecords))} attendance={attendance} dir={dir} />
      </div>
      <FieldPunches />
    </section>
  }

  const rows = groups[attKey].filter(r => !deptToday || dir[r.employeeId]?.department === deptToday)
  const visible = showAll ? rows : rows.slice(0, 6)
  return <section className="admin">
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
          <PanelHead title={REQ.find(r => r.key === reqKey)!.label + ' requests'} sub={counts[reqKey] ? counts[reqKey] + ' waiting' : 'all clear'} onHide={hide} />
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
            : rows.length === 0 ? <p className="muted empty">Nobody here.</p> : <ul className="people-rows">
              {visible.map((r, index) => <li key={r.employeeId} style={{ '--i': index } as CSSProperties}>
                <Avatar name={r.name} photoUrl={dir[r.employeeId]?.photoUrl} />
                <span className="who"><b>{r.name}</b>{(dir[r.employeeId]?.department || dir[r.employeeId]?.jobTitle) && <small>{[dir[r.employeeId]!.department && DEPARTMENT_LABELS[dir[r.employeeId]!.department as Department], dir[r.employeeId]!.jobTitle].filter(Boolean).join(' · ')}</small>}</span>
                <span className="when"><b>{r.at ? stamp(r.at) : attKey === 'leave' ? 'Today' : 'Expected 9:30 AM'}</b>
                  <em className={'pill ' + attKey}>{attKey === 'late' ? `${r.minutesLate} min late` : attKey === 'in' ? 'On time' : attKey === 'leave' ? 'On leave' : 'Not in yet'}</em></span>
              </li>)}
              {rows.length > visible.length && <li className="more"><button type="button" onClick={() => setShowAll(true)}>Show {rows.length - visible.length} more</button></li>}
            </ul>}
        </div>
      </Fold>
    </div>

    <Birthdays people={directory} />
    <ExpiringDocs />

    <div className="nav-rows">
      <button type="button" onClick={() => setView('people')}><span className="tile"><Icon name="users" size={18} /></span><span className="who"><b>People and access</b><small>Administrators and face resets</small></span><Icon name="chevron" size={16} /></button>
      <button type="button" onClick={() => setView('records')}><span className="tile"><Icon name="leave" size={18} /></span><span className="who"><b>Attendance records</b><small>Search and open any employee, day or month</small></span><Icon name="chevron" size={16} /></button>
    </div>
  </section>
}
