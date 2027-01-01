const test = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./assistant-helper')
const { request } = require('../miniprogram/services/api')
const { parse } = require('../miniprogram/services/assistant/parse')

const hour = 3600000
const day = Date.UTC(2031, 1, 7, 16)
const now = day - 12 * hour
const teacher = { name: '讲师', minimum: 1, skill: '演示' }
const helper = { name: '签到', minimum: 1, skill: '' }
const member = (userId, role = '', more = {}) => ({
  userId, role, entryId: 'r' + userId, waiting: false, at: now - hour, ...more,
})
async function fixture(t) {
  t.mock.method(Date, 'now', () => now)
  const env = setup()
  await request('notice.list')
  const state = env.store.get(env.key)
  const base = state.notices[2]
  state.notices = []
  function add(id, start, extra = {}) {
    state.notices.push({
      ...base, id, sample: false, area: '东区', place: '私密门牌', title: '羽毛球 ' + id,
      start: day + start * hour, end: day + (start + 1) * hour, deadline: day, ...extra,
    })
  }
  async function ask(text, fresh = true) {
    const before = structuredClone(env.store.get(env.key))
    const { revision } = await env.call('conversation')
    await env.act('ask', { text, revision, fresh, zone: 'Asia/Shanghai' })
    const { session } = await env.call('conversation')
    assert.deepEqual(env.store.get(env.key), before, '查询不得写入业务或发出通知')
    return session
  }
  return { add, ask, state, env }
}
const ids = r => r.items.map(i => i.id)

test('S3 跨圈、隐藏、已取消、已截止、条件不符和已锁定场次过滤，首屏至多三场，选择具备原因和下一步', async t => {
  const { add, ask } = await fixture(t)
  for (const [i, extra] of [
    { orgId: 'org02' }, { state: 'hidden' }, { state: 'cancelled' },
    { groupId: 'internal-group' }, { deadline: now }, { mergeLock: 'locked' },
    { category: '社区服务' }, { area: '西区' },
  ].entries()) add('不可见' + i, 12, extra)
  add('上午', 9)
  for (const h of [16, 14, 13, 15]) add('场次' + h, h)
  const session = await ask('明天下午只找东区体育运动的羽球，别报名')
  assert.equal(session.intent, 'find')
  assert.deepEqual(ids(session), ['场次13', '场次14', '场次15'])
  assert.match(session.answer, /4 场.*3 场/)
  assert.match(session.restrictions.join(''), /不报名/)
  for (const item of session.items) {
    assert.ok(item.reason && item.verify && item.next)
    assert.equal(item.version, 1)
    assert.equal(item.status, 'formal')
    assert.equal(item.seats, 2)
    assert.equal(item.canJoin, true)
    assert.doesNotMatch(JSON.stringify(item), /私密门牌|不可见|\d+米|entries|roster/)
  }
})
test('S3 区域、时段、岗位偏好影响排序，硬限制收窄候选，纠正条件后重算', async t => {
  const { add, ask } = await fixture(t)
  add('A', 8, { area: '西区' })
  add('B', 9)
  add('C', 14, { roles: [teacher] })
  add('D', 15, { area: '西区', roles: [helper] })
  assert.deepEqual(ids(await ask('找羽球，下午优先，优先东区')), ['C', 'B', 'D'])
  const changed = await ask('改到西区，下午', false)
  assert.deepEqual(ids(changed), ['D'])
  const soft = await ask('找羽球，签到岗位优先')
  assert.deepEqual(ids(soft), ['D', 'A', 'B'])
  const hard = await ask('找有讲师岗位的羽毛球活动')
  assert.deepEqual(ids(hard), ['C'])
  assert.equal(hard.items[0].role, '讲师')
  assert.deepEqual(ids(await ask('找活动，岗位：签到')), ['D'])
})
test('S3 候补邀请占位，名额多优先；仅正式、仅候补和均接受三种条件相互独立', async t => {
  const { add, ask } = await fixture(t)
  add('A', 8, { entries: [member('u04')] })
  add('B', 12, { entries: [member('u04'), member('u06', '', { waiting: true, inviteUntil: now + hour })] })
  add('C', 15, { capacity: 4 })
  assert.deepEqual(ids(await ask('找羽球，名额多优先')), ['C', 'A', 'B'])
  assert.deepEqual(ids(await ask('找羽球，至少两个空位')), ['C'])
  const waiting = await ask('找羽球，只登记候补')
  assert.deepEqual(ids(waiting), ['B'])
  assert.equal(waiting.items[0].status, 'waiting')
  assert.equal(waiting.items[0].seats, 0)
  assert.equal(waiting.items[0].expected, 'waiting')
  assert.match(waiting.items[0].verify, /不保证/)
  assert.deepEqual(ids(await ask('只接受正式报名', false)), ['A', 'C'])
  assert.deepEqual(ids(await ask('正式或候补都可以', false)), ['A', 'C', 'B'])
  const conflict = await ask('找羽球，只接受正式报名，只登记候补')
  assert.deepEqual(ids(conflict), [])
  assert.ok(conflict.questions.some(q => q.includes('只接受正式报名')))
})
test('S3 按岗位预留核实名额，满员时说明讲师确认缺口，不能推荐其他岗位替代', async t => {
  const { add, ask } = await fixture(t)
  const roles = [teacher, helper]
  const signed = member('u04', '签到', { confirmedAt: now })
  add('A', 9, { roles, entries: [signed] })
  add('B', 10, { roles, waitlist: false, entries: [signed, member('u06', '讲师')] })
  add('C', 11, { roles, requireQualification: true })
  const r = await ask('找羽球，岗位：签到')
  assert.equal(r.items[0].status, 'waiting')
  assert.match(r.items[0].verify, /讲师缺 1 人/)
  assert.equal(r.items[1].status, 'blocked')
  assert.match(r.items[1].verify, /按已确认人数.*讲师缺 1 人.*满员/)
  assert.equal(r.items[2].canJoin, false)
  assert.match(r.items[2].verify, /需本人确认岗位技能/)
  assert.deepEqual(ids(await ask('找羽球，岗位：讲师，只接受正式报名')), ['A'])
})
test('S3 只读查询展示冲突，不回传其他圈子的私密活动；无结果允许改条件或自建', async t => {
  const { add, ask } = await fixture(t)
  add('A', 8)
  add('外圈私密活动', 8, { orgId: 'org02', ownerId: 'u02' })
  add('B', 14)
  const r = await ask('先看看羽球')
  assert.deepEqual(ids(r), ['B', 'A'])
  assert.equal(r.items[1].status, 'conflict')
  assert.equal(r.items[1].canJoin, false)
  assert.doesNotMatch(JSON.stringify(r), /外圈私密活动/)
  assert.deepEqual(ids(await ask('找羽毛球，避开日程冲突')), ['B'])
  const none = await ask('找羽球，上午，不要与日程冲突')
  assert.deepEqual(ids(none), [])
  assert.equal(none.canDraft, true)
})
test('S3 同名场次保留补问并限制首屏，调整范围后可以选到其余场次', async t => {
  const { add, ask, state, env } = await fixture(t)
  for (let i = 0; i < 5; i++) add(String(i), i + 9, { title: '羽球赛' })
  const initial = await ask('找羽球')
  assert.match(initial.answer, /同名/)
  assert.ok(initial.items.every(i => i.selectable))
  assert.deepEqual(ids(initial), ['0', '1', '2'])
  assert.deepEqual(ids(await ask('改成下午', false)), ['3', '4'])
  const { revision } = await env.call('conversation')
  await env.act('select', { targetId: '3', revision })
  assert.deepEqual(ids((await env.call('conversation')).session), ['3'])
  const selected = state.notices.find(n => n.id === '3')
  selected.start = day + 8 * hour
  selected.version++
  assert.deepEqual(ids((await env.call('conversation')).session), [], '已选活动改到上午后不再满足检索条件')
})
test('S3 本人单次提醒进入日程查看未确认状态，不创建托管或发送消息', async t => {
  const { add, ask } = await fixture(t)
  add('A', 10, { ownerId: 'u02', entries: [member('u04')] })
  add('B', 13, { ownerId: 'u02', entries: [member('u04', '', { confirmedAt: now })] })
  add('C', 15, { entries: [member('u02')] })
  for (const text of ['提醒未确认成员', '找我发起的活动，提醒还没确认的人']) {
    const r = await ask(text)
    assert.equal(r.intent, 'schedule')
    assert.deepEqual(ids(r), ['A', 'B'])
    assert.ok(r.items[0].host && r.items[0].canRemind)
    assert.equal(r.items[1].canRemind, false)
  }
  assert.equal(parse('托管活动，提醒未确认成员').intent, 'host')
  assert.equal(parse('不要提醒未确认成员').restrictions.includes('不提醒'), true)
})
