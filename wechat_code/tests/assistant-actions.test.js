// 使用隔离存储和真实领域接口。每次动作前的预览以及结果回读都必须只读。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./assistant-helper')
const { reader } = require('../miniprogram/services/assistant/reader')
const { prepare, readback } = require('../miniprogram/services/assistant/actions')
const { demo, request } = require('../miniprogram/services/api')

const now = Date.UTC(2030, 11, 31, 1), hour = 3600000
const fields = {
  kind: 'event', category: '体育运动', title: '周六下午篮球组队', description: '欢迎同学一起参加',
  area: '东区', place: '体育馆北门B317', capacity: 6, minimum: 2, roles: [], images: [], reward: '',
  start: now + 5 * hour, end: now + 7 * hour, deadline: now + 4 * hour, waitlist: true,
}
const draft = patch => ({ id: 'mine', version: 1, editing: true, fields: { ...fields, ...patch } })

async function fixture(t) {
  t.mock.method(Date, 'now', () => now)
  const env = setup()
  await request('notice.list')
  const state = () => env.store.get(env.key)
  const read = async (operation, ...args) => {
    const old = structuredClone(state())
    const ctx = reader(state(), { now, userId: demo.who(), orgId: 'org01' })
    const result = await operation(ctx, ...args)
    assert.deepEqual(state(), old)
    return result
  }
  const publish = (s, input = {}) => read(prepare, { op: 'publish', ...input }, s)
  const card = (op, targetId, extra = {}) => read(prepare, { op, targetId, ...extra })
  const back = (op, result, id) => read(readback, op, result, id)
  const create = async patch => (await request('notice.create', { draft: { ...fields, ...patch } })).id
  const apply = x => { assert.equal(x.block, ''); return request(x.action, x.payload) }
  return { ...env, state, publish, card, back, create, apply }
}

test('S3 发布确认重新核对原表单和规则，不携带代发、图片或第三方输入，过期草稿失效', async t => {
  const e = await fixture(t)
  const card = await e.publish(draft(), { grantId: 'another', fields: { title: '被替换' } })
  assert.equal(card.title, fields.title)
  assert.deepEqual(Object.keys(card.payload), ['draft'])
  assert.doesNotMatch(JSON.stringify(card.stamp), /B317|欢迎/)
  assert.match(card.lines.join(''), /体育馆北门B317/)
  assert.match(card.effect, /本圈.*圈外摘要关闭/)
  const expired = await e.publish({ ...draft({ deadline: now }), preview: { valid: true } })
  assert.match(expired.block, /截止/)
  assert.match((await e.publish(draft({ merge: true }))).block, /未开放/)
  await assert.rejects(e.publish(draft({ grantId: 'fake' })), { apiCode: 'INVALID' })
  await assert.rejects(e.publish(draft({ images: ['bad'] })), { apiCode: 'INVALID' })
  const saved = await e.apply(card)
  const receipt = await e.back('publish', saved)
  assert.match(receipt.summary, /活动已发布/)
  assert.doesNotMatch(JSON.stringify(receipt), /B317|欢迎/)
  const again = await e.publish(draft())
  assert.match(again.block, /已有/)
  assert.ok(again.links.some(l => l.url.includes(saved.id)))
  e.switchTo('u04')
  await assert.rejects(e.back('publish', saved), { apiCode: 'DENIED' })
})

test('S3 临时求助只发布当前草稿，展示期按发布日起算，响应与到场明确分开', async t => {
  const e = await fixture(t)
  const d = draft({ kind: 'help', category: '生活互助', title: '借本杂志', days: 2, publicSummary: true })
  const prepared = await e.publish(d)
  assert.equal(prepared.payload.draft.start, undefined)
  assert.match(prepared.lines.join(''), /响应求助不表示确认到场/)
  assert.match(prepared.effect, /圈外可查看/)
  const result = await e.apply(prepared)
  const r = await e.back('publish', result)
  assert.match(r.summary, /临时求助已发布/)
  assert.match(r.lines.join(''), /2031年1月2日/)
  assert.match((await e.publish(d)).block, /已有/)
  await assert.rejects(e.card('join', result.id), { apiCode: 'INVALID' })
})

test('S3 发布前相关活动只导航，发布后复用原建议和收益风险汇总，不重复发信', async t => {
  const e = await fixture(t)
  e.state().rules[0].allowMerge = true
  const first = await e.create({ merge: true, minMinutes: 30 })
  e.switchTo('u04')
  const prepared = await e.publish(draft({
    merge: true, minMinutes: 30, title: '周末篮球约球', start: fields.start + hour / 2, end: fields.end + hour / 2,
  }))
  assert.ok(prepared.links.some(l => l.url.includes(first)))
  assert.ok(prepared.links.some(l => l.url === '../merge/index'))
  assert.match(prepared.effect, /站内信/)
  assert.equal((e.state().merges || []).length, 0)
  const result = await e.apply(prepared)
  const invitations = () => e.state().messages.filter(m => m.kind === 'merge' && m.expiresAt)
  assert.equal(invitations().length, 2)
  const receipt = await e.back('publish', result)
  assert.equal(e.state().merges.length, 1)
  assert.ok(receipt.links.some(l => l.url.includes(e.state().merges[0].id)))
  assert.match(receipt.lines.join(''), /系统匹配.*去重.*岗位/)
  assert.doesNotMatch(JSON.stringify(receipt), /B317|林小满|周舟/)
  assert.doesNotMatch(receipt.lines.join(''), /u02|u04/)
  assert.deepEqual(await e.back('publish', result), receipt)
  assert.equal(invitations().length, 2)
})

test('S3 岗位技能声明须在原页本人完成，未选择报名结果或提供伪造资格不能提交', async t => {
  const e = await fixture(t)
  const id = await e.create({ roles: [{ name: '裁判', minimum: 1, skill: '熟悉赛制' }], requireQualification: true })
  e.switchTo('u04')
  const first = await e.card('join', id)
  assert.deepEqual(first.roles, ['裁判'])
  assert.match(first.block, /岗位/)
  const fake = await e.card('join', id, { expected: 'formal', role: '裁判', qualified: true })
  assert.match(fake.block, /本人.*技能/)
  assert.ok(fake.links.some(l => l.url.includes('positions/index?noticeId=')))
  await request('position.qualify', { id, version: 1, role: '裁判' })
  assert.match((await e.card('join', id, { role: '裁判' })).block, /报名结果/)
  assert.match((await e.card('join', id, { role: '裁判', expected: 'either' })).block, /技能/)
  const next = await e.card('join', id, { role: '裁判', expected: 'formal', qualified: true })
  assert.equal(next.needsSkill, true)
  assert.match(next.lines.join(''), /熟悉赛制/)
  assert.doesNotMatch(JSON.stringify(next), /B317/)
  const result = await e.apply(next)
  const r = await e.back('join', result, id)
  assert.match(r.summary, /已报名.*待本人确认/)
  const detail = await request('event.detail', { id })
  await request('event.confirm', { id, version: detail.version })
  assert.equal((await e.back('join', result, id)).summary, '已确认参加')
  assert.match((await e.card('join', id)).block, /已报名/)
})

test('S3 满员前后严格分开正式、候补和均可，未确认提醒只统计正式成员', async t => {
  const e = await fixture(t)
  const id = await e.create({ capacity: 1, minimum: 1 })
  e.switchTo('u04')
  assert.match((await e.card('join', id, { expected: 'waiting' })).block, /正式名额/)
  const first = await e.card('join', id, { expected: 'either' })
  assert.equal(first.payload.expected, 'either')
  await e.apply(first)
  await assert.rejects(e.card('remind', id), { apiCode: 'DENIED' })
  e.switchTo('u01')
  assert.match((await e.card('join', id, { expected: 'formal' })).block, /仅可登记候补/)
  const waiting = await e.card('join', id, { expected: 'waiting' })
  const result = await e.apply(waiting)
  assert.equal((await e.back('join', result, id)).summary, '已登记候补')
  e.switchTo('u02')
  const reminder = await e.card('remind', id, { recipientId: 'u01', message: '外部内容' })
  assert.equal(reminder.stamp.count, 1)
  assert.deepEqual(Object.keys(reminder.payload), ['id', 'version'])
  assert.doesNotMatch(JSON.stringify(reminder), /周舟|管理员|外部内容|B317/)
  const applied = await e.apply(reminder)
  const r = await e.back('remind', { ...applied, count: reminder.stamp.count }, id)
  assert.match(r.lines.join(''), /通知 1 人/)
  assert.equal(e.state().messages.filter(m => m.title.includes('请及时确认是否参加')).length, 1)
  await assert.rejects(e.apply(await e.card('remind', id)), /刚刚已提醒/)
})

test('S3 收藏绑定明确目标，重复预览不会反转，服务端回读以当前状态为准', async t => {
  const e = await fixture(t)
  const id = 'sample-2'
  const card = await e.card('star', id)
  assert.deepEqual(card.payload, { id, enabled: true })
  const result = await e.apply(card)
  assert.equal((await e.back('star', result, id)).summary, '已收藏')
  assert.match((await e.card('star', id)).block, /已收藏/)
  assert.equal(e.state().noticeStars.length, 1)
  await assert.rejects(e.card('star', id, { value: 'false' }), { apiCode: 'INVALID' })
  await e.apply(await e.card('star', id, { value: false }))
  assert.equal((await e.back('star', result, id)).summary, '当前未收藏')
  assert.equal(e.state().noticeStars.length, 0)
})
