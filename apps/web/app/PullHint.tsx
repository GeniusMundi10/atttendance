'use client'
// PURPOSE: Once per app open on touch screens, a thin line above the header draws "— ⟳ Pull to refresh —", then folds away.
import { useEffect, useState } from 'react'
import { Icon } from './AppShell'

let shown = false // module state: one showing per app open, nothing stored on the device

export function PullHint() {
  const [show, setShow] = useState(() => !shown && typeof window !== 'undefined' && matchMedia('(pointer: coarse)').matches)
  useEffect(() => { shown = true }, [])
  if (!show) return null
  return <div className="pull-hint" aria-hidden="true" onAnimationEnd={e => { if (e.animationName === 'hint-out') setShow(false) }}>
    <span className="hint-line" /><Icon name="refresh" size={14} /><span className="hint-text">Pull to refresh</span><span className="hint-line late" />
  </div>
}
