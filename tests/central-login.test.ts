// PURPOSE: Check that the website's sign-in follows AdminFlow's answer, and on which addresses it is used at all.
import test from 'node:test'
import assert from 'node:assert/strict'
import { follow, pair, type Deps } from '../apps/web/app/central/follow.ts'
import { sharesDomain } from '../apps/web/app/central/domain.ts'

type Answer = Awaited<ReturnType<Deps['sso']['check']>>
const started = { outcome: 'started' as const, localId: 'employee', accessToken: 'a', refreshToken: 'r' }
function setup(o: { here?: string, known?: string | null, check: Answer, start?: Awaited<ReturnType<Deps['sso']['start']>>, keeps?: boolean }) {
  let here = o.here, known = o.known ?? null
  const done: string[] = []
  const deps: Deps = {
    sso: { check: async () => o.check, start: async () => { done.push('start'); return o.start ?? started } },
    user: async () => here,
    begin: async () => { done.push('begin'); if (o.keeps !== false) here = 'user' },
    end: async () => { done.push('end'); here = undefined },
    known: { read: () => known, write: value => { known = value } },
  }
  return { done, run: () => follow(deps), known: () => known, here: () => here }
}
const allowed: Answer = { outcome: 'allowed', localId: 'employee' }

test('someone AdminFlow signed in before stays in without a new session', async () => {
  const s = setup({ here: 'user', known: pair('employee', 'user'), check: allowed })
  assert.deepEqual(await s.run(), { step: 'in' })
  assert.deepEqual(s.done, [])
})

test('a new visitor is signed in, and the next check does nothing', async () => {
  const s = setup({ check: allowed })
  assert.deepEqual(await s.run(), { step: 'in' })
  assert.deepEqual(await s.run(), { step: 'in' })
  assert.deepEqual(s.done, ['start', 'begin'])
})

test('someone else, or a sign-in from before AdminFlow, is ended first', async () => {
  for (const known of [null, pair('another', 'old')]) {
    const s = setup({ here: 'old', known, check: allowed })
    assert.deepEqual(await s.run(), { step: 'in' })
    assert.deepEqual(s.done, ['start', 'end', 'begin'])
    assert.equal(s.known(), pair('employee', 'user'))
  }
})

test('no access and signed out both end the sign-in here', async () => {
  const denied = setup({ here: 'user', known: pair('employee', 'user'), check: { outcome: 'denied', message: 'No access' } })
  assert.deepEqual(await denied.run(), { step: 'stopped', title: 'You cannot use HR Flow right now', message: 'No access' })
  assert.deepEqual([denied.here(), denied.known()], [undefined, null])
  const out = setup({ here: 'user', known: pair('employee', 'user'), check: { outcome: 'logged_out' } })
  assert.deepEqual(await out.run(), { step: 'signed_out' })
  assert.equal(out.here(), undefined)
})

test('when AdminFlow does not answer, nobody is thrown out and nobody gets in', async () => {
  const check: Answer = { outcome: 'unavailable', message: 'No answer' }
  const inside = setup({ here: 'user', known: pair('employee', 'user'), check })
  assert.deepEqual(await inside.run(), { step: 'in' })
  assert.deepEqual(inside.done, [])
  assert.equal((await setup({ check }).run()).step, 'stopped')
})

test('a browser that keeps nothing gets a message instead of an endless try', async () => {
  assert.equal((await setup({ check: allowed, keeps: false }).run()).step, 'stopped')
})

test('AdminFlow login is used only on its own domain', () => {
  const adminflow = 'https://adminflow.example.com'
  assert.equal(sharesDomain('hrflow.example.com', adminflow), true)
  assert.equal(sharesDomain('hrflow.vercel.app', adminflow), false)
  assert.equal(sharesDomain('hrflow.badexample.com', adminflow), false)
  assert.equal(sharesDomain('growbro.com', 'https://adminflow.com'), false)
  assert.equal(sharesDomain('localhost', 'http://localhost:5173'), true)
  assert.equal(sharesDomain('hrflow.example.com', ''), false)
})
