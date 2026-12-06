// PURPOSE: Verify the Supabase admin email change request and its error mapping against a stubbed fetch.
import test from 'node:test'
import assert from 'node:assert/strict'
import { updateAuthEmail } from './supabase-admin.ts'

function stub(status: number, key: string | undefined) {
  const calls: { url: string, init: RequestInit }[] = []
  const real = globalThis.fetch
  const old = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.SUPABASE_SECRET_KEY }
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://synthetic.test/'
  if (key) process.env.SUPABASE_SECRET_KEY = key; else delete process.env.SUPABASE_SECRET_KEY
  globalThis.fetch = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response('{}', { status }) }) as typeof fetch
  const put = (n: string, v?: string) => { if (v === undefined) delete process.env[n]; else process.env[n] = v }
  return { calls, restore() { globalThis.fetch = real; put('NEXT_PUBLIC_SUPABASE_URL', old.url); put('SUPABASE_SECRET_KEY', old.key) } }
}
const code = (status: number, c: string) => (e: unknown) => (e as { status?: number }).status === status && (e as { code?: string }).code === c

test('updateAuthEmail sends PUT with email_confirm and key headers', async () => {
  const s = stub(200, 'eyJsynthetic')
  try {
    await updateAuthEmail('user-1', 'new@example.test')
    const { url, init } = s.calls[0]!
    assert.equal(url, 'https://synthetic.test/auth/v1/admin/users/user-1')
    assert.equal(init.method, 'PUT')
    assert.deepEqual(JSON.parse(init.body as string), { email: 'new@example.test', email_confirm: true })
    const h = init.headers as Record<string, string>
    assert.equal(h.apikey, 'eyJsynthetic'); assert.equal(h.Authorization, 'Bearer eyJsynthetic')
  } finally { s.restore() }
})

test('updateAuthEmail: opaque key has no bearer; 422 is email_taken; other failure 502; no key 503', async () => {
  let s = stub(200, 'sb_secret_x')
  try { await updateAuthEmail('u', 'a@example.test'); assert.equal((s.calls[0]!.init.headers as Record<string, string>).Authorization, undefined) } finally { s.restore() }
  s = stub(422, 'k')
  try { await assert.rejects(updateAuthEmail('u', 'a@example.test'), code(409, 'email_taken')) } finally { s.restore() }
  s = stub(500, 'k')
  try { await assert.rejects(updateAuthEmail('u', 'a@example.test'), code(502, 'auth_admin_failed')) } finally { s.restore() }
  s = stub(200, undefined)
  try { await assert.rejects(updateAuthEmail('u', 'a@example.test'), code(503, 'auth_admin_unavailable')); assert.equal(s.calls.length, 0) } finally { s.restore() }
})
