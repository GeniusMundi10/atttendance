'use client'
// PURPOSE: The expandable request rows of the Admin home, shared by its request lists.
import type { ComponentProps, CSSProperties, ReactNode } from 'react'
import { Icon } from '../AppShell'

/** Folds open and shut; its contents are skipped by Tab and screen readers while shut. */
export function Fold({ open, children }: { open: boolean, children: ReactNode }) {
  return <div className={'fold' + (open ? ' open' : '')} inert={!open}><div>{children}</div></div>
}

/** One request: a row that opens to its details and decision buttons. */
export function RequestCard({ icon, name, sub, tag, tagClass = 'pending', staleText = 'waiting over 2 days', index, open, leaving, stale, onToggle, children }: { icon: ComponentProps<typeof Icon>['name'], name: ReactNode, sub: string, tag: string, tagClass?: string, staleText?: string, index: number, open: boolean, leaving: boolean, stale: boolean, onToggle: () => void, children: ReactNode }) {
  return <li className={'rq' + (leaving ? ' leaving' : '')} style={{ '--i': index } as CSSProperties}>
    <button type="button" className="rq-head" aria-expanded={open} onClick={onToggle}>
      <span className="tile"><Icon name={icon} size={18} /></span>
      <span className="who"><b>{name}</b><small>{sub}</small></span>
      {tag !== 'Pending' && <span className={'pill ' + tagClass}>{tag}</span>}
      {stale && <><span className="stale-dot" aria-hidden="true" /><span className="sr-only">{staleText}</span></>}
      <span className="chev" style={{ transform: open ? 'rotate(180deg)' : undefined }}><Icon name="down" size={16} /></span>
    </button>
    <Fold open={open}><div className="rq-body">{children}</div></Fold>
  </li>
}
