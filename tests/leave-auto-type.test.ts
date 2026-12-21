// PURPOSE: Check that picked leave days become paid first and unpaid after, month by month.
import test from 'node:test'
import assert from 'node:assert/strict'
import { autoTypes } from '../apps/web/app/leave/autoType.ts'

const types = (picks: Record<string, 'FULL' | 'FIRST_HALF' | 'SECOND_HALF'>, left: Record<string, number>) =>
  Object.entries(autoTypes(picks, left)).map(([d, t]) => d.slice(5) + ' ' + t).sort()

test('paid leave goes to the first day tapped, the rest are unpaid', () => {
  const left = { '2027-01': 1, '2027-02': 1, '2027-03': 0, '2027-04': 0.5 }
  assert.deepEqual(types({ '2027-01-12': 'FULL', '2027-01-11': 'FULL', '2027-01-13': 'FULL' }, left), ['01-11 UNPAID', '01-12 PAID', '01-13 UNPAID'])
  // Removing the paid day passes it on.
  assert.deepEqual(types({ '2027-01-11': 'FULL', '2027-01-13': 'FULL' }, left), ['01-11 PAID', '01-13 UNPAID'])
  // Every month has its own paid day.
  assert.deepEqual(types({ '2027-01-29': 'FULL', '2027-02-01': 'FULL', '2027-02-02': 'FULL', '2027-03-01': 'FULL' }, left), ['01-29 PAID', '02-01 PAID', '02-02 UNPAID', '03-01 UNPAID'])
  // Two halves share the paid day; a half before a full day gives way, or half a paid day would be stranded.
  assert.deepEqual(types({ '2027-01-11': 'FIRST_HALF', '2027-01-12': 'SECOND_HALF', '2027-01-13': 'FULL' }, left), ['01-11 PAID', '01-12 PAID', '01-13 UNPAID'])
  assert.deepEqual(types({ '2027-01-11': 'FIRST_HALF', '2027-01-12': 'FULL' }, left), ['01-11 UNPAID', '01-12 PAID'])
  // Half a paid day left: only a half day can use it.
  assert.deepEqual(types({ '2027-04-01': 'FULL', '2027-04-02': 'FIRST_HALF' }, left), ['04-01 UNPAID', '04-02 PAID'])
})
