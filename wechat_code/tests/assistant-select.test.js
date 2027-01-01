const test = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./assistant-helper')
const { request } = require('../miniprogram/services/api')

const now = Date.UTC(2031, 0, 4, 2) // 北京时间周六上午
const hour = 3600000
async function fixture(t, text = '找篮球友谊赛') {
  const env = setup()
  t.mock.method(Date, 'now', () => now)
  await request('notice.list')
  const business = env.store.get(env.key)
  const sample = business.notices[2]
  const event = (id, fields) => ({
    ...sample, id, title: '篮球友谊赛', area: '东区', start: now + 6 * hour,
    deadline: now + 5 * hour, end: now + 8 * hour, ...fields,
  })
  business.notices = [
    event('east'), event('west', { area: '西区' }), event('other', { title: '排球竞赛' }),
    event('hidden', { state: 'hidden' }), event('foreign', { orgId: 'org02' }),
  ]
  const read = () => env.call('conversation')
  const ask = async text => env.act('ask', { text, zone: 'Asia/Shanghai', revision: (await read()).revision, fresh: true })
  const sessionId = await ask(text)
  const { session, revision } = await read()
  const select = (targetId, options) => env.act('select', { targetId, revision }, options)
  return { ...env, business, sessionId, session, revision, ask, read, select }
}

test('S2 选场须在同名补问的当前可选项中，伪造、不可见、其他圈与无关场次均拒绝', async t => {
  const env = await fixture(t)
  assert.deepEqual(env.session.items.filter(i => i.selectable).map(i => i.id), ['east', 'west'])
  const original = structuredClone(env.business)
  for (const id of ['made-up', 'hidden', 'foreign', 'other']) {
    await assert.rejects(env.select(id), { code: 'STALE' })
    assert.equal((await env.read()).revision, env.revision)
  }
  assert.equal(await env.select('west'), env.sessionId)
  const selected = await env.read()
  assert.deepEqual(selected.session.items.map(i => i.id), ['west'])
  assert.equal(selected.session.items[0].selectable, false)
  await assert.rejects(env.act('select', { revision: selected.revision, targetId: 'east' }), { code: 'STALE' })
  assert.deepEqual(env.business, original)
})

test('S2 过期、下架或条件已变的旧选项即时失效，失败不保存目标也不触发业务更新', async t => {
  const env = await fixture(t)
  const row = env.business.notices[0]
  for (const change of [{ deadline: now }, { state: 'hidden' }, { title: '训练课' }]) {
    env.business.notices[0] = { ...row, ...change }
    const original = structuredClone(env.business)
    await assert.rejects(env.select('east'), { code: 'STALE' })
    assert.deepEqual(env.business, original)
    assert.equal((await env.read()).revision, env.revision)
  }
  env.business.notices[0] = row
  await env.ask('查看我的日程')
  await assert.rejects(env.select('east'), { code: 'STALE' })
})

test('S2 重试原选场请求直接使用回执，即使活动后来失效也不重复保存或放宽请求号约束', async t => {
  const env = await fixture(t)
  const key = { requestId: 'select-same-request-001' }
  assert.equal(await env.select('east', key), env.sessionId)
  env.business.notices[0].deadline = now
  assert.equal(await env.select('east', key), env.sessionId)
  await assert.rejects(env.select('west', key), { code: 'KEY_REUSED' })
  const { revision, session } = await env.read()
  assert.equal(revision, env.revision + 1)
  assert.equal(session.items.length, 0)
})

test('S2 时间歧义尚未澄清时，不能通过选择接口绕过补问', async t => {
  const env = await fixture(t, '这周末找篮球友谊赛')
  assert.ok(env.session.questions.length)
  assert.equal(env.session.items.length, 0)
  await assert.rejects(env.select('east'), { code: 'STALE' })
})

test('S2 规则问答选场重查本人候补记录，保留原问题，成员资格撤销后拒绝旧卡', async t => {
  const env = await fixture(t)
  const [east, west] = env.business.notices
  east.entries = [{ userId: 'u02', waiting: true }]
  west.entries = [{ userId: 'u02', waiting: true, inviteUntil: now + 12 * 60000 }]
  await env.ask('我的候补还有多久失效？')
  const { session, revision } = await env.read()
  assert.ok(session.items.some(i => i.id === 'west' && i.selectable))
  const select = () => env.act('select', { targetId: 'west', revision })
  const entries = west.entries
  west.entries = []
  await assert.rejects(select(), { code: 'STALE' })
  west.entries = entries
  await select()
  assert.match((await env.read()).session.answer, /12 分钟/)
  await env.ask('我的候补还有多久失效？')
  const next = await env.read()
  const member = env.business.members.find(m => m.userId === 'u02' && m.orgId === 'org01')
  member.status = 'blocked'
  member.version++
  await assert.rejects(env.act('select', { targetId: 'west', revision: next.revision }), { code: 'DENIED' })
  assert.equal((await env.read()).session, null)
})
