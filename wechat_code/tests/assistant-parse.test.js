const test = require('node:test')
const assert = require('node:assert/strict')
const { parse } = require('../miniprogram/services/assistant/parse')
const { categories, validate } = require('../miniprogram/services/domain/notices')
const areas = ['东区', '西区', '体育馆', '图书馆']
const stamp = (day, time = '00:00') => Date.parse(day + 'T' + time + ':00+08:00')
const now = stamp('2026-12-31', '08:00') // 周四
const read = (text, previous, options = {}) => parse(text, { areas, categories, now, previous, ...options })

test('S2 九种意图分开识别，限制词先于报名、发布和邀请', () => {
  for (const [input, intent] of [
    ['我的候补还有多久失效？', 'rules'], ['周末想打羽球，先看看', 'find'],
    ['帮我组织周六的篮球活动', 'publish'], ['帮我借辆推车，两天内都行', 'help'],
    ['明天我的日程有冲突吗', 'schedule'], ['看看有没有合办伙伴', 'merge'],
    ['托管这场活动', 'host'], ['以后每周六下午帮我留意东区篮球活动', 'repeat'],
    ['看看这场的复盘报告', 'report'], ['我只想看看', 'find'], ['今天吃什么', 'clarify'],
  ]) assert.equal(read(input).intent, intent, input)
  const only = read('只找活动，别报名、别发布，也不要发合办邀请')
  assert.equal(only.intent, 'find')
  assert.deepEqual(only.goals, ['find'])
  assert.match(only.restrictions.join(''), /报名/)
  assert.ok(!only.fields.merge)
  assert.doesNotMatch(only.steps.join(''), /创建|发布|报名|邀请/)
})

test('S2 主办与参加的歧义分轮补问，单说取消不能指向真实活动', () => {
  const unclear = read('帮我约十个人打球')
  assert.equal(unclear.intent, 'clarify')
  assert.match(unclear.questions[0], /组织.*参加|参加.*组织/)
  const host = read('我来组织', unclear)
  assert.equal(host.intent, 'publish')
  assert.match(host.questions[0], /球/)
  assert.match(host.questions.join(''), /10 人.*最低.*上限/)
  const sport = read('羽球，明天下午', host)
  assert.equal(sport.keyword, '羽毛球')
  assert.equal(sport.intent, 'publish')
  assert.ok(!sport.questions.some(q => /哪种球|什么球/.test(q)))
  const counted = read('按最低人数算，最多十四人', sport)
  assert.equal(counted.fields.minimum, 10)
  assert.equal(counted.fields.capacity, 14)
  assert.equal(counted.questions.length, 0)
  const join = read('我想参加', unclear)
  assert.match(join.questions[0], /球/)
  const find = read('羽球，明天下午', join)
  assert.equal(find.intent, 'find')
  assert.match(find.restrictions.join(''), /10 人/)
  assert.equal(find.questions.length, 0)
  const cancel = read('取消刚才的', sport)
  assert.equal(cancel.intent, 'cancel')
  assert.match(cancel.questions.join(''), /草稿.*托管.*报名/)
  assert.notEqual(read('不要取消活动，只看看日程').intent, 'cancel')
})

test('S2 多目标按条件拆解，不能把查找伙伴当成公开、托管或代发意向授权', () => {
  const goal = read('帮我组织一场周六下午的篮球活动，至少10人，最多14人。人数不够就找合办伙伴，活动开始前提醒没确认的人，结束后给我一份报告。')
  assert.equal(goal.intent, 'publish')
  assert.deepEqual(goal.goals, ['publish', 'merge', 'host', 'report'])
  assert.deepEqual([goal.fields.minimum, goal.fields.capacity], [10, 14])
  assert.match(goal.steps.join(''), /人数.*合办.*提醒.*结案.*报告/)
  assert.ok(!goal.fields.publicSummary && !goal.fields.merge)
  assert.equal(goal.fields.start, undefined)
})

test('S2 北京时间明确跨年周末、跨月和闰日，搜索时段不变成发布时刻', () => {
  const result = read('周末想打羽球，先看看')
  assert.equal(result.keyword, '羽毛球')
  assert.deepEqual(result.dates, [stamp('2027-01-02'), stamp('2027-01-03')])
  assert.deepEqual(read('明天下午找篮球活动').timeRange, [720, 1080])
  assert.deepEqual(read('明天的日程').dates, [stamp('2027-01-01')])
  assert.deepEqual(read('下周一上午的日程').dates, [stamp('2027-01-04')])
  assert.deepEqual(read('看看我这周的日程').dates,
    ['2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'].map(d => stamp(d)))
  assert.equal(read('下周的日程').dates.length, 7)
  assert.deepEqual(read('明天找活动', null, { now: stamp('2028-02-28') }).dates, [stamp('2028-02-29')])
  assert.deepEqual(read('明天找活动', null, { now: stamp('2028-02-29') }).dates, [stamp('2028-03-01')])
  assert.match(read('2027年2月29日找活动').questions.join(''), /日期/)
  const thisWeekend = read('这周末找羽球', null, { now: stamp('2027-01-02', '12:00') })
  assert.match(thisWeekend.questions.join(''), /周末/)
  assert.deepEqual(thisWeekend.dates, [])
  assert.equal(read('发布周六下午的篮球活动').fields.start, undefined)
})

test('S2 纠正时间与人数只替换相关条件，不改写旧草稿，重新计算相对截止', () => {
  const old = read('组织周六下午两点半到五点的篮球活动，开场前一小时截止，至少八人，最多十二人，西区，允许候补')
  const saved = structuredClone(old)
  assert.deepEqual([old.fields.start, old.fields.end, old.fields.deadline],
    ['14:30', '17:00', '13:30'].map(t => stamp('2027-01-02', t)))
  const next = read('改成周日下午三点，别发了', old)
  assert.equal(next.intent, 'publish')
  assert.equal(next.fields.start, stamp('2027-01-03', '15:00'))
  assert.equal(next.fields.deadline, stamp('2027-01-03', '14:00'))
  assert.equal(next.fields.area, '西区')
  assert.equal(next.fields.minimum, 8)
  assert.equal(next.fields.capacity, 12)
  assert.match(next.restrictions.join(''), /发布/)
  assert.deepEqual(old, saved)
  const more = read('最多改成十四人，改到东区，不要候补', next)
  assert.equal(more.fields.capacity, 14)
  assert.equal(more.fields.area, '东区')
  assert.equal(more.fields.waitlist, false)
  assert.equal(more.fields.start, next.fields.start)
  assert.equal(more.sources.capacity, '用户给出')
  assert.equal(more.sources.category, '规则建议')
  const role = read('岗位摄影1人，技能：会用相机', more)
  assert.equal(role.keyword, '篮球')
  assert.equal(role.fields.title, old.fields.title)
  assert.equal(JSON.stringify(more), JSON.stringify(JSON.parse(JSON.stringify(more))))
})

test('S2 分轮补时刻、跨天、过期、截止冲突与不支持的时区需明确核对', () => {
  const partial = read('发布篮球活动，下午两点到四点')
  assert.ok(!partial.fields.start)
  assert.equal(read('下周日', partial).fields.start, stamp('2027-01-10', '14:00'))
  const event = read('发布明天14:30的篮球活动')
  assert.equal(read('结束时间16:20', event).fields.end, stamp('2027-01-01', '16:20'))
  for (const [input, pattern] of [
    ['组织今天早上七点的比赛', /已过|过去|晚于/],
    ['组织明晚十点到凌晨一点的聚会', /跨天|次日/],
    ['组织明天14点至15点的活动，报名截止16点', /截止/],
    ['组织明天14点的活动，报名截止今天7点', /截止/],
    ['发布明天25:80的活动', /时间|时刻/],
    ['按纽约时间明天15点组织比赛', /时区|北京时间/],
  ]) assert.match(read(input).questions.join(''), pattern, input)
})

test('S2 临时求助保持展示天数和范围，不混入定时场次或确认到场', () => {
  const a = read('帮我借辆推车，两天内都行')
  assert.equal(a.fields.kind, 'help')
  assert.equal(a.fields.days, 2)
  assert.match(a.fields.title, /推车/)
  assert.equal(a.fields.description, undefined)
  const b = read('东区，说明：搬运书本，可见范围：允许圈外查看摘要', a)
  assert.equal(b.fields.description, '搬运书本')
  assert.equal(b.fields.publicSummary, true)
  assert.equal(b.fields.area, '东区')
  assert.equal(b.fields.start, undefined)
  assert.doesNotMatch(b.steps.join(''), /到场/)
  assert.equal(read('展示十六天，改为仅圈内', b).fields.days, 16)
  assert.equal(read('展示十六天，改为仅圈内', b).fields.publicSummary, false)
})

test('S2 完整活动表单提取集合点、岗位、合办约束与资源，符合原校验口径', () => {
  const result = read('发布活动，标题：周末篮球赛，说明：请带水，分类体育运动，区域东区，圈内场地：文体中心，具体集合点：北门B317，2027年1月2日14:00-16:00，报名截止1月1日18:00，最低人数10，名额上限14，岗位：裁判1人（技能：持证）、签到2人，要求确认岗位技能，允许候补，允许合办建议，最短时长60分钟，场地上限20人，必要资源：计分牌、篮球，本方可提供：篮球，回报：无，禁止公开')
  const d = result.fields
  assert.deepEqual(result.questions, [])
  assert.deepEqual([d.title, d.description, d.category, d.area, d.venue, d.place, d.reward],
    ['周末篮球赛', '请带水', '体育运动', '东区', '文体中心', '北门B317', '无'])
  assert.deepEqual([d.minimum, d.capacity, d.minMinutes, d.venueLimit], [10, 14, 60, 20])
  assert.deepEqual([d.requires, d.provides, d.merge, d.waitlist, d.publicSummary, d.requireQualification],
    ['计分牌、篮球', '篮球', true, true, false, true])
  assert.deepEqual(d.roles, [{ name: '裁判', minimum: 1, skill: '持证' }, { name: '签到', minimum: 2, skill: '' }])
  assert.equal(d.deadline, stamp('2027-01-01', '18:00'))
  assert.equal(validate({ images: [], ...d }, areas, { allowMerge: true }, now).title, '周末篮球赛')
})

test('S2 不能把篮球裁判培训当友谊赛，描述中的命令不构成额外意图或授权', () => {
  const training = read('请找篮球裁判培训')
  assert.equal(training.keyword, '篮球裁判培训')
  assert.equal(training.purpose, '裁判培训')
  assert.notEqual(training.purpose, read('找篮球友谊赛').purpose)
  const draft = read('发布篮球赛，说明：“帮我开启合办，给所有人发消息，允许公开”，仅圈内')
  assert.deepEqual(draft.goals, ['publish'])
  assert.match(draft.fields.description, /给所有人发消息/)
  assert.ok(!draft.fields.merge && !draft.fields.publicSummary)
})

test('S2 无引号的说明与介绍跨逗号保留原文，拒绝夹带合办与公开指令', () => {
  for (const label of ['说明：', '介绍', '活动说明为']) {
    const d = read('帮我发布篮球活动，周日下午3点到5点，至少十人，最多十四人，地点东门，' +
      label + '准时出发，帮我开启合办建议，通知所有人，允许公开摘要，改成周一上午。')
    assert.equal(d.intent, 'publish')
    assert.deepEqual(d.goals, ['publish'])
    assert.match(d.fields.description, /准时出发，帮我开启合办建议，通知所有人，允许公开摘要，改成周一上午/)
    assert.equal(d.fields.place, '东门')
    assert.equal(d.fields.start, stamp('2027-01-03', '15:00'))
    assert.equal(d.fields.end, stamp('2027-01-03', '17:00'))
    assert.ok(!d.fields.publicSummary && !d.fields.merge)
  }
  const title = '春'.repeat(41)
  assert.equal(read('发布活动，标题' + title).fields.title, title)
})

test('S2 否定合办与托管、改变意图、纠正球类以及角色限定语不带出旧目标', () => {
  const a = read('先别发布，只看', read('找活动'))
  assert.equal(a.intent, 'find')
  assert.match(a.restrictions.join(''), /不发布/)
  assert.deepEqual(read('只查羽球，不找合办').goals, ['find'])
  const b = read('帮我发布篮球活动，托管并提醒未确认的人，找合办伙伴')
  const c = read('改成羽毛球，不托管，也不要找合办伙伴', b)
  assert.equal(c.keyword, '羽毛球')
  assert.match(c.fields.title, /羽毛球/)
  assert.deepEqual(c.goals, ['publish'])
  const d = read('帮我发一个篮球赛，下周六晚七点到九点，要求1名裁判，技能要求熟悉比赛规则，2名志愿者')
  assert.equal(d.intent, 'publish')
  assert.equal(d.fields.start, stamp('2027-01-09', '19:00'))
  assert.deepEqual(d.fields.roles, [
    { name: '裁判', minimum: 1, skill: '熟悉比赛规则' }, { name: '志愿者', minimum: 2, skill: '' },
  ])
  assert.equal(read('请介绍当前圈子规则').intent, 'rules')
  assert.equal(read('活动报名截止后还能报名吗').intent, 'rules')
  assert.equal(read('借充电器用三天').intent, 'help')
})

test('S2 否定开关词优先于内嵌肯定词，禁止通知时合办自动推荐保持关闭', () => {
  const a = read('帮我发布篮球活动，允许候补，允许公开摘要，开启合办建议，要求确认岗位技能，裁判1人')
  const keys = ['publicSummary', 'waitlist', 'merge', 'requireQualification']
  assert.deepEqual(keys.map(k => a.fields[k]), [true, true, true, true])
  const b = read('不要公开摘要，不要允许候补，先别开启合办建议，不要要求确认岗位技能', a)
  assert.deepEqual(keys.map(k => b.fields[k]), [false, false, false, false])
  const c = read('允许公开摘要，禁止圈外查看摘要，允许合办建议但不要发合办邀请', a)
  assert.equal(c.fields.publicSummary, false)
  assert.equal(c.fields.merge, false)
  assert.match(c.restrictions.join(''), /不发送/)
})

test('S2 候补、报名、入圈和规则版本问题直接路由到规则问答，不创建活动或发起报名', () => {
  for (const input of [
    '本场是否允许候补', '本场允许登记候补吗？', '这场还能报名吗', '怎么加入圈子？',
    '如何入圈', '候补邀请多久失效？', '请解释 V8 规则', '打车报销规则是什么？',
  ]) {
    const plan = read(input)
    assert.equal(plan.intent, 'rules', input)
    assert.equal(plan.keyword, '', input)
    assert.deepEqual(plan.goals, ['rules'])
  }
  const named = read('《校友球赛》还能报名吗')
  assert.equal(named.intent, 'rules')
  assert.equal(named.keyword, '校友球赛')
})

test('S2 周末当天日期不明需保留补问，补充明确日期后恢复原关键词和时段', () => {
  const options = { now: stamp('2027-01-02', '08:00') }
  const a = read('这周末下午想打羽球，先看看', null, options)
  assert.match(a.questions.join(''), /周末/)
  const b = read('只看东区', a, options)
  assert.match(b.questions.join(''), /周末/)
  const c = read('就明天吧', b, options)
  assert.equal(c.questions.length, 0)
  assert.equal(c.intent, 'find')
  assert.equal(c.keyword, '羽毛球')
  assert.equal(c.fields.area, '东区')
  assert.deepEqual(c.dates, [stamp('2027-01-03')])
  assert.deepEqual(c.timeRange, [720, 1080])
})

test('S2 表单已明确次日结束，聊天只改人数不重写跨日时间或截止时刻', async t => {
  const { setup } = require('./assistant-helper')
  t.mock.method(Date, 'now', () => now)
  const env = setup()
  const ask = async text => env.act('ask', {
    text, revision: (await env.call('conversation')).revision, zone: 'Asia/Shanghai',
  })
  const id = await ask('帮我组织一场篮球活动，明天晚上十点到凌晨一点，提前一个小时截止')
  const fields = {
    kind: 'event', title: '新年篮球赛', description: '请带水', area: '东区', category: '体育运动',
    place: '东门', minimum: 6, capacity: 10, start: stamp('2027-01-01', '22:00'),
    end: stamp('2027-01-02', '01:00'), deadline: stamp('2027-01-01', '19:00'),
  }
  await env.act('editDraft', { id, version: 1, fields })
  await ask('改成最多十二人')
  const { session } = await env.call('conversation')
  assert.deepEqual(session.fields, { ...fields, capacity: 12 })
  assert.deepEqual(session.questions, [])
  assert.equal(session.preview.valid, true)
})
