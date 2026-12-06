// PURPOSE: Private Supabase Storage access for photos and documents (signed links, upload checks); server-only.
// Wave 0 stub: signatures from contracts/people.md §1. The storage builder replaces every body.
export type Bucket = 'profile-photos' | 'employee-documents'
export type FileKind = 'pdf' | 'jpeg' | 'png'
export const LIMITS: Record<Bucket, { maxBytes: number, kinds: FileKind[] }> = {
  'profile-photos': { maxBytes: 2 * 1024 * 1024, kinds: ['jpeg', 'png'] },
  'employee-documents': { maxBytes: 5 * 1024 * 1024, kinds: ['pdf', 'jpeg', 'png'] },
}
const todo = (): never => { throw new Error('storage not implemented') }
export function sniff(_bytes: Uint8Array): FileKind | null { return todo() }
export async function signUpload(_bucket: Bucket, _path: string): Promise<string> { return todo() }
export async function signDownload(_bucket: Bucket, _path: string, _seconds: number): Promise<string> { return todo() }
export async function signDownloads(_bucket: Bucket, _paths: string[], _seconds: number): Promise<Map<string, string>> { return todo() }
export async function confirmUpload(_bucket: Bucket, _path: string): Promise<FileKind> { return todo() }
export async function remove(_bucket: Bucket, _paths: string[]): Promise<void> { return todo() }
