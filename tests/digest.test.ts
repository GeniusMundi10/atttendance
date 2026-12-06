// PURPOSE: Check the Admin digest groups people by their own shift start, grace, leave and non-working days.
import assert from 'node:assert/strict'
import test from 'node:test'
import { digest } from '../apps/web/app/admin/digest.ts'

const people = ['a', 'b', 'c', 'd', 'e'].map(id => ({ employeeId: id, displayName: 'Person ' + id }))
const punch = (id: string, istTime: string) => ({ [id]: { days: [{ date: '2026-12-07', in: { recordedAt: `2026-12-07T${istTime}:00+05:30`, source: 'PUNCH' as const }, out: null }] } })
const attendance = { ...punch('a', '09:40'), ...punch('b', '09:41'), ...punch('c', '09:10') }
const work = (graceMinutes = 10, startTime = '09:30') => ({ kind: 'WORKING' as const, startTime, graceMinutes })
const team = Object.fromEntries(people.map(p => [p.employeeId, work()]))

test('grace ends at 9:40 and leave covers only people who did not punch', () => {
  const { off, groups } = digest(people, attendance, new Set(['d', 'c']), '2026-12-07', team)
  assert.equal(off, false)
  assert.deepEqual(groups.in.map(r => r.employeeId), ['c', 'a']) // 9:40 is still on time
  assert.deepEqual(groups.late.map(r => [r.employeeId, r.minutesLate]), [['b', 11]])
  assert.deepEqual(groups.leave.map(r => r.employeeId), ['d'])
  assert.deepEqual(groups.notin.map(r => r.employeeId), ['e'])
})

test('each person is measured from their own start time', () => {
  const { groups } = digest(people, attendance, new Set(), '2026-12-07', { ...team, a: work(10, '09:00'), b: work(10, '10:00') })
  assert.deepEqual(groups.late.map(r => [r.employeeId, r.minutesLate]), [['a', 40]])
  assert.ok(groups.in.some(r => r.employeeId === 'b' && r.minutesLate === 0))
})

test('grace 0 flags 9:40 late, grace 10 does not', () => {
  assert.deepEqual(digest(people, attendance, new Set(), '2026-12-07', { ...team, a: work(0) }).groups.late.map(r => r.employeeId), ['a', 'b'])
  assert.deepEqual(digest(people, attendance, new Set(), '2026-12-07', team).groups.late.map(r => r.employeeId), ['b'])
})

test('a holiday or weekly-off person is left out of every group', () => {
  const { groups } = digest(people, attendance, new Set(['d']), '2026-12-07', { ...team, a: { kind: 'HOLIDAY', startTime: '09:30', graceMinutes: 10 }, d: { kind: 'WEEKLY_OFF', startTime: '09:30', graceMinutes: 10 } })
  const ids = Object.values(groups).flat().map(r => r.employeeId)
  assert.ok(!ids.includes('a') && !ids.includes('d'))
  assert.equal(ids.length, 3)
})

test('nobody working means off', () => {
  const off = Object.fromEntries(people.map(p => [p.employeeId, { kind: 'WEEKLY_OFF' as const, startTime: '09:30', graceMinutes: 10 }]))
  const result = digest(people, null, new Set(), '2026-12-06', off)
  assert.equal(result.off, true)
  assert.equal(Object.values(result.groups).flat().length, 0)
})
