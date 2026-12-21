// PURPOSE: Send unread notifications to people's phones through Firebase Cloud Messaging, in bounded passes with retries.
import { importPKCS8, SignJWT } from 'jose'
import { transaction } from '../../platform/db.ts'
import { noticeLink, noticeText } from './text.ts'
import type { Notice } from './text.ts'

type Db = { query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> }
type Transact = <T>(work: (tx: Db) => Promise<T>) => Promise<T>
export type Push = { token: string, title: string, body: string, link: string, tag: string }
/** 'gone': the app was removed from that phone. A temporary failure throws. */
export type SendPush = (push: Push) => Promise<'sent' | 'gone'>
export type PushPass = { attempted: number, published: number, deferred: number }

const LIMIT = 50, PASS_BUDGET_MS = 20_000, SEND_TIMEOUT_MS = 5_000

/** Lock one row through the send and commit its outcome before starting any other row. */
async function deliverOne(tx: Db, send: SendPush): Promise<'published' | 'deferred' | undefined> {
  await tx.query(`SET LOCAL statement_timeout = '5s'; SET LOCAL idle_in_transaction_session_timeout = '30s'`)
  // Older than a day is old news on a phone.
  const row = (await tx.query(
    `SELECT n.id, n.employee_id, n.topic, n.event, n.dates::text[] AS dates, p.display_name
       FROM notifications n JOIN access_employees p ON p.id = n.person_id JOIN access_employees e ON e.id = n.employee_id AND e.active
      WHERE n.pushed_at IS NULL AND n.read_at IS NULL AND n.next_attempt_at <= CURRENT_TIMESTAMP AND n.created_at > CURRENT_TIMESTAMP - interval '1 day'
      ORDER BY n.next_attempt_at, n.id LIMIT 1 FOR UPDATE OF n SKIP LOCKED`)).rows[0]
  if (!row) return
  const notice = { topic: row.topic, event: row.event, person: String(row.display_name), dates: row.dates } as Notice
  const devices = (await tx.query('SELECT token FROM notification_devices WHERE employee_id = $1 ORDER BY updated_at DESC LIMIT 5', [row.employee_id])).rows
  let failed = false
  for (const { token } of devices) {
    try {
      // The tag makes a repeated send replace the same message on the phone instead of adding another.
      if (await send({ token: String(token), ...noticeText(notice), link: noticeLink(notice), tag: 'n' + row.id }) === 'gone')
        await tx.query('DELETE FROM notification_devices WHERE token = $1', [token])
    } catch { failed = true }
  }
  await tx.query(failed ? `UPDATE notifications SET next_attempt_at = clock_timestamp() + interval '1 minute' WHERE id = $1`
    : 'UPDATE notifications SET pushed_at = clock_timestamp() WHERE id = $1', [row.id])
  return failed ? 'deferred' : 'published'
}

export async function runPushPass(send?: SendPush, transact: Transact = transaction): Promise<PushPass> {
  const deliver = send ?? fcmSender()
  const result: PushPass = { attempted: 0, published: 0, deferred: 0 }
  const deadline = performance.now() + PASS_BUDGET_MS
  while (result.attempted < LIMIT && performance.now() < deadline) {
    const outcome = await transact(tx => deliverOne(tx, deliver))
    if (!outcome) break
    result.attempted++; result[outcome]++
  }
  return result
}

/** FCM_SERVICE_ACCOUNT is the service account key (JSON) of the Firebase project; one sign-in serves the whole pass, and none happens when nothing is due. */
export function fcmSender(raw = process.env.FCM_SERVICE_ACCOUNT): SendPush {
  if (!raw) throw new Error('FCM_SERVICE_ACCOUNT is required')
  const account = JSON.parse(raw) as { project_id: string, client_email: string, private_key: string }
  const oauth = 'https://oauth2.googleapis.com/token'
  const signIn = async () => {
    const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/firebase.messaging' }).setProtectedHeader({ alg: 'RS256' })
      .setIssuer(account.client_email).setAudience(oauth).setIssuedAt().setExpirationTime('10m').sign(await importPKCS8(account.private_key, 'RS256'))
    const granted = await fetch(oauth, { method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) })
    if (!granted.ok) throw new Error('FCM sign-in failed ' + granted.status)
    return (await granted.json() as { access_token: string }).access_token
  }
  let access: Promise<string> | undefined
  return async push => {
    const access_token = await (access ??= signIn())
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`, {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      headers: { Authorization: 'Bearer ' + access_token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { token: push.token, notification: { title: push.title, body: push.body }, data: { link: push.link },
        android: { priority: 'HIGH', notification: { channel_id: 'requests', tag: push.tag, sound: 'default' } } } }),
    })
    const reply = res.ok ? '' : await res.text().catch(() => '')
    // Only this code means the app left the phone; another 404 is a wrong project and must not forget anyone.
    if (res.status === 404 && reply.includes('UNREGISTERED')) return 'gone'
    if (!res.ok) throw new Error('FCM send failed ' + res.status)
    return 'sent'
  }
}
