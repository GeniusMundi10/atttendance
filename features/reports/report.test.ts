// PURPOSE: Check the monthly report card's policy rules (statuses, late and short-hours deductions, leave) without a database.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildMonth, type ApprovedLeave } from './report.ts'
import type { EffectiveDay } from '../corrections/corrections.ts'
import type { ScheduleDay } from '../schedule/schedule.ts'

const SHIFT = 'general'
// June 2026: the 1st is a Monday, Sundays are weekly offs, the 15th a holiday and the 26th a restricted holiday.
function schedule(): ScheduleDay[] {
  return Array.from({ length: 30 }, (_, i) => {
    const date = `2026-06-${String(i + 1).padStart(2, '0')}`
    const sunday = new Date(date + 'T00:00:00Z').getUTCDay() === 0
    const kind = date === '2026-06-15' ? 'HOLIDAY' : sunday ? 'WEEKLY_OFF' : 'WORKING'
    return { date, kind, weeklyOff: sunday, holidayName: kind === 'HOLIDAY' ? 'Holiday' : null,
      restrictedHoliday: date === '2026-06-26' ? 'Moharram' : null, siteId: null, shiftId: SHIFT, shiftName: 'General Shift',
      startTime: '09:30', requiredMinutes: 540, halfDayMinutes: 270 }
  })
}
const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`).toISOString()
const punch = (date: string, inT: string | null, outT: string | null): EffectiveDay => ({ date,
  in: inT ? { recordedAt: at(date, inT), source: 'PUNCH', punchId: 'p' } : null,
  out: outT ? { recordedAt: at(date, outT), source: 'PUNCH', punchId: 'p' } : null })

// Leave that is not a short leave, or where when and by whom it was applied does not matter.
const plain = { appliedAt: null, byAdmin: false }

test('short leave excuses a late check-in only when it covers shift start and was applied beforehand, or an Admin filed it', () => {
  const before = at('2026-05-30', '12:00'), after = at('2026-06-02', '10:00')
  const run = (shortStart: string | null, inT: string, appliedAt: string | null = before, byAdmin = false) => {
    const leave: ApprovedLeave[] = [{ workDate: '2026-06-01', leaveType: 'SHORT', portion: 'FULL', shortHours: 2, shortStart, appliedAt, byAdmin }]
    const { days, totals } = buildMonth('2026-06', '2026-06-22', schedule(), [punch('2026-06-01', inT, '20:45')], leave, new Map([[SHIFT, 10]]))
    return { ...days[0]!, lateCount: totals.lateCount }
  }
  assert.equal(run('09:30', '11:30').late, false)   // applied beforehand, starts at shift start: excused within its hours
  assert.equal(run('09:30', '11:45').late, true)    // beyond its hours (9:30 + grace + 2 h = 11:40)
  assert.equal(run('14:00', '11:30').late, true)    // mid-day: does not excuse a late check-in
  assert.equal(run('14:00', '11:30').workedMinutes, 555) // punched time stays raw; the 2 h count towards worked time
  assert.equal(run(null, '11:30').late, false)      // older request without a time, applied beforehand
  // Applied after punching in late: the day stays late and counts, though the 2 h still add to worked time (9 h 15 + 2 h: a full day).
  assert.deepEqual([run('09:30', '11:30', after).late, run('09:30', '11:30', after).lateCount, run('09:30', '11:30', after).status], [true, 1, 'PRESENT'])
  assert.equal(run(null, '11:30', after).late, true)
  assert.equal(run('09:30', '11:30', at('2026-06-01', '11:30')).late, true) // applied at the moment of check-in: not beforehand
  assert.equal(run('09:30', '11:30', null).late, true)                      // no applied time known
  // Only an Admin excuses a late after the fact, by filing the short leave for the person; it must still cover the shift start.
  assert.deepEqual([run('09:30', '11:30', after, true).late, run('09:30', '11:30', after, true).lateCount], [false, 0])
  assert.equal(run('14:00', '11:30', after, true).late, true)
})

test('a half absent day is not late as well', () => {
  const run = (inT: string, outT: string, leave: ApprovedLeave[] = []) => { const r = buildMonth('2026-06', '2026-06-22', schedule().slice(0, 1), [punch('2026-06-01', inT, outT)], leave, new Map([[SHIFT, 10]])); return [r.days[0]!.status, r.totals.lateCount, r.totals.totalAbsentDays] }
  assert.deepEqual(run('14:00', '18:20'), ['HALF_DAY', 0, 0.5])  // first half missed
  assert.deepEqual(run('10:30', '14:00'), ['HALF_DAY', 0, 0.5])  // late in, second half missed
  assert.deepEqual(run('10:30', '19:30'), ['PRESENT', 1, 0])     // late, nothing absent
  const half: ApprovedLeave[] = [{ workDate: '2026-06-01', leaveType: 'PAID', portion: 'SECOND_HALF', shortHours: null, shortStart: null, ...plain }]
  assert.deepEqual(run('10:30', '13:00', half), ['HALF_PAID_LEAVE', 0, 0.5])
  assert.deepEqual(run('10:30', '15:00', half), ['HALF_PAID_LEAVE', 1, 0])
})

test('late and worked hours follow the person\'s own timings, not 9:30', () => {
  // Jitesh works 11:00 to 17:00: a 6 h day, 3 h for a half day. Grace stays the shift's 10 minutes.
  const own = (): ScheduleDay[] => schedule().map(d => ({ ...d, startTime: '11:00', requiredMinutes: 360, halfDayMinutes: 180 }))
  const run = (days: ScheduleDay[], inT: string, outT: string | null) => buildMonth('2026-06', '2026-06-22', days, [punch('2026-06-01', inT, outT)], [], new Map([[SHIFT, 10]])).days[0]!
  assert.deepEqual([run(own(), '11:00', '17:00').late, run(own(), '11:00', '17:00').status], [false, 'PRESENT']) // on time, full day
  assert.equal(run(own(), '11:10', '17:10').late, false)  // within grace
  assert.equal(run(own(), '11:11', '17:11').late, true)   // after start + grace
  assert.equal(run(own(), '10:30', '16:30').late, false)  // early is never late
  assert.equal(run(own(), '11:00', '13:30').status, 'HALF_DAY')     // 2.5 h < 3 h
  assert.equal(run(own(), '11:00', '15:00').status, 'SHORT_HOURS')  // 4 h: more than half, less than 6 h
  // The same punches under the general 9:30 shift: 11:00 is late and 6 h is short.
  assert.deepEqual([run(schedule(), '11:00', '17:00').late, run(schedule(), '11:00', '17:00').status], [true, 'SHORT_HOURS'])
})

test('monthly report applies the attendance and leave policy', () => {
  const effective = [
    punch('2026-06-01', '09:30', '18:30'),           // 9 h, on time (grace 10 min)
    punch('2026-06-02', '09:40', '18:45'),           // 9:40 is within grace: not late
    ...['03', '04', '05', '06'].map(d => punch(`2026-06-${d}`, '09:45', '18:45')), // 4 lates, 9 h each
    ...['08', '09', '10', '11'].map(d => punch(`2026-06-${d}`, '09:30', '17:30')), // 4 short-hours days (8 h)
    punch('2026-06-12', '09:30', '13:00'),           // 3.5 h: half day
    punch('2026-06-13', '09:30', null),              // missed punch
    punch('2026-06-16', '11:30', '18:30'),           // 7 h + 2 h short leave: on time and full
    punch('2026-06-17', '14:00', '18:30'),           // morning half paid leave, 4.5 h in the afternoon
    punch('2026-06-14', '10:00', '14:00'),           // worked on a Sunday: still a weekly off
  ]
  const leave: ApprovedLeave[] = [
    { workDate: '2026-06-16', leaveType: 'SHORT', portion: 'FULL', shortHours: 2, shortStart: null, appliedAt: at('2026-06-15', '18:00'), byAdmin: false }, // applied the day before
    { workDate: '2026-06-17', leaveType: 'PAID', portion: 'FIRST_HALF', shortHours: null, shortStart: null, ...plain },
    { workDate: '2026-06-18', leaveType: 'UNPAID', portion: 'FULL', shortHours: null, shortStart: null, ...plain },
    { workDate: '2026-06-19', leaveType: 'UNPAID', portion: 'SECOND_HALF', shortHours: null, shortStart: null, ...plain }, // and no punches: both halves absent
    { workDate: '2026-06-26', leaveType: 'OPTIONAL', portion: 'FULL', shortHours: null, shortStart: null, ...plain },
  ]
  const { days, totals } = buildMonth('2026-06', '2026-06-22', schedule(), effective, leave, new Map([[SHIFT, 10]]))
  const s = (d: string) => days.find(x => x.date === `2026-06-${d}`)!
  assert.equal(s('01').status, 'PRESENT'); assert.equal(s('02').late, false)
  assert.equal(s('03').late, true); assert.equal(s('08').status, 'SHORT_HOURS')
  assert.equal(s('12').status, 'HALF_DAY'); assert.equal(s('12').absentDays, 0.5)
  assert.equal(s('13').status, 'MISSED_PUNCH'); assert.equal(s('13').absentDays, 1)
  assert.equal(s('14').status, 'WEEKLY_OFF'); assert.equal(s('15').status, 'HOLIDAY')
  assert.deepEqual([s('16').status, s('16').late], ['PRESENT', false])
  assert.deepEqual([s('17').status, s('17').late, s('17').absentDays], ['HALF_PAID_LEAVE', false, 0])
  assert.deepEqual([s('18').status, s('18').absentDays], ['UNPAID_LEAVE', 1])
  assert.deepEqual([s('19').status, s('19').absentDays], ['HALF_UNPAID_LEAVE', 1])
  assert.equal(s('20').status, 'ABSENT')
  assert.equal(s('22').status, 'TODAY'); assert.equal(s('23').status, 'UPCOMING')
  assert.equal(s('26').status, 'OPTIONAL_HOLIDAY')
  assert.equal(totals.lateCount, 4); assert.equal(totals.lateDeduction, 0.25)          // 4 lates: one beyond the free three
  assert.equal(totals.shortHoursDays, 4); assert.equal(totals.shortHoursDeduction, 0.25) // separate allowance of three
  // Absent: 12th 0.5, 13th 1, 18th 1, 19th 1, 20th 1, plus 0.5 in deductions.
  assert.equal(totals.totalAbsentDays, 5)
  assert.equal(totals.payableDays, 25)
  assert.equal(totals.weeklyOffs, 4); assert.equal(totals.holidays, 1); assert.equal(totals.paidLeave, 0.5)
})

test('two half days on one date make a full day of leave; a cancelled day without punches is absent', () => {
  const half = (leaveType: 'PAID' | 'UNPAID', portion: 'FIRST_HALF' | 'SECOND_HALF', d: string): ApprovedLeave => ({ workDate: '2026-06-' + d, leaveType, portion, shortHours: null, shortStart: null, ...plain })
  const leave = [half('PAID', 'FIRST_HALF', '01'), half('PAID', 'SECOND_HALF', '01'), half('UNPAID', 'SECOND_HALF', '02'), half('UNPAID', 'FIRST_HALF', '02'),
    half('PAID', 'FIRST_HALF', '03'), half('UNPAID', 'SECOND_HALF', '03')]
  const { days, totals } = buildMonth('2026-06', '2026-06-04', schedule(), [], leave, new Map())
  assert.deepEqual(days.slice(0, 3).map(d => [d.status, d.absentDays]), [['PAID_LEAVE', 0], ['UNPAID_LEAVE', 1], ['MIXED_LEAVE', 0.5]])
  assert.deepEqual([totals.paidLeave, totals.unpaidLeave, totals.totalAbsentDays], [1.5, 1.5, 1.5])
  // Cancelled leave never reaches the report, so without punches the day is simply absent.
  assert.deepEqual(buildMonth('2026-06', '2026-06-04', schedule(), [], [], new Map()).days.slice(0, 3).map(d => d.status), ['ABSENT', 'ABSENT', 'ABSENT'])
})

test('report queries: own month with punches, a correction and leave; team totals for HR only', {
  skip: !process.env.REPORTS_TEST_DATABASE_URL && 'Set REPORTS_TEST_DATABASE_URL for PostgreSQL test',
}, async () => {
  const { randomUUID } = await import('node:crypto')
  const { readFile } = await import('node:fs/promises')
  const { fileURLToPath } = await import('node:url')
  const { resolveAuthenticatedSubject, AccessDeniedError } = await import('../access/access.ts')
  const { readMonthReport, readTeamMonth } = await import('./report.ts')
  const pg = await import('pg')
  const read = (p: string) => readFile(fileURLToPath(new URL(p, import.meta.url)), 'utf8')
  const schema = 'report_test_' + randomUUID().replaceAll('-', '')
  const db = new pg.default.Client({ connectionString: process.env.REPORTS_TEST_DATABASE_URL })
  await db.connect()
  try {
    await db.query(`CREATE SCHEMA "${schema}"`)
    await db.query(`SET search_path TO "${schema}"`)
    for (const f of ['access/migrations/001_access', 'access/migrations/002_employee_code', 'access/migrations/003_signup_requests', 'access/migrations/008_joined_on', 'access/migrations/009_company', 'access/migrations/011_default_manager',
      'attendance/migrations/001_punches', 'corrections/migrations/001_corrections', 'leave/migrations/001_paid_leave',
      'leave/migrations/002_leave_type', 'leave/migrations/003_policy', 'leave/migrations/004_leave_more', 'leave/migrations/005_short_leave_halves', 'schedule/migrations/001_schedule',
      'schedule/migrations/003_grace', 'schedule/migrations/005_policy_day', 'schedule/migrations/006_employee_timings']) await db.query(await read(`../${f}.sql`))
    const [emp, hr, device, site] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
    await db.query('INSERT INTO access_sites(id,name) VALUES ($1,$2)', [site, 'Office'])
    for (const [id, name] of [[emp, 'Asha'], [hr, 'Hema']]) {
      await db.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)', [id, name])
      await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)', ['issuer', id, id])
    }
    await db.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'HR')", [hr])
    const as = (id: string, aal = 'aal1') => resolveAuthenticatedSubject(db, { authProvider: 'issuer', authSubject: id, aal })
    // 2026-06-01 (Monday): 9:45 in (late), no out, fixed by an approved correction to 18:45. 2026-06-02: paid leave.
    await db.query(`INSERT INTO attendance_punches(punch_id,request_id,device_id,challenge_id,proof_digest,employee_id,site_id,action,recorded_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'IN','2026-06-01T04:15:00Z')`, [randomUUID(), randomUUID(), device, randomUUID(), '0'.repeat(64), emp, site])
    const req = randomUUID()
    await db.query('INSERT INTO correction_requests(request_id,employee_id,reason) VALUES ($1,$2,$3)', [req, emp, 'Forgot'])
    await db.query(`INSERT INTO correction_days(day_id,request_id,employee_id,work_date,proposed_out_at,status,decided_by,decision_reason,decided_at)
      VALUES ($1,$2,$3,'2026-06-01','2026-06-01T13:15:00Z','APPROVED',$4,'Checked',now())`, [randomUUID(), req, emp, hr])
    await db.query(`INSERT INTO leave_balances(employee_id,month_start) VALUES ($1,'2026-06-01')`, [emp])
    await db.query(`INSERT INTO leave_work_dates(employee_id,work_date) VALUES ($1,'2026-06-02')`, [emp])
    await db.query(`INSERT INTO leave_requests(id,employee_id,month_start,work_date,status,note) VALUES ($1,$2,'2026-06-01','2026-06-02','APPROVED','x')`, [randomUUID(), emp])
    // 2026-06-03 and 04: 11:30 in, with a 2 h short leave starting 09:30 (stored short_start). Applied the day before (the 3rd) it
    // excuses the late; applied afterwards (the 4th: created_at is now) it does not.
    for (const [day, applied] of [['2026-06-03', '2026-06-02T12:00:00Z'], ['2026-06-04', null]]) {
      await db.query(`INSERT INTO attendance_punches(punch_id,request_id,device_id,challenge_id,proof_digest,employee_id,site_id,action,recorded_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'IN',($8 || 'T06:00:00Z')::timestamptz)`, [randomUUID(), randomUUID(), device, randomUUID(), '0'.repeat(64), emp, site, day])
      await db.query('INSERT INTO leave_work_dates(employee_id,work_date) VALUES ($1,$2)', [emp, day])
      await db.query(`INSERT INTO leave_requests(id,employee_id,month_start,work_date,status,note,leave_type,short_hours,short_start,created_at)
        VALUES ($1,$2,'2026-06-01',$3,'APPROVED','x','SHORT',2,'09:30',COALESCE($4::timestamptz,now()))`, [randomUUID(), emp, day, applied])
    }

    const mine = await readMonthReport(db, await as(emp), { employeeId: emp, month: '2026-06' })
    const d1 = mine.days.find(d => d.date === '2026-06-01')!
    assert.deepEqual([d1.status, d1.late, d1.workedMinutes], ['PRESENT', true, 540])
    assert.equal(mine.days.find(d => d.date === '2026-06-02')!.status, 'PAID_LEAVE')
    assert.equal(mine.days.find(d => d.date === '2026-06-03')!.late, false)
    assert.equal(mine.days.find(d => d.date === '2026-06-04')!.late, true)
    assert.equal(mine.days.length, 30)
    // Punches as recorded, untouched by the correction on the 1st.
    assert.deepEqual(mine.punches.filter(p => p.at > '2026-06-02').map(p => p.action + ' ' + p.at), ['IN 2026-06-03T06:00:00.000Z', 'IN 2026-06-04T06:00:00.000Z'])
    await assert.rejects(readMonthReport(db, await as(emp), { employeeId: hr, month: '2026-06' }), AccessDeniedError)
    await assert.rejects(readMonthReport(db, await as(emp), { employeeId: emp, month: '2026-13' }), (e: unknown) => (e as { code?: string }).code === 'invalid_month')
    assert.equal((await readTeamMonth(db, await as(emp), { month: '2026-06' })).length, 1)
    const team = await readTeamMonth(db, await as(hr, 'aal2'), { month: '2026-06' })
    assert.deepEqual(team.map(r => r.displayName), ['Asha', 'Hema'])
    assert.equal(team[0]!.totals.lateCount, 2)   // the 1st, and the 4th whose short leave came after the check-in
  } finally {
    await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {})
    await db.end()
  }
})

test('every full month is paid on 30 days, whatever its length', () => {
  const none = new Map([[SHIFT, 10]])
  for (const month of ['2026-02', '2026-06', '2026-12']) {
    const { totals } = buildMonth(month, month + '-01', [], [], [], none)
    assert.equal(totals.calendarDays, 30)
    assert.equal(totals.payableDays, 30)
  }
  assert.equal(buildMonth('2026-12', '2026-12-01', [], [], [], none, '2026-12-02').totals.payableDays, 30)
  assert.equal(buildMonth('2026-12', '2026-12-01', [], [], [], none, '2026-12-31').totals.payableDays, 1)
})

test('nothing counts before the joining date, and payable days start from it', () => {
  // Joined on Thursday 18 June: the 1st–17th are not absent, and payable days are the 13 days from the 18th.
  const { days, totals } = buildMonth('2026-06', '2026-06-22', schedule(), [punch('2026-06-18', '09:25', '18:40')], [], new Map([[SHIFT, 10]]), '2026-06-18')
  assert.equal(days.find(d => d.date === '2026-06-10')!.status, 'NOT_JOINED')
  assert.equal(days.find(d => d.date === '2026-06-18')!.status, 'PRESENT')
  assert.equal(totals.calendarDays, 13)
  assert.equal(totals.absent, 2)               // Fri 19th and Sat 20th; Sunday 21st is off and the 22nd is today
  assert.equal(totals.payableDays, 13 - totals.totalAbsentDays)
  // Joining after the month: nothing payable.
  assert.equal(buildMonth('2026-06', '2026-06-22', schedule(), [], [], new Map([[SHIFT, 10]]), '2026-07-01').totals.payableDays, 0)
})
