const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./assistant-helper')
const { request } = require('../miniprogram/services/api')
const { reader } = require('../miniprogram/services/assistant/reader')
const base = Date.UTC(2030, 11, 30, 8)
const options = { orgId: 'org01', userId: 'u02', now: base, id: () => 'local-demo' }

test('S2 只读入口不会初始化原存档，不开放其他业务方法或跨圈取数', async () => {
  const env = setup()
  await request('session.open')
  const state = env.store.get(env.key), before = structuredClone(state)
  const scope = reader(state, options)
  const visible = await scope.read('notice.list')
  assert.ok(visible.items.some(i => i.title.includes('羽毛球')))
  assert.ok(scope.seeded)
  assert.ok((await scope.read('rule.get')).rule.ruleVersion)
  for (const op of ['notice.create', 'notice.join', 'event.remind', 'merge.suggest', 'grant.change', 'org.members', 'assistant.snapshot'])
    await assert.rejects(scope.read(op, {}), { code: 'DENIED' })
  await assert.rejects(scope.read('notice.list', { orgId: 'org02' }))
  assert.deepEqual(state, before)
  await assert.rejects(reader(state, { ...options, userId: 'u05' }).read('notice.list'))
})

test('S2 日程冲突允许跨圈判断占用，不返回另一圈的标题和地点', async () => {
  const env = setup()
  await request('notice.list')
  const state = env.store.get(env.key)
  const other = state.notices.find(n => n.orgId === 'org02')
  other.ownerId = 'u02'
  other.title = '绝不泄露的圈外记录'
  other.start = base + 10000
  other.end = base + 50000
  const ctx = reader(state, options)
  assert.equal(ctx.conflict(other.start, other.end), true)
  assert.doesNotMatch(JSON.stringify(await ctx.read('notice.list')), /绝不泄露/)
})

test('S2 截止即释放未确认名额时只过滤读取副本，不再占日程、不展示集合点、不推演补位邀请', async () => {
  const env = setup()
  await request('notice.list')
  const state = env.store.get(env.key)
  const match = { ...state.notices.find(n => n.id === 'sample-2'), place: '北门 B317',
    start: base + 100000, end: base + 200000, deadline: base, capacity: 1,
    entries: [{ userId: 'u02', waiting: false }, { userId: 'u04', waiting: true }] }
  state.notices = [match]
  state.rules.push({ ...state.rules[0], ruleVersion: 2, confirmRelease: false })
  const before = structuredClone(state)
  const ctx = reader(state, options)
  assert.equal(ctx.conflict(match.start, match.end), false)
  const detail = await ctx.read('event.detail', { id: match.id })
  assert.equal(detail.entry, null)
  assert.equal(detail.place, '')
  assert.equal(detail.count, 0)
  assert.equal(detail.waiting, 1)
  assert.equal(detail.nextInvite, 0)
  assert.equal((await reader(state, { ...options, userId: 'u04' })
    .read('event.detail', { id: match.id })).entry.inviteUntil, undefined)
  assert.deepEqual(state, before)
  match.ruleVersion = 2
  assert.equal(reader(state, options).conflict(match.start, match.end), true)
  assert.equal(reader(state, { ...options, now: match.start }).conflict(match.start, match.end), false)
  match.entries[0].confirmedAt = base - 1
  assert.equal(reader(state, { ...options, now: match.start }).conflict(match.start, match.end), true)
})
