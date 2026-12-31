// PURPOSE: Check how the days of one request are written, and how a week in a list is named.
import test from 'node:test'
import assert from 'node:assert/strict'
import { datesText, weekTitle } from '../apps/web/app/dates.ts'

const jan = (...days: number[]) => datesText(days.map(d => '2027-01-' + String(d).padStart(2, '0')))

test('days of a request: runs joined, a Sunday does not break one, the month named once', () => {
  assert.equal(jan(5), 'Tue, 5 Jan')
  assert.equal(jan(5, 6, 7, 8, 9), '5 – 9 Jan')
  assert.equal(jan(8, 9, 11, 12, 15), '8 – 12, 15 Jan')
  assert.equal(jan(15, 5, 5), '5, 15 Jan')
  // Tuesday to Thursday misses a working day.
  assert.equal(jan(5, 7), '5, 7 Jan')
  assert.equal(datesText(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-05']), '30 Dec – 1, 5 Jan')
  assert.equal(datesText(['2026-12-22', '2027-01-05']), '22 Dec, 5 Jan')
})
test('a week is named by its days, or "This week"', () => {
  assert.equal(weekTitle('2026-12-28', '2026-12-31', '2026-12-30'), 'This week')
  assert.equal(weekTitle('2026-12-21', '2026-12-27', '2026-12-30'), '21 to 27 Dec')
  assert.equal(weekTitle('2027-01-01', '2027-01-01', '2027-01-08'), '1 Jan')
})
