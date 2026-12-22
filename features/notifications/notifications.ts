// PURPOSE: The phones that receive a person's push notifications.
import { HttpError } from '../../platform/http.ts'
import { resolveAuthenticatedSubject } from '../access/access.ts'
import type { Actor, QueryClient } from '../access/access.ts'

const tokenOf = (value: unknown) => {
  if (typeof value !== 'string' || value.length < 20 || value.length > 4096) throw new HttpError(400, 'invalid_token')
  return value
}
/** A phone belongs to whoever signed in on it last. */
export async function addDevice(db: QueryClient, actor: Actor, token: unknown): Promise<{ ok: true }> {
  const me = await resolveAuthenticatedSubject(db, actor)
  await db.query(`INSERT INTO notification_devices (token, employee_id) VALUES ($1, $2)
    ON CONFLICT (token) DO UPDATE SET employee_id = excluded.employee_id, updated_at = clock_timestamp()`, [tokenOf(token), me.employeeId])
  return { ok: true }
}
export async function removeDevice(db: QueryClient, actor: Actor, token: unknown): Promise<{ ok: true }> {
  const me = await resolveAuthenticatedSubject(db, actor)
  await db.query('DELETE FROM notification_devices WHERE token = $1 AND employee_id = $2', [tokenOf(token), me.employeeId])
  return { ok: true }
}
