const { test } = require('node:test')
const assert = require('node:assert/strict')
const { combinations } = require('../miniprogram/services/domain/mergeGroups')

const minute = 60000
const activity = (id, count = 0, patch = {}) => ({
  id,
  ownerId: 'owner' + id,
  orgId: 'org01',
  area: '东区',
  place: '球馆',
  category: '体育运动',
  title: '周末篮球组队',
  start: 0,
  end: 120 * minute,
  minimum: 10,
  capacity: 15,
  minMinutes: 30,
  roles: [],
  entries: Array.from({ length: count }, (_, i) => ({ userId: id + '-' + i, role: '' })),
  ...patch,
})

test('三方资源共同覆盖，任意两场都缺资源时仍有三方解', () => {
  const items = ['篮球', '哨子', '计分牌'].map((provides, i) =>
    activity(String(i), 0, { requires: '篮球、哨子、计分牌', provides })
  )
  const { pairs, groups } = combinations(items[0], items.slice(1))
  assert.equal(pairs.length, 0)
  assert.equal(groups.length, 1)
  const { recommendation: r } = groups[0]
  assert.equal(
    r.score,
    Object.values(r.parts).reduce((sum, n) => sum + n, 0)
  )
})
test('组内任意两场冲突、相同负责人、无公共时间或关键岗位不兼容均不能聚合', () => {
  const base = activity('a')
  for (const [x, y] of [
    [{ title: '篮球裁判培训' }, { title: '篮球友谊赛' }],
    [{ ownerId: 'c' }, { ownerId: 'c' }],
    [{ end: 60 * minute }, { start: 65 * minute }],
    [{ area: '西区' }, {}],
    [{ requires: '裁判哨' }, {}],
    [
      { roles: [{ name: '教练', minimum: 1, skill: '甲' }] },
      { roles: [{ name: '教练', minimum: 1, skill: '乙' }] },
    ],
  ])
    assert.equal(combinations(base, [activity('b', 0, x), activity('c', 0, y)]).groups.length, 0)
})
test('同组每对按真正共同时间重算，不能用两两较长的窗口冒充共同窗口', () => {
  const a = activity('a')
  const b = activity('b', 0, { start: -30 * minute, end: 90 * minute })
  const c = activity('c', 0, { start: 30 * minute, end: 150 * minute })
  const { groups } = combinations(a, [b, c])
  assert.equal(groups[0].recommendation.minutes, 60)
  assert.equal(groups[0].recommendation.parts.time, 13)
  assert.equal(combinations(a, [b, c], (x, y) => x === a).groups.length, 0)
})
test('五场为上限，候选过多仍保留所有双场匹配', () => {
  const peers = Array.from({ length: 14 }, (_, i) => activity(String(i)))
  const { pairs, groups, limited } = combinations(activity('a'), peers)
  assert.equal(pairs.length, 14)
  assert.equal(limited, true)
  assert.equal(groups.length, 781)
  assert.equal(Math.max(...groups.map((x) => x.list.length)), 5)
})

const { rank } = require('../miniprogram/services/domain/mergeBenefit')
test('4+5 人可共用 8 人门槛，9 人是意向而非新场确认，原场最低人数不变', () => {
  const a = activity('a', 4, { minimum: 8 })
  const b = activity('b', 5, { minimum: 8 })
  b.entries.push({ userId: 'waiting', waiting: true }, { userId: 'changed', reconfirm: true })
  const { benefit: info } = rank(combinations(a, [b])).best
  assert.equal(info.minimum, 8)
  assert.equal(info.suggestedCapacity, 9)
  assert.equal(info.originalGap, 7)
  assert.equal(info.gain, 9)
  assert.equal(info.count, 9)
  assert.equal(a.minimum, 8)
  assert.equal(b.minimum, 8)
})
test('3+4+5 人时选择三场，排除可独立成行的另一场和未报名的空场', () => {
  const peers = [activity('b', 4), activity('c', 5), activity('d', 10), activity('e')]
  for (const list of [peers, peers.slice().reverse()]) {
    const { best } = rank(combinations(activity('a', 3), list))
    assert.deepEqual(best.list.map((x) => x.id).sort(), ['a', 'b', 'c'])
    assert.equal(best.benefit.gain, 12)
  }
})
test('重复报名、场地超额、岗位缺人时不虚报收益，岗位总数约束推荐人数', () => {
  const a = activity('a', 6)
  const b = activity('b', 6)
  b.entries[0].userId = a.entries[0].userId
  const compare = (n) => rank(combinations(a, [n])).best.benefit
  assert.equal(compare(b).count, 11)
  assert.equal(compare(b).gain, 0)
  assert.equal(compare(activity('c', 10, { venueLimit: 15 })).excess, 1)
  const roles = [{ name: '裁判', skill: '', minimum: 11 }]
  const info = compare(activity('d', 6, { roles }))
  assert.equal(info.minimum, 11)
  assert.equal(info.roleGap, 11)
  assert.equal(info.gain, 0)
})
