const test = require('node:test')
const assert = require('node:assert/strict')
const { request } = require('../miniprogram/services/api')
const { setup } = require('./assistant-helper')

const start = Date.UTC(2030, 11, 30, 2)
const draft = '帮我发布篮球活动，明天下午三点到五点，东区，地点：B317，至少二人，最多六人，报名提前一小时截止，说明：请带水'
async function scenario(t, first = draft) {
  let now = start
  t.mock.method(Date, 'now', () => now)
  const e = setup()
  await request('notice.list')
  const chat = () => e.call('conversation')
  const ask = async (text, fresh = false) => e.act('ask', {
    text, fresh, revision: (await chat()).revision, zone: 'Asia/Shanghai',
  })
  const prepare = async (op = 'publish', targetId = '') => e.act('prepare', { op, targetId, revision: (await chat()).revision })
  const view = id => e.call('review', { id })
  const commit = (id, version = 1, patch = {}) => e.act('commit', { id, version, confirmed: true, ...patch })
  const mode = (id, expected, version = 1) => e.act('configure', { id, version, expected, role: '', qualified: false })
  const data = () => e.store.get(e.key)
  const state = () => e.store.get(e.key + '.assistant.v1.u02.org01').box
  await ask(first)
  return { ...e, chat, ask, prepare, view, commit, mode, data, state, tick: n => { now += n } }
}

test('S3 生成核对卡不写业务，未确认、伪造表单、代发及篡改版本都不能提交', async t => {
  const s = await scenario(t)
  const before = structuredClone(s.data())
  const id = await s.prepare()
  assert.equal((await s.view(id)).order.status, 'ready')
  for (const patch of [{ confirmed: false }, { confirmed: 'true' }, { draft: {} }, { grantId: 'another' }, { action: 'notice.create' }])
    await assert.rejects(s.commit(id, 1, patch))
  await assert.rejects(s.commit(id, 2), { code: 'STALE' })
  await s.act('dismiss', { id, version: 1 })
  await assert.rejects(s.commit(id), { code: 'STALE' })
  assert.equal((await s.view(id)).order.status, 'stopped')
  assert.deepEqual(s.data(), before)
})

test('S3 限制词、对话外目标、过期确认、修改条件和暂停都在服务边界停止', async t => {
  const s = await scenario(t, '找羽球，只看看')
  const before = structuredClone(s.data())
  assert.deepEqual((await s.chat()).session.items[0].operations, [])
  for (const op of ['join', 'star', 'remind', 'suggest']) await assert.rejects(s.prepare(op, 'sample-2'))
  await s.ask('找羽球，只收藏', true)
  assert.deepEqual((await s.chat()).session.items[0].operations.map(item => item.op), ['star'])
  await assert.rejects(s.prepare('join', 'sample-2'))
  await s.ask('找羽球，不报名', true)
  await assert.rejects(s.prepare('join', 'sample-2'))
  await assert.rejects(s.prepare('star', 'sample-1'))
  await s.ask(draft, true)
  const old = await s.prepare()
  await s.ask('改成后天下午三点，别发了')
  await assert.rejects(s.commit(old), { code: 'STALE' })
  await assert.rejects(s.prepare(), { code: 'STALE' })
  await s.ask(draft, true)
  const id = await s.prepare()
  s.tick(600001)
  assert.equal((await s.view(id)).order.status, 'expired')
  await assert.rejects(s.commit(id), { code: 'STALE' })
  const current = await s.prepare()
  await s.act('halt', { revision: (await s.chat()).revision })
  await assert.rejects(s.commit(current))
  await assert.rejects(s.prepare())
  assert.deepEqual(s.data(), before)
})

test('S3 切换账号、切圈、停权再恢复和旧成员版本均不能借用原确认', async t => {
  const s = await scenario(t)
  const id = await s.prepare()
  const count = s.data().notices.length
  s.switchTo('u04')
  await assert.rejects(s.view(id))
  await assert.rejects(s.commit(id))
  s.switchTo('u02')
  s.org('org02')
  await assert.rejects(s.view(id))
  await assert.rejects(s.commit(id))
  s.org('org01')
  const member = s.data().members.find(r => r.orgId === 'org01' && r.userId === 'u02')
  member.status = 'blocked'
  await assert.rejects(s.commit(id))
  member.status = 'active'
  member.version++
  await assert.rejects(s.commit(id), { code: 'STALE' })
  assert.equal(s.data().notices.length, count)
})

test('S3 模拟业务已落盘但响应丢失，重新打开只核对原请求，过期后仍不二次发布', async t => {
  const s = await scenario(t)
  const id = await s.prepare()
  const count = s.data().notices.length
  const save = wx.setStorageSync
  wx.setStorageSync = (k, v) => {
    save(k, v)
    if (k === s.key) throw Error('响应丢失')
  }
  await assert.rejects(s.commit(id))
  wx.setStorageSync = save
  assert.equal(s.state().review.status, 'pending')
  assert.equal(s.data().notices.length, count + 1)
  assert.equal(s.data().requests.filter(r => r.requestId === id).length, 1)
  const snap = await s.read()
  assert.equal(snap.orders[0].status, 'done')
  assert.equal(snap.orders[0].requestId, id)
  assert.equal((await s.chat()).draft, null)
  assert.match((await s.view(id)).info.summary, /已发布/)
  s.tick(86400001)
  await s.commit(id)
  assert.equal(s.data().notices.length, count + 1)
  assert.equal(s.state().orders.length, 1)
})

test('S3 助手回执保存失败时，回到任务中心能核实同一笔业务，并保留单一回执', async t => {
  const s = await scenario(t)
  const id = await s.prepare()
  const save = wx.setStorageSync
  wx.setStorageSync = (k, v) => {
    if (k !== s.key && v.box?.orders?.some(o => o.id === id)) throw Error('存储中断')
    save(k, v)
  }
  await assert.rejects(s.commit(id))
  wx.setStorageSync = save
  const count = s.data().notices.length
  assert.equal((await s.view(id)).order.status, 'done')
  await s.commit(id)
  assert.equal(s.data().notices.length, count)
  assert.equal((await s.read()).orders.length, 1)
})

test('S3 未知写入结果不重发，不按同名活动推断，人工核对关闭后不能复用旧确认', async t => {
  const s = await scenario(t)
  const id = await s.prepare()
  const before = structuredClone(s.data())
  const save = wx.setStorageSync
  wx.setStorageSync = (k, v) => {
    if (k === s.key) throw Error('本次未写入')
    save(k, v)
  }
  await assert.rejects(s.commit(id))
  wx.setStorageSync = save
  assert.equal((await s.view(id)).order.status, 'pending')
  await assert.rejects(s.commit(id))
  await assert.rejects(s.prepare())
  await assert.rejects(s.act('dismiss', { id, version: 1 }))
  await s.act('dismiss', { id, version: 1, checked: true })
  await assert.rejects(s.commit(id))
  assert.equal((await s.view(id)).order.status, 'closed')
  assert.deepEqual(s.data(), before)
})

test('S3 报名方式须明确，名额刚满旧卡停止，新卡可只候补，确认参加仍在原页', async t => {
  const s = await scenario(t, '找羽球')
  const target = 'sample-2'
  const event = () => s.data().notices.find(n => n.id === target)
  Object.assign(event(), { capacity: 1, minimum: 1 })
  const id = await s.prepare('join', target)
  await assert.rejects(s.commit(id), { code: 'INVALID' })
  await s.mode(id, 'formal')
  await assert.rejects(s.commit(id, 1))
  s.switchTo('u04')
  await request('notice.join', { id: target, version: event().version, role: '', expected: 'formal' })
  s.switchTo('u02')
  const before = structuredClone(s.data())
  await assert.rejects(s.commit(id, 2), { code: 'STALE' })
  assert.deepEqual(s.data(), before)
  assert.equal((await s.view(id)).order.status, 'expired')
  const next = await s.prepare('join', target)
  await s.mode(next, 'waiting')
  await s.commit(next, 2)
  assert.equal((await s.view(next)).info.summary, '已登记候补')
  assert.ok(event().entries.find(r => r.userId === 'u02').waiting)
})

test('S3 查找时锁定只接受正式名额，确认页不能扩大范围，后续回读区分报名与本人确认', async t => {
  const s = await scenario(t, '找羽球，只接受正式报名')
  const id = await s.prepare('join', 'sample-2')
  assert.equal((await s.view(id)).choices.fixed, 'formal')
  await assert.rejects(s.mode(id, 'either'))
  await s.commit(id)
  assert.match((await s.view(id)).info.summary, /已报名，待本人确认/)
  const d = await request('notice.detail', { id: 'sample-2' })
  await request('event.confirm', { id: d.id, version: d.version })
  assert.match((await s.view(id)).info.summary, /已确认参加/)
})

test('S3 收藏只设置目标值，双击、外部已收藏、刷新回查均不反转或再发消息', async t => {
  const s = await scenario(t, '找羽球活动')
  const target = 'sample-2'
  const count = s.data().messages.length
  const old = await s.prepare('star', target)
  await request('notice.star', { id: target, enabled: true })
  await assert.rejects(s.commit(old))
  await request('notice.star', { id: target, enabled: false })
  const id = await s.prepare('star', target)
  await Promise.all([s.commit(id), s.commit(id)])
  assert.equal(s.data().noticeStars.filter(r => r.id === target && r.userId === 'u02').length, 1)
  assert.equal(s.data().messages.length, count)
  assert.equal((await s.view(id)).info.summary, '已收藏')
  assert.equal((await s.read()).orders.filter(o => o.id === id).length, 1)
})
