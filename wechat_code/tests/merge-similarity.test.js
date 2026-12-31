const { test } = require('node:test')
const assert = require('node:assert/strict')
const { match } = require('../miniprogram/services/domain/mergeMatch')
const { evaluate } = require('../miniprogram/services/domain/mergeSimilarity')

// 固定场地、时间和资源，单独验证内容判断，并交换发布顺序再测一次。
function compare(left, right, category = '体育运动') {
  const notice = (value, ownerId) => ({
    orgId: 'org01',
    ownerId,
    category,
    area: '东区',
    place: '东区广场',
    start: 0,
    end: 120 * 60000,
    minMinutes: 30,
    minimum: 2,
    capacity: 6,
    venueLimit: 12,
    entries: [],
    roles: [],
    description: '欢迎同学一起参加',
    ...(typeof value === 'string' ? { title: value } : value),
  })
  const a = notice(left, 'u02')
  const b = notice(right, 'u04')
  const plan = match([a, b])
  assert.ok(plan)
  const result = evaluate(a, b, plan)
  assert.deepEqual(evaluate(b, a, plan), result)
  return result
}

for (const [a, b, category, expected] of [
  ['周六下午篮球组队', '周末篮球约球', '体育运动', true],
  ['周末旧书整理', '整理图书招募', '社区服务', true],
  ['周日晨跑', '一起跑步', '体育运动', true],
  ['周末星空观测', '星空观测招募', '活动招募', true],
  ['羽球双打', '羽毛球约球', '体育运动', true],
  ['篮球训练', '羽毛球训练', '体育运动', false],
  ['篮球场旁跳绳', '篮球场旁打羽毛球', '体育运动', false],
  ['社区义卖', '社区摄影活动', '社区服务', false],
  ['英语角', '英语四六级备考', '学习组队', false],
  ['篮球裁判培训', '篮球友谊赛', '体育运动', false],
]) {
  test('合办对照样例：' + a + ' / ' + b, () => {
    assert.equal(Boolean(compare(a, b, category)), expected)
  })
}

test('简称和英文同义词可出现在说明中，场馆名不能成为运动主题', () => {
  const a = { title: '周末组队', description: '羽球双打' }
  assert.equal(compare(a, 'Badminton 约球').topic, '羽毛球')
  assert.equal(compare('羽球馆旁跳绳', '羽毛球约球'), null)
  assert.equal(compare('羽球场旁集合', '羽毛球约球'), null)
})

test('同项运动区分裁判培训、球员训练和比赛，资源互补不能抵消目的冲突', () => {
  assert.equal(compare('足球裁判员培训班', '足球联赛'), null)
  assert.equal(compare('羽球赛前训练', '羽毛球比赛'), null)
  assert.equal(compare('篮球比赛裁判培训', '篮球比赛'), null)
  assert.equal(compare('篮球裁判学习班', '篮球运球训练'), null)
  assert.equal(compare('篮球单项训练', '篮球赛'), null)
  const course = { title: '篮球裁判培训', requires: '哨子' }
  const game = { title: '篮球友谊赛', provides: '哨子' }
  assert.equal(compare(course, game), null)
})

test('训练赛可以与友谊赛匹配，培训课程不与普通约球匹配', () => {
  assert.ok(compare('篮球训练赛', '篮球友谊赛'))
  assert.ok(compare('篮球比赛（无需培训）', '篮球友谊赛'))
  assert.ok(compare('篮球训练馆友谊赛', '篮球赛'))
  assert.equal(compare('篮球裁判培训', '篮球约球'), null)
  assert.equal(compare('羽球培训', '羽毛球约球'), null)
})

test('标题中的明确目的优先，缺失时用说明补充，不能单凭“裁判”判为培训', () => {
  const a = { title: '周末篮球', description: '本次安排裁判员培训' }
  const b = { title: '篮球组队', description: '校园篮球友谊赛' }
  assert.equal(compare(a, b), null)
  const game = { title: '篮球友谊赛', description: '赛前安排裁判培训' }
  assert.ok(compare(game, '篮球比赛招募裁判'))
  assert.ok(compare('篮球裁判培训', '篮球裁判员培训班'))
  assert.ok(compare('羽球训练', '羽毛球基础练习'))
  assert.ok(compare('篮球组队', '篮球友谊赛'))
})

test('明确的单打、双打安排互斥，未限制打法或两种都可时允许匹配', () => {
  assert.equal(compare('羽球双打', '羽毛球单打'), null)
  assert.ok(compare('羽球双打', '羽毛球单打、双打均可'))
  assert.ok(compare('羽球单打', { title: '羽毛球单双打均可', description: '双打自带搭档' }))
  assert.ok(compare('羽球双打', '羽毛球约球'))
})
