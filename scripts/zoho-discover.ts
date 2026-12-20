// PURPOSE: Read-only survey of a Zoho People account: every form, its fields and record count, plus which module APIs answer. Writes zoho-export/inventory.json.
// Run: node --experimental-strip-types --env-file=.env scripts/zoho-discover.ts
// Env: ZOHO_DC (default in), ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN. Downloads no record contents beyond counting them.
import { mkdirSync, writeFileSync } from 'node:fs'

const dc = process.env.ZOHO_DC ?? 'in'
const need = (k: string) => process.env[k] || (() => { throw new Error(`${k} is required`) })()
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
type Json = any // shapes differ by form; read defensively

const q = new URLSearchParams({ grant_type: 'refresh_token', client_id: need('ZOHO_CLIENT_ID'), client_secret: need('ZOHO_CLIENT_SECRET'), refresh_token: need('ZOHO_REFRESH_TOKEN') })
const t = await (await fetch(`https://accounts.zoho.${dc}/oauth/v2/token`, { method: 'POST', body: q })).json() as Json
if (!t.access_token) throw new Error('Zoho token refresh failed: ' + (t.error ?? 'unknown'))

/** Never throws: the survey records failures (missing scope, module off) instead of stopping. */
async function call(path: string, params: Record<string, string> = {}): Promise<{ status: number, body: Json }> {
  for (let tries = 0; ; tries++) {
    const r = await fetch(`https://people.zoho.${dc}${path}?${new URLSearchParams(params)}`, { headers: { Authorization: `Zoho-oauthtoken ${t.access_token}` } })
    if (r.status === 429 && tries < 5) { await sleep(20000); continue }   // ponytail: fixed back-off; Zoho allows ~60 calls/min
    const text = await r.text()
    let body: Json = text; try { body = JSON.parse(text) } catch { /* keep text */ }
    await sleep(1100)
    return { status: r.status, body }
  }
}

/** getRecords answers [{ "<recordId>": [ {fields} ] }, ...]. */
const flat = (page: Json): Json[] => (Array.isArray(page) ? page : page?.response?.result ?? []).flatMap((row: Json) => Object.values(row).flatMap((v: any) => Array.isArray(v) ? v : [v]))
const shape = (b: Json): string => typeof b === 'string' ? b.slice(0, 200) : JSON.stringify(b).slice(0, 300)

const formsRes = await call('/people/api/forms')
const forms: Json[] = formsRes.body?.response?.result ?? []
console.log(`${forms.length} forms found (status ${formsRes.status})`)

const inventory: Json[] = []
for (const f of forms) {
  const name = f.formLinkName as string
  const fields = await call(`/people/api/forms/${name}/components`)
  let count = 0, sample: Json = null, error: string | null = null
  for (let s = 1; ; s += 200) {
    const page = await call(`/people/api/forms/${name}/getRecords`, { sIndex: String(s), limit: '200' })
    if (page.status !== 200) { error = `status ${page.status}: ${shape(page.body)}`; break }
    const rows = flat(page.body)
    sample ??= rows[0] ?? null
    count += rows.length
    if (rows.length < 200) break
  }
  // Date-looking field labels tell the export which forms can be limited to one year.
  const keys = sample ? Object.keys(sample) : []
  inventory.push({ formLinkName: name, displayName: f.displayName, isCustom: f.isCustom, componentId: f.componentId, records: count, fieldCount: keys.length,
    dateFields: keys.filter(k => /date|from|to|time|_on$/i.test(k)), fieldNames: keys, fieldsStatus: fields.status, fields: fields.body, error })
  console.log(`${String(count).padStart(6)}  ${name}${error ? '  ERROR ' + error.slice(0, 80) : ''}`)
}

// Modules with their own endpoints; each is probed once to see whether the scope and module work.
const today = new Date().toISOString().slice(0, 10)
const probes: [string, string, Record<string, string>][] = [
  ['attendance entries (one day, all employees)', '/people/api/attendance/getAttendanceEntries', { date: today, dateFormat: 'yyyy-MM-dd' }],
  ['attendance shift configuration', '/people/api/attendance/getShiftConfiguration', {}],
  ['attendance regularization records', '/people/api/attendance/getRegularizationRecords', { sdate: today, edate: today, dateFormat: 'yyyy-MM-dd' }],
  ['leave types', '/people/api/v2/leavetracker/leavetypes', {}],
  ['leave records', '/people/api/v2/leavetracker/leaves/records', { from: today, to: today, dateFormat: 'yyyy-MM-dd' }],
  ['holidays', '/people/api/v2/leavetracker/holidays', {}],
  ['timesheet jobs', '/people/api/timetracker/getjobs', {}],
  ['timesheet records', '/people/api/timetracker/gettimelogs', { fromDate: today, toDate: today }],
]
const modules: Json[] = []
for (const [label, path, params] of probes) {
  const r = await call(path, params)
  modules.push({ label, path, status: r.status, shape: shape(r.body) })
  console.log(`${String(r.status).padStart(6)}  ${label}`)
}

mkdirSync('zoho-export', { recursive: true })
writeFileSync('zoho-export/inventory.json', JSON.stringify({ at: new Date().toISOString(), dc, forms: inventory, modules }, null, 2))
console.log('Wrote zoho-export/inventory.json')
