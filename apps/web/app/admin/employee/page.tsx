'use client'
// PURPOSE: /admin/employee?id=: one person's details, team, status, onboarding, documents, face reset and change history for HR/Admin; a reporting manager gets the parts they may use for their own people.
import { Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { ApiError, Icon, api, useAuth } from '../../AppShell'
import { useOnRefresh } from '../../PullToRefresh'
import { Avatar, DEPARTMENT_LABELS } from '../../Avatar'
import Documents from '../../profile/Documents'
import { FieldSettings } from '../FieldSettings'
import { ShiftTimings } from '../ShiftTimings'
import { Fold } from '../Fold'
import { ROLE } from '../PeopleList'
import { Override } from '../Override'
import { HandOver, TeamMembers } from '../TeamMembers'
import '../../profile/profile.css'
import '../../field/field.css'
import { WORK_LABELS, type EmployeeDetail } from '../people-types'
import { managedInAdminFlow } from '../../../../../features/adminflow/config.ts'
import type { DirectoryEntry } from '../../../../../features/access/profile.ts'
import type { OnboardingStatus } from '../../../../../features/onboarding/onboarding.ts'
import '../people.css'
import { KIND_LABELS } from '../../field/FieldCard'
import { FieldTag, markText, useFieldMarks } from '../../field/marks'
import { toast } from '../../Toast'
import { dayText } from '../../dates'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** Day, month and year dropdowns instead of the browser's dd-mm-yyyy box. A half-filled date is sent as is and the server answers "Check the birth date." */
function BirthDate({ value, onChange }: { value: string, onChange: (v: string) => void }) {
  const [y = '', m = '', d = ''] = value.split('-')
  const pick = (i: number, v: string) => { const p = [y, m, d]; p[i] = v; onChange(p.join('') ? p.join('-') : '') }
  const top = new Date().getFullYear() - 15
  const days = new Date(Number(y) || 2000, Number(m) || 1, 0).getDate()
  return <div className="date-parts" role="group" aria-labelledby="birth-date-label">
    <span id="birth-date-label">Birth date</span>
    <select aria-label="Day" value={d} onChange={e => pick(2, e.target.value)}><option value="">Day</option>
      {Array.from({ length: days }, (_, i) => String(i + 1).padStart(2, '0')).map(v => <option key={v} value={v}>{Number(v)}</option>)}</select>
    <select aria-label="Month" value={m} onChange={e => pick(1, e.target.value)}><option value="">Month</option>
      {MONTHS.map((name, i) => <option key={name} value={String(i + 1).padStart(2, '0')}>{name}</option>)}</select>
    <select aria-label="Year" value={y} onChange={e => pick(0, e.target.value)}><option value="">Year</option>
      {Array.from({ length: 66 }, (_, i) => String(top - i)).map(v => <option key={v} value={v}>{v}</option>)}</select>
  </div>
}

const ERRORS: Record<string, string> = {
  invalid_whatsapp_number: 'That WhatsApp number does not look right. Use a format like +91 98765 43210.',
  invalid_email: 'That email address does not look right.',
  email_taken: 'Someone else already uses that email.',
  auth_admin_unavailable: "Email change isn't set up on the server yet.",
  invalid_display_name: 'Enter a full name (up to 120 characters).',
  invalid_department: 'Choose a department from the list.',
  invalid_birth_date: 'Check the birth date.',
  invalid_joined_on: 'Check the joining date. It cannot be in the future.',
  invalid_manager: 'Choose a reporting manager from the list.',
  reason_required: 'Add a reason.',
  invalid_job_title: 'Keep the role under 80 characters.',
  no_sign_in_account: "This person hasn't signed up yet, so there is no sign-in email to change.",
  auth_admin_failed: "The sign-in service didn't accept that change. Try again.",
  cannot_deactivate_self: "You can't deactivate your own account.",
  access_denied: "You don't have access to do that.",
  forbidden: "Only an admin can deactivate an admin.",
  mfa_required: 'Sign in again with your security code.',
}
const err = (e: unknown) => e instanceof ApiError ? ERRORS[e.code] ?? 'That did not go through. Try again.' : 'That did not go through. Try again.'
const when = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const FIELDS: Record<string, string> = { displayName: 'name', employeeCode: 'employee ID', whatsappNumber: 'WhatsApp number', workType: 'work type', department: 'department', jobTitle: 'role', birthDate: 'birth date', joinedOn: 'joining date' }

function show(field: string, v: unknown) {
  if (v == null || v === '') return 'not set'
  const s = String(v)
  return field === 'department' ? DEPARTMENT_LABELS[s as keyof typeof DEPARTMENT_LABELS] ?? s : field === 'workType' ? WORK_LABELS[s as keyof typeof WORK_LABELS] ?? s : s
}

/** One history row in plain words. employee.update detail is {changed: {field: {from, to}}}. */
function sentence(h: EmployeeDetail['history'][number]) {
  const who = h.action.startsWith('adminflow.') ? 'AdminFlow' : h.actorName ?? 'Someone', d = h.detail
  const changed = (d.changed ?? {}) as Record<string, { from?: unknown, to?: unknown }>
  let what: string
  if (h.action === 'employee.update' || h.action === 'adminflow.details') {
    const keys = Object.keys(changed)
    what = keys.length ? keys.map(k => `changed ${FIELDS[k] ?? k} from ${show(k, changed[k]?.from)} to ${show(k, changed[k]?.to)}`).join(', ') : 'updated details'
  } else if (h.action === 'employee.email') what = 'changed the sign-in email'
  else if (h.action === 'employee.deactivate') what = 'deactivated this person' + (typeof d.reason === 'string' ? ': ' + d.reason : '')
  else if (h.action === 'employee.manager') what = `changed the reporting manager from ${show('manager', d.from)} to ${show('manager', d.to)}`
  else if (h.action === 'field.enable' || h.action === 'field.disable') what = `switched ${KIND_LABELS[d.kind as keyof typeof KIND_LABELS] ?? 'field work'} ${h.action === 'field.enable' ? 'on' : 'off'}`
  else if (h.action.startsWith('override.')) {
    const kind = h.action === 'override.leave' ? 'leave' : h.action === 'override.correction' ? 'the correction' : (KIND_LABELS[d.kind as keyof typeof KIND_LABELS] ?? 'field work').toLowerCase()
    const word = (s: unknown) => String(s ?? '').toLowerCase(), retimed = d.fromIn !== d.toIn || d.fromOut !== d.toOut
    what = `overrode ${kind} for ${dayText(String(d.date))}: ${d.from === d.to ? retimed ? 'changed the times' : `changed ${word(d.fromType)} to ${word(d.toType)}` : `${word(d.from)} to ${word(d.to)}`} (${String(d.reason ?? '')})`
  }
  else if (h.action === 'employee.reactivate') what = 'reactivated this person' + (typeof d.reason === 'string' ? ': ' + d.reason : '')
  else if (h.action === 'admin.grant' || h.action === 'admin.revoke') what = h.action === 'admin.grant' ? 'gave admin access' : 'removed admin access'
  else if (h.action === 'adminflow.remove') what = 'removed access to HR Flow'
  else if (h.action === 'adminflow.access') what = `gave access to HR Flow as ${d.now === 'EMPLOYEE' ? 'an employee' : d.now === 'HR' ? 'HR' : 'an admin'}`
  else what = h.action
  return `${who} ${what} · ${when.format(new Date(h.at))}`
}

function Employee() {
  const { token, operator, operatorRole, manager, me } = useAuth()
  const lead = operatorRole === 'ADMIN' || manager // decides for this person; the server checks whose manager
  const params = useSearchParams()
  const id = params.get('id') ?? ''
  const [emp, setEmp] = useState<EmployeeDetail | null>(null)
  const [onboarding, setOnboarding] = useState<OnboardingStatus | null>(null)
  const [people, setPeople] = useState<DirectoryEntry[]>([])
  const [peopleDown, setPeopleDown] = useState(false)
  const [denied, setDenied] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [form, setForm] = useState({ displayName: '', email: '', whatsappNumber: '', department: '', jobTitle: '', managerId: '', birthDate: '', joinedOn: '' })
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [deactivating, setDeactivating] = useState(false)
  const [statusReason, setStatusReason] = useState('')
  const [statusConfirm, setStatusConfirm] = useState(false)
  const [resetReason, setResetReason] = useState('')
  const [resetConfirm, setResetConfirm] = useState(false)
  const resetRef = useRef<HTMLDetailsElement>(null)
  const wantsReset = params.get('reset') === '1'
  const [n, setN] = useState(0)
  useOnRefresh(() => setN(v => v + 1))

  const fill = useCallback((e: EmployeeDetail) => {
    setEmp(e)
    setForm({ displayName: e.displayName, email: e.email ?? '', whatsappNumber: e.whatsappNumber ?? '', department: e.department ?? '', jobTitle: e.jobTitle ?? '', managerId: e.managerId ?? '', birthDate: e.birthDate ?? '', joinedOn: e.joinedOn ?? '' })
  }, [])
  useEffect(() => {
    if ((!operator && !manager) || !id) return
    const c = new AbortController()
    Promise.all([
      api<EmployeeDetail>('/api/employees-admin/' + encodeURIComponent(id), token, { signal: c.signal }),
      manager ? { people: [] } : api<{ people: OnboardingStatus[] }>('/api/onboarding/people', token, { signal: c.signal }).catch(() => ({ people: [] as OnboardingStatus[] })),
      // The directory only feeds the reporting-manager list, so the page still opens without it (for example when photo storage is down).
      manager ? { people: [] } : api<{ people: DirectoryEntry[] | null }>('/api/profile/directory', token, { signal: c.signal }).catch(e => {
        if (e instanceof ApiError && (e.code === 'access_denied' || e.code === 'forbidden')) throw e
        return { people: null }
      }),
    ]).then(([e, o, d]) => { fill(e); setPeople(d.people ?? []); setPeopleDown(d.people === null); setOnboarding(o.people.find(p => p.employeeId === id) ?? null); setLoadError('') })
      .catch(e => {
        if (c.signal.aborted) return
        if (e instanceof ApiError && (e.code === 'access_denied' || e.code === 'forbidden')) setDenied(true)
        else setLoadError('Could not load this person. Pull down to try again.')
      })
    return () => c.abort()
  }, [token, operator, manager, id, n, fill])
  useEffect(() => {
    if (wantsReset && emp && resetRef.current) { resetRef.current.open = true; resetRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' }) }
  }, [wantsReset, emp?.employeeId]) // eslint-disable-line react-hooks/exhaustive-deps

  const base = '/api/employees-admin/' + encodeURIComponent(id)
  async function run(fn: () => Promise<string | void>) {
    if (busy) return
    setBusy(true); setMessage(''); setError('')
    try { const m = await fn(); if (m) toast(m) } catch (e) { setError(err(e)) } finally { setBusy(false) }
  }
  function save(ev: FormEvent) {
    ev.preventDefault()
    if (!emp) return
    const body: Record<string, string | null> = {}
    if (form.displayName.trim() !== emp.displayName) body.displayName = form.displayName.trim()
    if (form.whatsappNumber.trim() !== (emp.whatsappNumber ?? '')) body.whatsappNumber = form.whatsappNumber.trim() || null
    if (form.department !== (emp.department ?? '')) body.department = form.department || null
    if (form.jobTitle.trim() !== (emp.jobTitle ?? '')) body.jobTitle = form.jobTitle.trim() || null
    if (form.managerId !== (emp.managerId ?? '')) body.managerId = form.managerId || null
    if (form.birthDate !== (emp.birthDate ?? '')) body.birthDate = form.birthDate || null
    if (form.joinedOn !== (emp.joinedOn ?? '')) body.joinedOn = form.joinedOn || null
    const emailChanged = form.email.trim() !== (emp.email ?? '')
    if (!Object.keys(body).length && !emailChanged) return toast('Nothing to save.')
    void run(async () => {
      let latest = emp
      if (Object.keys(body).length) latest = await api<EmployeeDetail>(base, token, { method: 'POST', body: JSON.stringify(body) })
      if (emailChanged) latest = await api<EmployeeDetail>(base + '/email', token, { method: 'POST', body: JSON.stringify({ email: form.email.trim() }) })
      fill(latest)
      return emailChanged ? 'Saved. They will sign in with the new email.' : 'Saved.'
    })
  }
  const setActive = (active: boolean) => run(async () => {
    fill(await api<EmployeeDetail>(base + '/active', token, { method: 'POST', body: JSON.stringify({ active, reason: statusReason.trim() }) }))
    setDeactivating(false); setStatusConfirm(false); setStatusReason('')
    return active ? 'Reactivated.' : 'Deactivated.'
  })
  const onboard = (action: 'start' | 'stop') => run(async () => {
    await api(`/api/onboarding/${encodeURIComponent(id)}/${action}`, token, { method: 'POST', body: '{}' })
    setN(v => v + 1)
    return action === 'start' ? 'Onboarding started.' : 'Onboarding stopped.'
  })
  const reset = () => run(async () => {
    await api('/api/hr/employees/' + encodeURIComponent(id) + '/face-registration/reset', token, { method: 'POST', body: JSON.stringify({ requestId: crypto.randomUUID(), reason: resetReason.trim() }) })
    setResetConfirm(false); setResetReason(''); setN(v => v + 1)
    return 'Face registration reset. The employee can get a new code on their Home screen.'
  })
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
  const fieldToday = useFieldMarks(today)
  const mark = fieldToday.marks[id]?.[today], half = fieldToday.halves[id]?.[today]
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm(f => ({ ...f, [k]: e.target.value }))

  if ((!operator && !manager) || denied) return <section><h1>Employee</h1><p className="muted">You don't have access to this page.</p></section>
  return <section className="admin">
    <Link href="/" className="back"><Icon name="chevron" size={16} />Home</Link>
    {!id ? <p className="muted">No one selected.</p> : loadError ? <p className="form-error" role="alert">{loadError}</p> : !emp ? <p className="muted">Loading…</p> : <>
      <div className="emp-head">
        <Avatar name={emp.displayName} photoUrl={emp.photoUrl} size={52} />
        <div><h1>{emp.displayName}<FieldTag kind={mark} half={half} /></h1>
          <span className="muted">{emp.employeeCode}</span>
          <div className="chips">
            {!emp.active && <span className="chip warn">Inactive</span>}
            {mark && <span className="chip ok">{markText(mark, half)} today</span>}
            {emp.role && <span className="chip">{ROLE[emp.role]}</span>}
          </div></div>
      </div>
      {message && <p className="notice" role="status">{message}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}

      {lead && me?.employeeId !== id && <Override key={'override-' + id} employeeId={id} name={emp.displayName} onChanged={() => setN(v => v + 1)} />}

      <Fold title="Details" icon="user" group="person" sub={[form.department && DEPARTMENT_LABELS[form.department as keyof typeof DEPARTMENT_LABELS], form.jobTitle].filter(Boolean).join(' · ') || form.email || (manager ? 'Contact and role' : 'Name, contact, role and manager')}>
      {manager ? <><dl className="profile-facts">
        <dt>Email</dt><dd>{emp.email ?? 'Not set'}</dd>
        <dt>WhatsApp</dt><dd>{emp.whatsappNumber ?? 'Not set'}</dd>
        <dt>Department</dt><dd>{emp.department ? DEPARTMENT_LABELS[emp.department] : 'Not set'}</dd>
        <dt>Role</dt><dd>{emp.jobTitle ?? 'Not set'}</dd>
        <dt>Joined</dt><dd>{emp.joinedOn ? dayText(emp.joinedOn) : 'Not set'}</dd>
      </dl><HandOver emp={emp} /></> : <form className="emp-form" onSubmit={save}>
        <label>Full name<input required maxLength={120} value={form.displayName} onChange={set('displayName')} /></label>
        <label>Email (sign-in)<input type="email" value={form.email} onChange={set('email')} disabled={managedInAdminFlow()} />{managedInAdminFlow() && <small className="muted">Change it in AdminFlow.</small>}</label>
        <label>WhatsApp number<input type="tel" placeholder="+91 98765 43210" value={form.whatsappNumber} onChange={set('whatsappNumber')} /></label>
        <label>Department<select value={form.department} onChange={set('department')}>
          <option value="">Not set</option>
          {Object.entries(DEPARTMENT_LABELS).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </select></label>
        <label>Role<input maxLength={80} placeholder="e.g. Sales Executive" value={form.jobTitle} onChange={set('jobTitle')} /></label>
        <label>Reporting manager<select value={form.managerId} onChange={set('managerId')} disabled={peopleDown}>
          {/* Without the people list the current manager cannot be named, so the field is locked rather than showing "Not set". */}
          {peopleDown ? <option value={form.managerId}>Unavailable right now</option> : <option value="">{emp.defaultManager ? `Default: ${emp.defaultManager}` : 'Not set'}</option>}
          {!peopleDown && people.filter(p => p.employeeId !== id).map(p => <option key={p.employeeId} value={p.employeeId}>{p.displayName}</option>)}
        </select>{peopleDown && <small className="muted">The people list could not load, so the manager cannot be changed now. Pull down to try again.</small>}
          <small className="muted">Their leave, corrections and work from home requests go to this person, including those already waiting.</small></label>
        <BirthDate value={form.birthDate} onChange={v => setForm(f => ({ ...f, birthDate: v }))} />
        <label>Joining date<input type="date" value={form.joinedOn} onChange={set('joinedOn')} /></label>
        <div><button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button></div>
      </form>}
      </Fold>

      {operator && emp.active && <TeamMembers key={'team-' + id} emp={emp} people={people} onChanged={() => setN(v => v + 1)} />}
      {lead && emp.active && <ShiftTimings key={'timings-' + id} employeeId={id} />}
      {lead && emp.active && <FieldSettings key={'field-' + id} employeeId={id} />}

      {operator && <><Fold title="Status" icon="lock" group="person" sub={emp.active ? 'Active' : 'Inactive'}>
        {emp.active ? !deactivating ? <button type="button" className="secondary" onClick={() => setDeactivating(true)}>Deactivate</button> : <form className="emp-form" onSubmit={ev => { ev.preventDefault(); if (statusReason.trim()) setStatusConfirm(true) }}>
          <label>Reason (kept for audit)<textarea rows={2} required maxLength={500} value={statusReason} onChange={e => { setStatusReason(e.target.value); setStatusConfirm(false) }} /></label>
          <div className="controls"><button type="submit" className="secondary" disabled={!statusReason.trim() || busy}>Review</button><button type="button" className="secondary" onClick={() => { setDeactivating(false); setStatusConfirm(false) }}>Cancel</button></div>
        </form> : <form className="emp-form" onSubmit={ev => { ev.preventDefault(); if (statusReason.trim()) setStatusConfirm(true) }}>
          <label>Reason (kept for audit)<textarea rows={2} required maxLength={500} value={statusReason} onChange={e => { setStatusReason(e.target.value); setStatusConfirm(false) }} /></label>
          <div><button type="submit" disabled={!statusReason.trim() || busy}>Reactivate</button></div>
        </form>}
        {statusConfirm && <div className="reset-confirmation">
          <h3>{emp.active ? `Deactivate ${emp.displayName}?` : `Reactivate ${emp.displayName}?`}</h3>
          <p>{emp.active ? "They won't be able to sign in or punch at the kiosk. Their history is kept." : 'They will be able to sign in and punch again.'}</p>
          <div className="controls"><button disabled={busy} onClick={() => void setActive(!emp.active)}>{emp.active ? 'Confirm deactivate' : 'Confirm reactivate'}</button><button className="secondary" disabled={busy} onClick={() => setStatusConfirm(false)}>Cancel</button></div>
        </div>}
      </Fold>

      <Fold title="Onboarding" icon="list" group="person" sub={onboarding ? `${onboarding.doneCount} of ${onboarding.total} done` : 'Not started'}>
        <div className="controls"><button type="button" disabled={busy} onClick={() => void onboard('start')}>Start onboarding</button>
          <button type="button" className="secondary" disabled={busy} onClick={() => void onboard('stop')}>Stop</button></div>
      </Fold>

      <Fold title="Documents" icon="file" group="person" sub="ID, bank and joining papers"><Documents key={id} employeeId={id} operator /></Fold></>}

      <Fold title="Face registration" icon="face" group="person" sub={emp.faceRegistered ? 'Registered' : 'Not registered'} foldRef={resetRef}>
        <form className="wide-form" onSubmit={(ev: FormEvent) => { ev.preventDefault(); if (resetReason.trim()) setResetConfirm(true) }}>
          <label htmlFor="reset-reason">Reason (kept for audit)<textarea id="reset-reason" rows={2} required value={resetReason} onChange={e => { setResetReason(e.target.value); setResetConfirm(false) }} /></label>
          <button type="submit" className="secondary" disabled={!resetReason.trim() || busy}>Review reset</button>
        </form>
        {resetConfirm && <div className="reset-confirmation">
          <h3>Reset face registration for {emp.displayName}?</h3>
          <p>This will retire the employee’s face templates across all sites and invalidate pending enrollment codes and claims. Attendance, corrections, and leave history stay unchanged.</p>
          <div className="controls"><button onClick={() => void reset()} disabled={busy}>{busy ? 'Resetting…' : 'Confirm reset'}</button><button className="secondary" onClick={() => setResetConfirm(false)} disabled={busy}>Cancel</button></div>
        </div>}
      </Fold>

      {emp.history.length > 0 && <Fold title="History" icon="history" group="person" sub={`${emp.history.length} ${emp.history.length === 1 ? 'change' : 'changes'}`}>
        <ul className="emp-history">{emp.history.map((h, i) => <li key={i}>{sentence(h)}</li>)}</ul>
      </Fold>}
    </>}
  </section>
}

export default function Page() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Employee /></Suspense>
}
