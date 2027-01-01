// PURPOSE: Replace an employee's ID, name, phone number, joining date, department, job title and photo with AdminFlow's, once an Admin has switched that on there.
import { transaction } from '../../platform/db.ts'
import { remove, upload } from '../../platform/storage.ts'
import type { QueryClient } from '../access/access.ts'
import { joinedOnOf, whatsappOf } from '../access/employees.ts'
import { DEPARTMENT_LABELS, DEPARTMENTS } from '../access/profile.ts'
import { AdapterRefusal, type Adapter } from './kit/connector.ts'
import type { PersonDetails } from './kit/contract.ts'

/** The mobile number is the work phone number. It becomes whatsapp_number, so the punch alerts go to it. */
export const detailsTaken: NonNullable<Adapter['detailsTaken']> = {
  fields: ['fullName', 'employeeId', 'mobile', 'joiningDate', 'department', 'designation', 'photo'],
  departments: DEPARTMENTS.map(d => DEPARTMENT_LABELS[d]),
}

const letters = (text: string) => text.toLowerCase().replace(/[^a-z]/g, '')
type Row = { id: string, employee_code: string, display_name: string, department: string | null, job_title: string | null, whatsapp_number: string | null, joined_on: string | null }

/** The same rules as HR's own form. Something HR Flow cannot use is left out, and the present one stays. */
const phoneOf = (text: string) => { try { return whatsappOf(text) ?? '' } catch { return '' } }
const joinedOf = (day: string) => { try { return joinedOnOf(day) } catch { return '' } }

/**
 * Two people may swap IDs in AdminFlow, and they arrive here one after the other. So when a colleague with a login still has the
 * new ID, the two are swapped, and AdminFlow's next request gives the colleague their own. Anyone else keeps theirs.
 */
async function takeCode(tx: QueryClient, me: Row, company: string, code: string) {
  const other = (await tx.query<{ id: string, display_name: string, managed: boolean }>(
    `SELECT e.id, e.display_name, e.company = $2 AND EXISTS (SELECT 1 FROM access_subject_links l WHERE l.employee_id = e.id AND l.active) AS managed
       FROM access_employees e WHERE e.employee_code = $1 AND e.id <> $3 FOR UPDATE`, [code, company, me.id])).rows[0]
  if (other && !other.managed) throw new AdapterRefusal(`${other.display_name} already has employee ID ${code} in HR Flow and does not sign in there. Ask HR to correct that first.`)
  // The database checks after every row that no ID is used twice, so the colleague's is set aside first.
  if (other) await tx.query('UPDATE access_employees SET employee_code = $2 WHERE id = $1', [other.id, 'moving ' + other.id])
  await tx.query('UPDATE access_employees SET employee_code = $2 WHERE id = $1', [me.id, code])
  if (!other) return
  await tx.query('UPDATE access_employees SET employee_code = $2 WHERE id = $1', [other.id, me.employee_code])
  await audit(tx, other.id, { employeeCode: { from: code, to: me.employee_code } })
}

const audit = (tx: QueryClient, id: string, changed: Record<string, { from: string | null, to: string }>) =>
  tx.query("INSERT INTO access_employee_audit (employee_id, action, detail) VALUES ($1, 'adminflow.details', $2::jsonb)", [id, JSON.stringify({ changed })])

/** An empty value means AdminFlow does not know it, so the present one stays. */
export async function replaceDetails(tx: QueryClient, employeeId: string, company: string, fullName: string, details: PersonDetails) {
  const me = (await tx.query<Row>(`SELECT id, employee_code, display_name, department, job_title, whatsapp_number, to_char(joined_on, 'YYYY-MM-DD') AS joined_on
    FROM access_employees WHERE id = $1 FOR UPDATE`, [employeeId])).rows[0]!
  const code = details.employeeId.trim()
  const next = {
    display_name: fullName, job_title: details.designation.trim(),
    department: DEPARTMENTS.find(d => letters(DEPARTMENT_LABELS[d]) === letters(details.department)) ?? '',
    whatsapp_number: phoneOf(details.mobile), joined_on: joinedOf(details.joiningDate),
  }
  const changed: Record<string, { from: string | null, to: string }> = {}
  if (code && code !== me.employee_code) {
    await takeCode(tx, me, company, code)
    changed.employeeCode = { from: me.employee_code, to: code }
  }
  for (const [column, name] of [['display_name', 'displayName'], ['department', 'department'], ['job_title', 'jobTitle'],
    ['whatsapp_number', 'whatsappNumber'], ['joined_on', 'joinedOn']] as const) {
    if (!next[column] || next[column] === me[column]) continue
    await tx.query(`UPDATE access_employees SET ${column} = $2 WHERE id = $1`, [employeeId, next[column]])
    changed[name] = { from: me[column], to: next[column] }
  }
  if (Object.keys(changed).length) await audit(tx, employeeId, changed)
}

/** Apart from the rest, so no database row waits for the file storage. The name of the file tells whether it is already there. */
export async function replacePhoto(employeeId: string, photo: PersonDetails['photo']) {
  // The bucket takes these two kinds. AdminFlow has saved photos as JPEG since this was built.
  if (!photo || (photo.type !== 'image/jpeg' && photo.type !== 'image/png')) return
  const path = `${employeeId}/adminflow-${photo.version}.img`
  const read = () => transaction(async tx => (await tx.query<{ photo_path: string | null }>('SELECT photo_path FROM access_employees WHERE id = $1', [employeeId])).rows[0]?.photo_path ?? null)
  const before = await read()
  if (before === path) return
  await upload('profile-photos', path, Buffer.from(photo.base64, 'base64'), photo.type)
  await transaction(tx => tx.query('UPDATE access_employees SET photo_path = $2 WHERE id = $1', [employeeId, path]))
  if (before) await remove('profile-photos', [before]).catch(() => {})
}
