// PURPOSE: Resumable full export of Zoho People to zoho-export/ as raw JSON: every form, daily attendance, leave, regularization, holidays and every individual punch for one year.
// Run: node --experimental-strip-types --env-file=.env scripts/zoho-export.ts [--from 2025-12-16] [--to 2026-12-16] [--stages forms,daily,leave,regularization,punches] [--limit-employees N]
// Env: ZOHO_DC, ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN. Files already on disk are skipped, so a stopped or capped run resumes by running the same command again.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const arg = (n: string, d: string) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1]! : d }
const FROM = arg('from', '2025-12-16'), TO = arg('to', '2026-12-16'), OUT = arg('out', 'zoho-export')
const LIMIT = Number(arg('limit-employees', '0'))
const STAGES = arg('stages', 'forms,daily,leave,regularization,punches').split(',')
const dc = process.env.ZOHO_DC ?? 'in'
const need = (k: string) => process.env[k] || (() => { throw new Error(`${k} is required`) })()
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
type Json = any // Zoho shapes differ by form; the raw answer is what gets saved

// ---- calls: token refresh, pacing, retry --------------------------------------------------
let tok = '', tokAt = 0, calls = 0, streak = 0
const errors: { path: string, params: unknown, status: number }[] = []
async function token(force = false): Promise<string> {
  if (!force && tok && Date.now() - tokAt < 45 * 60e3) return tok
  const q = new URLSearchParams({ grant_type: 'refresh_token', client_id: need('ZOHO_CLIENT_ID'), client_secret: need('ZOHO_CLIENT_SECRET'), refresh_token: need('ZOHO_REFRESH_TOKEN') })
  const j = await (await fetch(`https://accounts.zoho.${dc}/oauth/v2/token`, { method: 'POST', body: q })).json() as Json
  if (!j.access_token) throw new Error('Zoho token refresh failed: ' + (j.error ?? 'unknown'))
  tok = j.access_token; tokAt = Date.now(); return tok
}
/** Parsed answer, or null when the call kept failing (nothing is saved, so a re-run retries it). */
async function call(path: string, params: Record<string, string> = {}, gap = 250): Promise<Json | null> {
  for (let n = 0; ; n++) {
    let status = 0, text = ''
    try {
      const r = await fetch(`https://people.zoho.${dc}${path}?${new URLSearchParams(params)}`, { headers: { Authorization: 'Zoho-oauthtoken ' + await token() } })
      status = r.status; text = await r.text()
    } catch { /* network error: retried below */ }
    await sleep(gap); calls++
    if (status === 200) {
      streak = 0
      const body = parse(text)
      // Zoho refuses some requests with HTTP 200 and {"error": ...}, e.g. "Invalid User" for a former employee's punches.
      if (body && typeof body === 'object' && body.error && Object.keys(body).length === 1) { errors.push({ path, params, status }); return null }
      return body
    }
    if (status === 401) await token(true)
    // Zoho answers some employee-days with 500 / code 7200 every time; retry once, then skip the day (it is listed in the manifest) instead of counting it as an outage.
    const stuck = status === 500 && text.includes('7200')
    if (stuck && n >= 1) { errors.push({ path, params, status }); return null }
    // ponytail: 25 other failures in a row means the daily cap or an outage; stop instead of burning calls. Re-run later to resume.
    if (!stuck && ++streak >= 25) throw new Error('25 failed calls in a row (daily API cap or outage?). Stopping; run the same command later to resume.')
    if (n >= 3 || (status >= 400 && status < 500 && status !== 429 && status !== 401)) { errors.push({ path, params, status }); return null }
    await sleep(Math.min(60000, 3000 * 2 ** n))
  }
}

/** Zoho ids are 17-digit numbers, beyond what a JS number holds; they are kept as their exact digits in a string. */
function parse(text: string): Json {
  const reviver = (_k: string, v: unknown, ctx: { source: string }) => typeof v === 'number' && Number.isInteger(v) && !Number.isSafeInteger(v) ? ctx.source : v
  try { return JSON.parse(text, reviver as (k: string, v: unknown) => unknown) } catch { return text }
}

// ---- files and dates ----------------------------------------------------------------------
const path = (rel: string) => `${OUT}/${rel}`
const save = (rel: string, data: unknown) => { mkdirSync(dirname(path(rel)), { recursive: true }); writeFileSync(path(rel), JSON.stringify(data, null, 1)) }
const load = (rel: string): Json => JSON.parse(readFileSync(path(rel), 'utf8'))
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dmy = (iso: string) => { const [y, m, d] = iso.split('-'); return `${d}-${MON[+m! - 1]}-${y}` }
const addDays = (iso: string, n: number) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10)
function windows(from: string, to: string, days: number): [string, string][] {
  const w: [string, string][] = []
  for (let a = from; a <= to; a = addDays(a, days)) w.push([a, addDays(a, days - 1) < to ? addDays(a, days - 1) : to])
  return w
}
const log = (s: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`)
const flatRecords = (page: Json): Json[] =>
  (Array.isArray(page) ? page : page?.response?.result ?? []).flatMap((row: Json) => Object.values(row).flatMap((v: any) => Array.isArray(v) ? v : [v]))

// ---- stages -------------------------------------------------------------------------------
async function forms() {
  const list: Json[] = (await call('/people/api/forms'))?.response?.result ?? []
  save('forms-list.json', list)
  for (const f of list) {
    const name = f.formLinkName as string
    if (existsSync(path(`forms/${name}.json`))) continue
    const fields = await call(`/people/api/forms/${name}/components`)
    const all: Json[] = []; let ok = true
    for (let s = 1; ; s += 200) {
      const page = await call(`/people/api/forms/${name}/getRecords`, { sIndex: String(s), limit: '200' })
      if (page === null) { ok = false; break }
      const rows = flatRecords(page); all.push(...rows)
      if (rows.length < 200) break
    }
    if (!ok) continue
    save(`forms/${name}.json`, { form: f, fields, records: all }); log(`form ${name}: ${all.length} records`)
  }
}

const employees = (): Json[] => {
  const all = load('forms/employee.json').records as Json[]
  return LIMIT ? all.slice(0, LIMIT) : all
}

async function daily() {
  for (const e of employees()) {
    const rel = `daily/${e.EmployeeID}.json`
    if (existsSync(path(rel))) continue
    const j = await call('/people/api/attendance/getUserReport', { sdate: FROM, edate: TO, empId: e.EmployeeID, dateFormat: 'yyyy-MM-dd' })
    if (j !== null) save(rel, j)
  }
  log(`daily reports on disk: ${readdirSync(path('daily')).length}`)
}

/** Leave records answer at most 200 per call, so a full window is split until each part is under the cap. */
async function leaveWindow(from: string, to: string, out: Record<string, Json>): Promise<void> {
  const j = await call('/people/api/v2/leavetracker/leaves/records', { from, to, dateFormat: 'yyyy-MM-dd' })
  if (j === null) { out['__failed__' + from] = { from, to }; return }
  const recs = j.records ?? {}
  if (Object.keys(recs).length >= 200 && from < to) {
    const mid = addDays(from, Math.floor((Date.parse(to) - Date.parse(from)) / 864e5 / 2))
    await leaveWindow(from, mid, out); await leaveWindow(addDays(mid, 1), to, out); return
  }
  Object.assign(out, recs)
}
async function leave() {
  if (!existsSync(path('leave/types.json'))) { const t = await call('/people/api/v2/leavetracker/leavetypes'); if (t) save('leave/types.json', t) }
  if (!existsSync(path('leave/holidays.json'))) { const h = await call('/api/v2/leavetracker/holidays', { from: dmy(FROM), to: dmy(TO) }); if (h) save('leave/holidays.json', h) }
  if (existsSync(path('leave/records.json'))) return
  const out: Record<string, Json> = {}
  for (const [a, b] of windows(FROM, TO, 31)) await leaveWindow(a, b, out)
  save('leave/records.json', out); log(`leave records: ${Object.keys(out).filter(k => !k.startsWith('__failed__')).length}`)
}

async function regularization() {
  // Answers 200 records a page (startIndex 1, 201, ...). The parameters are fromdate/todate: sdate/edate are silently ignored.
  // 30 calls a minute, then a 5-minute lock; 2.5 s a call stays under it.
  if (existsSync(path('regularization/records.json'))) return
  const all: Json[] = []
  for (let s = 1; ; s += 200) {
    const j = await call('/people/api/attendance/getRegularizationRecords', { fromdate: FROM, todate: TO, dateFormat: 'yyyy-MM-dd', startIndex: String(s) }, 2500)
    if (j === null) throw new Error('regularization page failed; run again')
    const rows: Json[] = j.result ?? []
    if (rows.length && rows.every(r => all.some(x => x.recordId === r.recordId))) throw new Error('regularization paging returned a repeated page')
    all.push(...rows)
    if (rows.length < 200) break
  }
  save('regularization/records.json', all); log(`regularization records: ${all.length}`)
}

async function punches() {
  let done = 0
  for (const e of employees()) {
    if (!existsSync(path(`daily/${e.EmployeeID}.json`))) continue
    const days = Object.entries(load(`daily/${e.EmployeeID}.json`) as Record<string, Json>)
      .filter(([k, v]) => /^\d{4}-\d{2}-\d{2}$/.test(k) && typeof v === 'object' && v.FirstIn && v.FirstIn !== '-').map(([k]) => k).sort()
    if (!days.length) continue
    const rel = `${arg('punch-dir', 'punches')}/${e.EmployeeID}.jsonl`
    mkdirSync(dirname(path(rel)), { recursive: true })
    let saved: Json[] = existsSync(path(rel)) ? readFileSync(path(rel), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []
    if (process.argv.includes('--retry-failed') && saved.length) {
      // Drop the failed lines being retried, so a day is never listed twice.
      saved = saved.filter(l => !l.failed)
      writeFileSync(path(rel), saved.map(l => JSON.stringify(l) + '\n').join(''))
    }
    const have = new Set(saved.map(l => l.date))
    for (const d of days) {
      if (have.has(d)) continue
      // No dateFormat here: Zoho applies it to the answer too, and a date-only format cuts the clock time off every punch.
      // Zoho answers "Invalid User" for a former employee's empId or email, but accepts their record id (erecno).
      const who: Record<string, string> = /terminated|resigned/i.test(e.Employeestatus) ? { erecno: String(e.Zoho_ID) } : { empId: e.EmployeeID }
      const j = await call('/people/api/attendance/getAttendanceEntries', { date: dmy(d), ...who })
      // A day Zoho cannot answer is written as a failed line so a resume does not retry it every time; --retry-failed tries it again.
      if (j === null) { appendFileSync(path(rel), JSON.stringify({ date: d, failed: true }) + '\n'); continue }
      appendFileSync(path(rel), JSON.stringify({ date: d, entry: j }) + '\n'); if (++done % 250 === 0) log(`punch days fetched this run: ${done}`)
    }
  }
  log(`punch days fetched this run: ${done}`)
}

// ---- manifest: what is on disk, for checking against inventory.json ------------------------
function manifest() {
  const count = (dir: string) => existsSync(path(dir)) ? readdirSync(path(dir)).length : 0
  const lines = (f: string) => readFileSync(path(f), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
  const formCounts = Object.fromEntries(count('forms') ? readdirSync(path('forms')).map(f => [f.replace('.json', ''), (load(`forms/${f}`).records as Json[]).length]) : [])
  const punchDir = existsSync(path('punches')) ? readdirSync(path('punches')) : []
  const m = { writtenAt: new Date().toISOString(), range: { from: FROM, to: TO }, formRecords: formCounts, dailyReports: count('daily'),
    leaveRecords: existsSync(path('leave/records.json')) ? Object.keys(load('leave/records.json')).filter(k => !k.startsWith('__failed__')).length : null,
    regularizationRecords: existsSync(path('regularization/records.json')) ? (load('regularization/records.json') as Json[]).length : null, punchEmployees: punchDir.length,
    punchDays: punchDir.reduce((n, f) => n + lines(`punches/${f}`).filter(l => !l.failed).length, 0),
    failedPunchDays: punchDir.flatMap(f => lines(`punches/${f}`).filter(l => l.failed).map(l => `${f.replace('.jsonl', '')} ${l.date}`)),
    apiCallsThisRun: calls, failedCallsThisRun: errors }
  save('manifest.json', m); return m
}

for (const [name, fn] of Object.entries({ forms, daily, leave, regularization, punches })) {
  if (!STAGES.includes(name)) continue
  log(`stage ${name}`); await fn()
}
console.log(JSON.stringify(manifest(), null, 1))
