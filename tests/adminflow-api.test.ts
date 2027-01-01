// PURPOSE: Run AdminFlow's signed requests through the real connector on PostgreSQL: linking, roles, removal, new people, sessions, and what HR Flow refuses once AdminFlow manages access.
import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { exportJWK, SignJWT } from 'jose'
import { startDatabase } from './database.ts'
import { api } from '../platform/api.ts'
import { database } from '../platform/db.ts'
import { migrate } from '../scripts/migrate.ts'
import { adminflowApi } from '../features/adminflow/http.ts'
import { createKeyPair, readPrivateKey, signRequest, type SignedPath } from '../features/adminflow/kit/signature.ts'

const HASH = '$2a$10$' + 'a'.repeat(53)

test('AdminFlow sets HR Flow access through signed requests', async t => {
  const cluster = await startDatabase()
  process.env.DATABASE_URL = cluster.url
  const pool = database()
  t.after(async () => { await pool.end(); await cluster.stop() })
  await migrate(pool)
  const url = 'https://elt-auth.example.invalid', issuer = url + '/auth/v1'
  process.env.NEXT_PUBLIC_SUPABASE_URL = url
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'synthetic-publishable'
  process.env.SUPABASE_SECRET_KEY = 'sb_secret_synthetic'
  // The columns of Supabase's own tables that the connector touches.
  await pool.query(`CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text UNIQUE, encrypted_password text, banned_until timestamptz, updated_at timestamptz,
      recovery_token text, email_change text, email_change_token_new text, email_change_token_current text);
    CREATE TABLE auth.sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid)`)
  await pool.query("INSERT INTO access_sites(id,name) VALUES ($1,'Office')", [randomUUID()])

  const jwtKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = { ...await exportJWK(jwtKeys.publicKey), kid: 'portal', alg: 'ES256' }
  const files: string[] = []
  // Supabase Auth and Storage, imitated: the real services are never contacted.
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const path = String(input).slice(issuer.length + 1), sent = typeof init?.body === 'string' ? JSON.parse(String(init.body)) : {}
    if (path === 'admin/users') {
      const id = randomUUID()
      await pool.query('INSERT INTO auth.users(id,email) VALUES ($1,$2)', [id, sent.email])
      return Response.json({ id })
    }
    if (path.startsWith('admin/users/')) {
      const taken = (await pool.query('SELECT 1 FROM auth.users WHERE email=$1', [sent.email])).rows.length
      if (taken) return Response.json({}, { status: 422 })
      await pool.query('UPDATE auth.users SET email=$2 WHERE id=$1', [path.split('/')[2], sent.email])
      return Response.json({})
    }
    if (String(input).includes('/storage/v1/object/sign/')) return Response.json([])
    if (String(input).includes('/storage/v1/')) { files.push(`${init?.method} ${String(input).split('/storage/v1/object/')[1]}`); return Response.json({}) }
    if (path === 'admin/generate_link') return Response.json({ hashed_token: 'once:' + sent.email })
    if (path === 'verify') {
      const id = (await pool.query('SELECT id FROM auth.users WHERE email=$1', [String(sent.token_hash).slice(5)])).rows[0].id
      return Response.json({ access_token: 'access', refresh_token: 'refresh', user: { id } })
    }
    return Response.json({ keys: [jwk] })
  })

  const keys = await createKeyPair(), key = await readPrivateKey(keys.privateKey)
  const request = async (path: SignedPath, input: object) => {
    const body = JSON.stringify({ application: 'hrflow', ...input })
    return new Request('http://portal.invalid/api/adminflow' + path, { method: 'POST', body, headers: await signRequest(key, path, body) })
  }
  const send = async (path: SignedPath, input: object, status = 200) => {
    const response = await adminflowApi(await request(path, input), keys.publicKey), data = await response.json() as any
    assert.equal(response.status, status, JSON.stringify(data))
    return data
  }
  const access = (localId: string | null, email: string, role: string | null, status = 200, extra: { fullName?: string, passwordHash?: string, details?: object } = {}) =>
    send('/access', { person: { centralId: randomUUID(), localId, email, fullName: 'New Person', passwordHash: null, ...extra }, roles: role ? [{ role, scope: null }] : [] }, status)

  const [boss, staff, other] = [randomUUID(), randomUUID(), randomUUID()], users = new Map<string, string>()
  for (const [id, name, email, company] of [[boss, 'Boss', 'boss@example.test', 'ELT'], [staff, 'Staff', 'staff@example.test', 'ELT'], [other, 'Other', 'other@example.test', 'GROWBRO']] as const) {
    const user = randomUUID()
    users.set(id, user)
    await pool.query('INSERT INTO access_employees(id,display_name,company) VALUES ($1,$2,$3)', [id, name, company])
    await pool.query("INSERT INTO auth.users(id,email,encrypted_password) VALUES ($1,$2,'old')", [user, email])
    await pool.query('INSERT INTO auth.sessions(user_id) VALUES ($1)', [user])
    await pool.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', [issuer, user, id])
    await pool.query('INSERT INTO access_signup_requests(auth_provider,auth_subject,email,display_name,employee_id,company) VALUES ($1,$2,$3,$4,$5,$6)', [issuer, user, email, name, id, company])
  }
  await pool.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')", [boss])
  const state = async (id: string) => (await pool.query(
    `SELECT e.active, l.active AS linked, u.email, u.encrypted_password AS password, u.banned_until IS NOT NULL AS banned,
            (SELECT count(*)::int FROM auth.sessions s WHERE s.user_id=u.id) AS sessions,
            (SELECT role FROM access_operator_roles r WHERE r.employee_id=e.id AND r.active) AS role
       FROM access_employees e JOIN access_subject_links l ON l.employee_id=e.id JOIN auth.users u ON u.id::text=l.auth_subject WHERE e.id=$1`, [id])).rows[0]
  const signup = async (id: string) => {
    const token = await new SignJWT({ role: 'authenticated', aal: 'aal1', email: 'token@example.test' }).setProtectedHeader({ alg: 'ES256', kid: 'portal' })
      .setIssuer(issuer).setAudience('authenticated').setSubject(users.get(id)!).setExpirationTime('5m').sign(jwtKeys.privateKey)
    return { authorization: 'Bearer ' + token, 'content-type': 'application/json' }
  }
  const portal = async (path: string, headers: Record<string, string>, body?: object) => {
    const response = await api(new Request('http://portal.invalid/api/' + path, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) }), path.split('?')[0]!.split('/'))
    return { status: response.status, data: await response.json() as any }
  }

  await t.test('only signed requests are answered, and each works once', async () => {
    const unsigned = await portal('adminflow/health', { 'content-type': 'application/json' }, { application: 'hrflow' })
    assert.equal(unsigned.status, 401)
    const good = await request('/health', {}), again = good.clone()
    assert.equal((await adminflowApi(good, keys.publicKey)).status, 200)
    assert.equal((await adminflowApi(again, keys.publicKey)).status, 401)
    // The real route holds AdminFlow's own key, so a request signed with another key fails there.
    assert.equal((await api(await request('/health', {}), ['adminflow', 'health'])).status, 401)
  })

  await t.test('the first request links by email and changes nothing else', async () => {
    assert.deepEqual(await access(null, 'staff@example.test', 'EMPLOYEE'), { localId: staff })
    assert.deepEqual(await state(staff), { active: true, linked: true, email: 'staff@example.test', password: 'old', banned: false, sessions: 1, role: null })
  })

  await t.test('role, email and password follow AdminFlow, and phones stay signed in', async () => {
    await access(staff, 'staff.new@example.test', 'ADMIN', 200, { passwordHash: HASH })
    assert.deepEqual(await state(staff), { active: true, linked: true, email: 'staff.new@example.test', password: HASH, banned: false, sessions: 1, role: 'ADMIN' })
    await access(staff, 'staff.new@example.test', 'EMPLOYEE')
    assert.equal((await state(staff)).role, null)
    assert.match((await access(staff, 'boss@example.test', 'EMPLOYEE', 422)).message, /already uses this email/)
    assert.match((await access(staff, 'staff.new@example.test', 'OWNER', 422)).message, /no role called/)
  })

  await t.test('the last admin of the company cannot be removed or made an employee', async () => {
    assert.match((await access(boss, 'boss@example.test', 'EMPLOYEE', 422)).message, /last Admin/)
    assert.match((await access(boss, 'boss@example.test', null, 422)).message, /last Admin/)
    assert.equal((await state(boss)).role, 'ADMIN')
  })

  await t.test('two admins removed at the same moment leave one', async () => {
    await access(staff, 'staff.new@example.test', 'ADMIN')
    const answers = await Promise.all([request('/access', { person: { centralId: 'a', localId: staff, email: 'staff.new@example.test', fullName: 'Staff', passwordHash: null }, roles: [] }),
      request('/access', { person: { centralId: 'b', localId: boss, email: 'boss@example.test', fullName: 'Boss', passwordHash: null }, roles: [] })].map(async r => (await adminflowApi(await r, keys.publicKey)).status))
    assert.deepEqual(answers.sort(), [200, 422])
    await access(boss, 'boss@example.test', 'ADMIN')
    await access(staff, 'staff.new@example.test', 'EMPLOYEE')
  })

  await t.test('removal ends the sign-in but not the employee, and access can come back', async () => {
    const headers = await signup(staff)
    assert.equal((await portal('signup', headers, { displayName: 'Staff' })).data.state, 'approved')
    await pool.query('INSERT INTO auth.sessions(user_id) VALUES ($1)', [users.get(staff)])
    assert.deepEqual(await access(staff, 'staff.new@example.test', null), { localId: staff })
    const gone = await state(staff)
    assert.deepEqual([gone.active, gone.linked, gone.banned, gone.sessions], [true, false, true, 0])
    // A token that is still valid for some minutes opens nothing, and asking again makes no new sign-up.
    assert.equal((await portal('signup', headers, { displayName: 'Staff' })).data.state, 'deactivated')
    assert.equal((await portal('profile/me', headers)).status, 403)
    await send('/session', { localId: staff }, 422)
    await access(staff, 'staff.new@example.test', 'EMPLOYEE')
    assert.deepEqual([(await state(staff)).linked, (await state(staff)).banned], [true, false])
    assert.deepEqual(await send('/session', { localId: staff }), { accessToken: 'access', refreshToken: 'refresh' })
  })

  await t.test('AdminFlow can read the roles, and who can sign in with which one', async () => {
    const { roles } = await send('/health', {})
    assert.deepEqual(roles.map((r: any) => r.key), ['EMPLOYEE', 'HR', 'ADMIN'])
    const list = async () => (await send('/people', {})).people.map((p: any) => [p.localId, p.email, p.fullName, p.roles[0].role]).sort((a: string[], b: string[]) => a[1]!.localeCompare(b[1]!))
    // The person of the other company is left out.
    assert.deepEqual(await list(), [[boss, 'boss@example.test', 'Boss', 'ADMIN'], [staff, 'staff.new@example.test', 'Staff', 'EMPLOYEE']])
    await access(staff, 'staff.new@example.test', null)
    assert.deepEqual((await list()).map((p: string[]) => p[0]), [boss])
    await access(staff, 'staff.new@example.test', 'EMPLOYEE')
  })

  await t.test('employee details follow AdminFlow once it sends them, also when two people swap IDs', async () => {
    const codeOf = async (id: string) => (await pool.query('SELECT employee_code, display_name, department, job_title, photo_path FROM access_employees WHERE id=$1', [id])).rows[0]
    const blank = { employeeId: '', mobile: '', joiningDate: '', department: '', designation: '', photo: null }
    const send = (id: string, email: string, role: string, fullName: string, details: object, status = 200) => access(id, email, role, status, { fullName, details: { ...blank, ...details } })
    const sendStaff = (details: object, status = 200) => send(staff, 'staff.new@example.test', 'EMPLOYEE', 'Staff', details, status)
    const [bossCode, staffCode] = [(await codeOf(boss)).employee_code, (await codeOf(staff)).employee_code]
    await access(staff, 'staff.new@example.test', 'EMPLOYEE')
    await sendStaff({})
    assert.deepEqual(await codeOf(staff), { employee_code: staffCode, display_name: 'Staff', department: null, job_title: null, photo_path: null })

    await pool.query("UPDATE access_employees SET whatsapp_number='+919876500000' WHERE id=$1", [staff])
    await sendStaff({ employeeId: bossCode, department: "Founder's Office", designation: 'Lead', mobile: '98765 43210', joiningDate: '2020-02-03' })
    assert.deepEqual([(await codeOf(staff)).employee_code, (await codeOf(boss)).employee_code], [bossCode, staffCode])
    assert.deepEqual([(await codeOf(staff)).department, (await codeOf(staff)).job_title], ['FOUNDERS_OFFICE', 'Lead'])
    // An AdminFlow from before the joining date leaves it out.
    await sendStaff({ joiningDate: undefined })
    await send(boss, 'boss@example.test', 'ADMIN', 'Boss', { employeeId: staffCode, department: 'Unknown' })
    assert.equal((await codeOf(boss)).department, null)

    // An ID the counter has not reached yet: the next new employee skips it.
    const next = Number((await pool.query("SELECT last_value FROM access_employee_code_seq")).rows[0].last_value) + 1
    await sendStaff({ employeeId: 'ELT' + String(next).padStart(5, '0') })
    const kiosk = randomUUID()
    const made = (await pool.query("INSERT INTO access_employees(id,display_name) VALUES ($1,'Kiosk only') RETURNING employee_code", [kiosk])).rows[0].employee_code
    assert.notEqual(made, (await codeOf(staff)).employee_code)
    assert.match((await sendStaff({ employeeId: made }, 422)).message, /Kiosk only already has employee ID/)

    const photo = { version: 'v1', type: 'image/jpeg', base64: '/9j/' }
    for (let i = 0; i < 2; i++) await sendStaff({ photo })
    await sendStaff({ photo: { ...photo, version: 'v2' } })
    assert.equal((await codeOf(staff)).photo_path, `${staff}/adminflow-v2.img`)
    assert.deepEqual(files, [`POST profile-photos/${staff}/adminflow-v1.img`, `POST profile-photos/${staff}/adminflow-v2.img`, 'DELETE profile-photos'])
    // The work phone number and joining date follow too, and something HR Flow cannot use changes nothing.
    await sendStaff({ mobile: '12345678', joiningDate: '2999-01-01' })
    const listed = (await adminflowApi(await request('/people', {}), keys.publicKey).then(r => r.json()) as any).people.find((p: any) => p.localId === staff)
    assert.deepEqual(listed.details, { employeeId: (await codeOf(staff)).employee_code, mobile: '+919876543210', joiningDate: '2020-02-03', department: 'Founders Office', designation: 'Lead' })
  })

  await t.test('someone HR deactivated, and someone of another company, are refused', async () => {
    await pool.query('UPDATE access_employees SET active=false WHERE id=$1', [staff])
    assert.match((await access(staff, 'staff.new@example.test', 'EMPLOYEE', 422)).message, /deactivated/)
    await send('/session', { localId: staff }, 422)
    await pool.query('UPDATE access_employees SET active=true WHERE id=$1', [staff])
    assert.match((await access(null, 'other@example.test', 'EMPLOYEE', 422)).message, /another company/)
    await send('/session', { localId: other }, 422)
  })

  await t.test('a new person becomes an employee; removing someone unknown creates nobody', async () => {
    assert.deepEqual(await access(null, 'nobody@example.test', null), { localId: null })
    const { localId } = await access(null, 'New@Example.test', 'EMPLOYEE', 200, { passwordHash: HASH })
    const made = (await pool.query('SELECT display_name, company, employee_code, (SELECT count(*)::int FROM access_employee_sites s WHERE s.employee_id=e.id) AS sites FROM access_employees e WHERE id=$1', [localId])).rows[0]
    assert.deepEqual([made.display_name, made.company, made.sites], ['New Person', 'ELT', 1])
    assert.ok(made.employee_code)
    assert.deepEqual(await access(null, 'new@example.test', 'EMPLOYEE'), { localId })
  })

  await t.test('an account nobody approved loses its password; a name without a login is left to HR', async () => {
    const squatter = randomUUID()
    await pool.query("INSERT INTO auth.users(id,email,encrypted_password) VALUES ($1,'late@example.test','theirs')", [squatter])
    await pool.query('INSERT INTO auth.sessions(user_id) VALUES ($1)', [squatter])
    const { localId } = await access(null, 'late@example.test', 'EMPLOYEE', 200, { fullName: 'Late Joiner' })
    assert.deepEqual([(await state(localId)).password, (await state(localId)).sessions], ['', 0])
    await pool.query("INSERT INTO access_employees(id,display_name) VALUES ($1,'Imported Person')", [randomUUID()])
    assert.match((await access(null, 'imported@example.test', 'EMPLOYEE', 422, { fullName: 'imported person' })).message, /no login/)
  })

  await t.test('once AdminFlow manages access, HR Flow refuses to change it', async () => {
    const headers = await signup(boss), paths = [`admin/employees/${staff}/promote`, `admin/employees/${boss}/demote`, `employees-admin/${staff}/email`, 'password-reset/requests']
    process.env.NEXT_PUBLIC_ADMINFLOW_API_URL = 'https://api.example.test'
    process.env.NEXT_PUBLIC_ADMINFLOW_URL = 'https://adminflow.example.test'
    t.after(() => { delete process.env.NEXT_PUBLIC_ADMINFLOW_API_URL; delete process.env.NEXT_PUBLIC_ADMINFLOW_URL })
    for (const path of paths) {
      const { status, data } = await portal(path, headers, {})
      assert.deepEqual([path, status, data.error], [path, 403, 'managed_in_adminflow'])
    }
    assert.equal((await portal('admin/candidates', headers)).status, 200)
    // New employees still start in HR Flow. AdminFlow finds them in the list of people at the next Sync now.
    const joiner = randomUUID(), requestId = randomUUID()
    await pool.query("INSERT INTO auth.users(id,email) VALUES ($1,'joiner@example.test')", [joiner])
    await pool.query("INSERT INTO access_signup_requests(request_id,auth_provider,auth_subject,email,display_name) VALUES ($1,$2,$3,'joiner@example.test','New Joiner')", [requestId, issuer, joiner])
    const listed = async () => (await adminflowApi(await request('/people', {}), keys.publicKey).then(r => r.json()) as any).people.find((p: any) => p.email === 'joiner@example.test')
    assert.equal(await listed(), undefined)
    assert.equal((await portal(`hr/signups/${requestId}/approve`, headers, {})).status, 200)
    assert.deepEqual([(await listed()).fullName, (await listed()).roles], ['New Joiner', [{ role: 'EMPLOYEE', scope: null }]])
    delete process.env.NEXT_PUBLIC_ADMINFLOW_URL
    assert.equal((await portal(`admin/employees/${staff}/promote`, headers, {})).status, 200)
  })

  await t.test('the history shows what AdminFlow did', async () => {
    const { data } = await portal('employees-admin/' + staff, await signup(boss))
    assert.ok(data.history.some((h: any) => h.action === 'adminflow.remove' && h.actorName === null))
    assert.ok(data.history.some((h: any) => h.action === 'adminflow.access' && h.detail.now === 'ADMIN'))
  })
})
