// PURPOSE: Run work from home / field work through the real HTTP routes, so a field a route forgets to pass on fails here.
import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { exportJWK, SignJWT } from 'jose'
import { startDatabase } from './database.ts'
import { api } from '../platform/api.ts'
import { database } from '../platform/db.ts'
import { migrate } from '../scripts/migrate.ts'
import * as leaveBalance from '../apps/web/app/api/leave/balance/route.ts'
import * as leaveRequests from '../apps/web/app/api/leave/requests/route.ts'
import * as leaveCancel from '../apps/web/app/api/leave/requests/[id]/cancel/route.ts'

test('manager, credits, request and approval through the HTTP routes', async t => {
  const cluster = await startDatabase()
  process.env.DATABASE_URL = cluster.url
  const pool = database()
  t.after(async () => { await pool.end(); await cluster.stop() })
  await migrate(pool)
  const url = 'https://elt-auth.example.invalid', issuer = url + '/auth/v1'
  process.env.NEXT_PUBLIC_SUPABASE_URL = url
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = { ...await exportJWK(keys.publicKey), kid: 'portal', alg: 'ES256' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ keys: [jwk] }))

  const [admin, manager, employee, site] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
  await pool.query('INSERT INTO access_sites(id,name) VALUES ($1,$2)', [site, 'Office'])
  for (const id of [admin, manager, employee]) {
    await pool.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)', [id, 'Person'])
    await pool.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', [issuer, id, id])
    await pool.query('INSERT INTO access_employee_sites(employee_id,site_id) VALUES ($1,$2)', [id, site])
  }
  await pool.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')", [admin])

  async function call(as: string, path: string, body?: unknown) {
    const token = await new SignJWT({ role: 'authenticated', aal: 'aal1' }).setProtectedHeader({ alg: 'ES256', kid: 'portal' })
      .setIssuer(issuer).setAudience('authenticated').setSubject(as).setExpirationTime('5m').sign(keys.privateKey)
    const request = new Request('http://portal.invalid/api/' + path, {
      method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    })
    // Leave is served by its own Next routes, not the shared API table.
    const leave = path.startsWith('leave/balance') ? leaveBalance.GET : path.startsWith('leave/requests') ? (body ? leaveRequests.POST : leaveRequests.GET) : null
    const cancel = path.match(/^leave\/requests\/([^/]+)\/cancel$/)
    const response = cancel ? await leaveCancel.POST(request, { params: Promise.resolve({ id: cancel[1]! }) }) : leave ? await leave(request) : await api(request, path.split('?')[0]!.split('/'))
    const data = await response.json() as any
    assert.ok(response.ok, `${path}: ${response.status} ${data.error}`)
    return data
  }

  assert.equal((await call(admin, 'employees-admin/' + employee, { managerId: manager })).managerId, manager)
  await call(admin, `field/employees/${employee}/enabled`, { kind: 'WFH', enabled: true })
  const settings = await call(admin, `field/employees/${employee}/credits`, { kind: 'WFH', amount: 3, reference: 'Email' })
  assert.equal(settings.balances.WFH, 3)
  // The next Monday to Friday is a working day on the standard shift.
  let workDate = '', ahead = 1
  do workDate = new Date(Date.now() + 330 * 60000 + ahead++ * 86400000).toISOString().slice(0, 10)
  while ([0, 6].includes(new Date(workDate + 'T00:00:00Z').getUTCDay()))
  const { id } = await call(employee, 'field/requests', { kind: 'WFH', workDates: [workDate], note: 'Home' })
  await call(manager, `field/requests/${id}/decision`, { decision: 'APPROVE' })
  const [request] = (await call(employee, 'field/requests')).requests
  assert.deepEqual([request.status, request.days], ['APPROVED', [{ date: workDate, status: 'APPROVED', portion: 'FULL' }]])
  // Several days in one application: the manager sees it as one pending item and skips a day by name.
  const more: string[] = []
  for (let n = 1; more.length < 3; n++) {
    const d = new Date(Date.now() + 330 * 60000 + (ahead + 8 + n) * 86400000).toISOString().slice(0, 10)
    if (![0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay())) more.push(d)
  }
  await call(admin, `field/employees/${employee}/credits`, { kind: 'WFH', amount: 2, reference: 'Email' })
  const batch = (await call(employee, 'field/requests', { kind: 'WFH', workDates: more, note: 'Exams' })).id
  const queue = (await call(manager, 'field/requests?scope=pending')).requests
  assert.deepEqual(queue.map((r: any) => [r.id, r.days.length]), [[batch, 3]])
  assert.equal((await call(admin, 'field/days')).days.length, 61)
  await call(manager, `field/requests/${batch}/decision`, { decision: 'APPROVE', skip: [more[1]], reason: 'Demo day' })
  const [partly] = (await call(employee, 'field/requests?scope=open')).requests.filter((r: any) => r.id === batch)
  assert.deepEqual([partly.status, partly.reason, partly.days.map((d: any) => d.status)], ['PARTIAL', 'Demo day', ['APPROVED', 'REJECTED', 'APPROVED']])
  assert.deepEqual((await call(manager, 'field/requests?scope=pending')).requests, [])
  assert.deepEqual((await call(employee, 'field/me')).options, [{ kind: 'WFH', balance: 2 }])
  // A half day: `portion` must get through the HTTP layer, cost half a credit and come back on the request and the markers.
  let halfDay = ''
  for (let n = 30; !halfDay; n++) {
    const d = new Date(Date.now() + 330 * 60000 + (ahead + n) * 86400000).toISOString().slice(0, 10)
    if (![0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay())) halfDay = d
  }
  const afternoon = (await call(employee, 'field/requests', { kind: 'WFH', workDates: [halfDay], portion: 'SECOND_HALF', note: 'Afternoon at home' })).id
  assert.deepEqual((await call(employee, 'field/me')).options, [{ kind: 'WFH', balance: 1.5 }])
  const [pending] = (await call(manager, 'field/requests?scope=pending')).requests
  assert.deepEqual([pending.id, pending.days], [afternoon, [{ date: halfDay, status: 'PENDING', portion: 'SECOND_HALF' }]])
  await call(manager, `field/requests/${afternoon}/decision`, { decision: 'APPROVE' })
  const marks = await call(admin, `field/marks?from=${halfDay}&to=${halfDay}`)
  assert.deepEqual([marks.marks[employee][halfDay], marks.halves[employee][halfDay]], ['WFH', 'SECOND_HALF'])
  // Mixed days and an Admin acting for the employee: `days`, `forEmployeeId` and `reason` all reach the server.
  const extra: string[] = []
  for (let n = 1; extra.length < 2; n++) {
    const d = new Date(Date.parse(halfDay + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10)
    if (![0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay())) extra.push(d)
  }
  const onBehalf = (await call(admin, 'field/requests', { kind: 'WFH', note: 'By phone', forEmployeeId: employee, reason: 'Told by phone',
    days: [{ date: extra[0], portion: 'FULL' }, { date: extra[1], portion: 'FIRST_HALF' }] })).id
  const [mixed] = (await call(employee, 'field/requests')).requests.filter((r: any) => r.id === onBehalf)
  assert.deepEqual([mixed.status, mixed.reason, mixed.days.map((d: any) => d.portion)], ['APPROVED', 'Told by phone', ['FULL', 'FIRST_HALF']])
  assert.deepEqual((await call(employee, 'field/me')).options, [{ kind: 'WFH', balance: 0 }])

  // Own shift timings, over HTTP: every field reaches the server, and the person's schedule and the team view follow.
  assert.equal((await call(admin, `schedule/timings/${employee}`)).current, null)
  const saved = await call(admin, 'schedule/timings', { employeeId: employee, startTime: '11:00', endTime: '17:00', effectiveFrom: '2026-01-05' })
  assert.deepEqual(saved.current, { startTime: '11:00', endTime: '17:00', effectiveFrom: '2026-01-05' })
  const monday = (await call(employee, `schedule/days/${employee}?from=2026-12-14&to=2026-12-14`)).days[0]
  assert.deepEqual([monday.startTime, monday.requiredMinutes, monday.halfDayMinutes], ['11:00', 360, 180])
  assert.equal((await call(admin, 'schedule/today?date=2026-12-14')).team[employee].startTime, '11:00')

  // Leave on someone's behalf, over HTTP: forEmployeeId and reason reach the server; an Admin or the person's manager may use them.
  let past = '', back = 100
  do past = new Date(Date.now() + 330 * 60000 - back++ * 86400000).toISOString().slice(0, 10)
  while ([0, 6].includes(new Date(past + 'T00:00:00Z').getUTCDay()))
  const asLeave = { workDate: past, leaveType: 'PAID', forEmployeeId: employee, reason: 'Told by phone' }
  const refused = (as: string, path: string, body?: unknown) => call(as, path, body).then(() => 'ok', (e: Error) => e.message)
  assert.match(await refused(employee, 'leave/requests', { ...asLeave, forEmployeeId: manager }), /403 admin_only/)
  assert.match(await refused(admin, 'leave/requests', { ...asLeave, reason: '' }), /400 reason_required/)
  assert.match(await refused(employee, `leave/requests?employeeId=${employee}`), /403 admin_only/)
  await call(manager, 'leave/requests', asLeave)
  const acting = async (as: string) => (await call(as, 'profile/acting')).people.map((p: any) => p.employeeId).sort()
  assert.deepEqual([await acting(admin), await acting(manager), await acting(employee)], [[manager, employee].sort(), [employee], []])
  const [made] = (await call(admin, `leave/requests?employeeId=${employee}`)).requests
  assert.deepEqual([made.workDate, made.status, made.decidedBy, made.decisionReason], [past, 'APPROVED', 'Person', 'Told by phone'])
  assert.equal((await call(admin, `leave/balance?employeeId=${employee}`)).balance.credit, 1)
  // Several picked days in one request, seen by the reporting manager only, then rolled back by the employee.
  const { calendar } = await call(employee, 'leave/balance')
  const month = Object.keys(calendar.paidLeft)[2]!
  const [p1, p2] = calendar.days.filter((d: any) => d.date.startsWith(month) && d.state === 'open').map((d: any) => d.date)
  const several = await call(employee, 'leave/requests', { note: 'Trip', days: [{ date: p1, leaveType: 'PAID' }, { date: p2, leaveType: 'UNPAID', portion: 'FIRST_HALF' }] })
  assert.deepEqual(several.days, [p1, p2])
  const queued = async (as: string) => (await call(as, 'leave/requests')).requests.filter((r: any) => r.batchId === several.batchId).length
  assert.deepEqual([await queued(manager), await queued(admin)], [2, 0])
  assert.match(await refused(manager, `leave/requests/${several.id}/cancel`, {}), /403 access_denied/)
  // `dates` reaches the server: one day goes first, then the rest.
  await call(employee, `leave/requests/${several.id}/cancel`, { dates: [p2] })
  assert.equal(await queued(manager), 1)
  await call(employee, `leave/requests/${several.id}/cancel`, {})
  assert.match(await refused(employee, `leave/requests/${several.id}/cancel`, {}), /409 request_cancelled/)
  // Corrections: an Admin filing for someone passes forEmployeeId and reason through the route; it lands approved and shows in the person scope.
  const filed = (await call(admin, 'corrections/requests', { reason: 'Kiosk was down', forEmployeeId: employee,
    days: [{ date: '2026-12-14', proposedIn: '2026-12-14T04:00:00Z' }] })).days[0]
  assert.deepEqual([filed.status, filed.employeeId, filed.overrideReason], ['APPROVED', employee, 'Kiosk was down'])
  assert.deepEqual((await call(admin, `corrections/requests?scope=person&employeeId=${employee}`)).days.map((d: any) => d.dayId), [filed.dayId])
  // The day's times for the form: own, or of someone one acts for.
  for (const [as, q] of [[employee, ''], [manager, '&employeeId=' + employee]] as const) {
    const { day } = await call(as, 'corrections/day?date=2026-12-14' + q)
    assert.deepEqual([day.in.recordedAt, day.out], ['2026-12-14T04:00:00.000Z', null])
  }
  assert.match(await refused(employee, 'corrections/day?date=2026-12-14&employeeId=' + manager), /403 access_denied/)
  // Admin access: given and taken away, both in the person's history; never one's own.
  await call(admin, `admin/employees/${manager}/promote`, {})
  assert.match(await refused(manager, `admin/employees/${manager}/demote`, {}), /403 access_denied/)
  await call(admin, `admin/employees/${manager}/demote`, {})
  assert.match(await refused(manager, 'admin/candidates'), /403 access_denied/)
  assert.deepEqual((await call(admin, 'employees-admin/' + manager)).history.map((h: any) => h.action).filter((a: string) => a.startsWith('admin.')), ['admin.revoke', 'admin.grant'])

  // Short leave never covers a late arrival after the fact. The employee works 11:00 to 17:00 (set above) and checked in at 11:45 on the
  // last weekday: their own short leave cannot start before that. Only an Admin applying for them can, and then the report drops the late.
  let lateDay = '', ago = 1
  do lateDay = new Date(Date.now() + 330 * 60000 - ago++ * 86400000).toISOString().slice(0, 10)
  while ([0, 6].includes(new Date(lateDay + 'T00:00:00Z').getUTCDay()))
  for (const [action, hhmm] of [['IN', '11:45'], ['OUT', '18:00']]) await pool.query(
    'INSERT INTO attendance_punches(punch_id,request_id,device_id,challenge_id,proof_digest,employee_id,site_id,action,recorded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [randomUUID(), randomUUID(), randomUUID(), randomUUID(), '0'.repeat(64), employee, site, action, `${lateDay}T${hhmm}:00+05:30`])
  const short = (shortStart: string, more: object = {}) => ({ workDate: lateDay, leaveType: 'SHORT', shortHours: 1, shortStart, note: 'Doctor', ...more })
  const lateThatDay = async () => (await call(employee, `reports/month?employeeId=${employee}&month=${lateDay.slice(0, 7)}`)).days.find((d: any) => d.date === lateDay).late
  assert.match(await refused(employee, 'leave/requests', short('11:00')), /409 short_before_check_in/)
  const own = await call(employee, 'leave/requests', short('12:00'))        // from after the check-in: allowed
  await call(employee, `leave/requests/${own.id}/cancel`, {})
  await call(employee, 'leave/requests', short('11:00', { workDate }))       // a coming day with no check-in yet: allowed from shift start
  assert.equal(await lateThatDay(), true)
  await call(admin, 'leave/requests', short('11:00', { note: '', forEmployeeId: employee, reason: 'Was with a client' }))
  assert.equal(await lateThatDay(), false)
})
