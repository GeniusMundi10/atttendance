// PURPOSE: Verify Storage signing, upload confirmation and credential headers against a stubbed fetch.
import test from 'node:test'
import assert from 'node:assert/strict'
import { sniff, signDownloads, confirmUpload, signUpload, remove } from './storage.ts'

const PNG = [0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]
type Call = { url: string, init: RequestInit }
function stub(handler: (url: string, init: RequestInit) => Response, key = 'synthetic-key') {
  const calls: Call[] = []
  const real = globalThis.fetch
  const old = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.SUPABASE_SECRET_KEY }
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://synthetic.test'
  if (key) process.env.SUPABASE_SECRET_KEY = key; else delete process.env.SUPABASE_SECRET_KEY
  globalThis.fetch = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return handler(url, init) }) as typeof fetch
  const put = (name: string, v?: string) => { if (v === undefined) delete process.env[name]; else process.env[name] = v }
  return { calls, restore() { globalThis.fetch = real; put('NEXT_PUBLIC_SUPABASE_URL', old.url); put('SUPABASE_SECRET_KEY', old.key) } }
}
const getOk = (bytes: number[], total: number) => (_u: string, i: RequestInit) => i.method === 'DELETE'
  ? new Response('{}')
  : new Response(new Uint8Array(bytes), { status: 206, headers: { 'content-range': `bytes 0-7/${total}` } })

test('sniff recognises kinds and junk', () => {
  assert.equal(sniff(new TextEncoder().encode('%PDF-1.7')), 'pdf')
  assert.equal(sniff(new Uint8Array([0xff,0xd8,0xff,0xe0])), 'jpeg')
  assert.equal(sniff(new Uint8Array(PNG)), 'png')
  assert.equal(sniff(new Uint8Array([1,2,3])), null)
  assert.equal(sniff(new Uint8Array()), null)
})

test('confirmUpload accepts a small PNG photo', async () => {
  const s = stub(getOk(PNG, 1000))
  try {
    assert.equal(await confirmUpload('profile-photos', 'e/a b.img'), 'png')
    assert.equal(s.calls.length, 1)
    assert.equal(s.calls[0].url, 'https://synthetic.test/storage/v1/object/authenticated/profile-photos/e/a%20b.img')
    assert.ok(s.calls[0].init.signal, 'Storage calls run inside DB transactions and must time out')
  } finally { s.restore() }
})

test('confirmUpload refuses a PDF photo and deletes it', async () => {
  const s = stub(getOk([0x25,0x50,0x44,0x46,0x2d,0x31,0x2e,0x37], 1000))
  try {
    await assert.rejects(confirmUpload('profile-photos', 'e/p.img'), { status: 422, code: 'invalid_file' })
    assert.equal(s.calls.at(-1)!.init.method, 'DELETE')
    assert.deepEqual(JSON.parse(String(s.calls.at(-1)!.init.body)), { prefixes: ['e/p.img'] })
  } finally { s.restore() }
})

test('confirmUpload refuses an oversize document', async () => {
  const s = stub(getOk(PNG, 5 * 1024 * 1024 + 1))
  try {
    await assert.rejects(confirmUpload('employee-documents', 'e/d'), { status: 422 })
    assert.equal(s.calls.at(-1)!.init.method, 'DELETE')
  } finally { s.restore() }
})

test('confirmUpload treats a missing object as invalid', async () => {
  const s = stub((_u, i) => i.method === 'DELETE' ? new Response('{}') : new Response('{}', { status: 404 }))
  try {
    await assert.rejects(confirmUpload('employee-documents', 'e/d'), { status: 422, code: 'invalid_file' })
    assert.equal(s.calls.at(-1)!.init.method, 'DELETE')
  } finally { s.restore() }
})

test('signDownloads is one request and skips errors', async () => {
  const s = stub(() => Response.json([{ path: 'a', signedURL: '/object/sign/b/a?token=t', error: null }, { path: 'b', signedURL: null, error: 'Not found' }]))
  try {
    const m = await signDownloads('employee-documents', ['a', 'b'], 60)
    assert.equal(s.calls.length, 1)
    assert.deepEqual([...m], [['a', 'https://synthetic.test/storage/v1/object/sign/b/a?token=t']])
    assert.equal((await signDownloads('employee-documents', [], 60)).size, 0)
    assert.equal(s.calls.length, 1)
  } finally { s.restore() }
})

test('signUpload returns an absolute URL; empty remove makes no request', async () => {
  const s = stub(() => Response.json({ url: '/object/upload/sign/profile-photos/e/x?token=t' }))
  try {
    assert.equal(await signUpload('profile-photos', 'e/x'), 'https://synthetic.test/storage/v1/object/upload/sign/profile-photos/e/x?token=t')
    await remove('profile-photos', [])
    assert.equal(s.calls.length, 1)
  } finally { s.restore() }
})

test('missing key is 503', async () => {
  const s = stub(() => Response.json({}), '')
  try { await assert.rejects(signUpload('profile-photos', 'e/x'), { status: 503, code: 'storage_unavailable' }) } finally { s.restore() }
})

test('apikey always sent; Authorization only for eyJ keys', async () => {
  for (const [key, bearer] of [['plain-key', false], ['eyJsynthetic', true]] as const) {
    const s = stub(() => Response.json({ url: '/x' }), key)
    try {
      await signUpload('profile-photos', 'e/x')
      const h = s.calls[0].init.headers as Record<string, string>
      assert.equal(h.apikey, key)
      assert.equal(h.Authorization, bearer ? `Bearer ${key}` : undefined)
    } finally { s.restore() }
  }
})
