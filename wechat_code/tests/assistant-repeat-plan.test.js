const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createState } = require('../miniprogram/services/domain/seed')
const { initialize } = require('../miniprogram/services/domain/notices')
const { capture, inspect } = require('../miniprogram/services/assistant/repeatPlan')

const hour = 3600000, day = 24 * hour, target = Date.UTC(2031, 0, 30, 16)
const now = target - 6 * hour, orgId = 'org01', userId = 'u02'
const clock = { orgId, userId, now }
const config = { op: 'join', area: '东区', category: '体育运动', keyword: '篮球', min: 0, max: 0,
  from: '14:00', to: '18:00', role: '', expected: 'either', conflict: 'show', allowMerge: false }
const round = { at: now, target, start: target + 14 * hour, end: target + 18 * hour }
const approved = '本活动免费，无额外承诺。'
const entry = uid => ({ userId: uid, entryId: 'SECRET-' + uid, role: '', at: now, waiting: false })
function fixture(patch) {
  const s = createState('u01', now)
  s.members.push({ orgId, memberId: 'm1', userId, status: 'active', version: 1 })
  initialize(s, now)
  const n = { ...s.notices[2], id: 'test', sample: false, category: config.category, area: config.area,
    title: '篮球约球', description: approved, place: 'B317', capacity: 2, minimum: 1,
    start: target + 15 * hour, end: target + 16 * hour, deadline: target + 13 * hour, ...patch }
  s.notices = [n]
  const add = (id, extra = {}) => s.notices.push({ ...n, id, entries: [], ...extra })
  const plan = async (extra = {}, timing = {}) => {
    const before = structuredClone(s)
    const out = await inspect(s, { ...clock, ...timing }, { ...config, ...extra }, round)
    assert.deepEqual(s, before)
    assert.doesNotMatch(JSON.stringify(out), /SECRET|B317|他圈私密|entryId|ticket/)
    return out
  }
  return { s, n, add, plan }
}

test('S5 周期筛选先核对整场、类别、区域、容量、关键词和可见范围，再取至多三项', async () => {
  const { add, plan } = fixture()
  add('too-late', { end: round.end + 1 })
  add('too-early', { start: round.start - 1 })
  add('small', { capacity: 1 })
  add('large', { capacity: 5 })
  add('other-area', { area: '西区' })
  add('other-org', { orgId: 'org02', title: '篮球他圈私密' })
  add('category', { category: '活动招募' })
  add('course', { title: '篮球裁判培训' })
  add('gone', { deadline: now })
  add('hidden', { state: 'hidden' })
  add('early', { start: round.start, title: 'Basketball' })
  add('third', { start: target + 16 * hour, end: round.end })
  add('fourth', { start: target + 17 * hour, end: round.end })
  const watch = await plan({ op: 'watch', min: 2, max: 4 })
  assert.deepEqual(watch.items.map(x => x.id), ['early', 'test', 'third'])
  assert.equal(watch.command, null)
  assert.ok(watch.items[0].url.includes('id=early&orgId=org01'))
  assert.match(watch.items[0].detail, /14:00.*东区.*0\/2/)
  const join = await plan({ min: 2, max: 4 })
  assert.equal(join.command.action, 'notice.join')
  assert.deepEqual(join.command.payload, { id: 'early', role: '', expected: 'formal', version: 1 })
  assert.equal((await plan({}, { userId: 'missing' })).items.length, 0)
  assert.equal((await plan({}, { orgId: 'org02' })).command, null)
})

test('S5 收藏只开不关，已收藏或优先项需要本人核对时绝不改选第二项', async () => {
  const { s, n, add, plan } = fixture()
  add('next', { start: target + 16 * hour, end: target + 17 * hour })
  const first = await plan({ op: 'star' })
  assert.equal(first.command.action, 'notice.star')
  assert.deepEqual(first.command.payload, { id: n.id, enabled: true })
  s.noticeStars = [{ id: n.id, userId }]
  const again = await plan({ op: 'star' })
  assert.equal(again.command, null)
  assert.match(again.block, /已收藏/)
  assert.notEqual(first.items[0].stamp, again.items[0].stamp)
  n.description += '另收押金。'
  const no = await plan()
  assert.equal(no.command, null)
  assert.match(no.items[0].block, /费用/)
  assert.equal(no.items[1].block, '')
})

test('S5 满员转空位产生有效变化，纯文字调整仅改变重新核对所需的版本', async () => {
  const { n, plan } = fixture({ entries: [entry('x'), entry('y')] })
  const wait = await plan()
  assert.equal(wait.command.payload.expected, 'waiting')
  assert.equal((await plan({ expected: 'formal' })).command, null)
  n.title += ' 第二场'
  n.description += '欢迎参加。'
  n.version++
  const edited = await plan()
  assert.equal(wait.items[0].signature, edited.items[0].signature)
  assert.notEqual(wait.items[0].stamp, edited.items[0].stamp)
  assert.doesNotMatch(edited.items[0].stamp, /篮球|欢迎参加|本活动免费/)
  n.entries.pop()
  n.version++
  const seat = await plan()
  assert.equal(seat.command.payload.expected, 'formal')
  assert.notEqual(seat.items[0].signature, edited.items[0].signature)
  assert.equal((await plan({ expected: 'waiting' })).command, null)
  n.entries.push(entry(userId))
  assert.equal((await plan()).command, null)
})

test('S5 候补预留和岗位保留均计入名额，不代签技能声明，不自动选择岗位', async () => {
  const { n, plan } = fixture({ entries: [entry('x'), { ...entry('y'), waiting: true, inviteUntil: now + hour }] })
  assert.equal((await plan()).command.payload.expected, 'waiting')
  n.entries = [{ ...entry('x'), role: '队员' }]
  n.roles = [{ name: '队员', minimum: 1, skill: '' }, { name: '教练', minimum: 1, skill: '' }]
  assert.equal((await plan()).command, null)
  assert.equal((await plan({ role: '教练' })).command.payload.expected, 'formal')
  const wait = await plan({ role: '队员' })
  assert.equal(wait.command.payload.expected, 'waiting')
  assert.equal(wait.command.payload.role, '队员')
  n.roles[1].skill = '有指导经验'
  const blocked = await plan({ role: '教练' })
  assert.equal(blocked.command, null)
  assert.match(blocked.items[0].block, /技能/)
  n.requireQualification = true
  n.roleChecks = [{ userId, role: '教练', skill: n.roles[1].skill }]
  assert.equal((await plan({ role: '教练' })).command, null)
})

test('S5 正式及候补均排除冲突，保留本人原页面入口并隔离他圈资料', async () => {
  const { s, n, add, plan } = fixture()
  add('hidden-slot', { title: '他圈私密', orgId: 'org02', entries: [entry(userId)] })
  assert.deepEqual((await plan({ conflict: 'exclude' })).items, [])
  for (const entries of [[], [entry('x'), entry('y')]]) {
    n.entries = entries
    const blocked = await plan()
    assert.equal(blocked.command, null)
    assert.match(blocked.block, /冲突/)
    assert.ok(blocked.items[0].url.includes('id=test'))
  }
  s.notices = [n]
  s.availability = [{ orgId, userId, windows: [{ start: n.start, end: n.end - 1 }] }]
  assert.equal((await plan()).command, null)
})

test('S5 费用、回报、承诺不清或报名附加条件一律转人工，未初始化存档不落盘', async () => {
  for (const fields of [
    { title: '篮球AA制' }, { reward: '提供午餐' }, { images: ['private'] }, { description: '免费。' },
    { description: '费用待定' }, { description: '无额外承诺。' }, { description: approved + '场地每人20元。' },
    { description: approved + '另签协议。' }, { description: approved + '须自带装备。' },
    { description: approved + '押金可退。' }, { description: '并非免费，无额外承诺。' },
  ]) {
    const { plan } = fixture(fields)
    const blocked = await plan()
    assert.equal(blocked.command, null, JSON.stringify(fields))
    assert.ok(blocked.items[0].block)
  }
  const { s, plan } = fixture()
  delete s.notices
  assert.equal((await plan()).command, null)
})

function templateCase(extra = {}) {
  const { n, s } = fixture()
  s.notices = []
  const fields = { kind: 'event', title: n.title, area: n.area, category: n.category, description: '欢迎参加。',
    place: 'B317', venue: '体育馆', start: n.start, end: n.end, deadline: n.deadline, minimum: 1,
    capacity: 2, roles: [{ name: '队员', skill: '', minimum: 1 }], waitlist: true, ...extra }
  const draft = { id: 'draft', version: 2, plan: { intent: 'publish', fields, questions: [], restrictions: [] } }
  const c = { ...config, op: 'publish', keyword: '', from: '15:00', to: '16:00' }
  const next = { at: now + day, target: target + day, start: n.start + day, end: n.end + day }
  const read = () => capture(s, clock, draft)
  const publish = (template, extra = {}, at = next.at) =>
    inspect(s, { ...clock, now: at }, { ...c, ...extra }, next, template)
  return { s, n, draft, fields, next, read, publish }
}

test('S5 固定发布仅平移开始、结束与报名截止，跨月仍保留本人审核的全部原始字段', async () => {
  const { fields, next, read, publish } = templateCase()
  const template = read()
  const lines = template.lines.join('')
  assert.match(lines, /B317/)
  assert.match(lines, /欢迎参加/)
  assert.match(lines, /队员/)
  assert.match(lines, /允许候补.*开启/)
  fields.title = '后续修改草稿'
  fields.roles[0].name = '新岗位'
  const out = await publish(template)
  assert.equal(out.command.action, 'notice.create')
  const draft = out.command.payload.draft
  assert.deepEqual(draft, { reward: '', ...template.fields, images: [], start: next.start, end: next.end,
    deadline: template.fields.deadline + day })
  assert.equal(draft.title, '篮球约球')
  assert.equal(draft.roles[0].name, '队员')
  assert.match(out.lines.join(''), /2031年2月1日/)
  assert.doesNotMatch(out.lines.join(''), /B317|欢迎参加/)
  assert.equal((await publish(template, { area: '西区' })).command, null)
  template.fields.roles[0].minimum = 2
  assert.equal((await publish(template)).command, null)
})

test('S5 无效、未决、仅预览和非定时活动草稿不能作为自动发布模板', () => {
  for (const patch of [{ title: '' }, { deadline: now }, { kind: 'help' }, { capacity: 0 },
    { start: target + 15 * hour + 1 }, { merge: true }, { unknown: '其他条件' }]) {
    assert.equal(templateCase(patch).read(), null)
  }
  const { read, draft } = templateCase()
  draft.plan.questions.push('还有未决问题')
  assert.equal(read(), null)
  draft.plan.questions = []
  draft.plan.restrictions.push('不发布，保留预览')
  assert.equal(read(), null)
})

test('S5 合办通知单独授权，模板发布前重新核对规则、重复发布、费用和本人日程', async () => {
  const f = templateCase({ merge: true, minMinutes: 30, venueLimit: 4, requires: '球', provides: '球' })
  f.s.rules[0].allowMerge = true
  const template = f.read()
  assert.match(template.lines.join(''), /合办建议.*发送站内信/)
  assert.equal((await f.publish(template)).command, null)
  assert.equal((await f.publish(template, { allowMerge: true })).command.payload.draft.merge, true)
  f.s.rules.push({ ...f.s.rules[0], ruleVersion: 2 })
  assert.equal((await f.publish(template, { allowMerge: true })).command, null)
  for (const patch of [{ reward: '现金' }, { description: '条件另议' }]) {
    const a = templateCase(patch)
    assert.equal((await a.publish(a.read())).command, null)
  }
  const a = templateCase()
  const saved = a.read()
  const { draft } = (await a.publish(saved)).command.payload
  a.s.notices.push({ ...a.n, ...draft, authorId: userId, ownerId: userId })
  const duplicate = await a.publish(saved)
  assert.equal(duplicate.command, null)
  assert.match(duplicate.block, /已有内容相同/)
  a.s.notices[0].title = '其他主题'
  assert.match((await a.publish(saved)).block, /日程冲突/)
  a.s.notices = []
  a.s.availability = [{ orgId, userId, windows: [{ start: a.next.start, end: a.next.end - 1 }] }]
  assert.equal((await a.publish(saved)).command, null)
  assert.equal((await a.publish(saved, {}, draft.deadline)).command, null)
})
