// 固定北京时间 2030-12-31 09:00。通过本地演示请求队列核对本人逐次确认及原业务存档。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./assistant-helper')
const { request } = require('../miniprogram/services/api')

const now = Date.UTC(2030, 11, 31, 1), hour = 3600000
const base = {
  kind: 'event', category: '体育运动', title: '周六下午篮球组队', description: '欢迎同学一起参加',
  area: '东区', place: '体育馆北门B317', capacity: 6, minimum: 2, roles: [], images: [], reward: '',
  start: now + 5 * hour, end: now + 7 * hour, deadline: now + 4 * hour, waitlist: true,
}
const publishText = '发布篮球活动，标题：周末篮球约球，东区，地点：体育馆北门B317，今天下午两点半到四点半，' +
  '报名截止今天下午一点，至少两人，最多六人，开启合办建议，最短时长30分钟，说明：欢迎同学一起参加'
async function setupHost(t) {
  t.mock.method(Date, 'now', () => now)
  const env = setup()
  await request('notice.list')
  const state = () => env.store.get(env.key)
  const read = () => env.call('conversation')
  const ask = async text => {
    await env.act('ask', { text, zone: 'Asia/Shanghai', revision: (await read()).revision, fresh: true })
    return (await read()).session
  }
  const review = id => env.call('review', { id })
  const prepare = async (op, targetId = '') => env.act('prepare', { op, targetId, revision: (await read()).revision })
  const commit = id => env.act('commit', { id, version: 1, confirmed: true })
  const reminders = () => state().messages.filter(m => m.title.includes('请及时确认是否参加'))
  return { ...env, state, read, ask, review, prepare, commit, reminders }
}
async function reminderHost(t) {
  const env = await setupHost(t)
  const { id } = await request('notice.create', { draft: { ...base, capacity: 2 } })
  // 两个正式名额，其中一人已确认，第三人仅登记候补。
  for (const uid of ['u04', 'u01', 'u06']) {
    env.switchTo(uid)
    const version = (await request('notice.detail', { id })).version
    await request('notice.join', { id, version, role: '' })
    if (uid === 'u01') await request('event.confirm', { id, version: version + 1 })
  }
  env.switchTo('u02')
  return { ...env, id }
}

test('S3 助手发布启用合办的草稿，回读同一系统建议，双方各收到一次邀请', async t => {
  const e = await setupHost(t)
  e.switchTo('u01')
  const { rule, activeVersion: version } = await request('rule.get')
  const { previewId } = await request('rule.preview', { draft: { ...rule, allowMerge: true }, version })
  await request('rule.activate', { previewId, version })
  e.switchTo('u02')
  const prior = await request('notice.create', { draft: { ...base, merge: true, minMinutes: 30 } })
  e.switchTo('u04')
  const before = structuredClone(e.state())
  const chat = await e.ask(publishText)
  assert.equal(chat.canPublish, true)
  assert.equal(chat.fields.merge, true)
  const id = await e.prepare('publish')
  const card = await e.review(id)
  assert.equal(card.info.block, '')
  assert.match(card.info.effect, /站内信/)
  assert.ok(card.info.links.some(l => l.url.includes(prior.id)))
  assert.deepEqual(e.state(), before)
  await Promise.all([e.commit(id), e.commit(id)])
  assert.equal(e.state().notices.length, before.notices.length + 1)
  assert.equal(e.state().merges.length, 1)
  const created = e.state().notices[0]
  assert.equal(created.ownerId, 'u04')
  assert.equal(created.authorId, 'u04')
  assert.ok(created.merge)
  const item = await request('notice.detail', { id: created.id })
  const suggestion = e.state().merges[0]
  assert.equal(item.recommendations[0].id, suggestion.id)
  const snapshot = structuredClone(e.state())
  const receipt = await e.review(id)
  assert.equal(receipt.order.status, 'done')
  assert.match(receipt.info.summary, /已发布/)
  assert.match(receipt.info.lines.join(''), /系统匹配.*去重.*最低.*容量/)
  assert.doesNotMatch(JSON.stringify(receipt.info), /B317|林小满|周舟/)
  assert.ok(receipt.info.links.some(l => l.url === '../merge/detail?id=' + suggestion.id + '&orgId=org01'))
  assert.deepEqual((await e.review(id)).info, receipt.info)
  const again = await e.ask('看看我的合办机会')
  assert.ok(again.items.some(it => it.id === suggestion.id))
  assert.ok(!again.items.some(it => it.suggest))
  assert.deepEqual(e.state(), snapshot)
  const invited = e.state().messages.filter(m => m.kind === 'merge' && m.expiresAt)
  assert.deepEqual(invited.map(m => m.recipientId).sort(), ['u02', 'u04'])
})

test('S3 主办人按次确认只提醒尚未确认的正式成员，回执人数准确并防止重复提醒', async t => {
  const e = await reminderHost(t)
  const before = structuredClone(e.state())
  const session = await e.ask('查询我的日程')
  const mine = session.items.find(it => it.id === e.id)
  assert.ok(mine.operations.some(op => op.op === 'remind'))
  const id = await e.prepare('remind', e.id)
  const preview = await e.review(id)
  assert.equal(preview.info.block, '')
  assert.match(preview.info.effect, /1 名.*正式报名者/)
  assert.doesNotMatch(JSON.stringify(preview.info), /周舟|管理员|陈雨|B317/)
  assert.deepEqual(e.state(), before)
  await Promise.all([e.commit(id), e.commit(id)])
  const receipt = await e.review(id)
  assert.equal(receipt.order.count, 1)
  assert.equal(receipt.order.status, 'done')
  assert.match(receipt.info.lines.join(''), /通知 1 人/)
  assert.deepEqual(e.reminders().map(m => m.recipientId), ['u04'])
  const repeat = await e.prepare('remind', e.id)
  await assert.rejects(e.commit(repeat), /刚刚已提醒/)
  assert.equal(e.reminders().length, 1)
  e.switchTo('u04')
  await assert.rejects(e.review(id))
  const other = await e.ask('查询我的日程')
  assert.ok(!other.items.some(it => it.operations.some(op => op.op === 'remind')))
  await assert.rejects(e.prepare('remind', e.id))
  assert.equal(e.reminders().length, 1)
})

test('S3 提醒确认卡打开期间最后一人已手动确认，过期操作不再通知', async t => {
  const e = await reminderHost(t)
  await e.ask('我的日程')
  const id = await e.prepare('remind', e.id)
  e.switchTo('u04')
  const detail = await request('event.detail', { id: e.id })
  await request('event.confirm', { id: e.id, version: detail.version })
  e.switchTo('u02')
  assert.equal((await e.review(id)).order.status, 'expired')
  await assert.rejects(e.commit(id), { code: 'STALE' })
  assert.equal(e.reminders().length, 0)
})
