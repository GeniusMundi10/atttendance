// PURPOSE: Check the Admin digest groups people correctly around the 9:30 start, the grace minutes, leave and Sundays.
import assert from 'node:assert/strict'
import test from 'node:test'
import { digest } from '../apps/web/app/admin/digest.ts'

const people = ['a', 'b', 'c', 'd', 'e'].map(id => ({ employeeId: id, displayName: 'Person ' + id }))
const punch = (id: string, istTime: string) => ({ [id]: { days: [{ date: '2026-12-07', in: { recordedAt: `2026-12-07T${istTime}:00+05:30`, source: 'PUNCH' as const }, out: null }] } })
const attendance = { ...punch('a', '09:40'), ...punch('b', '09:41'), ...punch('c', '09:10') }

test('grace ends at 9:40 and leave covers only people who did not punch', () => {
  const { off, groups } = digest(people, attendance, new Set(['d', 'c']), '2026-12-07')
  assert.equal(off, false)
  assert.deepEqual(groups.in.map(r => r.employeeId), ['c', 'a']) // 9:40 is still on time
  assert.deepEqual(groups.late.map(r => [r.employeeId, r.minutesLate]), [['b', 11]])
  assert.deepEqual(groups.leave.map(r => r.employeeId), ['d'])
  assert.deepEqual(groups.notin.map(r => r.employeeId), ['e'])
})

test('Sunday is a weekly off, so nobody is listed', () => {
  const { off, groups } = digest(people, null, new Set(), '2026-12-06')
  assert.equal(off, true)
  assert.equal(Object.values(groups).flat().length, 0)
})
