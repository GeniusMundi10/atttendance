'use client'
// PURPOSE: The work from home / field work card for an approved day: clock, state, check-in and check-out times, and the one big button.
import { useEffect, useState } from 'react'
import { Icon } from '../AppShell'
import { KINDS_TEXT, PORTION_TEXT } from './requests'
import type { useFieldPunch } from './usePunch'
import type { Kind, Portion } from '../../../../features/attendance/field.ts'

export type DayPunch = { action: 'IN' | 'OUT', recordedAt: string }
/** Same rule as the server: a check-in from an earlier IST day no longer needs a check-out. */
export const nextAction = (punches: DayPunch[]): 'IN' | 'OUT' => punches.at(-1)?.action === 'IN' ? 'OUT' : 'IN'

const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const dayLabel = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
const hours = (ms: number) => { const m = Math.max(0, Math.floor(ms / 60000)); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` }

/** `portion`: for a half day the chip names the half, and a note reminds that the other half is worked on site (kiosk). */
export function TodayCard({ kind, portion = 'FULL', punches, approvedBy, check }: { kind: Kind, portion?: Portion | null, punches: DayPunch[], approvedBy: string, check: ReturnType<typeof useFieldPunch> }) {
  const half = portion && portion !== 'FULL' ? portion : null
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 10000); return () => clearInterval(t) }, [])
  const next = nextAction(punches)
  const firstIn = punches.find(p => p.action === 'IN'), lastOut = next === 'IN' ? punches.findLast(p => p.action === 'OUT') : undefined
  const state = next === 'OUT' ? 'on' : lastOut ? 'done' : 'idle'
  const worked = firstIn ? hours((lastOut ? Date.parse(lastOut.recordedAt) : now) - Date.parse(firstIn.recordedAt)) : ''
  const time = (p?: DayPunch) => p ? clock.format(new Date(p.recordedAt)) : '--:--'
  return <>
    <div className={'card field-today ' + state}>
      <div className="field-today-top"><span className="field-chip">{KINDS_TEXT[kind]}{half && ` · ${PORTION_TEXT[half]}`}</span><span className="muted">{dayLabel.format(now)}</span></div>
      <p className="field-time">{clock.format(now)}</p>
      <p className="field-state" role="status">{state === 'on' ? `On duty · ${worked}` : state === 'done' ? `Checked out${worked && ` · ${worked} worked`}` : 'Not checked in yet'}</p>
      {state === 'idle' && approvedBy && <p className="field-ok"><Icon name="check" size={15} />Approved by {approvedBy}</p>}
      {half && <p className="field-note muted" style={{ margin: '0 0 12px' }}>Half day: for the {half === 'FIRST_HALF' ? 'second' : 'first'} half, check in at the kiosk as usual.</p>}
      <div className="field-times">
        <span><i className="punch-icon in"><Icon name="checkin" size={16} /></i><span><small>Check-in</small><b>{time(firstIn)}</b></span></span>
        <span><i className="punch-icon out"><Icon name="logout" size={16} /></i><span><small>Check-out</small><b>{time(lastOut)}</b></span></span>
      </div>
      <button type="button" className={'field-big ' + (next === 'OUT' ? 'out' : lastOut ? 'again' : 'in')} disabled={check.busy} onClick={() => void check.punch(next)}>
        <Icon name={next === 'IN' ? 'checkin' : 'logout'} size={22} />{check.busy ? 'Getting location…' : next === 'OUT' ? 'Check out' : lastOut ? 'Check in again' : 'Check in'}
      </button>
      <p className="field-note muted"><Icon name="pin" size={14} />Your location is saved when you tap.</p>
    </div>
    {check.message && <p className="form-error" role="alert">{check.message}</p>}
  </>
}
