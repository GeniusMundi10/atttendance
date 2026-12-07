'use client'
// PURPOSE: Minimal toast for confirmations: toast('Saved.') pops a small pill in the middle of the screen that fades after 2.4 s.
import { useEffect, useState } from 'react'

let show: ((text: string) => void) | null = null
/** Success and confirmation text only; errors stay inline on the page where they can be read. */
export function toast(text: string) { show?.(text) }

/** Rendered once by AppShell. A new toast replaces the current one and restarts its animation. */
export function Toaster() {
  const [item, setItem] = useState<{ text: string, n: number } | null>(null)
  useEffect(() => {
    show = text => setItem(old => ({ text, n: (old?.n ?? 0) + 1 }))
    return () => { show = null }
  }, [])
  useEffect(() => {
    if (!item) return
    const t = setTimeout(() => setItem(null), 2400)
    return () => clearTimeout(t)
  }, [item])
  return <div className="toast-slot" role="status" aria-live="polite">{item && <div key={item.n} className="toast">{item.text}</div>}</div>
}
