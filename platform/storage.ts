// PURPOSE: Private Supabase Storage access for photos and documents (signed links, upload checks); server-only.
import { HttpError } from './http.ts'
export type Bucket = 'profile-photos' | 'employee-documents' | 'leave-attachments'
export type FileKind = 'pdf' | 'jpeg' | 'png'
export const LIMITS: Record<Bucket, { maxBytes: number, kinds: FileKind[] }> = {
  'profile-photos': { maxBytes: 2 * 1024 * 1024, kinds: ['jpeg', 'png'] },
  'employee-documents': { maxBytes: 5 * 1024 * 1024, kinds: ['pdf', 'jpeg', 'png'] },
  'leave-attachments': { maxBytes: 5 * 1024 * 1024, kinds: ['pdf', 'jpeg', 'png'] },
}
function conf() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SECRET_KEY
  if (!url || !key) throw new HttpError(503,'storage_unavailable')
  const headers: Record<string, string> = { apikey: key }
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`
  return { base: url.replace(/\/+$/,'') + '/storage/v1', headers }
}
const enc = (path: string) => path.split('/').map(encodeURIComponent).join('/')
async function call(method: string, route: string, payload?: unknown, extra: Record<string, string> = {}) {
  const { base, headers } = conf()
  const h = { ...headers, ...extra }
  if (payload !== undefined) h['Content-Type'] = 'application/json'
  // Callers run inside a DB transaction, so a Storage call must never wait unbounded.
  const res = await fetch(base + route, { method, headers: h, body: payload === undefined ? undefined : JSON.stringify(payload), signal: AbortSignal.timeout(10_000) })
  return { res, base }
}
async function ok(method: string, route: string, payload?: unknown) {
  const { res, base } = await call(method, route, payload)
  if (!res.ok) throw new Error('storage_failed')
  return { data: await res.json(), base }
}
export function sniff(bytes: Uint8Array): FileKind | null {
  const at = (...sig: number[]) => sig.every((b, i) => bytes[i] === b)
  if (at(0x25,0x50,0x44,0x46,0x2d)) return 'pdf'
  if (at(0xff,0xd8,0xff)) return 'jpeg'
  if (at(0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a)) return 'png'
  return null
}
export async function signUpload(bucket: Bucket, path: string): Promise<string> {
  const { data, base } = await ok('POST', `/object/upload/sign/${bucket}/${enc(path)}`, {})
  return base + data.url
}
export async function signDownload(bucket: Bucket, path: string, seconds: number): Promise<string> {
  const { data, base } = await ok('POST', `/object/sign/${bucket}/${enc(path)}`, { expiresIn: seconds })
  return base + data.signedURL
}
export async function signDownloads(bucket: Bucket, paths: string[], seconds: number): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!paths.length) return out
  const { data, base } = await ok('POST', `/object/sign/${bucket}`, { expiresIn: seconds, paths })
  for (const e of data as { path: string, signedURL?: string, error?: unknown }[]) if (!e.error && e.signedURL) out.set(e.path, base + e.signedURL)
  return out
}
export async function confirmUpload(bucket: Bucket, path: string): Promise<FileKind> {
  const { res } = await call('GET', `/object/authenticated/${bucket}/${enc(path)}`, undefined, { Range: 'bytes=0-7' })
  let kind: FileKind | null = null, size = Infinity
  if (res.status !== 400 && res.status !== 404) {
    if (!res.ok) throw new Error('storage_failed')
    const total = res.status === 206 ? /\/(\d+)\s*$/.exec(res.headers.get('content-range') ?? '')?.[1] : res.headers.get('content-length')
    if (total) size = Number(total)
    const reader = res.body?.getReader()
    const head = new Uint8Array(8)
    let n = 0
    while (reader && n < 8) {
      const { done, value } = await reader.read()
      if (done) break
      head.set(value.subarray(0, 8 - n), n); n += Math.min(value.length, 8 - n)
    }
    await reader?.cancel()
    kind = sniff(head.subarray(0, n))
  }
  const lim = LIMITS[bucket]
  if (!kind || !(size <= lim.maxBytes) || !lim.kinds.includes(kind)) {
    await remove(bucket, [path]).catch(() => {})
    throw new HttpError(422,'invalid_file')
  }
  return kind
}
/** For a file the server already holds. Everyone else uploads through signUpload. */
export async function upload(bucket: Bucket, path: string, bytes: Uint8Array<ArrayBuffer>, type: string): Promise<void> {
  const { base, headers } = conf()
  const res = await fetch(`${base}/object/${bucket}/${enc(path)}`, { method: 'POST', headers: { ...headers, 'Content-Type': type, 'x-upsert': 'true' }, body: bytes, signal: AbortSignal.timeout(6_000) })
  if (!res.ok) throw new Error('storage_failed')
}
export async function remove(bucket: Bucket, paths: string[]): Promise<void> {
  if (!paths.length) return
  const { res } = await call('DELETE', `/object/${bucket}`, { prefixes: paths })
  if (!res.ok) throw new Error('storage_failed')
}
