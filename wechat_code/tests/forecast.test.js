// C2 只使用进程内存储和时钟，不读取开发者工具内的演示数据。
const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { advance, compare, extensions } = require('../miniprogram/services/domain/forecast')
const minute = 60000
const day = 1440 * minute
const base = +new Date(2031, 6, 4, 9)
const orgId = 'org01'
const draft = {
  kind: 'event', title: '图书整理', description: '整理资料', area: '东区', category: '社区服务',
  place: '隐私集合点 B317', capacity: 4, minimum: 2, waitlist: true,
  roles: [], images: [], reward: '', deadline: base + 90 * minute,
  start: base + 120 * minute, end: base + 180 * minute,
}
const cutoff = draft.start - 30 * minute
const sample = () => ({
  notices: [{ ...draft, id: 'x', orgId, ownerId: 'u02', entries: [], createdAt: base, state: 'open' }],
  members: [{ userId: 'u02', orgId, status: 'active' }, { userId: 'u04', orgId, status: 'active' }],
})

test('C2 首次观察已经越过提前时点的旧存档，不按后来的报名回填预测', () => {
  const s = sample()
  s.notices[0].entries.push({ userId: 'u04', confirmedAt: cutoff + minute })
  advance(s, { now: cutoff + 2 * minute })
  assert.equal((s.forecasts || []).some((r) => !!r.snapshot), false)
})

function trialSample({ size = 3, pastRole = '讲师' } = {}) {
  const s = sample()
  const n = s.notices[0]
  n.roles = [{ name: '讲师', minimum: 1 }]
  for (const userId of ['new-1', 'new-2']) s.members.push({ orgId, userId, status: 'active' })
  n.entries = ['u04', 'new-1', 'new-2'].map((userId) => ({ userId, confirmedAt: base, role: '讲师' }))
  s.fulfillments = []
  for (let i = 0; i < 3; i++) {
    const id = 'training-' + i
    const closedAt = base - (i + 1) * day
    const entries = Array.from({ length: size }, (_, j) => ({
      userId: j ? 'past-' + j : 'u04', role: pastRole, confirmedAt: closedAt - minute,
    }))
    s.notices.push({
      ...n, id, entries, roles: [{ name: pastRole, minimum: 1 }], closedAt, start: closedAt - minute,
    })
    entries.forEach((e, j) => s.fulfillments.push({
      orgId, eventId: id, userId: e.userId, role: 'member',
      category: n.category, result: j ? 'present' : 'absent', closedAt,
    }))
  }
  return s
}

test('C2 对照试算只在足量确认和群体历史俱全时冻结，绝不输出个人数据或试算结果', () => {
  const s = trialSample()
  const roster = structuredClone(s.notices[0].entries)
  advance(s, { now: base })
  const row = s.forecasts.find((r) => r.id === 'x')
  assert.equal('trialShort' in row, false)
  advance(s, { now: cutoff })
  assert.equal(row.snapshot.expected, 2)
  assert.equal(row.snapshot.short, false)
  assert.equal(row.trialShort, true)
  assert.deepEqual(s.notices[0].entries, roster)
  assert.doesNotMatch(JSON.stringify(row), /u04|new-1|new-2|past-|userId|memberId/)
  assert.doesNotMatch(JSON.stringify([row.snapshot, detail(s), totals(s)]), /trial|trust|u04|new-|past-/i)
  for (const change of [
    (state) => { state.notices[0].entries[0].waiting = true },
    (state) => { state.fulfillments.length = 3 },
  ]) {
    const tooSmall = trialSample()
    change(tooSmall)
    advance(tooSmall, { now: base })
    advance(tooSmall, { now: cutoff })
    assert.equal('trialShort' in tooSmall.forecasts[0], false)
  }
})

test('C2 对照试算只用本人同岗位参与记录，小样本按群体，历史足够仍向群体收缩', () => {
  for (const [change, expected] of [
    [() => {}, true],
    [(s) => { s.notices[1].entries[0].role = '签到' }, false],
    [(s) => { s.notices[1].entries[0].confirmedAt = 0 }, false],
    [(s) => { s.fulfillments[0].role = 'host' }, false],
    [(s) => { s.fulfillments[0].orgId = 'org02' }, false],
    [(s) => { s.fulfillments[0].category = '体育运动' }, false],
    [(s) => { s.appeals = [{ orgId, eventId: 'training-0', userId: 'u04', status: 'pending' }] }, false],
  ]) {
    const s = trialSample()
    change(s)
    advance(s, { now: base })
    advance(s, { now: cutoff })
    assert.equal(s.forecasts[0].trialShort, expected)
  }
  const s = trialSample({ size: 5 })
  advance(s, { now: base })
  advance(s, { now: cutoff })
  // 4/5 群体率下，若不收缩则 0 + 0.8 + 0.8 < 2；先验折算六条后仍达到 2。
  assert.equal(s.forecasts[0].trialShort, false)
})

test('C2 后台对照限同批已复验样本，申诉暂不计入；更正后只更新误报漏报，不重跑预测', () => {
  const s = trialSample()
  advance(s, { now: base })
  advance(s, { now: cutoff })
  const record = structuredClone(s.forecasts[0])
  const n = s.notices[0]
  n.closedAt = draft.end
  n.entries.forEach((e, i) => s.fulfillments.push({
    orgId, userId: e.userId, eventId: n.id, category: n.category, closedAt: draft.end,
    role: 'member', result: i === 0 ? 'present' : 'absent',
  }))
  const read = () => compare(s, orgId, draft.end)
  const stats = read()
  assert.equal(stats.official.samples, 1)
  assert.equal(stats.official.falseNegatives, 1)
  assert.equal(stats.trial.samples, 1)
  assert.equal(stats.trial.falseNegatives, 0)
  assert.equal(compare(s, 'org02', draft.end).official.samples, 0)
  s.appeals = [{ orgId, userId: 'new-2', eventId: n.id, status: 'pending' }]
  assert.equal(read().trial.samples, 0)
  s.appeals[0].status = 'correct'
  s.fulfillments.at(-1).result = 'present'
  assert.equal(read().trial.falsePositives, 1)
  assert.equal(read().official.falsePositives, 0)
  assert.deepEqual(s.forecasts[0], record)
  assert.doesNotMatch(JSON.stringify(totals(s)), /trial|official|new-|past-|trust/i)
  assert.equal(extensions['forecast.compare'], undefined)
})

test('C2 离线跨越提前时点，只按时点前的有效确认冻结一次', () => {
  const s = sample()
  assert.equal(advance(s, { now: base }), true)
  s.notices[0].entries.push({ userId: 'u04', confirmedAt: cutoff - minute })
  assert.equal(advance(s, { now: draft.end }), true)
  const row = s.forecasts.find((r) => r.id === 'x')
  assert.equal(row.at, cutoff)
  assert.equal(row.snapshot.confirmed, 1)
  assert.equal(row.snapshot.gap, 1)
  s.notices[0].entries.length = 0
  assert.equal(advance(s, { now: draft.end + minute }), false)
  assert.equal(row.snapshot.confirmed, 1)
})

const detail = (s, now = cutoff, userId = 'u02') => extensions['forecast.detail'].handle({
  state: s, orgId, userId, now, payload: { id: 'x' },
})
const totals = (s, payload = {}, now = draft.end) => extensions['forecast.summary'].handle({
  state: { orgs: [{ orgId, name: '演示圈' }], ...s }, orgId, now, payload,
  services: { access: () => ({ role: 'admin' }) },
})
const roles = [{ name: '讲师', minimum: 1, skill: '请到隐私集合点 B317' }]
const participant = { userId: 'u04', confirmedAt: base, role: '讲师' }
function addHistory(s) {
  s.fulfillments = []
  for (let i = 0; i < 3; i++) {
    const id = 'past-' + i
    const closedAt = base - (1 + i) * day
    s.notices.push({ ...s.notices[0], id, entries: [], closedAt, start: closedAt - minute })
    for (const [userId, result] of [['member-' + i, 'present'], ['other', 'absent']]) {
      s.fulfillments.push({
        orgId, eventId: id, userId, category: draft.category, role: 'member', result, closedAt,
      })
    }
  }
}

test('C2 现时估算沿用本圈同类近一年到场率，需达到三场三人六条，快照不受后续更正影响', () => {
  const s = sample()
  const n = s.notices[0]
  n.entries = [participant]
  n.minimum = 1
  addHistory(s)
  advance(s, { now: base })
  const live = detail(s, base).live
  assert.equal(live.rate, 50)
  assert.equal(live.samples, 6)
  assert.equal(live.expected, 0.5)
  assert.equal(live.gap, 0)
  assert.equal(live.short, true)
  advance(s, { now: cutoff })
  s.appeals = [{ orgId, eventId: 'past-1', userId: 'other', status: 'pending' }]
  const later = detail(s, cutoff + minute)
  assert.equal(later.snapshot.expected, 0.5)
  assert.equal(later.live.expected, null)
  assert.equal(later.live.short, false)
  s.appeals = []
  s.fulfillments[0].orgId = 'org02'
  assert.equal(detail(s).live.expected, null)
  s.fulfillments[0].orgId = orgId
  s.fulfillments[0].category = '生活互助'
  assert.equal(detail(s).live.expected, null)
})

test('C2 岗位独立计算，候补、重复、改期未重认、无效身份、未来确认和未确认均不计入', () => {
  const s = sample()
  const n = s.notices[0]
  n.minimum = 1
  n.roles = [...roles, { name: '签到', minimum: 1 }]
  n.entries = [participant, participant]
  for (const change of [
    { waiting: true }, { inviteUntil: draft.start }, { reconfirm: true }, { status: 'blocked' },
    { confirmedAt: cutoff + 1 }, { confirmedAt: 0 },
  ]) {
    const userId = 'uid-' + n.entries.length
    s.members.push({ userId, orgId, status: change.status || 'active' })
    n.entries.push({ ...participant, userId, role: '签到', ...change })
  }
  advance(s, { now: base })
  advance(s, { now: cutoff })
  const { snapshot } = detail(s)
  assert.equal(snapshot.confirmed, 1)
  assert.equal(snapshot.roleGap, 1)
  assert.equal(snapshot.roles.find((r) => r.name === '签到').gap, 1)
  assert.equal(snapshot.short, false)
  assert.equal(snapshot.risk, true)
  assert.doesNotMatch(JSON.stringify(snapshot), /u04|userId|B317|skill/)
  assert.doesNotMatch(JSON.stringify(totals(s)), /u04|userId|B317|讲师|图书整理/)
})

test('C2 转场预留期间不评估原场和新场，超过时点后合办失败不能补造预测', () => {
  const s = sample()
  const n = s.notices[0]
  advance(s, { now: base })
  n.mergeLock = 'm'
  s.notices.push({ ...n, id: 'y', provisional: true })
  advance(s, { now: cutoff })
  assert.equal(detail(s).phase, 'locked')
  delete n.mergeLock
  s.notices[1].cancelledAt = cutoff + 1
  advance(s, { now: cutoff + 1 })
  assert.equal(detail(s).phase, 'missed')
  assert.equal(detail(s).snapshot, null)
  assert.equal(totals(s).evaluated, 0)
})

test('C2 汇总按场次去重，按人数及岗位分别计误报漏报，排除撤销、记录不全、待申诉样本', () => {
  const s = sample()
  const n = s.notices[0]
  n.minimum = 1
  n.roles = roles
  n.entries = []
  s.fulfillments = []
  for (const [id, confirmed] of [['y', true], ['z', true], ['w', false], ['lost', false]]) {
    s.notices.push({ ...n, id, entries: confirmed ? [participant] : [] })
  }
  advance(s, { now: base })
  advance(s, { now: cutoff })
  for (const row of s.notices) {
    row.closedAt = draft.end
    row.entries = [participant]
    if (row.id === 'lost') continue
    s.fulfillments.push({
      userId: participant.userId, orgId, eventId: row.id, closedAt: row.closedAt,
      role: 'member', category: row.category, result: row.id === 'x' ? 'present' : 'absent',
    })
  }
  s.notices[3].cancelledAt = draft.end
  s.appeals = [{ orgId, eventId: 'z', status: 'pending', userId: 'u04' }]
  s.fulfillments.push({ ...s.fulfillments[0] })
  s.notices.push({ ...n })
  const stats = totals(s)
  assert.equal(stats.evaluated, 2)
  assert.equal(stats.pending, 1)
  for (const group of [stats.overall, stats.people, stats.positions]) {
    assert.equal(group.falsePositives, 1)
    assert.equal(group.falseNegatives, 1)
    assert.equal(group.falsePositiveRate, 100)
    assert.equal(group.falseNegativeRate, 100)
  }
  assert.equal(totals(s, { from: draft.start + 1 }).evaluated, 0)
  assert.equal(totals(s, { to: draft.start }).evaluated, 0)
  assert.equal(totals(s, { category: '生活互助' }).evaluated, 0)
  s.appeals[0].status = 'correct'
  s.fulfillments[2].result = 'present'
  assert.equal(totals(s).overall.falsePositiveRate, 50)
  assert.equal(totals(s).evaluated, 3)
})

test('C2 样本空缺时不伪造比率，旧结案场次不能反推当时情况', () => {
  const s = sample()
  s.notices[0].closedAt = draft.end
  advance(s, { now: draft.end })
  assert.equal(detail(s, draft.end).snapshot, null)
  assert.equal(totals(s).overall.falseNegativeRate, null)
  assert.equal(totals(s).positions.falsePositiveRate, null)
})

const { request, demo } = require('../miniprogram/services/api')
const storage = new Map()
const raw = () => storage.get('circle.identity.demo.v1')
const event = (id) => raw().notices.find((n) => n.id === id)
const errors = []
const realNow = Date.now
let now
global.getApp = () => ({ globalData: { orgId } })
global.wx = {
  getStorageSync: (k) => structuredClone(storage.get(k)),
  setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
  stopPullDownRefresh() {},
  showModal: ({ content }) => errors.push(content),
}
beforeEach(() => {
  storage.clear()
  errors.length = 0
  now = base
  Date.now = () => now
})
afterEach(() => { Date.now = realNow })
function as(user, action, payload = {}, options) {
  demo.switchUser(user)
  return request(action, payload, options)
}
const create = async (changes = {}) =>
  (await as(2, 'notice.create', { draft: { ...draft, ...changes } })).id
const action = (id, user, op, data = {}) =>
  as(user, op, { id, version: event(id).version, ...data })
const get = (id) => as(2, 'forecast.detail', { id })
const summary = (payload = {}) => as(1, 'forecast.summary', { category: draft.category, ...payload })

test('C2 接口只向本圈有效发起人展示单场，管理员可看本圈汇总，不采信自报身份', async () => {
  const id = await create()
  for (const user of [1, 3, 5]) await assert.rejects(as(user, 'forecast.detail', { id }), { code: 'NOT_FOUND' })
  await assert.rejects(as(0, 'forecast.detail', { id }), { code: 'ORG_REQUIRED' })
  await assert.rejects(as(2, 'forecast.summary'), { code: 'DENIED' })
  await assert.rejects(as(1, 'forecast.detail', { id }, { orgId: 'org02' }), { code: 'NOT_FOUND' })
  await assert.rejects(get('sample-3'), { code: 'NOT_FOUND' })
  for (const params of [{ userId: 'u01' }, { from: -1 }, { to: 0 }, { from: 2, to: 1 }, { category: '未知' }])
    await assert.rejects(summary(params), { code: 'INVALID' })
  assert.equal((await get(id)).phase, 'tracking')
  assert.equal((await summary()).waiting, 1)
  raw().members.find((m) => m.orgId === orgId && m.userId === 'u02').status = 'blocked'
  await assert.rejects(get(id), { code: 'DENIED' })
})

test('C2 首次跨点请求是报名确认，冻结写入前的数字，读取后存档保持稳定', async () => {
  const id = await create({ deadline: draft.start, minimum: 1 })
  await action(id, 3, 'notice.join')
  now = cutoff
  await action(id, 3, 'event.confirm')
  const { snapshot, live } = await get(id)
  assert.equal(snapshot.confirmed, 0)
  assert.equal(live.confirmed, 1)
  assert.equal(live.gap, 0)
  assert.equal(event(id).entries[0].confirmedAt, now)
  assert.equal((await summary()).tracked, 1)
  await action(id, 3, 'event.leave')
  now += minute
  assert.deepEqual((await get(id)).snapshot, snapshot)
  assert.equal(raw().forecasts.filter((r) => r.id === id).length, 1)
})

test('C2 改期重新跟踪，变更前快照保留但不参与新场复验', async () => {
  const id = await create({ deadline: draft.start })
  await action(id, 3, 'notice.join')
  await action(id, 3, 'event.confirm')
  now = cutoff + minute
  const snapshot = (await get(id)).snapshot
  assert.equal(snapshot.confirmed, 1)
  await action(id, 2, 'event.change', {
    start: draft.start + day, end: draft.end + day, deadline: draft.start + day, place: '新集合点',
  })
  const after = await get(id)
  assert.equal(after.phase, 'tracking')
  assert.equal(after.snapshot, null)
  assert.equal(after.live.confirmed, 0)
  assert.equal((await summary()).tracked, 0)
  now = cutoff + day
  assert.equal((await get(id)).snapshot.confirmed, 0)
  assert.deepEqual(raw().forecasts.find((r) => r.id === id && r.supersededAt).snapshot, snapshot)
  await action(id, 2, 'event.cancel')
  assert.equal((await summary()).excluded, 1)
})

test('C2 结案复验跟随履约申诉与更正，原预测不重算，不返回个人记录或地点', async () => {
  const id = await create({ roles, minimum: 1 })
  await action(id, 3, 'notice.join', { role: '讲师' })
  await action(id, 3, 'event.confirm')
  now = draft.start
  await action(id, 2, 'event.check', { userId: 'u04', attendance: 'absent' })
  now = draft.end
  await action(id, 2, 'event.finish', { outcome: '已结束' })
  const first = await get(id)
  assert.equal(first.actual.present, 0)
  assert.equal(first.snapshot.risk, false)
  assert.equal((await summary()).positions.falseNegatives, 1)
  const appeal = await as(3, 'appeal.create', { eventId: id, reason: '隐私材料' })
  assert.equal((await get(id)).phase, 'pending')
  assert.equal((await summary()).evaluated, 0)
  await as(1, 'appeal.decide', { id: appeal.id, decision: 'correct', reason: '核对签到' })
  const last = await get(id)
  assert.deepEqual(last.snapshot, first.snapshot)
  assert.equal(last.actual.present, 1)
  const stats = await summary()
  assert.equal(stats.evaluated, 1)
  assert.equal(stats.positions.falseNegatives, 0)
  assert.equal(stats.overall.falsePositiveRate, 0)
  assert.equal(stats.overall.falseNegativeRate, null)
  assert.doesNotMatch(JSON.stringify([last, stats]), /userId|u04|B317|隐私材料|周舟/)
})

test('C2 首次调用晚于时点的旧存档依旧能看当前预估，但只计入未采样', async () => {
  const id = await create()
  delete raw().forecasts
  now = cutoff + minute
  const data = await get(id)
  assert.equal(data.phase, 'missed')
  assert.equal(data.live.gap, 2)
  assert.equal(data.snapshot, null)
  assert.equal((await summary()).missed, 1)
})

test('C2 首次跨时点的请求被拒绝，时点快照仍然保存', async () => {
  const id = await create()
  now = cutoff
  await assert.rejects(as(3, 'forecast.detail', { id }))
  assert.equal(raw().forecasts.find((r) => r.id === id).snapshot.gap, 2)
})

test('C2 试算与正式预测隔离，演示接口、原活动详情和履约汇总均不返回内部判断', async () => {
  const id = await create()
  for (const i of [1, 3, 5]) {
    await action(id, i, 'notice.join')
    await action(id, i, 'event.confirm')
  }
  const sample = trialSample()
  const s = raw()
  for (const n of sample.notices.slice(1)) {
    n.roles = []
    for (const e of n.entries) e.role = ''
    s.notices.push(n)
  }
  s.fulfillments = sample.fulfillments
  now = cutoff + minute
  const info = await get(id)
  const row = raw().forecasts.find((r) => r.id === id)
  assert.equal(row.trialShort, true)
  assert.equal(info.snapshot.short, false)
  assert.equal(info.snapshot.confirmed, 3)
  assert.equal(event(id).entries.length, 3)
  const output = [info, await summary(), await as(2, 'notice.detail', { id }), await as(1, 'record.list')]
  assert.doesNotMatch(JSON.stringify(output), /trialShort|historyByMember|groupRate/)
  await assert.rejects(as(1, 'forecast.compare'), { code: 'NOT_FOUND' })
  await assert.rejects(as(1, 'forecast.summary', { trial: true }), { code: 'INVALID' })
})

test('C2 首次已错过预测的活动，系统时钟回退也不生成历史快照', async () => {
  const id = await create()
  delete raw().forecasts
  now = cutoff + minute
  assert.equal((await get(id)).phase, 'missed')
  now = cutoff - minute
  await get(id)
  now = cutoff
  assert.equal((await get(id)).snapshot, null)
})

test('C2 时点当刻改地点，保留旧快照但不能用变更后同秒操作再生成一份', async () => {
  const id = await create({ deadline: draft.start })
  await action(id, 3, 'notice.join')
  await action(id, 3, 'event.confirm')
  now = cutoff
  await action(id, 2, 'event.change', {
    start: draft.start, end: draft.end, deadline: draft.start, place: '新集合点',
  })
  assert.equal((await get(id)).phase, 'missed')
  assert.equal((await get(id)).snapshot, null)
  assert.equal(raw().forecasts.find((r) => r.id === id && r.supersededAt).snapshot.confirmed, 1)
})

test('C2 复验有历史估算的样本时，人数预警与确认岗位可给出不同的结论', () => {
  const s = sample()
  addHistory(s)
  const n = s.notices[0]
  n.minimum = 1
  n.roles = roles
  n.entries = [participant]
  advance(s, { now: base })
  advance(s, { now: cutoff })
  n.closedAt = draft.end
  s.fulfillments.push({
    orgId, eventId: n.id, userId: participant.userId, category: n.category, closedAt: n.closedAt,
    role: 'member', result: 'present',
  })
  const stats = totals(s, { from: draft.start })
  assert.equal(stats.history.samples, 1)
  assert.equal(stats.history.falsePositives, 1)
  assert.equal(stats.positions.falsePositives, 0)
  assert.equal(stats.people.falsePositives, 1)
  assert.equal(stats.overall.falsePositives, 1)
})

test('C2 合并旧版缺省字段不抹掉预测，无关的说明更新不创建新版本', () => {
  const s = sample()
  advance(s, { now: base })
  advance(s, { now: cutoff })
  const before = structuredClone(s)
  Object.assign(s.notices[0], { venue: '', requireQualification: false, description: '补充活动说明' })
  advance(s, { now: cutoff + minute }, before)
  assert.deepEqual(s.forecasts, before.forecasts)
})

test('C2 旧档中缺少成员标识、场次尚未结案或复核在时点之后时，历史估算不引用未来结果', () => {
  for (const mutate of [
    (s) => { delete s.fulfillments[0].userId },
    (s) => { s.notices[1].closedAt = cutoff + minute },
    (s) => { s.appeals = [{ orgId, eventId: 'past-0', userId: 'member-0', status: 'correct',
      decidedAt: cutoff + minute }] },
  ]) {
    const s = sample()
    addHistory(s)
    mutate(s)
    advance(s, { now: base })
    advance(s, { now: cutoff + 2 * minute })
    assert.equal(detail(s).snapshot.expected, null)
  }
})

let definition
async function page(id) {
  global.Page = (p) => { definition = p }
  require('../miniprogram/pages/forecast/index')
  const p = {
    ...definition, data: structuredClone(definition.data),
    setData(patch) { Object.assign(this.data, patch) },
  }
  p.onLoad({ orgId, id })
  await p.onShow()
  return p
}
const change = (key, value) => ({ currentTarget: { dataset: { key } }, detail: { value } })

test('C2 页面可筛选开场日期和类别，身份切换后清空旧汇总及场次', async () => {
  const id = await create()
  demo.switchUser(1)
  const p = await page()
  await p.filter(change('category', '5'))
  await p.filter(change('start', '2031-07-04'))
  await p.filter(change('end', '2031-07-04'))
  assert.equal(p.data.stats.total, 1)
  await p.filter(change('category', '4'))
  assert.equal(p.data.stats.total, 0)
  await p.resetFilters()
  assert.equal(p.data.stats.total, 3 + 1)
  assert.deepEqual(errors, [])
  demo.switchUser(2)
  await p.onShow()
  assert.equal(p.data.stats, null)
  assert.equal(errors.length, 1)
  const q = await page(id)
  assert.equal(q.data.detail.phase, 'tracking')
  demo.switchUser(3)
  await q.onShow()
  assert.equal(q.data.detail, null)
  assert.deepEqual(q.data.cards, [])
  assert.equal(errors.length, 2)
  q.onUnload()
})

if (process.env.WECHAT_WCC)
  test('C2 微信模板渲染本人活动提示、岗位、已冻结预测、结案误差与复验筛选', async () => {
    const { execFileSync } = require('node:child_process')
    const path = 'pages/forecast/index.wxml'
    const code = execFileSync(process.env.WECHAT_WCC, [path], {
      cwd: require('node:path').resolve(__dirname, '../miniprogram'), encoding: 'utf8',
    })
    const ctx = { window: {}, console }
    require('node:vm').runInNewContext(code, ctx, { timeout: 3000 })
    function render(p) {
      function scan(node) {
        if (typeof node === 'string') return node
        for (const [key, method] of Object.entries(node.attr || {})) {
          if (/^(bind|catch)(tap|change|input)$/.test(key)) assert.equal(typeof p[method], 'function')
        }
        return (node.children || []).map(scan).join('')
      }
      return scan(ctx.$gwx(path)(p.data))
    }
    const id = await create({ minimum: 1, roles })
    const host = await page(id)
    const first = render(host)
    assert.match(first, /讲师/)
    assert.match(first, /样本不足/)
    assert.match(first, /30 分钟/)
    await action(id, 3, 'notice.join', { role: '讲师' })
    await action(id, 3, 'event.confirm')
    now = cutoff + minute
    demo.switchUser(2)
    await host.onPullDownRefresh()
    assert.match(render(host), /已冻结/)
    now = draft.start
    await action(id, 2, 'event.check', { userId: 'u04', attendance: 'absent' })
    now = draft.end
    await action(id, 2, 'event.finish', { outcome: '已结束' })
    await host.onPullDownRefresh()
    assert.match(render(host), /漏报/)
    assert.doesNotMatch(render(host), /B317|周舟|undefined|NaN|null/)
    host.onUnload()
    demo.switchUser(1)
    const admin = await page()
    const results = render(admin)
    assert.match(results, /本地演示/)
    assert.match(results, /漏报率/)
    assert.match(results, /100%/)
    assert.match(results, /暂无数据/)
    assert.doesNotMatch(results, /讲师|图书整理|undefined|NaN|null/)
    assert.deepEqual(errors, [])
  })
