'use client'
// PURPOSE: Admin card to read and publish the onboarding policy text (each save is a new version).
import { useCallback, useEffect, useState } from 'react'
import { api, cached, useAuth } from '../AppShell'
import { useOnRefresh } from '../PullToRefresh'
import { toast } from '../Toast'

export function PolicyEditor() {
  const { token } = useAuth()
  const [allowed, setAllowed] = useState(true)
  const remembered = cached<{ policy: { version: number, body: string } | null }>('/api/onboarding/policy')?.policy
  const [version, setVersion] = useState<number | null>(remembered?.version ?? null)
  const [text, setText] = useState(remembered?.body ?? '')
  const [message, setMessage] = useState('')
  const load = useCallback(() => Promise.all([
    api<{ policy: { version: number, body: string } | null }>('/api/onboarding/policy', token),
    api('/api/onboarding/people', token), // GET policy is open to everyone; this 403s for non-admins
  ]).then(([d]) => { setVersion(d.policy?.version ?? null); setText(d.policy?.body ?? '') }).catch(() => setAllowed(false)), [token])
  useEffect(() => { void load() }, [load])
  useOnRefresh(() => { void load() })
  if (!allowed) return null
  async function save() {
    try {
      const r = await api<{ version: number }>('/api/onboarding/policy', token, { method: 'POST', body: JSON.stringify({ body: text }) })
      setVersion(r.version); toast(`Saved as version ${r.version}`)
    } catch { setMessage('Could not save the policy.') }
  }
  return <div className="card">
    <h2>Onboarding policy</h2>
    <label>Policy text{version !== null && ` (version ${version})`}<textarea rows={8} value={text} onChange={e => setText(e.target.value)} /></label>
    <div className="controls"><button disabled={!text.trim()} onClick={() => void save()}>Save</button></div>
    {message && <p className="notice" role="status">{message}</p>}
  </div>
}
