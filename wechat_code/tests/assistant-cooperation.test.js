const test = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./assistant-helper')
const { request } = require('../miniprogram/services/api')
const { reader } = require('../miniprogram/services/assistant/reader')
const { lookup } = require('../miniprogram/services/assistant/lookup')
const { prepare, readback, describe } = require('../miniprogram/services/assistant/cooperation')
const { recommend } = require('../miniprogram/services/domain/merges')
const { internal } = require('../miniprogram/services/domain/identity')

const hour = 3600000
const now = Date.UTC(2030, 11, 31, 10)
const orgId = 'org01'
const owners = ['u02', 'u04', 'u01']
async function fixture(t, sizes = [0, 0], minimum = 2) {
  t.mock.method(Date, 'now', () => now)
  const env = setup()
  await request('notice.list')
  const state = () => env.store.get(env.key)
  const s = state()
  s.rules.find(r => r.orgId === orgId).allowMerge = true
  const base = s.notices[2]
  s.notices = sizes.map((count, i) => {
    const ownerId = owners[i]
    const entries = Array.from({ length: count }, (_, index) => {
      const userId = 'private-user-' + i + '-' + index
      s.members.push({ orgId, userId, memberId: userId, role: 'member', status: 'active', version: 1 })
      return { userId, role: '', waiting: false, at: now - 10, entryId: 'ticket-' + userId }
    })
    return { ...base, id: 'n' + i, title: '篮球友谊赛' + (i ? '他人标题' : '甲'), description: '场次说明',
      start: now + 2 * hour, end: now + 3 * hour, deadline: now + hour, entries, ownerId, authorId: ownerId,
      merge: true, sample: false, area: '东区', place: '私人集合点', capacity: 14, minimum }
  })
  let seq = 0
  const clock = { now, userId: 'u02', id: () => 'case-' + ++seq }
  const recommendNow = (id = 'n0') => recommend({
    ...clock, state: state(), orgId, services: internal(state(), clock, orgId),
  }, id)
  const context = (userId = 'u02', time = now) => reader(state(), { ...clock, userId, orgId, now: time })
  const chat = async () => {
    const plan = { intent: 'merge', targetId: 'n0', restrictions: [] }
    return { ...plan, ...await lookup(plan, context()) }
  }
  const act = (user, action, payload) => { env.switchTo(user); return request(action, payload) }
  return { state, context, chat, recommendNow, act }
}
const input = { op: 'suggest', targetId: 'n1' }
const privateData = /他人标题|私人集合点|private-user|ticket-|申诉凭据/

test('S3 自动建议先复用，4+5 人原门槛 8，评分与成行收益分别展示，不重复通知', async t => {
  const { recommendNow, state, context, chat } = await fixture(t, [4, 5], 8)
  recommendNow()
  const before = structuredClone(state())
  const m = before.merges[0]
  assert.equal(m.sources.length, 2)
  assert.equal(before.messages.filter(msg => msg.eventKey === 'recommend:' + m.id).length, 2)
  const query = await chat()
  assert.equal(query.items.length, 1)
  const card = query.items[0]
  assert.equal(card.id, m.id)
  assert.equal(card.suggest, undefined)
  assert.match(card.detail, /系统匹配 \d+ 分.*不代表成行概率/)
  assert.match(card.detail, /可参与 9 人.*建议最低 8 人.*容量上限/)
  assert.match(card.detail, /预计新增参与 9 人/)
  assert.match(card.detail, /历史样本不足/)
  assert.doesNotMatch(JSON.stringify(query), privateData)
  const blocked = await prepare(context(), input, query)
  assert.ok(blocked.block && !blocked.payload)
  assert.equal(blocked.links[0].url, card.url)
  const result = await readback(context(), 'suggest', { id: m.id, already: true })
  assert.match(result.summary, /复用/)
  assert.equal(result.links[0].url, card.url)
  assert.deepEqual(state(), before)
})

test('S3 三场 3+4+5 人推荐按原组合上限展示，负责人拒绝后不能重新拼组或代转场', async t => {
  const { recommendNow, state, chat, act, context } = await fixture(t, [3, 4, 5], 10)
  recommendNow()
  const m = state().merges[0]
  const card = (await chat()).items[0]
  assert.equal(m.sources.length, 3)
  assert.match(card.detail, /限定范围/)
  assert.match(card.detail, /可参与 12 人.*最低 10 人/)
  assert.deepEqual(m.transfers, {})
  await act('u04', 'merge.reply', { id: m.id, decision: 'reject', reason: 'time' })
  const before = structuredClone(state())
  assert.match((await describe(context(), m.id)).title, /已拒绝/)
  assert.equal((await chat()).items.length, 0)
  await assert.rejects(act('u02', 'merge.suggest', { noticeId: 'n0', noticeIds: ['n1', 'n2'] }), { code: 'INVALID' })
  recommendNow('n2')
  assert.deepEqual(state().notices, before.notices)
  assert.deepEqual(state().merges, before.merges)
  assert.deepEqual(state().messages, before.messages)
})

test('S3 手动候选按匿名摘要展示，核对候选标识、两边版本、意愿限制及来源，不信任外部字段', async t => {
  const { state, context, chat, act } = await fixture(t)
  const s = state()
  s.notices[1].title = '他人标题'
  s.notices[1].roles = [{ name: '讲师', minimum: 1, skill: '授课' }]
  const before = structuredClone(s)
  const query = await chat()
  assert.equal(query.items[0].id, input.targetId)
  assert.equal(query.items[0].suggest, true)
  assert.match(query.items[0].detail, /关键岗位缺 1 人/)
  assert.doesNotMatch(JSON.stringify(query), privateData)
  const opt = await prepare(context(), { ...input, noticeIds: ['foreign'] }, query)
  assert.equal(opt.block, '')
  assert.equal(opt.action, 'merge.suggest')
  assert.deepEqual(opt.payload, { noticeId: 'n0', noticeIds: ['n1'] })
  assert.match(opt.effect, /站内信/)
  assert.doesNotMatch(JSON.stringify(opt), privateData)
  for (const restrictions of [['仅查看，不执行写入'], ['不发送邀请或通知'], ['不合办']])
    assert.ok((await prepare(context(), input, { ...query, restrictions })).block)
  assert.ok((await prepare(context('u04'), input, query)).block)
  assert.ok((await prepare(context(), { ...input, targetId: 'other' }, query)).block)
  assert.deepEqual(state(), before)
  s.notices[1].version++
  const next = await prepare(context(), input, query)
  assert.notDeepEqual(opt.stamp, next.stamp)
  s.notices[0].version++
  assert.notDeepEqual(next.stamp, (await prepare(context(), input, query)).stamp)
  const result = await act('u02', opt.action, opt.payload)
  const read = await readback(context(), 'suggest', result)
  assert.match(read.summary, /征求同意/)
  assert.match((await prepare(context(), input, query)).block, /已有/)
  assert.equal(state().merges.length, 1)
  assert.equal(state().messages.filter(x => x.targetId === 'merge:' + result.id).length, 1)
  assert.equal((await chat()).items[0].id, result.id)
})

test('S3 已展示的候选在提交前有系统建议、过期或原场变化，不能重复邀请、沿用旧风险', async t => {
  const { state, context, chat, recommendNow } = await fixture(t)
  const query = await chat()
  assert.ok(query.items[0].suggest)
  recommendNow()
  const m = state().merges[0]
  const after = await prepare(context(), input, query)
  assert.ok(after.block && !after.payload && after.links[0].url.includes(m.id))
  const expired = await describe(context('u02', m.expiresAt), m.id)
  assert.equal(expired.active, false)
  assert.doesNotMatch(expired.detail, /系统匹配|关键岗位|预计/)
  state().notices[1].place = '集合点已改'
  const changed = await describe(context(), m.id)
  assert.equal(changed.active, false)
  assert.doesNotMatch(changed.detail, /系统匹配|关键岗位|预计/)
  assert.ok((await prepare(context(), input, query)).block)
})

test('S3 到场估算只给负责人，申诉未决样本移除，可见协商的参与者也看不到风险和收益', async t => {
  const { state, context, chat, act } = await fixture(t, [1, 1])
  const s = state()
  s.fulfillments = []
  for (let i = 0; i < 3; i++) {
    const eventId = 'closed-' + i
    s.notices.push({ ...s.notices[0], id: eventId, state: 'closed', closedAt: now - hour, entries: [] })
    for (const idx of [0, 1])
      s.fulfillments.push({ eventId, userId: 'private-user-' + i + '-' + idx, role: 'member', orgId,
        closedAt: now - hour, result: 'present', category: '体育运动' })
  }
  const proposed = await prepare(context(), input, await chat())
  const { id } = await act('u02', proposed.action, proposed.payload)
  const host = await describe(context(), id)
  assert.match(host.detail, /预计到场 2 人/)
  const member = await describe(context('private-user-0-0'), id)
  assert.doesNotMatch(member.detail, /建议最低|预计|关键岗位|到场|有效记录/)
  assert.doesNotMatch(JSON.stringify([host, member]), privateData)
  await assert.rejects(describe(context('u01'), id), { code: 'DENIED' })
  state().appeals = [{ orgId, eventId: 'closed-0', userId: 'private-user-0-0', status: 'pending', proof: '申诉凭据' }]
  const disputed = await describe(context(), id)
  assert.match(disputed.detail, /历史样本不足/)
  assert.doesNotMatch(JSON.stringify(disputed), privateData)
  state().appeals[0].status = 'resolved'
  state().fulfillments[0].result = 'absent'
  assert.match((await describe(context(), id)).detail, /预计到场 1\.7 人/)
})
