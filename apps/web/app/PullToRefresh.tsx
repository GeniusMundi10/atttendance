'use client'
// PURPOSE: Pull any portal screen down to reload it; each screen registers its own reload with useOnRefresh.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { clearApiCache } from './AppShell'

const Registry = createContext<Set<() => void> | null>(null)

/** Run `reload` when the person pulls the screen down. Always calls the latest `reload`. */
export function useOnRefresh(reload: () => void) {
  const registry = useContext(Registry)
  const latest = useRef(reload)
  useEffect(() => { latest.current = reload })
  useEffect(() => {
    const run = () => latest.current()
    registry?.add(run)
    return () => { registry?.delete(run) }
  }, [registry])
}

const TRIGGER = 64 // pull this far (after resistance) to refresh
const MAX = 96
const HOLD = 44 // where the dot rests while reloading
const SPIN_MS = 800 // reloads are fire-and-forget, so show the spinner for a fixed short time

export function PullToRefresh({ children, onPull }: { children: ReactNode, onPull?: () => void }) {
  const [registry] = useState(() => new Set<() => void>())
  const [pull, setPull] = useState(0)
  const [spinning, setSpinning] = useState(false)
  const [dragging, setDragging] = useState(false)
  const pulled = useRef(onPull)
  useEffect(() => { pulled.current = onPull })
  useEffect(() => {
    let startY = -1, dist = 0, busy = false, timer: ReturnType<typeof setTimeout> | undefined
    const stop = () => { startY = -1; dist = 0; setDragging(false); setPull(0) }
    const start = (e: TouchEvent) => {
      const target = e.target as Element | null
      const blocked = busy || e.touches.length !== 1 || window.scrollY > 0 || document.querySelector('.menu[open]') || target?.closest?.('input,textarea,select,[data-no-pull]')
      startY = blocked ? -1 : e.touches[0].clientY
    }
    const move = (e: TouchEvent) => {
      if (startY < 0) return
      const dy = e.touches[0].clientY - startY
      if (dy < 8) return // small moves stay taps and normal scrolls
      if (window.scrollY > 0) { stop(); return }
      dist = Math.min(MAX, (dy - 8) * 0.5)
      if (e.cancelable) e.preventDefault() // stops the browser's own pull-to-refresh and page bounce
      setDragging(true); setPull(dist)
    }
    const end = () => {
      if (startY < 0) return
      const go = dist >= TRIGGER
      startY = -1; dist = 0; setDragging(false)
      if (!go) { setPull(0); return }
      busy = true; setSpinning(true); setPull(HOLD)
      clearApiCache()
      registry.forEach(run => run())
      pulled.current?.()
      timer = setTimeout(() => { busy = false; setSpinning(false); setPull(0) }, SPIN_MS)
    }
    document.addEventListener('touchstart', start, { passive: true })
    document.addEventListener('touchmove', move, { passive: false })
    document.addEventListener('touchend', end)
    document.addEventListener('touchcancel', stop)
    return () => {
      document.removeEventListener('touchstart', start); document.removeEventListener('touchmove', move)
      document.removeEventListener('touchend', end); document.removeEventListener('touchcancel', stop)
      clearTimeout(timer)
    }
  }, [registry])
  return <Registry.Provider value={registry}>
    <div className={'ptr' + (dragging ? ' dragging' : '') + (spinning ? ' spinning' : '')} aria-hidden="true"
      style={{ transform: `translate(-50%, ${pull - 44}px) rotate(${spinning ? 0 : pull * 4}deg)`, opacity: Math.min(1, pull / 32) }} />
    <div className="ptr-body" style={{ transform: pull ? `translateY(${pull * 0.4}px)` : undefined }}>{children}</div>
  </Registry.Provider>
}
