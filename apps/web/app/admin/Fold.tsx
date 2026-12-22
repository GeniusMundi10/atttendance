'use client'
// PURPOSE: One closed-by-default section of an Admin page: a heading and a one-line status; tapping it shows the rest.
import type { ComponentProps, ReactNode, Ref } from 'react'
import { Icon } from '../AppShell'
import './polish.css'

/** Folds with the same `group` close each other, so only the tapped one is open. */
export function Fold({ title, sub, icon, group, children, foldRef }: { title: string, sub?: ReactNode, icon?: ComponentProps<typeof Icon>['name'], group?: string, children: ReactNode, foldRef?: Ref<HTMLDetailsElement> }) {
  return <details className="card fold-card" name={group} ref={foldRef}>
    <summary>{icon && <span className="tile"><Icon name={icon} size={16} /></span>}<span className="fold-title"><h2>{title}</h2>{sub && <span className="muted">{sub}</span>}</span><span className="fold-icon" aria-hidden="true"><Icon name="chevron" size={16} /></span></summary>
    {children}
  </details>
}
