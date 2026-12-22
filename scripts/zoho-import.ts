// PURPOSE: One-off import from Zoho People: employees into access_employees, punch in/out history into a CSV (never into attendance_punches).
// Usage: node --experimental-strip-types scripts/zoho-import.ts [--apply] [--company ELT] [--from 2025-01-01] [--to 2025-12-31] [--out zoho-export]
// Env: ZOHO_DC (in|com|eu|com.au|jp, default in), ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN (scopes ZohoPeople.forms.READ, ZohoPeople.attendance.READ), ACCESS_DATABASE_URL.
// Without --apply it only writes the export files and prints what the database would get.
import { mkdirSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

const arg = (n: string, d: string) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1]! : d }
const apply = process.argv.includes('--apply')
const company = arg('company', 'ELT')
const from = arg('from', '2025-01-01')
const to = arg('to', new Date().toISOString().slice(0, 10))
const out = arg('out', 'zoho-export')
const dc = process.env.ZOHO_DC ?? 'in'
const need = (k: string) => process.env[k] || (() => { throw new Error(`${k} is required`) })()

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
type Json = any // Zoho shapes differ by form and account; fields are read defensively below.

async function token(): Promise<string> {
  const q = new URLSearchParams({ grant_type: 'refresh_token', client_id: need('ZOHO_CLIENT_ID'), client_secret: need('ZOHO_CLIENT_SECRET'), refresh_token: need('ZOHO_REFRESH_TOKEN') })
  const j = await (await fetch(`https://accounts.zoho.${dc}/oauth/v2/token`, { method: 'POST', body: q })).json() as Json
  if (!j.access_token) throw new Error('Zoho token refresh failed: ' + (j.error ?? 'unknown'))
  return j.access_token
}

async function get(tok: string, path: string, params: Record<string, string>): Promise<Json> {
  for (let tries = 0; ; tries++) {
    const r = await fetch(`https://people.zoho.${dc}${path}?${new URLSearchParams(params)}`, { headers: { Authorization: `Zoho-oauthtoken ${tok}` } })
    if (r.status === 429 && tries < 5) { await sleep(20000); continue }   // ponytail: fixed back-off; Zoho allows ~60 calls/min
    if (!r.ok) throw new Error(`Zoho ${path} -> ${r.status}`)
    return r.json()
  }
}

/** getRecords returns [{ "<recordId>": [ {fields} ] }, ...]; flatten to the field objects. */
async function employees(tok: string): Promise<Json[]> {
  const all: Json[] = []
  for (let s = 1; ; s += 200) {
    const page = await get(tok, '/people/api/forms/employee/getRecords', { sIndex: String(s), limit: '200' })
    const rows = (Array.isArray(page) ? page : page?.response?.result ?? []) as Json[]
    for (const row of rows) for (const v of Object.values(row)) all.push(...(Array.isArray(v) ? v : [v]))
    if (rows.length < 200) return all
  }
}

const DEPTS: Record<string, string> = { SALES: 'SALES', MARKETING: 'MARKETING', OPERATIONS: 'OPERATIONS', HR: 'HR', 'HUMAN RESOURCES': 'HR', ADMIN: 'ADMIN', ADMINISTRATION: 'ADMIN',
  ACCOUNTS: 'ACCOUNTS', FINANCE: 'ACCOUNTS', TECH: 'TECH', TECHNOLOGY: 'TECH', ENGINEERING: 'TECH', 'FOUNDERS OFFICE': 'FOUNDERS_OFFICE' }
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')
function isoDate(v: unknown): string | null {   // '15-Mar-2021' or '2021-03-15' or '15/03/2021'
  const s = String(v ?? '').trim()
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`
  m = s.match(/^(\d{1,2})[-\s]([A-Za-z]{3})[a-z]*[-\s](\d{4})/)
  if (m && MONTHS.includes(m[2]!.toLowerCase())) return `${m[3]}-${String(MONTHS.indexOf(m[2]!.toLowerCase()) + 1).padStart(2, '0')}-${m[1]!.padStart(2, '0')}`
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}` : null
}
function phone(v: unknown): string | null {
  const n = String(v ?? '').replace(/[\s\-()]/g, '')
  const e = /^[6-9]\d{9}$/.test(n) ? '+91' + n : n
  return /^\+[1-9]\d{7,14}$/.test(e) ? e : null
}
const csv = (rows: Json[][]) => rows.map(r => r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n') + '\n'

const tok = await token()
mkdirSync(out, { recursive: true })

// 1. Employees: keep the full raw record, and map the ones the portal has columns for.
const raw = await employees(tok)
writeFileSync(`${out}/employees.json`, JSON.stringify(raw, null, 2))
const people = raw.map(r => ({
  zohoId: String(r.EmployeeID ?? r['Employee ID'] ?? ''), zohoRecord: String(r['Zoho ID'] ?? r.Zoho_ID ?? ''),
  name: `${r.FirstName ?? ''} ${r.LastName ?? ''}`.trim(), email: String(r.EmailID ?? r['Email ID'] ?? ''),
  department: DEPTS[String(r.Department ?? '').trim().toUpperCase()] ?? null, jobTitle: String(r.Designation ?? '').trim().slice(0, 80) || null,
  joinedOn: isoDate(r.Dateofjoining ?? r['Date of joining']), birthDate: isoDate(r.Date_of_birth ?? r['Date of birth']),
  whatsapp: phone(r.Mobile ?? r.Work_phone), active: !/inactive|terminated|resigned|relieved/i.test(String(r.Employeestatus ?? r['Employee Status'] ?? 'Active')),
})).filter(p => p.name)
console.log(`${people.length} employees from Zoho (${people.filter(p => !p.department).length} with a department the portal has no match for)`)

// 2. Punches: per employee, in 31-day windows; the raw answer is kept next to the flattened CSV.
const rows: Json[][] = [['zoho_employee_id', 'name', 'date', 'first_in', 'last_out', 'total_hours', 'status']]
const rawAtt: Json[] = []
const windows: [string, string][] = []
for (let d = new Date(from + 'T00:00:00Z'); d <= new Date(to + 'T00:00:00Z'); d = new Date(d.getTime() + 31 * 864e5)) {
  windows.push([d.toISOString().slice(0, 10), new Date(Math.min(d.getTime() + 30 * 864e5, new Date(to + 'T00:00:00Z').getTime())).toISOString().slice(0, 10)])
}
for (const p of people.filter(p => p.zohoId)) for (const [a, b] of windows) {
  const j = await get(tok, '/people/api/attendance/getUserReport', { sdate: a, edate: b, empId: p.zohoId, dateFormat: 'yyyy-MM-dd' })
  rawAtt.push({ empId: p.zohoId, from: a, to: b, response: j })
  const days = j?.response?.result ?? j?.result ?? j
  for (const [date, v] of Object.entries(days ?? {}) as [string, Json][]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof v !== 'object') continue
    rows.push([p.zohoId, p.name, date, v.FirstIn, v.LastOut, v.TotalHrs, v.Status])
  }
  await sleep(1100)
}
writeFileSync(`${out}/attendance-raw.json`, JSON.stringify(rawAtt))
writeFileSync(`${out}/attendance.csv`, csv(rows))
console.log(`${rows.length - 1} attendance days written to ${out}/attendance.csv`)

// 3. Database: insert new people, update existing ones matched by name within the company.
// ponytail: matched by display name (no Zoho id column); add one in a migration if names collide.
if (!apply) { console.log('Dry run: nothing written to the database. Re-run with --apply.'); process.exit(0) }
const db = new pg.Client({ connectionString: need('ACCESS_DATABASE_URL') })
await db.connect()
try {
  await db.query('BEGIN')
  let added = 0, updated = 0
  for (const p of people) {
    const cols = [p.name, company, p.department, p.jobTitle, p.birthDate, p.joinedOn, p.whatsapp, p.active]
    const u = await db.query(`UPDATE access_employees SET department = COALESCE($3, department), job_title = COALESCE($4, job_title), birth_date = COALESCE($5::date, birth_date),
        joined_on = COALESCE($6::date, joined_on), whatsapp_number = COALESCE($7, whatsapp_number), active = $8
      WHERE company = $2 AND lower(display_name) = lower($1)`, cols)
    if (u.rowCount) { updated += u.rowCount; continue }
    await db.query(`INSERT INTO access_employees (id, display_name, company, department, job_title, birth_date, joined_on, whatsapp_number, active)
      VALUES ($9, $1, $2, $3, $4, $5::date, $6::date, $7, $8)`, [...cols, randomUUID()])
    added++
  }
  await db.query('COMMIT')
  console.log(`Database: ${added} added, ${updated} updated`)
} catch (e) { await db.query('ROLLBACK'); throw e } finally { await db.end() }
