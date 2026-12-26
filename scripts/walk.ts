// PURPOSE: Try portal screens on this computer only: a temporary database, a fake sign-in and the dev server.
// Nothing here reads .env files or reaches the hosted project. `npm run walk`, then open http://localhost:3005.
import { spawn } from 'node:child_process'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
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
const root = fileURLToPath(new URL('..', import.meta.url))
const database = await startDatabase()
const pool = new pg.Pool({ connectionString: database.url })
await migrate(pool, root + 'features')

// Sign in as <key>@walk.test with any password. Set credits in the app.
const people: Record<string, { name: string, id: string }> = Object.fromEntries(
  [['admin', 'Asha Admin'], ['manager', 'Manoj Manager'], ['employee', 'Esha Employee'],
    ['head', 'Rajul Jain'], ['arjun', 'Arjun Rao'], ['bina', 'Bina Shah'], ['zoya', 'Zoya Khan']].map(([key, name]) => [key, { name: name!, id: randomUUID() }]))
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
for (const key of ['employee', 'arjun']) await pool.query('INSERT INTO access_manager_reports(manager_id,report_id) VALUES ($1,$2)', [people.manager!.id, people[key]!.id])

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
  if (request.url === '/walk/stop') { send(200, {}); return void stop() }
  if (!request.url?.startsWith('/auth/v1/token')) return send(404, {})
  let raw = ''
  for await (const chunk of request) raw += chunk
  const data = JSON.parse(raw || '{}') as { email?: string, refresh_token?: string }
  const key = String(data.email ?? data.refresh_token ?? '').split('@')[0]!
  const person = Object.hasOwn(people, key) ? people[key] : undefined
  if (!person) return send(400, { error: 'invalid_grant' })
  const email = key + '@walk.test', expires = Math.floor(Date.now() / 1000) + 3600
  const token = await new SignJWT({ role: 'authenticated', aal: 'aal1', email }).setProtectedHeader({ alg: 'ES256', kid: 'walk' })
    .setIssuer(issuer).setAudience('authenticated').setSubject(person.id).setExpirationTime(expires).sign(keys.privateKey)
  send(200, { access_token: token, token_type: 'bearer', expires_in: 3600, expires_at: expires, refresh_token: key,
    user: { id: person.id, email, aud: 'authenticated', role: 'authenticated', user_metadata: {}, app_metadata: {} } })
}).listen(54999, LISTEN)

web = spawn(process.execPath, [root + 'node_modules/next/dist/bin/next', 'dev', 'apps/web', '-p', '3005', '-H', LISTEN], {
  cwd: root, stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: database.url, NEXT_PUBLIC_SUPABASE_URL: AUTH, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'walk-only', SUPABASE_SECRET_KEY: '' },
})
process.once('SIGINT', () => void stop())
console.log(`\nOpen http://${HOST === '127.0.0.1' ? 'localhost' : HOST}:3005 and sign in as admin@walk.test, manager@walk.test or employee@walk.test (any password).\nStop with Ctrl+C, or GET ${AUTH}/walk/stop.\n`)
