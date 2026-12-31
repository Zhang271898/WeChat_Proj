const { test } = require('node:test')
const assert = require('node:assert/strict')
const { assess } = require('../miniprogram/services/domain/mergeRisk')

const now = Date.UTC(2030, 0, 1)
const day = 86400000
const m = { orgId: 'o', category: '体育运动', state: 'pending', capacity: 12 }
function data() {
  const notices = [0, 0, 90].map((age, i) => ({
    ...m,
    id: 'n' + i,
    kind: 'event',
    closedAt: now - age * day,
  }))
  const fulfillments = notices.flatMap(({ id, orgId, category, closedAt }, i) =>
    [0, 1].map((j) => ({
      eventId: id,
      orgId,
      category,
      closedAt,
      userId: 'member' + (i + j),
      role: 'member',
      result: i === 2 ? 'absent' : 'present',
    }))
  )
  return { notices, fulfillments, appeals: [] }
}
const advice = { count: 10, minimum: 9, roleGap: 0 }
const evaluate = (s) => assess(s, m, now, advice)
test('近期记录权重更高，汇总到场率和人数不暴露个人信息', () => {
  const risk = evaluate(data())
  assert.equal(risk.rate, 80)
  assert.equal(risk.expected, 8)
  assert.match(risk.hint, /准备候补/)
  assert.ok(!JSON.stringify(risk).includes('member'))
})
test('申诉中剔除，改判后按修正结果实时重算，缺少样本不猜测', () => {
  const s = data()
  s.appeals.push({ ...s.fulfillments[4], status: 'pending' })
  assert.equal(evaluate(s).available, false)
  assert.equal(evaluate(s).expected, undefined)
  s.appeals[0].status = 'correct'
  s.fulfillments[4].result = 'present'
  assert.equal(evaluate(s).rate, 90)
  assert.match(evaluate(s).hint, /达到最低/)
})
test('外圈、不同类别、主持记录、重复记录、未结案和已取消的记录不进入预测', () => {
  const s = data()
  for (const patch of [
    {},
    { orgId: 'x' },
    { category: '社区服务' },
    { role: 'host' },
    { closedAt: now + day },
    { closedAt: now - 366 * day },
    { result: 'closed' },
  ])
    s.fulfillments.push({ ...s.fulfillments[4], userId: 'test' + s.fulfillments.length, ...patch })
  s.fulfillments[6] = { ...s.fulfillments[4] }
  assert.equal(evaluate(s).samples, 6)
  for (const patch of [{ closedAt: 0 }, { cancelledAt: now }, { state: 'cancelled' }]) {
    const d = data()
    Object.assign(d.notices[0], patch)
    assert.equal(evaluate(d).available, false)
  }
  for (const [i, r] of s.fulfillments.entries()) r.userId = 'member' + (i % 2)
  assert.equal(evaluate(s).available, false)
})
test('征集转场时仅以明确同意者估算，岗位缺口优先提醒', () => {
  const risk = assess(data(), { ...m, state: 'transferring' }, now, advice, {
    yes: 5,
    roles: [{ gapNow: 1 }],
  })
  assert.equal(risk.count, 5)
  assert.equal(risk.expected, 4)
  assert.match(risk.hint, /岗位还缺 1/)
})
