const test = require('node:test')
const assert = require('node:assert/strict')
const { createState } = require('../miniprogram/services/domain/seed')
const { initialize } = require('../miniprogram/services/domain/notices')
const { internal } = require('../miniprogram/services/domain/identity')
const { recommend } = require('../miniprogram/services/domain/merges')
const { inspect } = require('../miniprogram/services/assistant/hostingPlan')

const now = Date.UTC(2030, 11, 31, 15), hour = 3600000, orgId = 'org01'
const all = { self: true, search: true, suggest: true, remind: true, partnerId: 'peer', partnerVersion: 1 }
const forbidden = /隐私集合点|身份保密|PRIVATE|个人申诉|履约凭据|entryId|ticket/
function entry(userId, values = {}) {
  return { userId, at: now - hour, entryId: 'PRIVATE-' + userId, waiting: false, role: '', ...values }
}
function fixture(patch = {}) {
  const state = createState('u01', now)
  for (const userId of ['host', 'u02', 'u04', 'u05', 'u06']) {
    state.members.push({ orgId, userId, memberId: 'member-' + userId, role: 'member', status: 'active', version: 1 })
    state.profiles.push({ userId, name: userId === 'host' ? '本场主办人' : '身份保密' })
  }
  const rule = state.rules.find(r => r.orgId === orgId)
  rule.allowMerge = true
  initialize(state, now)
  const n = { ...state.notices[2], ownerId: 'host', authorId: 'host', sample: false, id: 'original',
    title: '篮球活动 隐私集合点', description: '说明', area: '东区', place: '隐私集合点',
    start: now + 4 * hour, end: now + 6 * hour, deadline: now + 2 * hour, minimum: 2, capacity: 3,
    merge: true, entries: [], ...patch }
  state.notices = [n]
  let serial = 0
  const clock = { userId: 'host', orgId, now, id: () => 'test-' + ++serial }
  const peer = (values = {}) => {
    const m = { ...n, ownerId: 'u04', id: 'peer', title: '匿名的篮球友谊赛', entries: [], ...values }
    state.notices.unshift(m)
    return m
  }
  const run = async (options = all, timing = {}) => {
    const saved = structuredClone(state)
    const out = await inspect(state, n, { ...clock, ...timing }, options)
    assert.deepEqual(state, saved, '托管决策不可改动存档、名单及消息')
    assert.doesNotMatch(JSON.stringify(out), forbidden)
    return out
  }
  const match = () => recommend({ ...clock, state, services: internal(state, clock, orgId) }, n.id)
  return { state, n, rule, clock, run, peer, match }
}
function passive(out) {
  assert.equal(out.remind, null)
  assert.equal(out.suggest, null)
}

test('S4 名额已满却缺讲师，明确岗位缺口与资格要求，不以其他成员代替', async () => {
  const { run } = fixture({
    capacity: 2,
    roles: [{ name: '讲师', minimum: 1, skill: '本人声明' }, { name: '助教', minimum: 1, skill: '' }],
    entries: [entry('u02', { role: '助教', confirmedAt: now }), entry('u04', { role: '助教', confirmedAt: now })],
  })
  const card = await run()
  const lines = card.lines.join('\n')
  assert.match(lines, /负责人 本场主办人/)
  assert.match(lines, /报名截止 2031年1月1日 周三 01:00，开场 2031年1月1日 周三 03:00/)
  assert.match(lines, /最低 2 人，名额上限 2 人。正式报名 2 人，已确认 2 人/)
  assert.match(lines, /讲师.*还缺 1 人.*本人声明/)
  assert.match(lines, /样本不足/)
  assert.match(card.summary, /关键岗位还缺 1 人/)
  assert.equal(card.counts.roleGap, 1)
  assert.ok(card.links.some(l => l.url.includes('positions/index?noticeId=original')))
  passive(card)
})

test('S4 正式和候补分开，在邀先等待补位，版本变化和转正后更新决策', async () => {
  const { n, run, peer } = fixture({ entries: [
    entry('u02', { confirmedAt: now }), entry('u05', { waiting: true, inviteUntil: now + 10 * 60000 }),
    entry('u06', { waiting: true }),
  ] })
  peer()
  const before = await run()
  assert.equal(before.counts.formal, 1)
  assert.equal(before.counts.waiting, 2)
  assert.equal(before.counts.invited, 1)
  assert.match(before.lines.join(''), /预留 1 个名额.*2030年12月31日 周二 23:10/)
  assert.match(before.summary, /等待候补本人/)
  passive(before)
  n.entries[1].waiting = false
  delete n.entries[1].inviteUntil
  n.version++
  const after = await run()
  assert.notEqual(before.fingerprint, after.fingerprint)
  assert.deepEqual(after.remind, { payload: { id: 'original', version: 2 }, count: 1 })
  assert.equal(after.suggest, null)
})

test('S4 只提醒未确认正式名额，遵守 60 秒原限制和截止时间，反复读取不会产生新状态', async () => {
  const { n, run } = fixture({ entries: [entry('u02', { confirmedAt: now }), entry('u04'), entry('u06', { waiting: true })] })
  const userOnly = await run({ self: true })
  passive(userOnly)
  const allowed = await run({ remind: true })
  assert.equal(allowed.remind.count, 1)
  const same = await run({ remind: true }, { now: now + 10000 })
  assert.equal(same.fingerprint, allowed.fingerprint)
  n.remindedAt = now
  n.version++
  const cooling = await run({ remind: true }, { now: now + 59999 })
  passive(cooling)
  assert.match(cooling.summary, /60 秒/)
  const ready = await run({ remind: true }, { now: now + 60000 })
  assert.equal(ready.remind.count, 1)
  assert.equal(cooling.fingerprint, ready.fingerprint)
  const closed = await run(all, { now: n.deadline })
  passive(closed)
  assert.match(closed.summary, /报名截止/)
  assert.notEqual(closed.fingerprint, ready.fingerprint)
  const ended = await run(all, { now: n.end })
  passive(ended)
  assert.match(ended.summary, /等待核验/)
})

test('S4 岗位已报名但等待本人确认，符合提醒条件；未满足资格不能自动顶岗', async () => {
  const { run, n } = fixture({
    minimum: 1, roles: [{ name: '讲师', minimum: 1, skill: '声明' }, { name: '助教', minimum: 1, skill: '' }],
    entries: [entry('u02', { confirmedAt: now, role: '助教' }), entry('u04', { role: '讲师' })],
  })
  const card = await run()
  assert.equal(card.counts.roleGap, 0)
  assert.equal(card.counts.confirmRoleGap, 1)
  assert.equal(card.remind.count, 1)
  n.requireQualification = true
  n.roleChecks = [{ userId: 'u02', role: '助教', skill: '' }]
  const next = await run()
  assert.equal(next.counts.roleGap, 1)
  assert.equal(next.risk.count, 1)
  passive(next)
})

test('S4 缺口与样本不足可并存，历史记录按同圈类别汇总，风险偏高不会产生外部操作', async () => {
  const { state, run, n } = fixture({ entries: [entry('u02')] })
  const early = await run()
  assert.equal(early.risk.expected, null)
  assert.match(early.lines.join(''), /正式报名还缺 1 人.*样本不足/)
  n.entries = [entry('u02', { confirmedAt: now }), entry('u05', { confirmedAt: now })]
  state.fulfillments = []
  for (let i = 0; i < 3; i++) {
    const id = 'old' + i, closedAt = now - hour
    state.notices.push({ ...n, id, closedAt, state: 'closed', entries: [] })
    for (const k of [0, 1]) state.fulfillments.push({
      orgId, category: n.category, eventId: id, closedAt, userId: 'PRIVATE-' + i + k,
      result: k === 0 ? 'present' : 'absent', role: 'member', proof: '履约凭据',
    })
  }
  const assessed = await run()
  assert.equal(assessed.counts.confirmed, 2)
  assert.equal(assessed.risk.expected, 1)
  assert.match(assessed.summary, /预计到场人数偏低/)
  assert.match(assessed.lines.join(''), /预计到场 1 人.*365 天.*90 天/)
  passive(assessed)
  state.appeals = [{ orgId, eventId: 'old0', userId: 'PRIVATE-00', status: 'pending', proof: '个人申诉' }]
  const excluded = await run()
  assert.notEqual(assessed.fingerprint, excluded.fingerprint)
  assert.equal(excluded.risk.available, false)
  assert.equal(excluded.risk.expected, null)
  passive(excluded)
})

test('S4 合办搜索、授权和指定伙伴独立核对，重复拒绝的组合不可通过重新授权自动邀请', async () => {
  const { state, run, peer, rule } = fixture()
  const chosen = peer()
  peer({ id: 'alternative', ownerId: 'u05' })
  const privateCheck = await run({ self: true })
  assert.equal(privateCheck.candidates.length, 0)
  passive(privateCheck)
  const search = await run({ search: true })
  assert.equal(search.maySuggest, true)
  assert.equal(search.candidates.length, 2)
  assert.ok(search.links.some(link => link.url.includes('merge/index?noticeId=original')))
  assert.doesNotMatch(JSON.stringify(search), /匿名的篮球友谊赛/)
  passive(search)
  passive(await run({ search: true, suggest: true }))
  const explicit = await run({ suggest: true, partnerId: 'peer', partnerVersion: 1 })
  assert.deepEqual(explicit.suggest.payload, { noticeId: 'original', noticeIds: ['peer'] })
  assert.equal(explicit.candidates.length, 0)
  chosen.version++
  passive(await run())
  state.merges = [{ id: 'rejected', orgId, state: 'rejected', sources: [
    { ownerId: 'host', noticeId: 'original' }, { ownerId: 'u04', noticeId: 'peer' },
  ] }]
  const rejected = await run({ ...all, partnerVersion: 2 })
  assert.ok(rejected.candidates.every(c => c.id !== 'peer'))
  passive(rejected)
  rule.allowMerge = false
  const disabled = await run({ ...all, partnerId: 'alternative' })
  assert.equal(disabled.maySuggest, false)
  assert.equal(disabled.candidates.length, 0)
  passive(disabled)
})

test('S4 已有系统建议只复用，意向回复触发变化，正式转场暂停，失败后按恢复的原报名核对', async () => {
  const { n, state, run, peer, match } = fixture({ entries: [entry('u02')] })
  peer()
  match()
  const m = state.merges[0]
  const prior = await run()
  assert.equal(prior.candidates.length, 0)
  assert.equal(prior.maySuggest, false)
  assert.ok(prior.links.some(l => l.url.includes('merge/detail?id=' + m.id)))
  passive(prior)
  m.consents.u04 = 'agree'
  const reply = await run()
  assert.notEqual(reply.fingerprint, prior.fingerprint)
  m.state = 'transferring'
  n.entries.push(entry('u06'))
  const transferring = await run()
  assert.equal(transferring.transfer, true)
  passive(transferring)
  m.state = 'confirming'
  m.holds = []
  n.mergeLock = m.id
  const checking = await run()
  assert.match(checking.summary, /暂停原场提醒/)
  passive(checking)
  m.state = 'failed'
  m.restored = 2
  delete n.mergeLock
  n.entries[0].confirmedAt = now
  const restored = await run()
  assert.match(restored.lines.join(''), /已恢复 2 人/)
  assert.equal(restored.transfer, false)
  assert.equal(restored.remind.count, 1)
  assert.equal(restored.suggest, null)
})

test('S4 只读决策仍限定当前圈子有效负责人，不向普通成员或暂停账号展示风险', async () => {
  const { state, run } = fixture()
  await assert.rejects(run({}, { userId: 'u04' }), { apiCode: 'DENIED' })
  await assert.rejects(run({}, { orgId: 'org02' }), { apiCode: 'DENIED' })
  state.members.find(m => m.orgId === orgId && m.userId === 'host').status = 'blocked'
  await assert.rejects(run({}), { apiCode: 'DENIED' })
})
