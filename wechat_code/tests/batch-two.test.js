// B2、B3、B4 只走本地演示队列，不接触开发者工具存档。
const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { demo, request } = require('../miniprogram/services/api')
const orgId = 'org01'
const store = new Map()
const app = { globalData: { orgId } }
global.getApp = () => app
global.wx = {
  getStorageSync: (k) => structuredClone(store.get(k)),
  setStorageSync: (k, v) => store.set(k, structuredClone(v)),
  hideShareMenu() {}, showShareMenu() {}, stopPullDownRefresh() {}, hideKeyboard() {},
  showModal(o) { if (o.success) o.success({ confirm: true }); else assert.fail(o.content) },
  showToast() {},
}
const raw = () => store.get('circle.identity.demo.v1')
const event = (id) => raw().notices.find((n) => n.id === id)
const base = +new Date(2031, 3, 10, 9)
const real = Date.now
const minute = 60000
let now
beforeEach(() => {
  store.clear()
  now = base
  Date.now = () => now
  app.globalData.orgId = orgId
})
afterEach(() => { Date.now = real })
const as = (user, action, payload = {}, options) => {
  demo.switchUser(user)
  return request(action, payload, options)
}
const draft = {
  kind: 'event', title: '图书整理', description: '整理资料', area: '东区', category: '社区服务',
  place: '北门 B317', venue: '服务站', capacity: 3, minimum: 1, waitlist: true,
  roles: [], images: [], reward: '', deadline: base + 60 * minute,
  start: base + 120 * minute, end: base + 180 * minute,
}
const roles = [
  { name: '讲师', minimum: 2, skill: '能讲课' },
  { name: '签到', minimum: 1, skill: '' },
]
async function create(changes = {}, user = 2, grantId = '') {
  return (await as(user, 'notice.create', { draft: { ...draft, ...changes }, grantId })).id
}
const detail = (user, id) => as(user, 'notice.detail', { id })
const action = (user, id, op, data = {}) =>
  as(user, op, { id, version: event(id).version, ...data })
const join = (user, id, role = '') => action(user, id, 'notice.join', { role })
const enter = (user) => as(user, 'org.apply', { method: 'invite', inviteCode: 'JL2026' })
const verify = (user, id, op, fields = {}) =>
  as(user, 'verification.' + op, { noticeId: id, version: event(id).version, ...fields })
const grant = (changes = {}) => as(2, 'delegation.issue', {
  agentId: 'u04', kind: 'event', title: draft.title, expiresAt: base + 30 * minute, ...changes,
})

test('B4 一次授权限定标题、发布类型和受托人，失败不消耗授权，重试只发一次', async () => {
  const { grantId } = await grant()
  const g = (await as(3, 'notice.form')).grants[0]
  assert.deepEqual([g.kind, g.title], ['event', draft.title])
  await assert.rejects(create({ title: '另一件事' }, 3, grantId))
  await assert.rejects(create({ kind: 'help', days: 1 }, 3, grantId))
  await assert.rejects(create({}, 1, grantId))
  await assert.rejects(create({ capacity: 0 }, 3, grantId))
  const post = () => as(3, 'notice.create', { draft, grantId }, { requestId: 'scoped-grant-retry-01' })
  const [a, b] = await Promise.all([post(), post()])
  assert.equal(a.id, b.id)
  assert.equal(event(a.id).ownerId, 'u02')
  assert.equal((await as(3, 'notice.form')).grants.length, 0)
  await assert.rejects(create({}, 3, grantId))
  assert.equal((await as(2, 'grant.list')).items[0].used, true)
  await as(2, 'grant.change', { decision: 'revoke', agentId: 'u04', grantId })
  assert.equal((await detail(3, a.id)).viaMe, false)
  assert.equal((await detail(2, a.id)).mine, true)
  await action(2, a.id, 'notice.state', { state: 'hidden' })
  await assert.rejects(detail(3, a.id))
})

test('B4 已打开的代发页面不能绕过撤销、过期、跨圈或成员暂停', async () => {
  await assert.rejects(grant({ title: '   ' }))
  await assert.rejects(grant({ kind: 'all' }))
  await assert.rejects(grant({ agentId: 'u02' }))
  await assert.rejects(grant({ agentId: 'u05' }))
  const { grantId } = await grant()
  assert.equal((await as(3, 'notice.form')).grants[0].grantId, grantId)
  await as(2, 'grant.change', { decision: 'revoke', agentId: 'u04', grantId })
  await assert.rejects(create({}, 3, grantId))
  const next = await grant({ expiresAt: base + minute })
  now += minute
  await assert.rejects(create({}, 3, next.grantId))
  const last = await grant()
  await assert.rejects(as(3, 'notice.create', { draft, grantId: last.grantId }, { orgId: 'org02' }))
  await as(1, 'org.decide', { memberId: 'mu04', version: 1, decision: 'block', reason: '暂停' })
  assert.equal((await as(2, 'grant.list')).items.length, 0)
})

test('B2 缺第二名讲师时为本岗保留位置，签到候补与新报名不能占用，过期后顺延', async () => {
  await enter(0)
  await enter(4)
  const id = await create({ roles })
  for (const [i, role] of [[3,'讲师'], [1,'签到'], [5,'讲师'], [0,'签到']]) await join(i,id,role)
  await action(3, id, 'event.leave')
  const wait = (await detail(0, id)).session
  assert.equal(wait.action, '')
  assert.deepEqual([wait.waitPosition, wait.rolePosition], [1, 1])
  await join(3, id, '签到')
  assert.equal((await detail(3, id)).entry.waiting, true)
  await action(3, id, 'event.leave')
  await join(3, id, '讲师')
  await join(4, id, '讲师')
  await action(3, id, 'event.leave')
  const invited = await detail(4, id)
  assert.ok(invited.entry.inviteUntil)
  now = invited.entry.inviteUntil
  await assert.rejects(as(4, 'event.accept', { id, version: invited.version }))
  assert.equal((await detail(0, id)).session.action, '')
})

test('B2 技能确认和个人可用时段同时生效，不能用普通编辑降级资格条件', async () => {
  const id = await create({ roles, requireQualification: true })
  assert.equal((await detail(3, id)).requireQualification, true)
  await assert.rejects(join(3, id, '讲师'))
  await action(3, id, 'position.qualify', { role: '讲师' })
  const { version } = await as(3, 'position.get')
  const windows = [{ start: draft.start, end: draft.end - minute }]
  await as(3, 'position.save', { version, windows })
  await assert.rejects(join(3, id, '讲师'))
  await as(3, 'position.save', { version: (await as(3, 'position.get')).version, windows: [] })
  await join(3, id, '讲师')
  await assert.rejects(action(2, id, 'notice.update', { draft: { ...draft, roles } }))
  await action(3, id, 'event.confirm')
  await action(2, id, 'position.change', {
    roles: [{ ...roles[0], skill: '能独立讲解' }, roles[1]], requireQualification: true,
  })
  assert.equal((await detail(3, id)).entry.reconfirm, true)
  await assert.rejects(action(3, id, 'event.confirm'))
  await action(3, id, 'event.leave')
  assert.equal(raw().fulfillments, undefined)
})

test('B3 移除有独立凭证，报名快照不随历史公开，恢复后回到原群', async () => {
  const id = await create()
  await join(3, id)
  const { groupId } = await as(3, 'group.open', { noticeId: id })
  await action(2, id, 'event.remove', { userId: 'u04', reason: '名册误读' })
  const removed = raw().eventHistory.at(-1)
  assert.ok(removed.removalId && removed.entry)
  const history = (await detail(2, id)).session.history[0]
  assert.equal(history.entry, undefined)
  await assert.rejects(as(3, 'group.detail', { groupId }))
  const { caseId } = await verify(3, id, 'apply', { removalId: removed.removalId, reason: '请复核' })
  const data = { caseId, version: event(id).version, decision: 'approve', reason: '已核实' }
  await assert.rejects(as(2, 'verification.decide', data))
  await as(1, 'verification.decide', data)
  assert.equal((await as(3, 'group.detail', { groupId })).groupId, groupId)
  assert.equal((await as(1, 'statistics.summary')).filled, 1)
})

test('B3 未决补签不得改期、核验、取消或结案，通过后一次入账', async () => {
  const id = await create()
  await join(3, id)
  await action(3, id, 'event.confirm')
  const { reportId } = await as(5, 'notice.report', { id, reason: '测试' })
  now = draft.start
  const { caseId } = await verify(3, id, 'apply', { reason: '现场遗漏' })
  await assert.rejects(action(2, id, 'event.cancel'))
  await assert.rejects(action(2, id, 'notice.state', { state: 'cancelled' }))
  await assert.rejects(action(2, id, 'event.check', { userId: 'u04', attendance: 'absent' }))
  await assert.rejects(action(2, id, 'event.change', {
    start: now + 2*minute, end: draft.end, deadline: now + minute, place: draft.place,
  }))
  assert.equal((await as(1, 'report.detail', { reportId })).options.cancel, false)
  now = draft.end
  await assert.rejects(action(2, id, 'event.finish', { outcome: '结束' }))
  await as(1, 'verification.decide', {
    caseId, version: event(id).version, decision: 'approve', reason: '补签到场',
  })
  await assert.rejects(action(2, id, 'event.check', { userId: 'u04', attendance: 'absent' }))
  await action(2, id, 'event.finish', { outcome: '结束' })
  assert.deepEqual(raw().fulfillments.filter((r) => r.role === 'member').map((r) => r.result), ['present'])
})

test('B4/B3 新版核验名单随基础规则保留，恢复旧版不改已有场次', async () => {
  const old = await create()
  const config = { version: 1, template: 'current', reviewerIds: ['u01'], verifierIds: ['u06'] }
  const { previewId } = await as(1, 'operations.preview', config)
  await as(1, 'operations.activate', { version: 1, previewId })
  const { rule } = await as(1, 'rule.get')
  assert.deepEqual(rule.verifierIds, ['u06'])
  const p = await as(1, 'rule.preview', { version: 2, draft: { ...rule, inviteMinutes: 6 } })
  await as(1, 'rule.activate', { version: 2, previewId: p.previewId })
  assert.deepEqual((await as(1, 'rule.get')).rule.verifierIds, ['u06'])
  const fresh = await create()
  await as(1, 'rule.activate', { version: 3, restoreVersion: 1 })
  assert.deepEqual((await as(1, 'rule.get')).rule.verifierIds || [], [])
  await enter(0)
  for (const [i, id] of [[3, old], [0, fresh]]) {
    await join(i, id)
    await action(i, id, 'event.confirm')
  }
  now = draft.start
  await assert.rejects(verify(5, old, 'check', { userId: 'u04', attendance: 'present' }))
  await verify(5, fresh, 'check', { userId: 'u03', attendance: 'present' })
  assert.equal(event(fresh).entries[0].attendance, 'present')
})

test('B4 管理交接后旧管理员不再复核履约，原案件交给独立在任管理员', async () => {
  const id = await create()
  await join(3, id)
  await action(3, id, 'event.confirm')
  now = draft.end
  await action(2, id, 'event.check', { userId: 'u04', attendance: 'absent' })
  await action(2, id, 'event.finish', { outcome: '已结束' })
  const appeal = await as(3, 'appeal.create', { eventId: id, reason: '请复核' })
  assert.equal(raw().appeals[0].reviewerId, 'u01')
  await as(1, 'operations.handover', { userId: 'u02', memberVersion: 1, version: 1 })
  assert.equal(raw().appeals[0].reviewerId, 'u06')
  const decision = { id: appeal.id, decision: 'correct', reason: '核对签到表' }
  await assert.rejects(as(1, 'appeal.decide', decision))
  await assert.rejects(as(2, 'appeal.decide', decision))
  await as(5, 'appeal.decide', decision)
  assert.equal(event(id).entries[0].attendance, 'present')
})

test('B2 资格只对本场有效，合办转场复查时段且需重新确认技能', async () => {
  const { rule } = await as(1, 'rule.get')
  const { previewId } = await as(1, 'rule.preview', { version: 1, draft: { ...rule, allowMerge: true } })
  await as(1, 'rule.activate', { version: 1, previewId })
  const options = { merge: true, requireQualification: true, roles: [{ ...roles[0], minimum: 1 }] }
  const a = await create(options)
  const b = await create(options, 3)
  for (const [i, id] of [[1, a], [5, b]]) {
    await action(i, id, 'position.qualify', { role: '讲师' })
    await join(i, id, '讲师')
  }
  const { id } = await as(2, 'merge.suggest', { noticeId: a, noticeIds: [b] })
  for (const i of [2, 3]) await as(i, 'merge.reply', { id, decision: 'agree' })
  await as(2, 'merge.confirm', {
    id, title: '合办图书整理', capacity: 3, venueLimit: 6, hostId: 'u02', start: draft.start, end: draft.end,
  })
  const { config } = await as(3, 'merge.detail', { id })
  await as(3, 'merge.review', { id, planId: config.planId, decision: 'agree' })
  await as(1, 'position.save', { version: 0, windows: [{ start: draft.start, end: draft.end - minute }] })
  await assert.rejects(as(1, 'merge.transfer', { id, decision: true }), /时段/)
  await as(1, 'position.save', { version: 1, windows: [] })
  for (const i of [1, 5]) await as(i, 'merge.transfer', { id, decision: true })
  const session = (await as(2, 'merge.activate', { id })).id
  assert.equal((await detail(1, session)).requireQualification, true)
  await assert.rejects(action(1, session, 'event.confirm'), /岗位/)
  for (const i of [1, 5]) {
    await action(i, session, 'position.qualify', { role: '讲师' })
    await action(i, session, 'event.confirm')
  }
  assert.equal((await as(2, 'merge.detail', { id })).state, 'activated')
})

test('B2 群内复办保留资格要求，清空旧声明，普通编辑不能复用旧资格', async () => {
  const id = await create({ roles, requireQualification: true })
  const role = '讲师'
  await action(3, id, 'position.qualify', { role })
  await join(3, id, role)
  const { groupId } = await as(2, 'group.open', { noticeId: id })
  const source = { groupId, noticeId: id }
  const copy = (await as(2, 'group.draft', source)).draft
  assert.equal(copy.requireQualification, true)
  const nextDraft = { ...copy, place: '新楼', start: draft.end, end: draft.end + 60 * minute, deadline: draft.end }
  const next = (await as(2, 'group.repeat', { ...source, draft: nextDraft })).id
  await assert.rejects(join(3, next, role))
  await action(3, next, 'position.qualify', { role })
  await action(2, next, 'notice.update', {
    draft: { ...nextDraft, roles: [{ ...roles[0], skill: '授课三年' }, roles[1]] },
  })
  await action(2, next, 'notice.update', { draft: nextDraft })
  await assert.rejects(join(3, next, role))
})

test('B3 最后一人被移除后原场不可改成求助，申请和独立复核入口始终可用', async () => {
  const id = await create()
  await join(3, id)
  await action(2, id, 'event.remove', { userId: 'u04', reason: '核对报名' })
  const edit = { draft: { ...draft, kind: 'help', days: 2 } }
  await assert.rejects(action(2, id, 'notice.update', edit), /移除/)
  const { eligible } = await as(3, 'verification.list', { noticeId: id })
  const { caseId } = await verify(3, id, 'apply', { removalId: eligible[0].removalId, reason: '请复核' })
  await assert.rejects(action(2, id, 'notice.update', edit), /移除/)
  const { reviews } = await as(1, 'verification.list', { caseId })
  assert.equal(reviews[0].caseId, caseId)
})

test('B2/B3 移除后普通编辑更换集合点，恢复名额必须重新确认', async () => {
  const id = await create()
  await join(3, id)
  await action(3, id, 'event.confirm')
  await action(2, id, 'event.remove', { userId: 'u04', reason: '录入错误' })
  await action(2, id, 'notice.update', { draft: { ...draft, place: '北门 C501' } })
  const { caseId } = await verify(3, id, 'apply', {
    removalId: raw().eventHistory.at(-1).removalId, reason: '申请核实',
  })
  await as(1, 'verification.decide', {
    caseId, version: event(id).version, decision: 'approve', reason: '已核实',
  })
  const entry = (await detail(3, id)).entry
  assert.ok(entry.reconfirm && !entry.confirmedAt)
  await action(3, id, 'event.confirm')
  assert.equal((await detail(3, id)).entry.confirmedAt, now)
})

test('第二批串联：自建圈名单入圈、指定核验、限定代发、岗位报名、独立补签和结案', async () => {
  const circle = await as(4, 'operations.create', { name: '演示读书会', type: 'community', area: '东区' })
  app.globalData.orgId = circle.orgId
  for (const i of [2, 3, 5]) {
    const { id } = await as(4, 'operations.authorize', { userId: demo.users[i].userId })
    await as(i, 'operations.accept', { id })
  }
  const { previewId } = await as(4, 'operations.preview', {
    version: 1, template: 'current', verifierIds: ['u06'], reviewerIds: ['u05'],
  })
  await as(4, 'operations.activate', { version: 1, previewId })
  const { grantId } = await grant()
  const id = await create({ roles, requireQualification: true }, 3, grantId)
  await as(2, 'grant.change', { decision: 'revoke', agentId: 'u04', grantId })
  await action(3, id, 'position.qualify', { role: '讲师' })
  await join(3, id, '讲师')
  await action(3, id, 'event.confirm')
  now = draft.start
  await verify(5, id, 'check', { userId: 'u04', attendance: 'absent' })
  const { caseId } = await verify(3, id, 'apply', { reason: '迟到后已参加' })
  const decision = { caseId, version: event(id).version, decision: 'approve', reason: '已核实' }
  for (const i of [2, 3, 5]) await assert.rejects(as(i, 'verification.decide', decision))
  await as(4, 'verification.decide', decision)
  now = draft.end
  await action(2, id, 'event.finish', { outcome: '讲解已完成' })
  assert.equal((await as(3, 'record.list')).items[0].result, 'present')
  assert.equal((await as(3, 'record.list', {}, { orgId })).items.length, 0)
  assert.equal((await as(4, 'statistics.summary')).vacancies, 0)
})

if (process.env.WECHAT_WCC)
  test('第二批微信模板渲染：创建圈子、名单入圈、时段、授权、核验和消息入口', async () => {
    const vm = require('node:vm')
    const { execFileSync } = require('node:child_process')
    const { resolve } = require('node:path')
    const paths = ['identity/index', 'identity/detail', 'identity/grant', 'identity/rules',
      'notice/edit', 'notice/detail']
    const defs = {}
    for (const name of paths) {
      global.Page = (p) => { defs[name] = p }
      require('../miniprogram/pages/' + name)
    }
    const compiled = execFileSync(process.env.WECHAT_WCC, paths.map((p) => 'pages/' + p + '.wxml'), {
      cwd: resolve(__dirname, '../miniprogram'), encoding: 'utf8', maxBuffer: 12 * 1024 * 1024,
    })
    const ctx = { window: {}, console }
    vm.runInNewContext(compiled, ctx, { timeout: 3000 })
    async function render(i, path, query = {}, mode = 0) {
      demo.switchUser(i)
      const d = defs[path]
      const p = { ...d, data: structuredClone(d.data), setData(o) { Object.assign(this.data, o) } }
      if (p.onLoad) await p.onLoad(query)
      if (p.onShow) await p.onShow()
      p.data.mode = mode
      const links = []
      function scan(node) {
        if (typeof node === 'string') return node
        const a = node.attr || {}
        if (a['data-url']) links.push(a['data-url'])
        for (const k of ['catchtap', 'bindtap', 'bindinput', 'bindchange'])
          if (a[k]) assert.equal(typeof p[a[k]], 'function', path + ' ' + a[k])
        return (node.children || []).map(scan).join('')
      }
      const text = scan(ctx.$gwx('pages/' + path + '.wxml')(p.data))
      if (p.onUnload) p.onUnload()
      return { links, text, p }
    }
    const home = await render(1, 'identity/index')
    assert.ok(home.links.some((s) => s.includes('operations/index?mode=create')))
    const admin = await render(1, 'identity/detail')
    const guest = await render(4, 'identity/detail')
    assert.match(guest.text, /名单入圈/)
    for (const path of ['operations', 'verification', 'positions'])
      assert.ok(admin.links.some((s) => s.includes(path + '/index?orgId=org01')))
    assert.match((await render(1, 'identity/rules')).text, /核验人/)
    assert.match((await render(2, 'identity/grant')).text, /事项标题/)
    const { grantId } = await grant()
    const { p } = await render(3, 'notice/edit')
    p.pick({ currentTarget: { dataset: { key: 'grant' } }, detail: { value: '1' } })
    assert.equal(p.data.title, draft.title)
    const id = await create({ roles }, 3, grantId)
    await join(5, id, '讲师')
    await action(2, id, 'position.change', { roles: [{ ...roles[0], skill: '教学' }, roles[1]] })
    const mailbox = await render(5, 'identity/index', {}, 1)
    assert.ok(mailbox.links.some((s) => s.includes('positions/index') && s.includes('&noticeId=' + id)))
    assert.doesNotMatch(mailbox.links.join(' '), /detail\?id=position:|&amp;/)
    const view = await render(5, 'notice/detail', { id })
    assert.match(view.text, /岗位变更/)
    assert.match(view.text, /无责退出/)
    await action(2, id, 'event.remove', { userId: 'u06', reason: '误删' })
    const { caseId } = await verify(5, id, 'apply', { removalId: raw().eventHistory.at(-1).removalId, reason: '请复核' })
    const inbox = await render(1, 'identity/index', {}, 1)
    assert.ok(inbox.links.some((s) => s.includes('verification/index') && s.includes('&caseId=' + caseId)))
  })
