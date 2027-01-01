// 真实 demo 请求、串行队列和业务回执，wx 存储与时钟仅在当前进程中模拟。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./assistant-helper')
const { request } = require('../miniprogram/services/api')

const base = Date.UTC(2031, 0, 2, 2)
const minute = 60000
const start = base + 120 * minute, end = base + 180 * minute
const privatePlace = '校内活动室B317'
async function fixture(t, automatic = false, roles = []) {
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
  const create = async (user, title, extra = {}) => (await business(user, 'notice.create', {
    draft: {
      title, kind: 'event', area: '东区', category: '体育运动', description: '请准时到场',
      place: privatePlace, start, end, deadline: base + 60 * minute, minimum: 1, capacity: 4,
      merge: true, images: [], roles: [], reward: '', ...extra,
    },
  })).id
  const a = await create('u02', automatic ? '篮球约球' : '活动甲', { roles })
  const b = await create('u04', automatic ? '篮球友谊赛' : '活动乙')
  const read = () => env.call('conversation')
  const ask = async (text = '分析合办机会') => {
    env.switchTo('u02')
    await env.act('ask', { text, zone: 'Asia/Shanghai', revision: (await read()).revision, fresh: true })
    return read()
  }
  const prepare = async (targetId = b) =>
    env.act('prepare', { op: 'suggest', revision: (await read()).revision, targetId })
  const review = id => env.call('review', { id })
  const commit = id => env.act('commit', { id, version: 1, confirmed: true })
  return { ...env, a, b, read, ask, prepare, review, commit, notice, state, create, business, setNow: n => { now = n } }
}

test('S3 合办对话从只读到逐项确认，重复提交只通知一次，双方需在原页回应', async t => {
  const f = await fixture(t)
  const before = structuredClone(f.state())
  const onlyRead = (await f.ask('分析合办机会，只看看，别发邀请')).session
  assert.equal(onlyRead.items[0].operations.length, 0)
  await assert.rejects(f.prepare(), { code: 'STALE' })
  const { session } = await f.ask()
  assert.equal(session.items[0].id, f.b)
  assert.deepEqual(session.items[0].operations.map(o => o.op), ['suggest'])
  await assert.rejects(f.prepare(f.a), { code: 'STALE' })
  const order = await f.prepare()
  const view = await f.review(order)
  assert.equal(view.order.status, 'ready')
  assert.equal(view.info.block, '')
  assert.match(view.info.effect, /站内信.*本人确认/)
  assert.doesNotMatch(JSON.stringify(view), /B317|活动乙|周舟/)
  assert.deepEqual(f.state(), before)
  await assert.rejects(f.act('commit', { id: order, version: 1, confirmed: false }), { code: 'INVALID' })
  assert.deepEqual(await Promise.all([f.commit(order), f.commit(order)]), [order, order])
  const { merges, messages } = f.state()
  assert.equal(merges.length, 1)
  const m = merges[0]
  assert.deepEqual(m.consents, { u02: 'pending', u04: 'pending' })
  assert.equal(messages.filter(x => x.targetId === 'merge:' + m.id && x.recipientId === 'u04').length, 1)
  const done = await f.review(order)
  assert.equal(done.order.status, 'done')
  assert.match(done.info.summary, /征求同意/)
  assert.equal(done.info.links[0].url, '../merge/detail?id=' + m.id + '&orgId=org01')
  assert.match(done.info.lines.join(''), /历史样本不足|还缺/)
  assert.equal((await f.read()).session.items[0].id, m.id)
  await assert.rejects(f.prepare(), { code: 'STALE' })
  f.switchTo('u04')
  await assert.rejects(f.review(order), { code: 'NOT_FOUND' })
})

test('S3 自动合办已推荐时只打开同一条详情，普通成员不可借助对话读取风险', async t => {
  const f = await fixture(t, true)
  const before = structuredClone(f.state())
  const m = before.merges[0]
  const { session } = await f.ask()
  assert.equal(session.items[0].id, m.id)
  assert.deepEqual(session.items[0].operations, [])
  assert.match(session.items[0].detail, /系统匹配/)
  assert.equal(session.items[0].url, '../merge/detail?id=' + m.id + '&orgId=org01')
  await assert.rejects(f.prepare(m.id), { code: 'STALE' })
  await assert.rejects(f.prepare(f.b), { code: 'STALE' })
  assert.deepEqual(f.state(), before)
  assert.equal(f.state().messages.filter(x => x.eventKey === 'recommend:' + m.id).length, 2)
  f.switchTo('u01')
  await f.act('ask', { text: '分析合办机会', zone: 'Asia/Shanghai', revision: (await f.read()).revision, fresh: true })
  const admin = (await f.read()).session
  assert.doesNotMatch(JSON.stringify(admin), /系统匹配|预计到场|历史样本|岗位缺|活动室B317/)
  assert.equal(admin.items.length, 0)
})

test('S3 预览后另一负责人修改活动，旧意向停止，不发信也不新增协商', async t => {
  const f = await fixture(t)
  await f.ask()
  const id = await f.prepare()
  await f.business('u01', 'notice.join', { id: f.b, version: f.notice(f.b).version, role: '' })
  f.switchTo('u02')
  const after = structuredClone(f.state())
  assert.equal((await f.review(id)).order.status, 'expired')
  await assert.rejects(f.commit(id), { code: 'STALE' })
  assert.deepEqual(f.state(), after)
})

test('S3 合办拒绝后回读终态，加入第三场也不能绕过成对拒绝', async t => {
  const f = await fixture(t)
  await f.ask()
  const order = await f.prepare()
  await f.commit(order)
  const id = f.state().merges[0].id
  await f.business('u04', 'merge.reply', { id, decision: 'reject' })
  const c = await f.create('u01', '活动丙')
  const { session } = await f.ask()
  assert.ok(!session.items.some(x => x.id === f.b))
  assert.match((await f.review(order)).info.summary, /已拒绝/)
  const before = structuredClone(f.state())
  await assert.rejects(f.prepare(f.b), { code: 'STALE' })
  await assert.rejects(f.business('u02', 'merge.suggest', { noticeId: f.a, noticeIds: [f.b, c] }), { code: 'INVALID' })
  assert.deepEqual(f.state().merges, before.merges)
  assert.deepEqual(f.state().messages, before.messages)
})

test('S3 原业务要求共同确认与本人转场，二次确认不足后，助手只回读恢复结果', async t => {
  const f = await fixture(t, false, [{ name: '讲师', minimum: 1, skill: '授课' }])
  for (const [uid, id, role] of [['u03', f.a, '讲师'], ['u05', f.b, '']]) {
    await f.business(uid, 'org.apply', { method: 'invite', inviteCode: 'JL2026' })
    await f.business(uid, 'notice.join', { id, version: f.notice(id).version, role })
    await f.business(uid, 'event.confirm', { id, version: f.notice(id).version })
  }
  const roster = () => [f.a, f.b].map(id => f.notice(id).entries)
  const before = structuredClone(roster())
  await f.ask()
  const order = await f.prepare()
  await f.commit(order)
  const id = f.state().merges[0].id
  for (const user of ['u02', 'u04']) await f.business(user, 'merge.reply', { id, decision: 'agree' })
  await f.business('u02', 'merge.confirm', { id, title: '新场', hostId: 'u02', capacity: 2, venueLimit: 4, start, end })
  const planId = f.state().merges[0].config.planId
  await f.business('u04', 'merge.review', { id, planId, decision: 'agree' })
  for (const uid of ['u03', 'u05']) {
    const { my } = await f.business(uid, 'merge.detail', { id })
    await f.act('ask', { text: '分析合办机会', zone: 'Asia/Shanghai', revision: (await f.read()).revision, fresh: true })
    const prompt = (await f.read()).session.items[0]
    assert.deepEqual(prompt.operations, [])
    assert.match(prompt.detail, /本人.*决定是否转场/)
    assert.doesNotMatch(JSON.stringify(prompt), /B317|ticket|预计到场|岗位缺|历史样本/)
    await f.business(uid, 'merge.transfer', { id, planId, ticket: my.ticket, decision: true })
  }
  await f.business('u02', 'merge.activate', { id, planId })
  assert.deepEqual(roster(), [[], []])
  const locked = (await f.ask()).session.items[0]
  assert.equal(locked.id, id)
  assert.match(locked.detail, /等待成员确认新场/)
  assert.deepEqual(locked.operations, [])
  f.setNow(f.state().merges[0].expiresAt)
  const unprocessed = structuredClone(f.state())
  const waiting = await f.review(order)
  assert.doesNotMatch(waiting.info.lines.join(''), /已恢复/)
  assert.deepEqual(f.state(), unprocessed)
  await f.business('u02', 'merge.detail', { id })
  assert.deepEqual(roster(), before)
  const recovered = structuredClone(f.state())
  const result = await f.review(order)
  assert.match(result.info.summary, /未成行/)
  assert.match(result.info.lines.join(''), /已恢复.*报名/)
  assert.doesNotMatch(JSON.stringify(result), /B317|ticket|entryId|个人履约/)
  assert.deepEqual(f.state(), recovered)
})
