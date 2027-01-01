// B3 使用进程内微信存储和时钟测试，绝不访问开发者工具的用户存档。
const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { request, demo } = require('../miniprogram/services/api')
const storage = new Map()
const state = () => storage.get('circle.identity.demo.v1')
const real = Date.now
const base = +new Date(2031, 2, 3, 9)
const hour = 3600000
const place = '北门 B317'
const reason = '独立复核说明，北门 b317'
const draft = {
  title: place + ' 读书会', kind: 'event', category: '学习组队', description: '讨论书目',
  area: '东区', place, images: [], reward: '', minimum: 1, capacity: 1, roles: [],
  start: base + 2 * hour, end: base + 3 * hour, deadline: base + hour, waitlist: true,
}
let now, errors
global.getApp = () => ({ globalData: { orgId: 'org01' } })
global.wx = {
  getStorageSync: (k) => structuredClone(storage.get(k)),
  setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
  stopPullDownRefresh() {},
  showToast() {},
  showModal(o) {
    if (o.success) o.success({ confirm: true })
    else errors.push(o.content)
  },
}
beforeEach(() => {
  storage.clear()
  errors = []
  now = base
  Date.now = () => now
})
afterEach(() => { Date.now = real })
function as(i, action, payload = {}, options) {
  demo.switchUser(i)
  return request(action, payload, options)
}
const event = (id) => state().notices.find((n) => n.id === id)
const member = (i) => state().members.find((m) => m.userId === demo.users[i].userId && m.orgId === 'org01')
const create = async (owner = 2, data = {}) =>
  (await as(owner, 'notice.create', { draft: { ...draft, ...data } })).id
const act = (i, id, action, extra = {}) =>
  as(i, action, { id, version: event(id).version, ...extra })
async function join(id, i = 3) {
  await act(i, id, 'notice.join')
  await act(i, id, 'event.confirm')
}
async function started(owner = 2, i = 3) {
  const id = await create(owner)
  await join(id, i)
  now = draft.start
  return id
}
const list = (i, payload) => as(i, 'verification.list', payload)
const apply = (i, id, extra = {}, opts) =>
  as(i, 'verification.apply', { noticeId: id, version: event(id).version, reason, ...extra }, opts)
const decide = (i, id, caseId, decision = 'approve', extra = {}) =>
  as(i, 'verification.decide', { caseId, decision, reason, version: event(id).version, ...extra })
const verify = (i, id, userId = 'u04', attendance = 'present') =>
  as(i, 'verification.check', { noticeId: id, userId, attendance, version: event(id).version })
async function remove(id, i = 3) {
  await act(2, id, 'event.remove', { userId: demo.users[i].userId, reason: '重新安排 ' + place })
  return (await list(i)).eligible.find((r) => r.noticeId === id).removalId
}
function configure(ids, reviewers = ['u01']) {
  const rule = state().rules.filter((r) => r.orgId === 'org01').pop()
  state().rules.push({ ...rule, ruleVersion: rule.ruleVersion + 1, verifierIds: ids, reviewerIds: reviewers })
}

test('B3 仅开场后的已确认成员能申请补签，结案后沿用旧申诉', async () => {
  const id = await create()
  await join(id)
  await act(1, id, 'notice.join')
  assert.equal((await list(3)).eligible.length, 0)
  await assert.rejects(apply(3, id))
  now = draft.start
  await assert.rejects(apply(1, id))
  await assert.rejects(apply(2, id))
  await assert.rejects(apply(4, id))
  await assert.rejects(apply(3, id, { reason: ' ' }))
  await assert.rejects(apply(3, id, { userId: 'u01' }))
  await assert.rejects(apply(3, id, { version: 0 }), { code: 'STALE' })
  assert.equal((await list(3)).eligible[0].kind, 'makeup')
  await act(2, id, 'event.check', { userId: 'u04', attendance: 'absent' })
  now = draft.end
  await act(2, id, 'event.finish', { outcome: '完成' })
  await assert.rejects(apply(3, id))
  assert.equal((await as(3, 'record.list')).items[0].canAppeal, true)
})

test('B3 补签提交和审批防重，未决不能结案、取消、改期或替代核验，结案只记一次', async () => {
  const id = await started()
  const opts = { requestId: 'verification-retry-01' }
  const payload = { version: event(id).version }
  const result = await apply(3, id, payload, opts)
  assert.deepEqual(await apply(3, id, payload, opts), result)
  await assert.rejects(apply(3, id))
  assert.equal(state().verificationCases.length, 1)
  const { caseId } = result
  const review = (await list(1, { caseId })).reviews[0]
  assert.equal(review.caseId, caseId)
  assert.match(review.reason, /独立复核说明/)
  assert.doesNotMatch(JSON.stringify(review), /b317|entryId|place/i)
  assert.doesNotMatch(JSON.stringify((await as(1, 'inbox.list')).items), /独立复核说明|b317/i)
  assert.ok(state().messages.some((m) => m.targetId === 'verification:' + caseId))
  for (const i of [2, 3, 5]) await assert.rejects(decide(i, id, caseId))
  await assert.rejects(decide(1, id, caseId, 'approve', { version: 0 }), { code: 'STALE' })
  await assert.rejects(decide(1, id, caseId, 'approve', { reason: '' }))
  await assert.rejects(act(2, id, 'event.cancel'))
  await assert.rejects(act(2, id, 'event.change', {
    start: now + 2 * hour, end: now + 3 * hour, deadline: now + hour, place,
  }))
  await assert.rejects(act(2, id, 'event.check', { userId: 'u04', attendance: 'absent' }))
  now = draft.end
  await assert.rejects(act(2, id, 'event.finish', { outcome: '尚待处理' }))
  const actions = await Promise.allSettled([decide(1, id, caseId), decide(1, id, caseId)])
  assert.equal(actions.filter((x) => x.status === 'fulfilled').length, 1)
  assert.equal(event(id).entries[0].attendance, 'present')
  assert.equal(event(id).entries[0].checkedAt, now)
  await assert.rejects(act(2, id, 'event.check', { userId: 'u04', attendance: 'absent' }))
  await act(2, id, 'event.finish', { outcome: '完成' })
  const records = state().fulfillments.filter((r) => r.userId === 'u04')
  assert.deepEqual(records.map((r) => r.result), ['present'])
  assert.equal((await list(3)).items[0].status, 'approve')
})

test('B3 补签驳回不覆盖原核验，管理员身份不能绕过申请人、负责人和代发回避', async () => {
  await as(2, 'grant.change', { agentId: 'u01', decision: 'grant', expiresAt: now + hour })
  const { grantId } = state().grants[0]
  const { id } = await as(1, 'notice.create', { draft, grantId })
  await join(id)
  now = draft.start
  await act(2, id, 'event.check', { userId: 'u04', attendance: 'absent' })
  const { caseId } = await apply(3, id)
  assert.equal((await list(1)).reviews.length, 0)
  for (const i of [1, 2, 3]) await assert.rejects(decide(i, id, caseId))
  await decide(5, id, caseId, 'reject')
  await assert.rejects(apply(3, id))
  assert.equal(event(id).entries[0].attendance, 'absent')
  assert.equal((await list(3)).items[0].status, 'reject')
})

test('B3 管理员申请补签时另派复核，跨圈、暂停、已失权人员不可读写', async () => {
  const id = await started(2, 1)
  const { caseId } = await apply(1, id)
  await assert.rejects(decide(1, id, caseId))
  await assert.rejects(as(5, 'verification.list', { caseId }, { orgId: 'org02' }))
  await assert.rejects(as(5, 'verification.decide', {
    caseId, version: event(id).version, decision: 'approve', reason,
  }, { orgId: 'org02' }))
  assert.equal((await list(5)).reviews.length, 1)
  member(5).status = 'blocked'
  await assert.rejects(list(5))
  await assert.rejects(decide(5, id, caseId))
  await as(1, 'verification.withdraw', { caseId })
  assert.equal((await list(1)).items[0].status, 'withdrawn')
  await act(2, id, 'event.check', { userId: 'u01', attendance: 'absent' })
})

test('B3 额外核验按场次规则版本，只给必要名单，不可自核、跨圈或在结案后修改', async () => {
  const old = await create()
  configure(['u01'])
  const id = await create(2, { capacity: 2, start: base + 4 * hour, end: base + 5 * hour })
  await join(old)
  await join(id)
  await join(id, 1)
  await assert.rejects(verify(1, id))
  now = base + 4 * hour
  await assert.rejects(verify(1, old))
  await assert.rejects(verify(1, id, 'u01'))
  await assert.rejects(verify(5, id))
  const { checks } = await list(1)
  assert.deepEqual(checks.map((c) => [c.noticeId, c.userId]), [[id, 'u04']])
  assert.doesNotMatch(JSON.stringify(checks), /b317|entryId|place|history/i)
  await verify(1, id)
  assert.equal(event(id).entries[0].attendance, 'present')
  await assert.rejects(apply(3, id))
  member(1).status = 'blocked'
  await assert.rejects(verify(1, id, 'u04', 'absent'))
  member(1).status = 'active'
  await act(2, id, 'event.check', { userId: 'u01', attendance: 'present' })
  now = base + 5 * hour
  await act(2, id, 'event.finish', { outcome: '完成' })
  await assert.rejects(verify(1, id))
})

test('B3 原核验人不得复核补签，配置优先且失权后动态改派', async () => {
  await as(2, 'notice.list')
  configure(['u01'], ['u01'])
  const id = await started()
  await verify(1, id, 'u04', 'absent')
  const { caseId } = await apply(3, id)
  await assert.rejects(decide(1, id, caseId))
  await assert.rejects(verify(1, id))
  await decide(5, id, caseId)
  await assert.rejects(verify(1, id, 'u04', 'absent'))
})

test('B3 复核管理员变更后移交未决申请，原授权不再可用', async () => {
  await as(2, 'notice.list')
  configure([], ['u06'])
  const id = await started()
  const { caseId } = await apply(3, id)
  assert.equal((await list(5)).reviews[0].caseId, caseId)
  member(5).role = 'member'
  assert.equal((await list(5)).reviews.length, 0)
  await assert.rejects(decide(5, id, caseId))
  assert.equal((await list(1)).reviews[0].caseId, caseId)
  assert.ok(state().messages.some((m) => m.recipientId === 'u01' && m.targetId === 'verification:' + caseId))
  await decide(1, id, caseId)
})

test('B3 核验名单和处理优先级来自圈子实际启用的规则，交接给本人时另派独立管理员', async () => {
  const { previewId } = await as(1, 'operations.preview', {
    version: 1, template: 'current', reviewerIds: ['u06'], verifierIds: ['u04'],
  })
  await as(1, 'operations.activate', { version: 1, previewId })
  await as(4, 'org.apply', { method: 'invite', inviteCode: 'JL2026' })
  const id = await started(2, 4)
  await verify(3, id, 'u05', 'absent')
  const { caseId } = await apply(4, id)
  assert.equal((await list(5)).reviews[0].caseId, caseId)
  await as(5, 'operations.handover', { version: 2, memberVersion: member(4).version, userId: 'u05' })
  await assert.rejects(decide(4, id, caseId))
  await assert.rejects(decide(5, id, caseId))
  assert.equal((await list(1)).reviews[0].caseId, caseId)
  await decide(1, id, caseId)
})

test('B3 申请人被暂停时停止未决补签，失去申请资格的记录不能阻塞场次结案', async () => {
  const id = await started()
  const { caseId } = await apply(3, id)
  const { memberId, version } = member(3)
  await as(1, 'org.decide', { memberId, version, decision: 'block', reason: '权限调整' })
  await assert.rejects(decide(1, id, caseId))
  assert.equal((await list(1)).reviews[0].status, 'invalid')
  await act(2, id, 'event.check', { userId: 'u04', attendance: 'absent' })
  now = draft.end
  await act(2, id, 'event.finish', { outcome: '已核对' })
  assert.equal(state().fulfillments.find((r) => r.userId === 'u04').result, 'absent')
})

test('B3 发起人移除后本人可申请，独立恢复正式报名、岗位和原确认，不复用旧报名凭证', async () => {
  const id = await create()
  await join(id)
  const old = event(id).entries[0]
  const removalId = await remove(id)
  assert.ok(removalId)
  await assert.rejects(apply(1, id, { removalId }))
  const { caseId } = await apply(3, id, { removalId })
  await assert.rejects(apply(3, id, { removalId }))
  await assert.rejects(decide(2, id, caseId))
  const queued = (await list(1)).reviews[0]
  assert.match(queued.removalReason, /重新安排/)
  assert.doesNotMatch(JSON.stringify(queued), /b317|entryId|place/i)
  await decide(1, id, caseId)
  const entry = event(id).entries[0]
  assert.equal(entry.userId, 'u04')
  assert.equal(entry.confirmedAt, old.confirmedAt)
  assert.notEqual(entry.entryId, old.entryId)
  assert.equal(state().vacancies[0].filledAt, now)
  await assert.rejects(decide(1, id, caseId))
  assert.equal(event(id).entries.length, 1)
})

test('B3 补位邀请在有效期内仍占位。无空位可认定移除有误并反馈，不抢他人名额', async () => {
  const id = await create()
  await join(id)
  await act(5, id, 'notice.join')
  const removalId = await remove(id)
  const { caseId } = await apply(3, id, { removalId })
  assert.ok(event(id).entries[0].inviteUntil)
  await assert.rejects(decide(1, id, caseId))
  await decide(1, id, caseId, 'acknowledge')
  assert.equal(event(id).entries[0].userId, 'u06')
  assert.equal((await list(3)).items[0].status, 'acknowledge')
  assert.equal(state().vacancies[0].filledAt, 0)
})

test('B3 恢复报名时再查时段冲突，改期后不能沿用原确认', async () => {
  const id = await create()
  await join(id)
  const removalId = await remove(id)
  const { caseId } = await apply(3, id, { removalId })
  await create(3)
  await assert.rejects(decide(1, id, caseId))
  await act(2, id, 'event.change', {
    start: base + 5 * hour, end: base + 6 * hour, deadline: base + 4 * hour, place,
  })
  await decide(1, id, caseId)
  assert.equal(event(id).entries[0].confirmedAt, undefined)
  assert.equal(event(id).entries[0].reconfirm, true)
})

test('B3 被移除候补仅恢复候补，主动退出或伪造旧记录均不能申请', async () => {
  const id = await create()
  await join(id)
  await act(5, id, 'notice.join')
  const removalId = await remove(id, 5)
  const { caseId } = await apply(5, id, { removalId })
  await decide(1, id, caseId)
  assert.equal(event(id).entries.find((e) => e.userId === 'u06').waiting, true)
  await act(3, id, 'event.leave')
  assert.equal((await list(3)).eligible.length, 0)
  await assert.rejects(apply(3, id, { removalId }))
})

test('B3 申请待处理时不向无关成员暴露材料、私密地点、历史名单', async () => {
  const id = await started()
  const { caseId } = await apply(3, id)
  assert.equal((await list(5)).reviews.length, 0)
  await assert.rejects(list(5, { caseId }))
  assert.doesNotMatch(JSON.stringify(await as(2, 'notice.detail', { id })), /独立复核说明/)
  assert.doesNotMatch(JSON.stringify(await as(5, 'inbox.list')), /独立复核说明|b317/i)
})

test('B3 没有独立管理员时，提示补签暂不可用，不产生无法结案的任务', async () => {
  const id = await started(1, 5)
  assert.equal((await list(5)).eligible[0].canApply, false)
  await assert.rejects(apply(5, id), /独立复核/)
  assert.equal((state().verificationCases || []).length, 0)
  await act(1, id, 'event.check', { userId: 'u06', attendance: 'present' })
})

test('B3 重新报名、合办锁定、停权和时段冲突均不得通过移除复核强行恢复', async () => {
  const id = await create()
  await join(id)
  const removalId = await remove(id)
  const { caseId } = await apply(3, id, { removalId })
  event(id).mergeLock = 'lock'
  await assert.rejects(decide(1, id, caseId))
  delete event(id).mergeLock
  member(3).status = 'blocked'
  await assert.rejects(decide(1, id, caseId))
  member(3).status = 'active'
  state().availability = [{ userId: 'u04', orgId: 'org01', windows: [{ start: base, end: base + hour }] }]
  await assert.rejects(decide(1, id, caseId))
  state().availability = []
  await join(id)
  await assert.rejects(decide(1, id, caseId))
  assert.equal(event(id).entries.length, 1)
})

const tap = (dataset) => ({ currentTarget: { dataset } })
async function page(i, query = {}) {
  demo.switchUser(i)
  let def
  global.Page = (d) => { def = d }
  const name = '../miniprogram/pages/verification/index'
  delete require.cache[require.resolve(name)]
  require(name)
  const p = { ...def, data: structuredClone(def.data), setData(d) { Object.assign(this.data, d) } }
  p.onLoad(query)
  await p.onShow()
  return p
}
test('B3 补签复核显示原岗位，旧申请只读取同一报名的岗位', async () => {
  const id = await create(2, { roles: [{ name: '讲师', minimum: 1, skill: '会讲解' }] })
  await act(3, id, 'notice.join', { role: '讲师' })
  await act(3, id, 'event.confirm')
  now = draft.start
  const { caseId } = await apply(3, id)
  const p = await page(1, { caseId })
  p.choose(tap({ kind: 'decide', decision: 'approve', i: 0 }))
  assert.equal(p.data.form.role, '讲师')
  assert.equal(state().verificationCases[0].role, '讲师')
  delete state().verificationCases[0].role
  assert.equal((await list(1, { caseId })).reviews[0].role, '讲师')
  event(id).entries[0].entryId = 'replacement'
  assert.equal((await list(1, { caseId })).reviews[0].role, '岗位未记录')
})

test('B3 开场前仅向有权限的核验人和已确认者安排刷新，开场后展示最新名单', async (t) => {
  await as(1, 'notice.list')
  configure(['u01'])
  const id = await create()
  await join(id)
  const q = { noticeId: id }
  assert.equal((await list(5, q)).refreshAt, undefined)
  assert.equal((await list(3, q)).refreshAt, draft.start)
  assert.deepEqual((await list(1, q)).checks, [])
  let trigger
  t.mock.method(global, 'setTimeout', (fn) => { trigger = fn })
  const p = await page(1, q)
  assert.equal(typeof trigger, 'function')
  assert.equal(p.data.checks.length, 0)
  now = draft.start
  const refreshed = new Promise((resolve, reject) => {
    const reload = p.reload.bind(p)
    p.reload = () => reload().then(resolve, reject)
  })
  trigger()
  await refreshed
  assert.deepEqual(p.data.checks.map((entry) => entry.userId), ['u04'])
  assert.equal((await list(1, q)).refreshAt, undefined)
})

test('B3 页面双击提交只写一次，消息定位复核单，换身份后清理材料', async () => {
  const id = await started()
  const p = await page(3, { noticeId: id })
  assert.equal(p.data.eligible.length, 1)
  p.choose(tap({ kind: 'apply', i: 0 }))
  p.input({ detail: { value: reason } })
  await Promise.all([p.submit(), p.submit()])
  assert.deepEqual(errors, [])
  assert.equal(p.data.items.length, 1)
  const caseId = p.data.items[0].caseId
  const admin = await page(1, { caseId })
  assert.equal(admin.data.reviews[0].caseId, caseId)
  admin.choose(tap({ kind: 'decide', decision: 'approve', i: 0 }))
  admin.input({ detail: { value: '现场核对到场' } })
  await admin.submit()
  assert.equal(event(id).entries[0].attendance, 'present')
  demo.switchUser(5)
  await admin.onShow()
  assert.equal(admin.data.reviews.length, 0)
  assert.doesNotMatch(JSON.stringify(admin.data), /独立复核说明|现场核对到场/)
})

test('B3 页面提交移除复核并确认移除有误，反馈可从站内信定位', async () => {
  const id = await create()
  await join(id)
  await remove(id)
  const p = await page(3, { noticeId: id })
  assert.equal(p.data.eligible[0].removal, true)
  p.choose(tap({ kind: 'apply', i: 0 }))
  p.input({ detail: { value: '误删了我的报名' } })
  await p.submit()
  const caseId = p.data.items[0].caseId
  const admin = await page(1, { caseId })
  admin.choose(tap({ kind: 'decide', decision: 'acknowledge', i: 0 }))
  admin.input({ detail: { value: '确认误删，成员不再参加' } })
  await admin.submit()
  const result = await page(3, { caseId })
  assert.equal(result.data.items[0].label, '移除有误，未恢复')
  assert.deepEqual(errors, [])
  assert.equal(event(id).entries.length, 0)
})

if (process.env.WECHAT_WCC)
  test('B3 微信模板渲染补签申请、独立复核和额外核验入口，处理函数可用', async () => {
    const vm = require('node:vm')
    const { execFileSync } = require('node:child_process')
    const { resolve } = require('node:path')
    const path = 'pages/verification/index.wxml'
    const code = execFileSync(process.env.WECHAT_WCC, [path], {
      cwd: resolve(__dirname, '../miniprogram'), encoding: 'utf8', maxBuffer: 12000000,
    })
    const context = { window: {}, console }
    vm.runInNewContext(code, context, { timeout: 3000 })
    function render(p) {
      function scan(node) {
        if (typeof node === 'string') return node
        for (const [k, v] of Object.entries(node.attr || {}))
          if (/^(bind|catch)(tap|change|input)$/.test(k)) assert.equal(typeof p[v], 'function', v)
        return (node.children || []).map(scan).join('')
      }
      return scan(context.$gwx(path)(p.data))
    }
    await as(2, 'notice.list')
    configure(['u06'])
    const id = await started()
    assert.match(render(await page(3)), /申请补签/)
    const checker = await page(5)
    assert.match(render(checker), /已到场.*未到场/)
    await checker.mark(tap({ i: 0, attendance: 'absent' }))
    const { caseId } = await apply(3, id)
    const admin = await page(1, { caseId })
    assert.match(render(admin), /通过补签.*驳回/)
    admin.choose(tap({ kind: 'decide', decision: 'approve', i: 0 }))
    assert.match(render(admin), /复核说明/)
    assert.doesNotMatch(render(admin), /b317/i)
  })
