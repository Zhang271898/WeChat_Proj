const test = require('node:test')
const assert = require('node:assert/strict')
const { createState } = require('../miniprogram/services/domain/seed')
const { initialize } = require('../miniprogram/services/domain/notices')
const { lookup } = require('../miniprogram/services/assistant/lookup')
const { reader } = require('../miniprogram/services/assistant/reader')
const { parse } = require('../miniprogram/services/assistant/parse')

const minute = 60000, hour = 60 * minute
const day = Date.UTC(2030, 11, 31, 16) // 北京时间 2031 年 1 月 1 日零点
const now = day - hour
function fixture() {
  const orgId = 'org01', userId = 'u02'
  const s = createState('u01', now)
  s.members.push({ userId, orgId, memberId: 'member2', version: 1, status: 'active', role: 'member' })
  initialize(s, now)
  const base = s.notices[2]
  s.notices = []
  function add(id, title, fields = {}) {
    const n = { ...base, id, title, area: '东区', place: '北门隐蔽点', sample: false,
      start: day + 14 * hour, end: day + 16 * hour, deadline: day + 13 * hour,
      description: '请准时到场。', entries: [], ...fields }
    s.notices.push(n)
    return n
  }
  async function ask(plan, time = now) {
    const before = structuredClone(s)
    const ctx = reader(s, { userId, orgId, now: time, id: () => 'mock-id' })
    const result = await lookup({ text: '', keyword: '', fields: {}, dates: [], timeRange: [], ...plan }, ctx)
    assert.deepEqual(s, before, '查询不得改动传入的业务状态')
    return result
  }
  return { s, add, ask }
}

test('S2 搜索按北京时间、公开区域和权限过滤，羽球匹配羽毛球，标题中的私密集合点不外传', async () => {
  const { add, ask } = fixture()
  add('a', '羽毛球双打 北门隐蔽点')
  add('b', '羽球上午局', { start: day + 8 * hour, end: day + 10 * hour })
  add('c', '羽球私有群', { groupId: 'private-group' })
  add('d', '羽球取消场', { state: 'cancelled' })
  add('e', '羽球其他圈', { orgId: 'org02' })
  add('f', '羽球西区', { area: '西区' })
  add('g', '羽球已截止', { deadline: now })
  const data = await ask({ intent: 'find', text: '只看东区羽球', keyword: '羽毛球',
    dates: [day], timeRange: [720, 1080], fields: { area: '东区' } })
  assert.deepEqual(data.items.map(x => x.id), ['a'])
  assert.match(data.items[0].subtitle, /2031.*1.*1.*星期三.*14:00/)
  assert.doesNotMatch(JSON.stringify(data), /北门隐蔽点|私有群|其他圈|取消场|西区|已截止/)
})

test('S2 普通约球和篮球裁判培训分开，明确同名时按场次补问', async () => {
  const { add, ask } = fixture()
  add('a', '篮球友谊赛')
  add('b', '篮球友谊赛', { area: '西区' })
  add('c', '篮球裁判培训')
  add('d', '篮球裁判员资格培训')
  add('e', '篮球比赛招募裁判')
  const data = await ask(parse('找篮球友谊赛', { now }))
  assert.deepEqual(data.items.map(x => x.id), ['a', 'b', 'e'])
  assert.ok(data.items.every(x => x.selectable))
  assert.match(data.answer, /同名/)
  const course = await ask(parse('找篮球裁判培训', { now }))
  assert.deepEqual(course.items.map(x => x.id), ['c', 'd'])
  const chosen = await ask({ intent: 'find', targetId: 'b', keyword: '篮球' })
  assert.deepEqual(chosen.items.map(x => x.id), ['b'])
  assert.match(chosen.items[0].subtitle, /西区/)
})

test('S2 本场按旧版候补规则和本人邀请倒计时回答，过期后不续期、不虚构下一次邀请', async () => {
  const { add, s, ask } = fixture()
  s.rules.push({ ...s.rules[0], ruleVersion: 2, inviteMinutes: 45, confirmRelease: false })
  add('old', '周末场', { entries: [{ userId: 'u02', waiting: true, inviteUntil: now + 9 * minute }] })
  const plan = { intent: 'rules', text: '我的候补还有多久失效' }
  const current = await ask({ intent: 'rules', text: '当前圈子候补规则' })
  assert.match(current.answer, /45/)
  const general = await ask({ intent: 'rules', text: '候补邀请多久失效？' })
  assert.match(general.answer, /45/)
  assert.match((await ask({ intent: 'rules', text: '我的候补规则是什么？' })).answer, /45/)
  const reply = await ask(plan)
  assert.match(reply.answer, /9\s*分钟/)
  assert.match(JSON.stringify(reply), /V1/)
  assert.match(JSON.stringify(reply), /V2/)
  const expired = await ask(plan, now + 9 * minute)
  assert.match(expired.answer, /已过期|已失效/)
  delete s.notices[0].entries[0].inviteUntil
  assert.match((await ask(plan)).answer, /尚未|还未|未收到/)
})

test('S2 同名候补先选择再用原问题核对，个人倒计时不能使用别人的邀请时间', async () => {
  const { add, ask } = fixture()
  const queued = { userId: 'u02', waiting: true }
  const other = { userId: 'u01', waiting: true, inviteUntil: now + minute }
  add('a', '同名场次', { entries: [other, queued] })
  add('b', '同名场次', { area: '西区', entries: [other, { ...queued, inviteUntil: now + 12 * minute }] })
  const plan = { intent: 'rules', questionText: '我的候补还有多久失效' }
  const choice = await ask(plan)
  assert.equal(choice.items.length, 2)
  assert.ok(choice.items.every(i => i.selectable))
  const first = await ask({ ...plan, text: '第一场', targetId: 'a' })
  assert.match(first.answer, /尚未收到/)
  const second = await ask({ ...plan, text: '第二场', targetId: 'b' })
  assert.match(second.answer, /12 分钟/)
  assert.doesNotMatch(JSON.stringify(second), /u01|u02|23:01/)
})

test('S2 未入圈、暂停与历史版本缺失均只提供原页面入口，不拼造依据', async () => {
  const { s, add, ask } = fixture()
  add('a', '私有活动')
  for (const status of ['blocked', 'pending']) {
    s.members.at(-1).status = status
    for (const intent of ['find', 'schedule', 'merge', 'rules']) {
      const result = await ask({ intent, targetId: 'a' })
      assert.deepEqual(result.items, [])
      assert.doesNotMatch(JSON.stringify(result), /私有活动|15 分钟/)
      assert.ok(result.links.length)
    }
  }
  s.members.at(-1).status = 'active'
  const missing = await ask({ intent: 'rules', text: '请解释 V8 规则' })
  assert.match(missing.answer, /无法/)
  assert.ok(missing.links.some(i => i.url.includes('rules')))
})

test('S2 规则问答按可见同名场次消歧，指定目标重查，不可见目标不能回退到其他场次', async () => {
  const { ask, add } = fixture()
  add('a', '跨年篮球')
  add('b', '跨年篮球', { area: '西区' })
  add('c', '隐藏场次', { state: 'hidden' })
  const plan = { intent: 'rules', text: '《跨年篮球》的活动适用哪一版规则？', keyword: '跨年篮球' }
  const data = await ask(plan)
  assert.equal(data.items.length, 2)
  assert.ok(data.items.every(i => i.selectable))
  assert.match((await ask({ ...plan, targetId: 'b' })).answer, /V1/)
  const unknown = await ask({ ...plan, targetId: 'c' })
  assert.doesNotMatch(JSON.stringify(unknown), /隐藏场次|跨年篮球/)
  assert.ok(unknown.links.length)
})

test('S2 个人日程只列本人本圈，改期重算其他圈的时间冲突，不泄露其他圈信息', async () => {
  const { add, ask } = fixture()
  add('my', '我的主办场', { ownerId: 'u02', authorId: 'u02', end: day + 12 * hour, start: day + 10 * hour })
  add('other', '无关场次')
  add('private', '外圈私密日程', { orgId: 'org02', ownerId: 'u02', authorId: 'u02' })
  const list = await ask({ intent: 'schedule', text: '查我的日程' })
  assert.deepEqual(list.items.map(x => x.id), ['my'])
  const slot = await ask({ intent: 'schedule', text: '14 点到 15 点有冲突吗？', dates: [day], timeRange: [840, 900] })
  assert.match(JSON.stringify(slot), /已占用/)
  assert.doesNotMatch(JSON.stringify(slot), /外圈私密日程|private/)
  const draft = (h) => ask({ intent: 'publish', keyword: '篮球', fields: {
    start: day + h * hour, end: day + (h + 1) * hour, merge: true,
  } })
  const first = await draft(14)
  assert.doesNotMatch(JSON.stringify(first), /外圈私密日程|private/)
  assert.match(JSON.stringify(first), /已占用|存在冲突|有冲突/)
  assert.doesNotMatch(JSON.stringify(await draft(18)), /已占用|存在冲突|有冲突/)
})

test('S2 未发布草稿只按可见活动预览，不进入合办协商；已发布场次采用本人合办候选摘要', async () => {
  const { add, ask, s } = fixture()
  s.rules[0].allowMerge = true
  add('org', '下午篮球', { merge: true, ownerId: 'u02', authorId: 'u02' })
  add('peer', '匿名篮球伙伴', { merge: true })
  const data = await ask({ intent: 'merge', text: '找合办伙伴', targetId: 'org' })
  assert.match(data.answer, /1\s*(项|场|个|条)/)
  assert.doesNotMatch(JSON.stringify(data), /匿名篮球伙伴|北门隐蔽点/)
  const draft = { intent: 'publish', fields: { merge: true, start: day + 14 * hour, end: day + 15 * hour } }
  const queries = []
  const result = await lookup(draft, { ...reader(s, { now, orgId: 'org01', userId: 'u02', id: () => 'id' }),
    read: async (action) => { queries.push(action); return { items: [], rule: s.rules[0] } },
  })
  assert.ok(!queries.some(action => action.startsWith('merge.')))
  assert.match(JSON.stringify(result), /未发布|草稿/)
})

test('S2 规则问答按场次核对已截止、未确认释放和候补开关，不用当前版本覆盖原场', async () => {
  const { add, s, ask } = fixture()
  s.rules.push({ ...s.rules[0], ruleVersion: 2, inviteMinutes: 45, confirmRelease: false })
  add('a', '篮球友谊赛', { deadline: now, waitlist: false, entries: [{ userId: 'u02', waiting: false }] })
  const question = text => ask({ intent: 'rules', text: '《篮球友谊赛》' + text })
  const status = await question('我的候补还有多久失效')
  assert.match(status.answer, /未确认|未按时确认/)
  assert.doesNotMatch(status.answer, /已有正式名额/)
  assert.match(status.answer, /V1.*V2/)
  const wait = await question('候补规则是什么')
  assert.match(wait.answer, /未开放候补|未开启候补/)
  assert.doesNotMatch(wait.answer, /15 分钟|45 分钟/)
  assert.match((await question('还能报名吗')).answer, /报名已截止/)
  assert.deepEqual((await ask({ intent: 'schedule' })).items, [])
})

test('S2 报名条件区分有名额、仅候补与满员，入圈和无依据问题返回相应入口', async () => {
  const { add, ask } = fixture()
  const n = add('match', '校友球赛', { capacity: 1, waitlist: true })
  const status = () => ask({ intent: 'rules', text: '《校友球赛》还能报名吗' })
  assert.match((await status()).answer, /报名开放|开放报名|可报名|正在招募/)
  n.entries.push({ userId: 'u04', confirmedAt: now })
  assert.match((await status()).answer, /仅可登记候补|只能登记候补/)
  n.waitlist = false
  assert.match((await status()).answer, /已满/)
  const join = await ask({ intent: 'rules', text: '怎么加入圈子？' })
  assert.ok(join.links.some(l => l.url.includes('identity/detail')))
  const unknown = await ask({ intent: 'rules', text: '打车报销规则是什么？' })
  assert.match(unknown.answer, /未找到依据|无法核对/)
  assert.doesNotMatch(unknown.answer, /候补邀请/)
  assert.ok(unknown.links.length)
})
