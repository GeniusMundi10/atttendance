// PURPOSE: Check how History draws each kind of day (words, bar, shares) and which fix it offers.
import test from 'node:test'
import assert from 'node:assert/strict'
import { dayFix, dayShape, leaveText, monthMarks, offParts } from '../features/reports/day-shape.ts'
import { buildMonth, type ApprovedLeave } from '../features/reports/report.ts'

const at = (hhmm: string) => new Date(`2026-06-01T${hhmm}:00+05:30`).toISOString()
type L = Partial<ApprovedLeave>
/** One day (Mon 1 June, 9:30 shift, 9 h, 10 min grace) through the real report rules, then drawn. */
function day(inT: string | null, outT: string | null, leaves: L[] = [], pending: L[] = []) {
  const punch = (t: string | null) => t ? { recordedAt: at(t), source: 'PUNCH' as const, punchId: 'p' } : null
  const leave = (l: L): ApprovedLeave => ({ workDate: '2026-06-01', leaveType: 'PAID', portion: 'FULL', shortHours: null, shortStart: null, appliedAt: null, byAdmin: false, ...l })
  const d = buildMonth('2026-06', '2026-06-20', [{ date: '2026-06-01', kind: 'WORKING', weeklyOff: false, holidayName: null, restrictedHoliday: null, siteId: null, shiftId: 's', shiftName: 'General', startTime: '09:30', requiredMinutes: 540, halfDayMinutes: 270 }],
    [{ date: '2026-06-01', in: punch(inT), out: punch(outT) }], leaves.map(leave), new Map([['s', 10]])).days[0]!
  for (const l of pending.map(leave)) d.leaves.push({ type: l.leaveType, portion: l.portion, hours: l.shortHours, start: l.shortStart, pending: true })
  return d
}
const bar = (d: ReturnType<typeof day>) => dayShape(d).parts.map(p => `${p.kind} ${Math.round(p.from)}-${Math.round(p.to)}`)
const fix = (d: ReturnType<typeof day>, shortUsed = 0) => dayFix(d, { leaveFrom: '2026-05-01', shortUsed }).main

test('each kind of day has its own words and bar', () => {
  const cases: [ReturnType<typeof day>, string, string[]][] = [
    [day('09:30', '18:30'), 'Full day', ['work 0-100']],
    [day('09:00', '18:00'), 'Full day', ['work 0-100']], // early in, early out, 9 h: nothing missing
    [day('10:45', '19:50'), 'Late 1h 15m', ['work 14-100']],
    [day('09:30', '17:15'), 'Left 1h 15m early', ['work 0-86']],
    [day('10:30', '17:30'), 'Late 1h · left 1h early', ['work 11-89']],
    [day('09:30', '13:10'), 'Half day', ['work 0-41']],
    [day('14:30', '18:30'), 'Half day', ['work 56-100']],
    [day('09:28', null), 'No check-out', ['work 0-4']],
    [day(null, null), 'Absent', []],
    [day(null, null, [{}]), 'Paid leave', ['paid 0-100']],
    [day(null, null, [{ leaveType: 'UNPAID' }]), 'Unpaid leave', ['unpaid 0-100']],
    [day(null, null, [{ portion: 'FIRST_HALF' }, { leaveType: 'UNPAID', portion: 'SECOND_HALF' }]), 'Half paid · half unpaid', ['paid 0-50', 'unpaid 50-100']],
    [day('14:00', '18:35', [{ portion: 'FIRST_HALF' }]), 'Half paid leave', ['paid 0-50', 'work 50-100']],
    [day('09:30', '14:05', [{ leaveType: 'UNPAID', portion: 'SECOND_HALF' }]), 'Half unpaid leave', ['unpaid 50-100', 'work 0-50']],
    [day('10:15', '14:45', [{ portion: 'SECOND_HALF' }]), 'Half paid leave · late 45m', ['paid 50-100', 'work 8-50']], // it counts towards the late cut
    [day(null, null, [{ portion: 'FIRST_HALF' }]), 'Half paid leave', ['paid 0-50']],
    [day('11:00', '18:30', [{ leaveType: 'SHORT', shortHours: 1.5, shortStart: '09:30', appliedAt: at('08:00') }]), 'Short leave 1h 30m', ['work 17-100', 'paid 0-17']], // applied before check-in
    [day('11:00', '18:30', [{ leaveType: 'SHORT', shortHours: 1.5, shortStart: '09:30', appliedAt: at('11:30') }]), 'Late 1h 30m', ['work 17-100', 'paid 0-17']], // applied afterwards: the day stays late
    [day('09:30', '17:00', [{ leaveType: 'SHORT', shortHours: 1.5, shortStart: '17:00' }]), 'Short leave 1h 30m', ['work 0-100', 'paid 83-100']],
    [day('09:30', '17:00', [], [{ leaveType: 'SHORT', shortHours: 1.5, shortStart: '17:00' }]), 'Left 1h 30m early', ['work 0-83', 'wait 83-100']],
  ]
  for (const [d, label, parts] of cases) {
    const s = dayShape(d)
    assert.equal(s.label, label); assert.deepEqual(bar(d), parts, label)
    assert.equal(s.worked + s.leave + s.absent, 1, label)
    // The words the owner settled: a half day is never "half absent", there is no "short day", and times are regularized, not fixed or corrected.
    assert.doesNotMatch(s.label + ' ' + s.why, /half absent|half a day|short (by|day)|correct|\bfix/i)
  }
})

test('the button covers the gap with short leave, or offers a half day when it cannot', () => {
  assert.deepEqual(fix(day('09:30', '17:15')), { text: 'Cover 5:15 pm to 6:30 pm with short leave', href: '/leave?date=2026-06-01&type=SHORT&start=17%3A15&end=18%3A30' })
  assert.equal(fix(day('10:45', '19:50')), null) // late: short leave never covers it
  assert.equal(fix(day('10:30', '17:30'))!.text, 'Cover 5:30 pm to 6:30 pm with short leave') // late and left early: only the time after check-out
  assert.equal(fix(day('12:00', '18:30'))!.text, 'Apply leave for first half') // 2.5 h: over the 2 h limit
  assert.equal(fix(day('09:30', '17:15'), 420)!.text, 'Apply leave for second half') // 7 of the month's 8 h used
  assert.equal(fix(day('09:30', '13:10'))!.text, 'Apply leave for second half')
  assert.equal(fix(day(null, null))!.text, 'Apply leave')
  assert.equal(fix(day('09:28', null))!.href, '/corrections?date=2026-06-01&in=09%3A28&out=')
  assert.equal(fix(day('09:30', '18:30')), null)
  // An approved work from home day: missing times are regularized, anything else is left alone.
  const away = (d: ReturnType<typeof day>) => dayFix(d, { leaveFrom: '2026-05-01', shortUsed: 0, away: true }).main
  assert.deepEqual(away(day(null, null)), { text: 'Regularize this day', href: '/corrections?date=2026-06-01&in=&out=' })
  assert.equal(away(day('09:28', null))!.text, 'Regularize this day')
  assert.equal(away(day('09:30', '13:10')), null)
  assert.equal(fix(day(null, null, [{ portion: 'FIRST_HALF' }]))!.text, 'Apply leave for second half')
  assert.equal(dayFix(day(null, null), { leaveFrom: '2026-06-02', shortUsed: 0 }).main, null) // too old for leave
  // What the button files really clears the day under the report's own rules.
  assert.equal(day('10:45', '18:30', [{ leaveType: 'SHORT', shortHours: 1.25, shortStart: '09:30', appliedAt: at('09:00') }]).late, false) // applied beforehand
  assert.equal(day('10:45', '18:30', [{ leaveType: 'SHORT', shortHours: 1.25, shortStart: '09:30', appliedAt: at('11:00') }]).late, true)  // after check-in: stays late
  assert.equal(day('10:45', '18:30', [{ leaveType: 'SHORT', shortHours: 1.25, shortStart: '09:30', byAdmin: true }]).late, false)             // filed for the person
  assert.equal(day('09:30', '17:15', [{ leaveType: 'SHORT', shortHours: 1.25, shortStart: '17:15' }]).status, 'PRESENT')
})

test('a month strip marks work, leave, absence and days off, and adds up the shares', () => {
  const days = [day('09:30', '18:30'), day(null, null), day('14:00', '18:35', [{ portion: 'FIRST_HALF' }]), day('09:30', '13:10'), { ...day(null, null), status: 'WEEKLY_OFF' as const }, { ...day(null, null, [{}]), date: '2026-06-09' }]
  assert.deepEqual(monthMarks(days, '2026-06-08'), { strip: [[100, 0, 0], [0, 0, 0], [50, 50, 0], [41, 0, 0], null, null], worked: 2, leave: 0.5, absent: 1.5 })
})

test('leave in words, and work on a day off', () => {
  const words = (l: L) => leaveText(day(null, null, [l]).leaves[0]!)
  assert.equal(words({ leaveType: 'SHORT', shortHours: 7 / 6, shortStart: '17:20' }), 'Short leave, 5:20 pm to 6:30 pm')
  assert.equal(words({ leaveType: 'SHORT', shortHours: 1.5 }), 'Short leave 1h 30m')
  assert.equal(words({ portion: 'SECOND_HALF' }), 'Paid leave, second half')
  assert.equal(words({ leaveType: 'UNPAID' }), 'Leave without pay')
  assert.deepEqual(offParts(day('09:30', '14:00')), [{ kind: 'work', from: 0, to: 50 }])
  assert.deepEqual(offParts(day('09:30', null)), [])
})
