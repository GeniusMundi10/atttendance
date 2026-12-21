'use client'
// PURPOSE: Admin only, on a person's page: switch work from home / field work on, and add or take back day credits
// against the management approval that arrived by email.
import { Fold } from './Fold'
import { useEffect, useState, type FormEvent } from 'react'
import { ApiError, api, useAuth } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import { toast } from '../Toast'
import { KIND_LABELS } from '../field/FieldCard'
import type { FieldSettings as Settings, Kind } from '../../../../features/attendance/field.ts'

const KINDS: Kind[] = ['WFH', 'FIELD']
const when = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
const ERRORS: Record<string, string> = {
  not_enabled: 'Switch that option on first.',
  invalid_amount: 'Enter a whole number of days, not zero.',
  balance_below_zero: 'That takes away more credits than are left.',
  reference_required: 'Add the management approval this is for.',
}

export function FieldSettings({ employeeId }: { employeeId: string }) {
  const { token } = useAuth()
  const [data, setData] = useState<Settings | null>(null)
  const [kind, setKind] = useState<Kind>('WFH')
  const [amount, setAmount] = useState('')
  const [reference, setReference] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [n, setN] = useState(0)
  useOnRefresh(() => setN(v => v + 1))
  const base = '/api/field/employees/' + encodeURIComponent(employeeId)
  useEffect(() => {
    const c = new AbortController()
    api<Settings>(base, token, { signal: c.signal }).then(setData)
      .catch(() => { if (!c.signal.aborted) setError('Could not load credits. Pull down to try again.') })
    return () => c.abort()
  }, [base, token, n])

  async function send(path: string, body: object, done: string) {
    if (busy) return
    setBusy(true); setError('')
    try { setData(await api<Settings>(base + path, token, { method: 'POST', body: JSON.stringify(body) })); toast(done); return true }
    catch (e) { setError(e instanceof ApiError ? ERRORS[e.code] ?? 'That did not go through. Try again.' : 'That did not go through. Try again.'); return false }
    finally { setBusy(false) }
  }
  async function add(e: FormEvent) {
    e.preventDefault()
    if (await send('/credits', { kind, amount: Number(amount), reference }, 'Credits updated.')) { setAmount(''); setReference('') }
  }

  return <Fold title="Work from home & field work" icon="home" group="person" sub={!data ? '' : KINDS.filter(k => data.enabled[k]).map(k => `${KIND_LABELS[k]} · ${data.balances[k]} left`).join(' · ') || 'Off'}>
    {error && <p className="form-error" role="alert">{error}</p>}
    {!data ? !error && <p className="muted">Loading…</p> : <>
      {KINDS.map(k => <div key={k} className="field-row">
        <div><strong>{KIND_LABELS[k]}</strong><span className="muted">{data.enabled[k] ? 'On' : 'Off'} · {data.balances[k]} {data.balances[k] === 1 ? 'credit' : 'credits'} left</span></div>
        <button type="button" className="secondary" disabled={busy} onClick={() => {
          if (data.enabled[k] && !window.confirm(`Switch off ${KIND_LABELS[k]}? Pending and upcoming requests are rejected.`)) return
          void send('/enabled', { kind: k, enabled: !data.enabled[k] }, data.enabled[k] ? 'Switched off.' : 'Switched on.')
        }}>{data.enabled[k] ? 'Switch off' : 'Switch on'}</button>
      </div>)}
      <form className="field-form" onSubmit={add}>
        <label>Type<select value={kind} onChange={e => setKind(e.target.value as Kind)}>{KINDS.map(k => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}</select></label>
        <label>Days (minus to take back)<input type="number" required min={-366} max={366} step={1} value={amount} onChange={e => setAmount(e.target.value)} /></label>
        <label>Management approval<input required maxLength={500} placeholder="Who emailed, and when" value={reference} onChange={e => setReference(e.target.value)} /></label>
        <button type="submit" disabled={busy}>Save credits</button>
      </form>
      {data.ledger.length > 0 && <ul className="emp-history">{data.ledger.map((l, i) => <li key={i}>{l.by} {l.amount > 0 ? 'added' : 'took back'} {Math.abs(l.amount)} {KIND_LABELS[l.kind]} · {l.reference} · {when.format(new Date(l.at))}</li>)}</ul>}
    </>}
  </Fold>
}
