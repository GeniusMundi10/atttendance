'use client'
// PURPOSE: Filter a list by department: a small button showing the current choice, and a sheet to pick another.
import { useEffect, useRef, useState } from 'react'
import { DEPARTMENT_LABELS } from '../../../../features/access/profile.ts'
import { Icon } from '../AppShell'

/** `people` is one department per person in the list being filtered, for the count beside each choice. `field` draws the button like the inputs next to it. */
export function DepartmentPicker({ value, onChange, people, field = false }: { value: string, onChange: (value: string) => void, people: (string | null | undefined)[], field?: boolean }) {
  const [open, setOpen] = useState(false)
  const label = value ? DEPARTMENT_LABELS[value as keyof typeof DEPARTMENT_LABELS] : 'All departments'
  return <>
    <button type="button" className={(field ? 'dept-field' : 'dept-chip') + (value ? ' on' : '')} aria-haspopup="dialog" aria-label={`Department: ${label}`} onClick={() => setOpen(true)}><span>{field && !value ? 'Department' : label}</span><Icon name="down" size={14} /></button>
    {open && <Choices value={value} people={people} onPick={onChange} onClose={() => setOpen(false)} />}
  </>
}

function Choices({ value, people, onPick, onClose }: { value: string, people: (string | null | undefined)[], onPick: (value: string) => void, onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  const choice = (code: string, label: string, count: number) => <button key={code} type="button" aria-pressed={value === code} onClick={() => { onPick(code); ref.current?.close() }}>
    <span>{label}</span><small>{count}<span className="sr-only"> people</span></small></button>
  return <dialog ref={ref} className="sheet dept-sheet" aria-labelledby="dept-title" onClose={onClose} onClick={e => { if (e.target === ref.current) ref.current.close() }}>
    <div>
      <div className="sheet-head"><h2 id="dept-title">Department</h2><button type="button" className="sheet-x" aria-label="Close" onClick={() => ref.current?.close()}><Icon name="plus" size={20} /></button></div>
      <div className="dept-choices">
        {choice('', 'All departments', people.length)}
        {Object.entries(DEPARTMENT_LABELS).map(([code, label]) => choice(code, label, people.filter(p => p === code).length))}
      </div>
    </div>
  </dialog>
}
