'use client'
// PURPOSE: Work from home and field work for the employee: check in or out on an approved day, apply for several days
// at once, follow pending and upcoming requests, and open History.
import { Suspense, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { ApiError, Icon, api, useAuth, useLive } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import { KIND_LABELS, todayPunches, type DayPunch } from './FieldCard'
import { TodayCard } from './TodayCard'
import { DayPicker } from './DayPicker'
import { MyRequests, PORTION_CHIP, dayLong, istToday, unitsOf } from './requests'
import { useFieldPunch } from './usePunch'
import './field.css'
import { toast } from '../Toast'
import type { DayInfo, FieldMe, FieldRequest, FieldSettings, Kind, Portion } from '../../../../features/attendance/field.ts'

const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const dayLabel = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })

const errors: Record<string, string> = {
  date_out_of_window: 'Choose days from today up to 60 days ahead.',
  admin_only: 'Only an Admin can apply for someone else.',
  self_decision_forbidden: 'You cannot approve your own request. Apply as yourself instead.',
  reason_required: 'Add the reason for applying on their behalf.',
  duplicate_date: 'A day was picked twice. Try again.',
  not_working_day: 'One of those days is already off (weekly off or holiday). Pick working days.',
  on_leave: 'You have leave on one of those days, or in that half of the day.',
  invalid_portion: 'Choose a full day, the first half or the second half.',
  date_already_requested: 'You already have a request for one of those days.',
  no_credits: 'You picked more days than you have left (a half day uses half a day). Ask your Admin for more.',
  not_enabled: 'This option is not enabled on your profile.',
  note_required: 'Add a reason.',
  request_not_found: 'That request is no longer pending. Pull down to see it.',
  mfa_required: 'Sign in again with your security code.',
}
const said = (e: unknown) => e instanceof ApiError ? errors[e.code] ?? 'That did not go through. Try again.' : 'That did not go through. Try again.'

/** An Admin applying for someone: that person's switches and balances stand in for `/api/field/me`. */
async function forPerson(id: string, token: string, signal: AbortSignal): Promise<{ me: FieldMe, name: string }> {
  const [s, e] = await Promise.all([api<FieldSettings>('/api/field/employees/' + id, token, { signal }), api<{ displayName: string }>('/api/employees-admin/' + id, token, { signal })])
  const options = (['WFH', 'FIELD'] as const).filter(k => s.enabled[k]).map(kind => ({ kind, balance: s.balances[kind] }))
  return { me: { access: null, portion: null, options, toDecide: 0 }, name: e.displayName }
}
const mine = (token: string, signal: AbortSignal) => api<FieldMe>('/api/field/me', token, { signal }).then(me => ({ me, name: '' }))

const MODES = Object.keys(PORTION_CHIP) as Portion[]
const monthOf = new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' })
/** Sorted dates as "23, 24, 25 Dec · 2 Jan": days grouped under their month. */
const dateList = (days: string[]) => {
  const groups: [string, number[]][] = []
  for (const d of days) {
    const m = monthOf.format(new Date(d + 'T12:00:00Z')), last = groups.at(-1)
    if (last?.[0] === m) last[1].push(Number(d.slice(8))); else groups.push([m, [Number(d.slice(8))]])
  }
  return groups.map(([m, ds]) => `${ds.join(', ')} ${m}`).join(' · ')
}

export default function Page() { return <Suspense fallback={<p className="muted">Loading…</p>}><Field /></Suspense> }

function Field() {
  const { token } = useAuth()
  const router = useRouter()
  const forId = useSearchParams().get('for') ?? ''
  const [forName, setForName] = useState('')
  const [me, setMe] = useState<FieldMe | null>(null)
  const [requests, setRequests] = useState<FieldRequest[]>([])
  const [history, setHistory] = useState<FieldRequest[] | null>(null)
  const [calendar, setCalendar] = useState<DayInfo[]>([])
  const [punches, setPunches] = useState<DayPunch[]>([])
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const [busy, setBusy] = useState(false)
  const [view, setView] = useState<'main' | 'history'>('main')
  const [applying, setApplying] = useState(false)
  const [picked, setPicked] = useState<Kind | ''>('')
  const [chosen, setChosen] = useState<Record<string, Portion>>({})
  const [mode, setMode] = useState<Portion>('FULL')
  const [note, setNote] = useState('')
  const [why, setWhy] = useState('')
  const [n, setN] = useState(0)
  const reload = () => setN(v => v + 1)
  useOnRefresh(reload)
  useLive(['field', 'punch'], reload)
  const check = useFieldPunch(reload)
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 10000); return () => clearInterval(t) }, [])
  useEffect(() => {
    const c = new AbortController()
    Promise.all([
      forId ? forPerson(forId, token, c.signal) : mine(token, c.signal),
      api<{ requests: FieldRequest[] }>('/api/field/requests?scope=open', token, { signal: c.signal }),
      api<{ days: DayInfo[] }>('/api/field/days' + (forId ? '?employeeId=' + forId : ''), token, { signal: c.signal }),
      todayPunches(token, c.signal),
      view === 'history' ? api<{ requests: FieldRequest[] }>('/api/field/requests?scope=history', token, { signal: c.signal }) : Promise.resolve(null),
    ]).then(([m, r, d, p, h]) => { setMe(m.me); if (m.name) setForName(m.name); setRequests(forId ? [] : r.requests.filter(x => x.mine)); setCalendar(d.days); setPunches(p); if (h) setHistory(h.requests.filter(x => x.mine)); setNow(Date.now()); setMessage('') })
      .catch(() => { if (!c.signal.aborted) setMessage('Could not load this page. Pull down to try again.') })
    return () => c.abort()
  }, [token, n, view, forId])

  async function send(path: string, body: object, done: string) {
    if (busy) return
    setBusy(true); setError('')
    try { await api('/api/field/' + path, token, { method: 'POST', body: JSON.stringify(body) }); toast(done); reload(); return true }
    catch (e) { setError(said(e)); return false }
    finally { setBusy(false) }
  }
  const today = istToday()
  const kind = me?.options.find(o => o.kind === picked) ?? me?.options[0]
  const approvedToday = requests.find(r => r.days.some(d => d.date === today && d.status === 'APPROVED'))
  const waitingToday = !me?.access && requests.some(r => r.days.some(d => d.date === today && d.status === 'PENDING'))
  const nextDay = requests.flatMap(r => r.days).filter(d => d.status === 'APPROVED' && d.date > today).map(d => d.date).sort()[0]
  const title = me?.access ? KIND_LABELS[me.access] : me && me.options.length === 1 ? KIND_LABELS[me.options[0]!.kind] : 'Work from home & field work'
  const dates = Object.keys(chosen).sort()
  const cost = dates.reduce((t, d) => t + unitsOf(chosen[d]!), 0)
  const count = (p: Portion) => dates.filter(d => chosen[d] === p).length
  const rows = MODES.map(p => ({ p, days: dates.filter(d => chosen[d] === p) })).filter(r => r.days.length)
  const left = kind ? kind.balance - cost : 0
  const none = me && me.options.length === 1 ? `No ${KIND_LABELS[me.options[0]!.kind].toLowerCase()} today` : 'No work from home or field work today'

  async function apply(e: FormEvent) {
    e.preventDefault()
    if (!kind) return
    const days = dates.map(date => ({ date, portion: chosen[date]! }))
    if (await send('requests', forId ? { kind: kind.kind, days, note, forEmployeeId: forId, reason: why } : { kind: kind.kind, days, note }, forId ? 'Approved and recorded.' : 'Sent to your Admin.')) {
      setChosen({}); setMode('FULL'); setNote(''); setWhy(''); setApplying(false)
      if (forId) router.push('/admin/employee?id=' + forId)
    }
  }
  const openHistory = () => { setHistory(null); setView('history') }
  const cancel = (id: string) => void send(`requests/${id}/cancel`, {}, 'Request cancelled.')

  const stamp = (cls: string, status: string, button: ReactNode, extra?: ReactNode, time = clock.format(now), tiles = true) =>
    <div className={'card field-today ' + cls}>
      <div className="field-today-top"><span className="field-chip">{KIND_LABELS[me?.access ?? kind?.kind ?? 'WFH']}</span><span className="muted">{dayLabel.format(now)}</span></div>
      <p className="field-time">{time}</p><p className="field-state" role="status">{status}</p>
      {extra}
      {tiles && <div className="field-times">
        <span><i className="punch-icon in"><Icon name="checkin" size={16} /></i><span><small>Check-in</small><b>--:--</b></span></span>
        <span><i className="punch-icon out"><Icon name="logout" size={16} /></i><span><small>Check-out</small><b>--:--</b></span></span>
      </div>}
      {button}
      {cls !== 'wait' && locationNote}
    </div>
  const locationNote = <p className="field-note muted"><Icon name="pin" size={14} />Your location is saved when you tap.</p>

  if (view === 'history') return <section className="home">
    <button type="button" className="back" onClick={() => setView('main')}><Icon name="chevron" size={16} />{title}</button>
    <h1>History</h1>
    {history === null ? <p className="muted">{message || 'Loading…'}</p> : history.length ? <>
      <MyRequests requests={history} busy={busy} />
      <p className="hint" style={{ margin: '12px 4px' }}>Showing the last 90 days.</p>
    </> : <p className="muted">Nothing here yet.</p>}
  </section>

  return <section className="home">
    <h1>{forId ? 'Apply for days' : title}</h1>
    {!me ? <p className="muted">{message || 'Loading…'}</p> : <>
      {forId ? null : me.access ? <TodayCard kind={me.access} portion={me.portion} punches={punches} approvedBy={approvedToday?.decidedBy ?? ''} check={check} />
        : waitingToday ? stamp('wait', 'Waiting for admin approval',
          <button type="button" className="field-big in" disabled><Icon name="lock" size={20} />Check in</button>,
          <p className="field-note muted" style={{ margin: '0 0 12px' }}>This page updates by itself once it is approved.</p>)
        : me.options.length > 0 && <div className="card next-card">
          <span className="tile wfh-tile" style={{ width: 44, height: 44, borderRadius: 14 }}><Icon name="home" size={22} /></span>
          <span className="who"><b>{none}</b><small>{nextDay ? `Next approved day: ${dayLong(nextDay)}` : 'Apply below for the days you need.'}</small></span>
        </div>}
      {message && <p className="form-error" role="alert">{message}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}

      {kind ? <>
        {!forId && <button type="button" className="link-row" style={{ width: '100%', textAlign: 'left' }} aria-expanded={applying} onClick={() => setApplying(a => !a)}>
          <span className="tile"><Icon name={applying ? 'up' : 'plus'} size={18} /></span>
          <span className="who"><b>Apply for days</b><small>{me.options.map(o => `${KIND_LABELS[o.kind]} · ${o.balance} ${o.balance === 1 ? 'day' : 'days'} left`).join(' · ')}</small></span>
          <Icon name="chevron" size={16} />
        </button>}
        {(applying || forId) && <form className="card field-apply" onSubmit={apply}>
          <h2>Apply</h2>
          {forId && <p className="field-for">Applying for {forName || 'this person'}</p>}
          {me.options.length > 1 && <label>Type<select value={kind.kind} onChange={e => { setPicked(e.target.value as Kind); setChosen({}) }}>{me.options.map(o => <option key={o.kind} value={o.kind}>{KIND_LABELS[o.kind]}</option>)}</select></label>}
          <div className="mode-pick" role="radiogroup" aria-label="Mode for the next day you tap">
            {MODES.map(p => <button key={p} type="button" role="radio" aria-checked={mode === p} className={'m-' + p} onClick={() => setMode(p)}><i className="wfh-dot" />{PORTION_CHIP[p]}</button>)}
          </div>
          <DayPicker days={calendar} picked={chosen} mode={mode} today={today} onChange={setChosen} />
          {dates.length === 0 ? <p className="wfh-sum-line">{kind.balance} {kind.balance === 1 ? 'day' : 'days'} left</p> : <table className="wfh-sum">
            <thead><tr><th scope="col">Mode</th><th scope="col">Dates</th><th scope="col">Uses</th></tr></thead>
            <tbody>{rows.map(({ p, days }) => <tr key={p} className={'m-' + p}>
              <th scope="row"><i className="wfh-dot" />{PORTION_CHIP[p]}</th>
              <td>{dateList(days)}</td>
              <td>{days.length * unitsOf(p)} {days.length * unitsOf(p) === 1 ? 'day' : 'days'}</td>
            </tr>)}</tbody>
            <tfoot><tr className={left < 0 ? 'over' : undefined}><th scope="row">Total</th>
              <td>{dates.length} {dates.length === 1 ? 'date' : 'dates'}</td>
              <td>{cost} {cost === 1 ? 'day' : 'days'}</td></tr></tfoot>
          </table>}
          {dates.length > 0 && <p className={'wfh-sum-line' + (left < 0 ? ' over' : '')}>{left < 0 ? `You have only ${kind.balance} ${kind.balance === 1 ? 'day' : 'days'} left.` : `${kind.balance} ${kind.balance === 1 ? 'day' : 'days'} left now · ${left} after this request`}</p>}
          <label>Reason<textarea rows={2} required maxLength={500} value={note} onChange={e => setNote(e.target.value)} /></label>
          {forId && <label>Reason for applying on their behalf<textarea rows={2} required maxLength={500} value={why} onChange={e => setWhy(e.target.value)} /></label>}
          <button type="submit" disabled={busy || dates.length === 0 || left < 0}>{forId ? 'Approve and record' : dates.length > 1 ? `Send for approval · ${dates.length} days` : 'Send for approval'}</button>
        </form>}
      </> : !me.access && !requests.length && <p className="muted">{forId ? 'Work from home and field work are not enabled for this person.' : 'Work from home and field work are not enabled for you. Your Admin enables them after management approval.'}</p>}

      {!forId && (requests.length > 0 || me.options.length > 0 || me.access) && <>
        <div className="sec-head"><h2>Pending and upcoming</h2><button type="button" className="hide" onClick={openHistory}><Icon name="history" size={14} /> History</button></div>
        {requests.length ? <MyRequests requests={requests} busy={busy} onCancel={cancel} /> : <p className="muted">Nothing pending.</p>}
      </>}
    </>}
  </section>
}
