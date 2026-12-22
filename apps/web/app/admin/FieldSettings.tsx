'use client'
// PURPOSE: Admin only, on a person's page: switch work from home / field work on, and add or take back day credits
// against the management approval that arrived by email.
import { Fold } from './Fold'
import { useEffect, useState, type FormEvent } from 'react'
import { ApiError, Icon, api, useAuth } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import { toast } from '../Toast'
import { KIND_LABELS } from '../field/FieldCard'
import type { FieldSettings as Settings, Kind } from '../../../../features/attendance/field.ts'

const KINDS: Kind[] = ['WFH', 'FIELD']
const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`
const when = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
const ERRORS: Record<string, string> = {
  not_enabled: 'Switch that option on first.',
  invalid_amount: 'Enter a whole number of days, not zero.',
  balance_below_zero: 'That takes back more days than are left.',
  reference_required: 'Write who approved this.',
}

export function FieldSettings({ employeeId }: { employeeId: string }) {
  const { token } = useAuth()
  const [data, setData] = useState<Settings | null>(null)
  /** The one thing open under an option: changing its days, or confirming the switch-off. */
  const [open, setOpen] = useState<{ kind: Kind, what: 'days' | 'off' } | null>(null)
  const [back, setBack] = useState(false)
  const [amount, setAmount] = useState('1')
  const [reference, setReference] = useState('')
  const [all, setAll] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [n, setN] = useState(0)
  useOnRefresh(() => setN(v => v + 1))
  const base = '/api/field/employees/' + encodeURIComponent(employeeId)
  useEffect(() => {
    const c = new AbortController()
    api<Settings>(base, token, { signal: c.signal }).then(setData)
      .catch(() => { if (!c.signal.aborted) setError('Could not load this. Pull down to try again.') })
    return () => c.abort()
  }, [base, token, n])

  async function send(path: string, body: object, done: string) {
    if (busy) return
    setBusy(true); setError('')
    try { setData(await api<Settings>(base + path, token, { method: 'POST', body: JSON.stringify(body) })); toast(done); setOpen(null) }
    catch (e) { setError(e instanceof ApiError ? ERRORS[e.code] ?? 'That did not go through. Try again.' : 'That did not go through. Try again.') }
    finally { setBusy(false) }
  }
  function show(kind: Kind, what: 'days' | 'off') {
    setError(''); setBack(false); setAmount('1'); setReference('')
    setOpen(o => o?.kind === kind && o.what === what ? null : { kind, what })
  }

  return <Fold title="Work from home & field work" icon="home" group="person" sub={!data ? '' : KINDS.filter(k => data.enabled[k]).map(k => `${KIND_LABELS[k]} · ${data.balances[k]} left`).join(' · ') || 'Off'}>
    {error && !open && <p className="form-error" role="alert">{error}</p>}
    {!data ? !error && <p className="muted">Loading…</p> : <>
      <ul className="fs-list">{KINDS.map(k => {
        const on = data.enabled[k], left = data.balances[k], what = open?.kind === k ? open.what : null
        // Days can be added only while the option is on; what is left can be taken back either way.
        const taking = back || !on, count = Number(amount), after = left + (taking ? -count : count)
        const valid = Number.isInteger(count) && count >= 1 && count <= 366 && after >= 0
        const step = (by: number) => setAmount(String(Math.min(366, Math.max(1, (Math.trunc(count) || 0) + by))))
        return <li key={k} className={on ? 'on' : undefined}>
          <div className="fs-head">
            <span className="tile"><Icon name={k === 'WFH' ? 'home' : 'pin'} size={18} /></span>
            <span className="who"><b>{KIND_LABELS[k]}</b><small>{on || left > 0 ? <><strong>{days(left)}</strong> left{!on && ' · off'}</> : 'Off'}</small></span>
            <button type="button" className="fs-switch" role="switch" aria-checked={on} aria-label={KIND_LABELS[k]} disabled={busy}
              onClick={() => on ? show(k, 'off') : void send('/enabled', { kind: k, enabled: true }, `${KIND_LABELS[k]} switched on.`)}><i /></button>
          </div>
          {what === 'off' && <div className="fs-box" role="group" aria-label={'Switch off ' + KIND_LABELS[k]}>
            <p>Switch off? Their pending and upcoming requests will be rejected.</p>
            {error && <p className="form-error" role="alert">{error}</p>}
            <div className="fs-two"><button type="button" className="secondary" onClick={() => setOpen(null)}>Keep on</button>
              <button type="button" disabled={busy} onClick={() => void send('/enabled', { kind: k, enabled: false }, `${KIND_LABELS[k]} switched off.`)}>Switch off</button></div>
          </div>}
          {(on || left > 0) && what !== 'off' && <button type="button" className="fs-more" aria-expanded={what === 'days'} onClick={() => show(k, 'days')}>{on ? 'Change days' : 'Take back days'}<Icon name="chevron" size={14} /></button>}
          {what === 'days' && <form className="fs-box" onSubmit={(e: FormEvent) => { e.preventDefault(); if (valid) void send('/credits', { kind: k, amount: taking ? -count : count, reference }, `${days(count)} ${taking ? 'taken back' : 'added'}.`) }}>
            {on && <div className="segmented two" role="radiogroup" aria-label="Add or take back">
              <button type="button" role="radio" aria-checked={!back} className={back ? undefined : 'on'} onClick={() => setBack(false)}>Add</button>
              <button type="button" role="radio" aria-checked={back} className={back ? 'on' : undefined} disabled={left < 1} onClick={() => setBack(true)}>Take back</button></div>}
            <div className="fs-count">
              <span className="fs-step"><button type="button" aria-label="One day less" disabled={count <= 1} onClick={() => step(-1)}>−</button>
                <input type="number" inputMode="numeric" required min={1} max={366} step={1} aria-label="Days" value={amount} onChange={e => setAmount(e.target.value)} />
                <button type="button" aria-label="One day more" onClick={() => step(1)}>+</button></span>
              <span className="fs-after" aria-live="polite">{valid ? <><small>New balance</small><b>{left} → {after}</b></> : <small className="bad">{after < 0 ? `Only ${days(left)} left` : 'Whole days, 1 to 366'}</small>}</span>
            </div>
            <label>Approved by<input required maxLength={500} placeholder="Who approved it, and when" value={reference} onChange={e => setReference(e.target.value)} /></label>
            {error && <p className="form-error" role="alert">{error}</p>}
            <button type="submit" disabled={busy || !valid || !reference.trim()}>{valid ? `${taking ? 'Take back' : 'Add'} ${days(count)}` : taking ? 'Take back days' : 'Add days'}</button>
          </form>}
        </li>
      })}</ul>
      {data.ledger.length > 0 && <>
        <h3 className="fs-title">Days history</h3>
        <ul className="fs-ledger">{data.ledger.slice(0, all ? undefined : 3).map((l, i) => <li key={i}>
          <span className={'fs-amount' + (l.amount > 0 ? ' plus' : '')}>{l.amount > 0 ? '+' : '−'}{Math.abs(l.amount)}</span>
          <span className="who"><b>{KIND_LABELS[l.kind]}</b><small>{l.reference}</small><small>{l.by} · {when.format(new Date(l.at))}</small></span>
        </li>)}</ul>
        {data.ledger.length > 3 && <button type="button" className="fs-more" aria-expanded={all} onClick={() => setAll(v => !v)}>{all ? 'Show less' : `Show all ${data.ledger.length}`}<Icon name="chevron" size={14} /></button>}
      </>}
    </>}
  </Fold>
}
