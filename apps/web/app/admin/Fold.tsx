'use client'
// PURPOSE: One closed-by-default section of an Admin page: a heading and a one-line status; tapping it shows the rest.
import type { ReactNode, Ref } from 'react'
import { Icon } from '../AppShell'
import './polish.css'

export function Fold({ title, sub, children, foldRef }: { title: string, sub?: ReactNode, children: ReactNode, foldRef?: Ref<HTMLDetailsElement> }) {
  return <details className="card fold-card" ref={foldRef}>
    <summary><span className="fold-title"><h2>{title}</h2>{sub && <span className="muted">{sub}</span>}</span><span className="fold-icon" aria-hidden="true"><Icon name="chevron" size={18} /></span></summary>
    {children}
  </details>
}
