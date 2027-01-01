// 使用独立的模拟存储和可控时钟，合办、转场、到期恢复及托管都经由 demo 业务队列。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./assistant-helper')
const { request } = require('../miniprogram/services/api')
const base = Date.UTC(2031, 0, 2, 2), hour = 3600000
const start = base + 5 * hour, end = base + 6 * hour, deadline = base + 4 * hour
const sent = task => task.logs.filter(l => l.sent)
async function fixture(t, { first = '活动甲', second = '活动乙', roles = [] } = {}) {
  let now = base
  t.mock.method(Date, 'now', () => now)
  const env = setup()
  const state = () => env.store.get(env.key)
  const notice = id => state().notices.find(n => n.id === id)
  const business = (user, op, payload) => {
    env.switchTo(user)
    return request(op, payload)
  }
  const { activeVersion: version, rule } = await business('u01', 'rule.get')
  const { previewId } = await business('u01', 'rule.preview', { draft: { ...rule, allowMerge: true }, version })
  await business('u01', 'rule.activate', { previewId, version })
  const create = async (user, title, positions = []) => (await business(user, 'notice.create', {
    draft: {
      title, kind: 'event', area: '东区', category: '体育运动', description: '请准时到场',
      place: '校内活动室B317', start, end, deadline, minimum: 1, capacity: 4,
      merge: true, images: [], roles: positions, reward: '',
    },
  })).id
  const a = await create('u02', first, roles)
  const b = await create('u04', second)
  const open = () => {
    env.switchTo('u02')
    return env.call('hosting')
  }
  const task = async () => (await open()).hosts[0]
  const activity = async () => (await open()).activities.find(x => x.id === a)
  const input = (item, suggest = true, remind = false) => ({
    approval: item.approval, version: item.version, noticeId: a,
    options: { self: false, search: true, suggest, remind },
    partnerId: suggest ? b : '', partnerVersion: suggest ? notice(b).version : 0,
    points: remind ? ['two'] : [], stop: 'end', limit: remind ? 3 : 1, quietStart: '01:00', quietEnd: '02:00',
  })
  const authorize = async (remind = false) => {
    const item = await activity()
    assert.ok(item.canSuggest && item.candidates.some(c => c.id === b && c.version === notice(b).version))
    return env.act('hostCreate', input(item, true, remind))
  }
  const intents = () => state().requests.filter(r => r.action === 'merge.suggest')
  return { ...env, a, b, business, state, notice, create, open, task, activity, input, authorize, intents,
    setNow: at => { now = at } }
}

test('S4 托管只向指定伙伴发一次意向，回执与原业务一致，双方仍需本人决定', async t => {
  const f = await fixture(t)
  const taskId = await f.authorize()
  assert.equal(f.state().merges.length, 0)
  await Promise.all([f.call('hostTick'), f.call('hostTick'), f.open()])
  const task = await f.task()
  assert.equal(task.id, taskId)
  assert.equal(task.status, 'active')
  assert.equal(f.state().merges.length, 1)
  const m = f.state().merges[0]
  assert.deepEqual(m.consents, { u02: 'pending', u04: 'pending' })
  assert.equal(f.state().messages.filter(x => x.targetId === 'merge:' + m.id && x.recipientId === 'u04').length, 1)
  assert.equal(f.intents().length, 1)
  assert.equal(sent(task).length, 1)
  const log = sent(task)[0]
  assert.equal(log.action, 'merge.suggest')
  assert.equal(log.target, f.b)
  assert.equal(log.requestId, f.intents()[0].requestId)
  assert.equal(log.receiptId, m.id)
  assert.equal(log.taskId, taskId)
  assert.equal((await f.open()).todayUsed, 1)
  assert.match(task.settings.join(''), /外发已用 1 \/ 1 次/)
  assert.doesNotMatch(JSON.stringify(task), /B317|活动乙|ticket|entryId/)
  await f.business('u04', 'merge.reply', { id: m.id, decision: 'reject' })
  const after = await f.task()
  assert.deepEqual(await f.task(), after)
  assert.equal(f.state().merges[0].state, 'rejected')
  assert.equal(f.intents().length, 1)
  assert.deepEqual(sent(after), [log])
})

test('S4 系统已匹配时复用同一建议，不允许伪造授权，也不追加通知', async t => {
  const f = await fixture(t, { first: '篮球约球', second: '篮球友谊赛' })
  const { id } = f.state().merges[0]
  const item = await f.activity()
  assert.equal(item.canSuggest, false)
  assert.deepEqual(item.candidates, [])
  await assert.rejects(f.call('hostCreate', f.input(item)), { code: 'STALE' })
  await f.call('hostCreate', f.input(item, false))
  const task = await f.task()
  assert.ok(task.links.some(l => l.url === '../merge/detail?id=' + id + '&orgId=org01'))
  assert.equal(sent(task).length, 0)
  assert.equal((await f.open()).todayUsed, 0)
  assert.equal(f.intents().length, 0)
  assert.equal(f.state().merges.length, 1)
  assert.equal(f.state().messages.filter(x => x.eventKey === 'recommend:' + id).length, 2)
})

test('S4 已授权但尚未执行时出现系统建议，检查时优先沿用建议', async t => {
  const f = await fixture(t, { first: '篮球约球' })
  await f.authorize()
  const c = await f.create('u01', '篮球友谊赛')
  const m = f.state().merges[0]
  assert.ok(m.sources.some(src => src.noticeId === c))
  const before = structuredClone(f.state().messages)
  const task = await f.task()
  assert.ok(task.links.some(l => l.url.includes(m.id)))
  assert.equal(sent(task).length, 0)
  assert.equal(f.intents().length, 0)
  assert.equal(f.state().merges.length, 1)
  assert.deepEqual(f.state().messages, before)
})

test('S4 指定伙伴版本变化后，即使另有合办候选也不能自动换人', async t => {
  const f = await fixture(t)
  const c = await f.create('u01', '活动丙')
  const item = await f.activity()
  assert.ok(item.candidates.some(x => x.id === c))
  const input = f.input(item)
  await assert.rejects(f.call('hostCreate', { ...input, partnerVersion: input.partnerVersion + 1 }), { code: 'STALE' })
  await f.call('hostCreate', input)
  await f.business('u06', 'notice.join', { id: f.b, version: f.notice(f.b).version, role: '' })
  assert.notEqual(input.partnerVersion, f.notice(f.b).version)
  const before = structuredClone(f.state().messages)
  const task = await f.task()
  assert.match(task.lines.join(''), /指定伙伴已失效或条件变化/)
  assert.equal(sent(task).length, 0)
  assert.deepEqual(await f.task(), task)
  assert.equal(f.state().merges.length, 0)
  assert.equal(f.intents().length, 0)
  assert.deepEqual(f.state().messages, before)
})

test('S4 意向已发出但托管回执落盘中断，恢复时复用同一业务编号', async t => {
  const f = await fixture(t)
  await f.authorize()
  const key = f.key + '.assistant.v1.u02.org01'
  const setter = wx.setStorageSync
  let once = true
  wx.setStorageSync = (k, value) => {
    if (once && k === key && sent(value.box.hosts[0]).length) {
      once = false
      throw Error('模拟保存托管回执中断')
    }
    setter(k, value)
  }
  await assert.rejects(f.call('hostTick'))
  const pending = f.store.get(key).box.hosts[0].pending
  assert.equal(pending.action, 'merge.suggest')
  assert.equal(f.intents()[0].requestId, pending.requestId)
  const messages = structuredClone(f.state().messages)
  const task = await f.task()
  assert.equal(task.status, 'active')
  assert.deepEqual(sent(task).map(l => l.requestId), [pending.requestId])
  assert.equal(sent(task)[0].receiptId, f.state().merges[0].id)
  assert.equal((await f.open()).todayUsed, 1)
  assert.equal(f.intents().length, 1)
  assert.equal(f.state().merges.length, 1)
  assert.deepEqual(f.state().messages, messages)
})

test('S4 转场中暂停提醒，二次确认失败后按恢复名单继续检查，不补发也不重复合办', async t => {
  const f = await fixture(t, { roles: [{ name: '讲师', minimum: 1, skill: '授课' }] })
  await f.authorize(true)
  const first = await f.task()
  const id = sent(first)[0].receiptId
  for (const [uid, noticeId, role] of [['u03', f.a, '讲师'], ['u05', f.b, '']]) {
    await f.business(uid, 'org.apply', { method: 'invite', inviteCode: 'JL2026' })
    await f.business(uid, 'notice.join', { id: noticeId, version: f.notice(noticeId).version, role })
    await f.business(uid, 'event.confirm', { id: noticeId, version: f.notice(noticeId).version })
  }
  // 原场保留一名尚未确认的正式成员，验证检查点确实因转场而跳过提醒。
  await f.business('u06', 'notice.join', { id: f.a, version: f.notice(f.a).version, role: '讲师' })
  const roster = () => [f.a, f.b].map(x => f.notice(x).entries)
  const before = structuredClone(roster())
  for (const uid of ['u02', 'u04']) await f.business(uid, 'merge.reply', { id, decision: 'agree' })
  await f.business('u02', 'merge.confirm', { id, title: '新场', hostId: 'u02', capacity: 2, venueLimit: 4, start, end })
  const planId = f.state().merges[0].config.planId
  await f.business('u04', 'merge.review', { id, planId, decision: 'agree' })
  for (const uid of ['u03', 'u05']) {
    const { my } = await f.business(uid, 'merge.detail', { id })
    await f.business(uid, 'merge.transfer', { id, planId, ticket: my.ticket, decision: true })
  }
  assert.match((await f.task()).summary, /暂停原场提醒/)
  await f.business('u02', 'merge.activate', { id, planId })
  assert.deepEqual(roster()[0].map(e => e.userId), ['u06'])
  assert.equal(f.state().merges[0].state, 'confirming')
  const point = deadline - 2 * hour
  f.setNow(point)
  const locked = await f.task()
  assert.equal(locked.status, 'active')
  assert.match(locked.logs.find(l => l.point === point).result, /暂停原场提醒/)
  assert.deepEqual(sent(locked), sent(first))
  f.setNow(f.state().merges[0].expiresAt)
  const restored = await f.task()
  assert.equal(f.state().merges[0].state, 'failed')
  assert.deepEqual(roster(), before)
  assert.equal(restored.status, 'active')
  assert.match(restored.lines.join(''), /已恢复 2 人的原场报名/)
  assert.match(restored.lines.join(''), /正式报名 2 人，已确认 1 人/)
  assert.equal(restored.logs[0].noticeVersion, f.notice(f.a).version)
  assert.equal(restored.logs[0].risk.count, 2)
  assert.deepEqual(sent(restored), sent(first))
  assert.deepEqual(await f.task(), restored)
  await f.call('hostControl', { id: restored.id, version: restored.version, command: 'cancel' })
  const cancelled = await f.task()
  assert.equal(cancelled.status, 'cancelled')
  assert.deepEqual(await f.task(), cancelled)
  assert.deepEqual(roster(), before)
  assert.equal(f.intents().length, 1)
  assert.equal(f.state().merges.length, 1)
  assert.equal(f.state().requests.filter(r => r.action === 'event.remind').length, 0)
  assert.equal(f.state().messages.filter(m => m.title.includes('请及时确认是否参加')).length, 0)
})
