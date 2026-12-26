// PURPOSE: Verify roles and routing (reporting manager, default manager, nobody for themselves), notifications for every step, manager changes, and phone delivery.
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { jwtVerify } from 'jose'
import test from 'node:test'
import { startDatabase } from '../../tests/database.ts'
import { migrate } from '../../scripts/migrate.ts'
import { transaction } from '../../platform/db.ts'
import { AccessDeniedError, resolveAuthenticatedSubject } from '../access/access.ts'
import { listEmployees, updateEmployee } from '../access/employees.ts'
import { readTeam } from '../access/team.ts'
import { applyForPaidLeave, cancelLeave, decidePaidLeave, overrideLeave } from '../leave/leave.ts'
import { createCorrectionRequest, decideCorrectionDay } from '../corrections/corrections.ts'
import { allocateCredits, applyFieldRequest, decideFieldRequest, setFieldEnabled } from '../attendance/field.ts'
import { isWorkingDay } from '../schedule/schedule.ts'
import { addDevice, removeDevice } from './notifications.ts'
import { fcmSender, runPushPass } from './push.ts'
import { noticeLink, noticeText, type Notice } from './text.ts'

test('requests reach the right person, and everyone hears about it', async t => {
  const cluster = await startDatabase()
  const pg = await import('pg')
  const pool = new pg.default.Pool({ connectionString: cluster.url })
  t.after(async () => { await pool.end(); await cluster.stop() })
  await migrate(pool)
  const [emp, boss, next, head, admin] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()]
  for (const [id, name] of [[emp, 'Esha'], [boss, 'Manoj'], [next, 'Neha'], [head, 'Head'], [admin, 'Asha']]) {
    await pool.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)', [id, name])
    await pool.query("INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ('issuer',$1,$2)", [id, id])
  }
  await pool.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')", [admin])
  await pool.query("UPDATE access_companies SET default_manager_id=$1 WHERE code='ELT'", [head])
  const as = <T>(id: string, work: (db: any, actor: any) => Promise<T>) => transaction(async db => work(db, await resolveAuthenticatedSubject(db, { authProvider: 'issuer', authSubject: id, aal: 'aal1' })), pool)
  /** What still has to reach a person's phone, newest first. */
  const due = async (id: string) => (await pool.query(`SELECT n.topic,n.event,n.dates::text[] AS dates,p.display_name AS person FROM notifications n JOIN access_employees p ON p.id=n.person_id
    WHERE n.employee_id=$1 AND n.read_at IS NULL AND n.pushed_at IS NULL ORDER BY n.id DESC`, [id])).rows as Notice[]
  const said = async (id: string) => (await due(id)).map(n => noticeText(n).title)
  const clear = () => pool.query('DELETE FROM notifications')
  const manage = (managerId: string | null, who = emp) => as(admin, (db, a) => updateEmployee(db, a, who, { managerId }))
  const days: string[] = []
  await as(emp, async db => { for (let i = 2; days.length < 6; i++) { const d = new Date(Date.now() + 19800000 + i * 864e5).toISOString().slice(0, 10); if (await isWorkingDay(db, emp, d)) days.push(d) } })
  // The month's paid day is used up, so every request here is a plain unpaid one.
  await pool.query("INSERT INTO leave_balances(employee_id,month_start,credit,reserved,used) SELECT e.id,(date_trunc('month',now())+n*interval '1 month')::date,1,0,1 FROM access_employees e, generate_series(-1,2) n")
  const leave = (who: string, ...dates: string[]) => as(who, (db, a) => applyForPaidLeave(db, a, { note: 'Family', days: dates.map(date => ({ date, leaveType: 'UNPAID', portion: 'FULL' })) }))

  await t.test('the role follows the people', async () => {
    assert.deepEqual((({ role, manager }) => [role, manager])(await as(boss, readTeam)), ['EMPLOYEE', 'Head'])
    await manage(boss)
    const team = await as(boss, readTeam)
    assert.deepEqual([team.role, team.people.map(p => p.displayName)], ['MANAGER', ['Esha']])
    assert.equal((await as(emp, readTeam)).manager, 'Manoj')
    assert.deepEqual((await as(admin, (db, a) => listEmployees(db, a, {}))).employees.map(e => [e.displayName, e.role]),
      [['Asha', 'ADMIN'], ['Esha', null], ['Head', 'MANAGER'], ['Manoj', 'MANAGER'], ['Neha', null]])
    // A reporting manager is an Admin for their own people only; the people themselves see no list.
    assert.deepEqual((await as(boss, (db, a) => listEmployees(db, a, {}))).employees.map(e => e.displayName), ['Esha'])
    await assert.rejects(as(emp, (db, a) => listEmployees(db, a, {})), AccessDeniedError)
  })

  await t.test('a manager decides for their people, never for themselves: their own goes to the default manager', async () => {
    const { id } = await leave(emp, days[0]!, days[1]!)
    assert.deepEqual([await said(boss), await said(head), await said(admin)], [['Esha asked for leave'], [], []])
    assert.match(noticeText((await due(boss))[0]!).body, / and 1 more day$/)
    assert.equal((await as(boss, readTeam)).waiting, 1)
    await as(boss, (db, a) => decidePaidLeave(db, a, { id, decision: 'APPROVE', reason: '' }))
    assert.deepEqual([await said(boss), await said(emp)], [[], ['Your leave is approved']])
    await as(admin, (db, a) => overrideLeave(db, a, { id, decision: 'REJECT', reason: 'Audit' }))
    assert.deepEqual(await said(emp), ['Your leave is not approved', 'Your leave is approved'])

    const own = (await leave(boss, days[0]!)).id
    await assert.rejects(as(boss, (db, a) => decidePaidLeave(db, a, { id: own, decision: 'APPROVE', reason: 'me' })))
    assert.deepEqual([await said(head), await said(boss)], [['Manoj asked for leave'], []])
    const fix = await as(boss, (db, a) => createCorrectionRequest(db, a, { reason: 'Forgot', days: [{ date: '2026-03-09', proposedIn: '2026-03-09T04:00:00Z', proposedOut: null }] }))
    await assert.rejects(as(boss, (db, a) => decideCorrectionDay(db, a, fix[0]!.dayId, { decision: 'APPROVE', expectedRevision: 1, overrideReason: 'me' })))
    await as(admin, async (db, a) => { await setFieldEnabled(db, a, boss, { kind: 'WFH', enabled: true }); await allocateCredits(db, a, boss, { kind: 'WFH', amount: 2, reference: 'Mail' }) })
    const home = (await as(boss, (db, a) => applyFieldRequest(db, a, { kind: 'WFH', days: [{ date: days[3], portion: 'FULL' }], note: 'x' }))).id
    await assert.rejects(as(boss, (db, a) => decideFieldRequest(db, a, home, { decision: 'APPROVE' })))
    await as(head, (db, a) => decideFieldRequest(db, a, home, { decision: 'APPROVE' }))
    assert.ok((await said(boss)).includes('Your work from home is approved'))
  })

  await t.test('approved leave cancelled by the employee: the manager is told, not the employee', async () => {
    await clear()
    const { id } = await leave(emp, days[2]!, days[3]!)
    await as(boss, (db, a) => decidePaidLeave(db, a, { id, decision: 'APPROVE', reason: '' }))
    await clear()
    await as(emp, (db, a) => cancelLeave(db, a, id, [days[3]!]))
    assert.deepEqual([await said(boss), await said(emp), await said(admin)], [['Esha cancelled their leave'], [], []])
    assert.equal(noticeLink((await due(boss))[0]!), '/team')
    // Still pending: nothing to tell, the request just leaves the queue.
    const open = (await leave(emp, days[3]!)).id
    await clear()
    await as(emp, (db, a) => cancelLeave(db, a, open))
    assert.deepEqual(await said(boss), [])
    await as(emp, (db, a) => cancelLeave(db, a, id, [days[2]!]))
  })

  await t.test('changing the manager moves what waits, and tells only the new one', async () => {
    await clear()
    const { id } = await leave(emp, days[4]!)
    assert.deepEqual([await said(boss), await said(next)], [['Esha asked for leave'], []])
    await manage(next)
    assert.deepEqual([await said(boss), await said(next), await said(head)], [[], ['Esha asked for leave'], []])
    await assert.rejects(as(boss, (db, a) => decidePaidLeave(db, a, { id, decision: 'APPROVE', reason: '' })), AccessDeniedError)
    await manage(null)
    assert.deepEqual([await said(next), await said(head)], [[], ['Esha asked for leave']])
    await manage(next)
    await pool.query('UPDATE access_employees SET active=false WHERE id=$1', [next])
    assert.deepEqual(await said(head), ['Esha asked for leave'])
    await as(head, (db, a) => decidePaidLeave(db, a, { id, decision: 'APPROVE', reason: '' }))
    assert.deepEqual(await said(head), [])
  })

  await t.test('phones: one push per message, retried, dead phones forgotten', async () => {
    await clear()
    const phone = 'p'.repeat(40), old = 'o'.repeat(40)
    await as(boss, (db, a) => addDevice(db, a, phone))
    await as(emp, (db, a) => addDevice(db, a, phone)) // the phone changed hands
    await as(emp, (db, a) => addDevice(db, a, old))
    await assert.rejects(as(emp, (db, a) => addDevice(db, a, 'short')))
    await as(admin, (db, a) => applyForPaidLeave(db, a, { days: [{ date: days[5], leaveType: 'UNPAID', portion: 'FULL' }], forEmployeeId: emp, reason: 'Called in' }))
    const sent: string[] = []
    const work = <T>(fn: (tx: any) => Promise<T>) => transaction(fn, pool)
    assert.deepEqual(await runPushPass(async () => { throw new Error('down') }, work), { attempted: 1, published: 0, deferred: 1 })
    assert.equal((await runPushPass(async () => 'sent', work)).attempted, 0) // waits a minute
    await pool.query('UPDATE notifications SET next_attempt_at = now()')
    assert.equal((await runPushPass(async p => { sent.push(p.token[0] + ' ' + p.title + ' ' + p.link); return p.token === old ? 'gone' : 'sent' }, work)).published, 1)
    assert.deepEqual(sent.sort(), ['o Your leave is approved /leave', 'p Your leave is approved /leave'])
    assert.deepEqual((await pool.query('SELECT token FROM notification_devices')).rows, [{ token: phone }])
    assert.deepEqual(await said(emp), []) // sent once, never again
    assert.equal((await runPushPass(async () => 'sent', work)).attempted, 0)
    await as(emp, (db, a) => removeDevice(db, a, phone))
    assert.equal((await pool.query('SELECT 1 FROM notification_devices')).rows.length, 0)
    assert.equal(noticeLink({ topic: 'wfh', event: 'REQUEST' }), '/team')
  })
})

test('the Firebase request: one signed sign-in per pass, the message, and which refusals forget a phone', async t => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const account = { project_id: 'demo-project', client_email: 'push@demo.iam', private_key: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }) }
  let signIns = 0, reply = () => Response.json({ name: 'ok' }), last: any
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      signIns++
      const { payload } = await jwtVerify((init.body as URLSearchParams).get('assertion')!, keys.publicKey, { issuer: account.client_email, audience: url })
      assert.equal(payload.scope, 'https://www.googleapis.com/auth/firebase.messaging')
      return Response.json({ access_token: 'short-lived' })
    }
    last = { url, auth: new Headers(init.headers).get('authorization'), message: JSON.parse(String(init.body)).message }
    return reply()
  })
  const send = fcmSender(JSON.stringify(account)), push = { token: 'phone', title: 'Esha asked for leave', body: 'Wed, 6 Jan', link: '/team', tag: 'n7' }
  assert.deepEqual([await send(push), await send(push), signIns], ['sent', 'sent', 1])
  assert.deepEqual([last.url, last.auth], ['https://fcm.googleapis.com/v1/projects/demo-project/messages:send', 'Bearer short-lived'])
  assert.deepEqual(last.message, { token: 'phone', notification: { title: push.title, body: push.body }, data: { link: '/team' },
    android: { priority: 'HIGH', notification: { channel_id: 'requests', tag: 'n7', sound: 'default' } } })
  reply = () => Response.json({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }, { status: 404 })
  assert.equal(await send(push), 'gone')
  reply = () => Response.json({ error: { status: 'NOT_FOUND' } }, { status: 404 })
  await assert.rejects(send(push))
})
