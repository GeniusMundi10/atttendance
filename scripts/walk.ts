// PURPOSE: Try portal screens on this computer only: a temporary database, a fake sign-in and the dev server.
// Nothing here reads .env files or reaches the hosted project (WALK_CLIQ_EMAIL below is the one opt-in to a real service). `npm run walk`, then open http://localhost:3005.
import { spawn, spawnSync } from 'node:child_process'
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { createServer, request as forward } from 'node:http'
import { fileURLToPath } from 'node:url'
import { exportJWK, SignJWT } from 'jose'
import pg from 'pg'
import { startDatabase } from '../tests/database.ts'
import { migrate } from './migrate.ts'

// WALK_HOST=<this computer's Wi-Fi address> serves both parts on that address, so a phone on the same Wi-Fi can open it.
const HOST = process.env.WALK_HOST || '127.0.0.1'
// With WALK_HOST both servers listen everywhere, so localhost keeps working on this computer too.
const LISTEN = process.env.WALK_HOST ? '0.0.0.0' : '127.0.0.1'
const AUTH = `http://${HOST}:54999`, issuer = AUTH + '/auth/v1'
// WALK_CLIQ=0 leaves Cliq off, so its full-screen ask does not come up.
// WALK_CLIQ_EMAIL=<your Zoho email> with the CLIQ_* secrets (node --env-file=.env.local) connects employee@walk.test to that real Cliq account.
const CLIQ_EMAIL = process.env.WALK_CLIQ_EMAIL
// WALK_DAY=2026-12-30 makes the whole test server believe it is 11 in the morning of that day (server, database and browser), so the current month is a full one.
const DAY = process.env.WALK_DAY, ahead = DAY ? Date.parse(DAY + 'T11:00:00+05:30') - Date.now() : 0
if (Number.isNaN(ahead)) throw Error('WALK_DAY must look like 2026-12-30')
if (DAY && process.env.WALK_BUILT !== '1') throw Error('WALK_DAY needs WALK_BUILT=1')
const clock = `{const D=Date,now=()=>D.now()+(${ahead});globalThis.Date=new Proxy(D,{construct:(t,a,n)=>Reflect.construct(t,a.length?a:[now()],n===globalThis.Date?t:n),apply:()=>new D(now()).toString(),get:(t,k)=>k==='now'?now:Reflect.get(t,k)})}`
if (DAY) (0, eval)(clock)
const root = fileURLToPath(new URL('..', import.meta.url))
const database = await startDatabase()
if (DAY) { // before the migrations, so the columns' own time stamps follow it too
  const setup = new pg.Client({ connectionString: database.url })
  await setup.connect()
  for (const name of ['now', 'clock_timestamp']) await setup.query(`CREATE FUNCTION public.${name}() RETURNS timestamptz LANGUAGE sql VOLATILE AS $$ SELECT pg_catalog.${name}() + interval '${ahead} milliseconds' $$`)
  await setup.query('ALTER DATABASE postgres SET search_path = public, pg_catalog')
  await setup.end()
}
const pool = new pg.Pool({ connectionString: database.url })
await migrate(pool, root + 'features')

// Sign in as <key>@walk.test with any password. Set credits in the app.
const people: Record<string, { name: string, id: string }> = Object.fromEntries(
  [['admin', 'Asha Admin'], ['manager', 'Manoj Manager'], ['employee', 'Esha Employee'],
    ['head', 'Rajul Jain'], ['arjun', 'Arjun Rao'], ['bina', 'Bina Shah'], ['zoya', 'Zoya Khan'],
    ['kabir', 'Kabir Mehta'], ['nisha', 'Nisha Verma'], ['rohan', 'Rohan Das'], ['tara', 'Tara Iyer'], ['vivek', 'Vivek Nair']].map(([key, name]) => [key, { name: name!, id: randomUUID() }]))
const site = randomUUID()
await pool.query('INSERT INTO access_sites(id,name) VALUES ($1,$2)', [site, 'Office'])
for (const { name, id } of Object.values(people)) {
  await pool.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)', [id, name])
  await pool.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', [issuer, id, id])
  await pool.query('INSERT INTO access_employee_sites(employee_id,site_id) VALUES ($1,$2)', [id, site])
}
await pool.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')", [people.admin!.id])
// As in the real company: one default manager, and a reporting manager with two people.
await pool.query("UPDATE access_companies SET default_manager_id = $1 WHERE code = 'ELT'", [people.head!.id])
for (const key of ['employee', 'arjun', 'nisha', 'rohan', 'tara']) await pool.query('INSERT INTO access_manager_reports(manager_id,report_id) VALUES ($1,$2)', [people.manager!.id, people[key]!.id])

// Last month and this month up to yesterday, one entry per working day from the 1st, so History and the Monthly report show every kind of day.
// employee@walk.test gets them as listed; everyone else a plainer month with a few of the same days.
// 'in-out' punches ('' = not recorded), then what else was on that day.
type Sample = { p?: string, leave?: [type: string, portion?: string, start?: string, minutes?: number], status?: string, applied?: 'after' | 'admin', fix?: string, wfh?: true, holiday?: string, extra?: [string, string][] }
const F = 'full', THIS: (string | Sample)[] = [F, '09:52-18:58', '09:21-18:34', '09:30-17:20', '09:25-18:32', { leave: ['PAID'] }, '09:47-18:52', { p: '09:23-', fix: '18:40' },
  { p: '09:28-16:30', leave: ['SHORT', 'FULL', '16:30', 120] }, '09:31-13:36', F, { p: '10:55-18:35', leave: ['SHORT', 'FULL', '09:30', 90] }, '09:58-19:02', '', { wfh: true }, { leave: ['UNPAID'] }, '09:25-15:40', '09:33-', '09:44-18:50',
  { p: '09:28-17:45', leave: ['SHORT', 'FULL', '17:45', 45], status: 'PENDING' }, { p: '14:02-18:40', leave: ['PAID', 'FIRST_HALF'] }, { holiday: 'Christmas' }, '09:22-18:41',
  { p: '10:30-17:30', extra: [['13:05', 'OUT'], ['13:40', 'IN']] }]
const BEFORE: (string | Sample)[] = [F, '09:28-17:50', F, '09:46-18:52', '-18:40', F, { leave: ['PAID'] }, '09:30-17:30', F, { p: '09:25-14:05', leave: ['UNPAID', 'SECOND_HALF'] }, '09:30-17:05', F, { leave: ['OPTIONAL'] },
  { p: '10:15-18:30', leave: ['SHORT', 'FULL', '09:30', 60], applied: 'after' }, { p: '14:10-16:30', leave: ['PAID', 'FIRST_HALF'] }, '09:51-18:58', F, F, F, '10:00-15:00', { p: '10:20-18:40', leave: ['SHORT', 'FULL', '09:30', 60], applied: 'admin' }]
const boss = people.manager!.id, clockTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
const fullDay = (n: number) => { const start = 558 + n * 7 % 12; return clockTime(start) + '-' + clockTime(start + 541 + n * 11 % 27) }
const istDay = (days: number) => new Date(Date.now() + 330 * 60000 + days * 864e5).toISOString().slice(0, 10), holidays = new Set<string>()
for (const [who, { id: me }] of Object.values(people).entries()) {
const own = me === people.employee!.id
await pool.query("INSERT INTO schedule_assignments(id,employee_id,site_id,shift_id,effective_from,source,reason) SELECT gen_random_uuid(),$1,$2,id,'2020-01-01','provision','Sample data' FROM schedule_shifts LIMIT 1", [me, site])
const punchAt = (date: string, time: string, action: string) => pool.query(`INSERT INTO attendance_punches(punch_id,request_id,device_id,challenge_id,proof_digest,employee_id,site_id,action,recorded_at)
  VALUES (gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),repeat('0',64),$1,$2,$3,$4)`, [me, site, action, `${date}T${time}:00+05:30`])
for (const [back, samples] of [[1, BEFORE], [0, THIS]] as const) {
  const now = new Date(Date.now() + 330 * 60000), first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)), month = first.toISOString().slice(0, 7)
  await pool.query('INSERT INTO leave_balances(employee_id,month_start,used) VALUES ($1,$2,1)', [me, month + '-01'])
  let n = 0, sundays = 0
  for (const at = first; at.toISOString().startsWith(month) && at.toISOString().slice(0, 10) < istDay(0); at.setUTCDate(at.getUTCDate() + 1)) {
    const date = at.toISOString().slice(0, 10)
    if (at.getUTCDay() === 0) { if (++sundays === 2 && back === 0 && own) { await punchAt(date, '10:05', 'IN'); await punchAt(date, '14:10', 'OUT') } continue }
    const i = n++, given = own ? samples[i] ?? F : (i * 7 + who * 5) % 9 ? F : samples[(i + who * 3) % samples.length]!
    if (holidays.has(date) || !own && typeof given === 'object' && given.holiday) continue
    const x: Sample = given === F ? { p: fullDay(i * 3 + who) } : typeof given === 'string' ? { p: given } : given, [inT, outT] = (x.p ?? '').split('-')
    for (const [time, action] of [[inT, 'IN'], ...x.extra ?? [], [outT, 'OUT']] as [string, string][]) if (time) await punchAt(date, time, action)
    if (x.holiday) holidays.add(date)
    if (x.holiday) await pool.query('INSERT INTO schedule_holidays(id,site_id,shift_id,holiday_date,name,classification) SELECT gen_random_uuid(),$3,id,$1,$2,\'HOLIDAY\' FROM schedule_shifts LIMIT 1', [date, x.holiday, site])
    if (x.wfh) await pool.query("INSERT INTO attendance_field_requests(id,employee_id,kind,work_date,note,status,decided_by,decided_at) VALUES (gen_random_uuid(),$1,'WFH',$2,'Plumber at home','APPROVED',$3,now())", [me, date, boss])
    if (x.fix) { const id = randomUUID()
      await pool.query("INSERT INTO correction_requests(request_id,employee_id,reason) VALUES ($1,$2,'Forgot to check out')", [id, me])
      await pool.query("INSERT INTO correction_days(day_id,request_id,employee_id,work_date,proposed_out_at,status,decided_by,decision_reason,decided_at) VALUES (gen_random_uuid(),$1,$2,$3,$4,'APPROVED',$5,'Seen in the office',now())", [id, me, date, `${date}T${x.fix}:00+05:30`, boss]) }
    if (x.leave) { const [type, portion = 'FULL', start = null, minutes = 0] = x.leave, id = randomUUID(), applied = `${date}T${x.applied ? '20:00' : '08:00'}:00+05:30`
      await pool.query('INSERT INTO leave_work_dates(employee_id,work_date) VALUES ($1,$2)', [me, date])
      await pool.query("INSERT INTO leave_requests(id,employee_id,month_start,work_date,status,note,leave_type,portion,short_hours,short_start,created_at) VALUES ($1,$2,$3,$4,$5,'Family work',$6,$7,$8,$9,$10)",
        [id, me, month + '-01', date, x.status ?? 'APPROVED', type, portion, minutes ? minutes / 60 : null, start, applied])
      if (x.applied === 'admin') await pool.query("INSERT INTO leave_decisions(id,request_id,actor_employee_id,from_status,to_status,reason,is_override,decided_at) VALUES (gen_random_uuid(),$1,$2,'PENDING','APPROVED','Was with a client',true,$3)", [id, people.admin!.id, applied]) }
  }
}
// Today: most are in, a few late, Zoya is on leave and Vivek has not come yet.
const today = ['09:24', '09:31', '09:28', '09:12', '10:12', '09:26', '', '09:35', '09:52', '09:22', '09:29', ''][who]
if (today && new Date(istDay(0)).getUTCDay()) await punchAt(istDay(0), today, 'IN')
// Profile, and a face marked as registered (no face data).
const template = randomUUID(), [department, title] = [['ADMIN', 'Admin head'], ['OPERATIONS', 'Operations manager'], ['OPERATIONS', 'Operations executive'], ['FOUNDERS_OFFICE', 'Director'], ['SALES', 'Sales executive'], ['ACCOUNTS', 'Accountant'],
  ['MARKETING', 'Content writer'], ['TECH', 'Developer'], ['OPERATIONS', 'Coordinator'], ['SALES', 'Field sales'], ['OPERATIONS', 'Data entry'], ['HR', 'HR executive']][who]!
await pool.query('UPDATE access_employees SET department=$2, job_title=$3, birth_date=$4, joined_on=$5, wfh_enabled=true, field_enabled=$6 WHERE id=$1',
  [me, department, title, `${1988 + who}-${istDay(who * 2).slice(5)}`.replace('02-29', '02-28'), `${2020 + who % 6}-0${1 + who % 9}-05`, title === 'Field sales'])
await pool.query("INSERT INTO attendance_field_credits(employee_id,kind,amount,reference,granted_by) VALUES ($1,'WFH',3,'Sample data',$2)", [me, people.admin!.id])
await pool.query("INSERT INTO kiosk_face_templates(template_id,site_id,employee_id,sealed_embedding) VALUES ($1,$2,$3,'sample')", [template, site, me])
await pool.query('INSERT INTO kiosk_face_registrations(employee_id,template_id,registered_at,approved_at) VALUES ($1,$2,now(),now()) ON CONFLICT (employee_id) DO UPDATE SET template_id=$2, registered_at=now(), approved_at=now()', [me, template])
}
// Requests around today: [who, days from today, type, portion, status, reason].
for (const [key, days, type, portion, status, note] of [['zoya', 0, 'PAID', 'FULL', 'APPROVED', 'Not feeling well'], ['employee', 9, 'PAID', 'FULL', 'APPROVED', 'Cousin wedding'], ['employee', 16, 'PAID', 'FIRST_HALF', 'PENDING', 'Bank work'],
  ['arjun', 3, 'PAID', 'FULL', 'PENDING', 'Family function'], ['nisha', 5, 'UNPAID', 'FULL', 'PENDING', 'Travelling home'], ['bina', 6, 'PAID', 'SECOND_HALF', 'PENDING', 'Doctor visit']] as const) {
  const date = istDay(days), id = people[key]!.id
  if (new Date(date).getUTCDay() === 0) continue
  await pool.query('INSERT INTO leave_work_dates(employee_id,work_date) VALUES ($1,$2)', [id, date])
  await pool.query("INSERT INTO leave_balances(employee_id,month_start,used) VALUES ($1,$2,0) ON CONFLICT DO NOTHING", [id, date.slice(0, 7) + '-01'])
  await pool.query('INSERT INTO leave_requests(id,employee_id,month_start,work_date,status,note,leave_type,portion) VALUES (gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7)', [id, date.slice(0, 7) + '-01', date, status, note, type, portion])
}
for (const [key, days, out, reason] of [['rohan', -1, '18:42', 'Forgot to check out'], ['tara', -2, '18:35', 'Machine was not working']] as const) {
  const request = randomUUID(), date = istDay(days), id = people[key]!.id
  await pool.query('INSERT INTO correction_requests(request_id,employee_id,reason) VALUES ($1,$2,$3)', [request, id, reason])
  await pool.query("INSERT INTO correction_days(day_id,request_id,employee_id,work_date,proposed_out_at,status) VALUES (gen_random_uuid(),$1,$2,$3,$4,'PENDING')", [request, id, date, `${date}T${out}:00+05:30`])
}
for (const [key, days, kind, note] of [['nisha', 1, 'WFH', 'Internet technician coming'], ['tara', 2, 'FIELD', 'Client visit in Andheri']] as const)
  await pool.query('INSERT INTO attendance_field_requests(id,employee_id,kind,work_date,note) VALUES (gen_random_uuid(),$1,$2,$3,$4)', [people[key]!.id, kind, istDay(days), note])
await pool.query("INSERT INTO access_signup_requests(auth_provider,auth_subject,email,display_name) VALUES ($1,'sample','meera@walk.test','Meera Joshi')", [issuer])

const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const jwk = { ...await exportJWK(keys.publicKey), kid: 'walk', alg: 'ES256' }
let web: ReturnType<typeof spawn> | undefined
async function stop() {
  web?.kill()
  await pool.end()
  await database.stop()
  process.exit(0)
}

createServer(async (request, response) => {
  response.setHeader('access-control-allow-origin', '*')
  response.setHeader('access-control-allow-headers', '*')
  response.setHeader('access-control-allow-methods', '*')
  if (request.method === 'OPTIONS') return response.end()
  const send = (status: number, body: unknown) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)) }
  if (request.url === '/auth/v1/.well-known/jwks.json') return send(200, { keys: [jwk] })
  if (request.url?.startsWith('/auth/v1/logout')) return send(200, {})
  // Requests can only be made for tomorrow onwards; this moves them to today so check-in can be tried.
  if (request.url === '/walk/today') {
    await pool.query("UPDATE attendance_field_requests SET work_date = (now() AT TIME ZONE 'Asia/Kolkata')::date")
    return send(200, {})
  }
  // A pretend Zoho for the Cliq connection: pick who accepts; the statuses it is sent are printed here.
  if (request.url?.startsWith('/zoho/')) {
    const url = new URL(request.url, AUTH), who = /oauthtoken (\S+)/.exec(request.headers.authorization ?? '')?.[1]
    if (url.pathname === '/zoho/oauth/v2/auth') {
      const to = (extra: Record<string, string>) => url.searchParams.get('redirect_uri') + '?' + new URLSearchParams({ state: url.searchParams.get('state') ?? '', ...extra }).toString().replaceAll('&', '&amp;')
      response.setHeader('content-type', 'text/html')
      return response.end(`<h1>Pretend Zoho</h1>${Object.keys(people).map(key => `<p><a href="${to({ code: key })}">Accept as ${key}@walk.test</a></p>`).join('')}<p><a href="${to({ error: 'access_denied' })}">Reject</a></p>`)
    }
    let raw = ''
    for await (const chunk of request) raw += chunk
    const form = new URLSearchParams(raw)
    if (url.pathname === '/zoho/oauth/v2/token') { const key = form.get('code') ?? form.get('refresh_token') ?? ''; return send(200, { access_token: key, refresh_token: key }) }
    if (url.pathname === '/zoho/oauth/user/info') return send(200, { Email: who + '@walk.test' })
    if (url.pathname === '/zoho/api/v2/statuses/ephemeral') console.log('Cliq status of', who, raw)
    return send(200, {})
  }
  // /walk/punch?who=employee&action=IN stands in for the kiosk.
  if (request.url?.startsWith('/walk/punch?')) {
    const q = new URL(request.url, AUTH).searchParams
    await pool.query(`INSERT INTO attendance_punches(punch_id,request_id,device_id,challenge_id,proof_digest,employee_id,site_id,action)
      VALUES (gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),repeat('0',64),$1,$2,$3)`, [people[q.get('who') ?? '']?.id, site, q.get('action')])
    // The scheduler's pass; push notifications are not set up here, so its answer does not matter.
    await fetch(`http://${HOST}:3005/api/internal/push`, { method: 'POST', headers: { authorization: 'Bearer walk' } }).catch(() => {})
    return send(200, {})
  }
  if (request.url === '/walk/stop') { send(200, {}); return void stop() }
  if (!request.url?.startsWith('/auth/v1/token')) return send(404, {})
  let raw = ''
  for await (const chunk of request) raw += chunk
  const data = JSON.parse(raw || '{}') as { email?: string, refresh_token?: string }
  const key = String(data.email ?? data.refresh_token ?? '').split('@')[0]!
  const person = Object.hasOwn(people, key) ? people[key] : undefined
  if (!person) return send(400, { error: 'invalid_grant' })
  const email = key === 'employee' && CLIQ_EMAIL || key + '@walk.test', expires = Math.floor(Date.now() / 1000) + 3600
  const token = await new SignJWT({ role: 'authenticated', aal: 'aal1', email }).setProtectedHeader({ alg: 'ES256', kid: 'walk' })
    .setIssuer(issuer).setAudience('authenticated').setSubject(person.id).setExpirationTime(expires).sign(keys.privateKey)
  send(200, { access_token: token, token_type: 'bearer', expires_in: 3600, expires_at: expires, refresh_token: key,
    user: { id: person.id, email, aud: 'authenticated', role: 'authenticated', user_metadata: {}, app_metadata: {} } })
}).listen(54999, LISTEN)

// WALK_BUILT=1 serves the real build: use it to judge speed and animations, which the developer mode makes much slower.
const next = root + 'node_modules/next/dist/bin/next', built = process.env.WALK_BUILT === '1'
const options = {
  cwd: root, stdio: 'inherit' as const,
  env: { ...process.env, DATABASE_URL: database.url, NEXT_PUBLIC_SUPABASE_URL: AUTH, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'walk-only', SUPABASE_SECRET_KEY: '',
    ...CLIQ_EMAIL || process.env.WALK_CLIQ === '0' ? {} : { CLIQ_CLIENT_ID: 'walk', CLIQ_CLIENT_SECRET: 'walk', CLIQ_TOKEN_KEY_HEX: randomBytes(32).toString('hex'), CLIQ_ACCOUNTS_URL: AUTH + '/zoho', CLIQ_API_URL: AUTH + '/zoho' }, WHATSAPP_CRON_SECRET: 'walk' },
}
if (built && spawnSync(process.execPath, [next, 'build', 'apps/web'], options).status) { await stop(); process.exit(1) }
if (DAY) Object.assign(options.env, { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=data:text/javascript,${encodeURIComponent(clock)}` })
web = spawn(process.execPath, [next, built ? 'start' : 'dev', 'apps/web', '-p', DAY ? '3006' : '3005', '-H', DAY ? '127.0.0.1' : LISTEN], options)
// With WALK_DAY this sits in front of the app and puts the same clock into every page.
if (DAY) createServer((request, response) => {
  const { 'if-none-match': _, ...headers } = request.headers
  request.pipe(forward({ host: '127.0.0.1', port: 3006, path: request.url, method: request.method, headers: { ...headers, 'accept-encoding': 'identity' } }, async answer => {
    if (!answer.headers['content-type']?.startsWith('text/html')) { response.writeHead(answer.statusCode!, answer.headers); return void answer.pipe(response) }
    const parts: Buffer[] = []
    for await (const part of answer) parts.push(part as Buffer)
    const { 'content-length': _length, 'transfer-encoding': _encoding, etag: _etag, ...rest } = answer.headers
    response.writeHead(answer.statusCode!, { ...rest, 'cache-control': 'no-store' })
    response.end(Buffer.concat(parts).toString().replace(/<head[^>]*>/, head => head + `<script>${clock}</script>`))
  }).on('error', () => { if (!response.headersSent) response.writeHead(502); response.end('Starting') }))
}).listen(3005, LISTEN)
process.once('SIGINT', () => void stop())
console.log(`\nOpen http://${HOST === '127.0.0.1' ? 'localhost' : HOST}:3005 and sign in as admin@walk.test, manager@walk.test or employee@walk.test (any password).\nEveryone has sample days for this month and the last. Early in a month, start with WALK_DAY=<a day late in a past month> WALK_BUILT=1 to see a full one.\nStop with Ctrl+C, or GET ${AUTH}/walk/stop.\n`)
