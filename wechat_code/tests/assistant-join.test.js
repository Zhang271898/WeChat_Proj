const test = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./assistant-helper')
const { request } = require('../miniprogram/services/api')

const now = Date.UTC(2031, 1, 7, 2)
async function fixture(t, patch = {}) {
  t.mock.method(Date, 'now', () => now)
  const env = setup()
  await request('notice.list')
  const id = 'sample-2'
  const state = () => env.store.get(env.key)
  const current = () => state().notices.find(n => n.id === id)
  Object.assign(current(), { capacity: 1, minimum: 1, ...patch })
  const join = (expected, data = {}, options) => request('notice.join', {
    id, version: current().version, role: '', ...(expected === undefined ? {} : { expected }), ...data,
  }, options)
  async function refused(expected, data = {}, code = 'STALE') {
    const before = structuredClone(state())
    await assert.rejects(join(expected, data), { code })
    assert.deepEqual(state(), before, '失败不能先写报名或通知再用退出补救')
  }
  return { ...env, current, join, refused, state, id }
}
test('S3 正式报名确认后被占最后名额，无论旧版本或新版本均不得悄悄候补', async t => {
  const e = await fixture(t)
  const version = e.current().version
  e.switchTo('u04')
  await e.join('formal')
  e.switchTo('u02')
  await e.refused('formal', { version })
  await e.refused('formal')
  await e.join('waiting')
  assert.equal(e.current().entries.find(r => r.userId === 'u02').waiting, true)
})
test('S3 原计划仅候补，名额空出后需重新授权，不自动转成正式报名', async t => {
  const e = await fixture(t)
  e.switchTo('u04')
  await e.join('formal')
  const version = e.current().version
  await request('notice.leave', { id: e.id, version })
  e.switchTo('u02')
  await e.refused('waiting', { version })
  await e.refused('waiting')
  assert.equal(e.current().entries.length, 0)
  await e.join('formal')
  assert.equal(e.current().entries[0].waiting, false)
})
test('S3 总人数未满但岗位名额需保留，先判岗位再核对预期，不能挤占讲师名额', async t => {
  const roles = [{ name: '讲师', minimum: 1, skill: '' }, { name: '签到', minimum: 1, skill: '' }]
  const e = await fixture(t, { roles, capacity: 2, minimum: 2 })
  e.switchTo('u04')
  await e.join('formal', { role: '签到' })
  e.switchTo('u02')
  await e.refused('formal', { role: '签到' })
  await e.refused('waiting', { role: '讲师' })
  await e.join('either', { role: '签到' })
  assert.equal(e.current().entries[1].waiting, true)
})
test('S3 允许两种报名方式仍须核对版本，重试同一请求不重复写入，修改预期不复用回执', async t => {
  const e = await fixture(t)
  const version = e.current().version
  const options = { requestId: 's3-join-expected-request' }
  const result = await e.join('either', { version }, options)
  const before = structuredClone(e.state())
  assert.deepEqual(await e.join('either', { version }, options), result)
  await assert.rejects(e.join('formal', { version }, options), { code: 'KEY_REUSED' })
  assert.deepEqual(e.state(), before)
  assert.equal(e.current().entries[0].waiting, false)
  e.switchTo('u04')
  await e.refused('either', { version })
  await e.join('either')
  assert.equal(e.current().entries[1].waiting, true)
})
test('S3 非法预期、冒用求助和无效岗位均拒绝，不影响旧界面未传预期的调用', async t => {
  const e = await fixture(t)
  for (const expected of [null, 'auto', {}, '', true]) await e.refused(expected, {}, 'INVALID')
  await e.refused('formal', { id: 'sample-3' }, 'INVALID')
  await e.refused('formal', { role: '虚构岗位' }, 'INVALID')
  await e.join()
  e.switchTo('u04')
  await e.join()
  assert.deepEqual(e.current().entries.map(r => r.waiting), [false, true])
})
