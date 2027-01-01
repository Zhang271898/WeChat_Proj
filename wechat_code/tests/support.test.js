// 跨类协作仅交换资源意向。测试用独立本机存储和时钟。
const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { createState } = require('../miniprogram/services/domain/seed')
const { terms } = require('../miniprogram/services/domain/mergeMatch')
const { internal, run } = require('../miniprogram/services/domain/identity')
const support = require('../miniprogram/services/domain/support')
const orgId = 'org01'
const hour = 3600000
const t = +new Date(2031, 3, 8, 8)
let s, now, seq, a, b, option
const id = () => 'item-' + ++seq
const clock = (userId = 'u02') => ({ now, id, userId, traceId: id(), fingerprint: x => x })
const ctx = (uid = 'u02') => ({
  state: s, orgId, ...clock(uid), services: internal(s, clock(uid), orgId),
})
function notice(ownerId, fields) {
  const n = {
    id: id(), orgId, ownerId, area: '东区', kind: 'event', state: 'open',
    start: t + 3 * hour, end: t + 4 * hour, deadline: t + 2 * hour, ruleVersion: 1,
    roles: [], minimum: 1, capacity: 3, version: 1, merge: true,
    entries: [{ userId: '报名者' + ownerId, at: t, role: '志愿者', confirmedAt: t }],
    requires: '', provides: '', ...fields,
  }
  n.flex = {
    enabled: true, support: true, version: 1, terms: terms(n), ruleVersion: 1,
    windows: [{ start: n.start, end: n.end }], venues: [{ area: n.area, venue: '体育馆' }],
  }
  return n
}
beforeEach(() => {
  seq = 0
  now = t
  s = createState('u01', t)
  s.rules[0].allowMerge = true
  for (const userId of ['u02', 'u04']) {
    s.members.push({ userId, orgId, status: 'active', role: 'member', version: 1 })
    s.profiles.push({ userId, name: userId === 'u02' ? '林小满' : '周舟' })
  }
  a = notice('u02', { category: '体育运动', place: '东门 B317', title: '篮球赛 东门b317', requires: '摄影' })
  b = notice('u04', { category: '社区服务', place: '西楼 A02', title: '西楼 A02 摄影队', provides: '摄影、摄像' })
  s.notices = [a, b]
  option = {
    kind: 'support', base: a, peer: b, start: a.start, end: a.end, area: a.area, venue: '体育馆',
    resources: ['摄影'], optionId: 'example',
  }
})
async function call(uid, op, payload = {}, params = {}) {
  support.advance(s, clock(uid))
  const req = {
    action: 'support.' + op, orgId, payload, requestId: 'support-request-' + id(), apiVersion: 'v1', ...params,
  }
  const out = await run(s, req, clock(uid), support.extensions)
  s = out.state
  if (out.result.code !== 'OK') throw Error(out.result.code)
  return out.result.data
}
const invite = () => support.propose(ctx(), option)
const agree = (id, version = 1) => call('u04', 'reply', { id, version, decision: 'agree' })

test('C3 跨类别邀请只向对方发一次通知，双方查看交叉资源，确认后保留两场独立名单和时间', async () => {
  const before = structuredClone(s.notices)
  const { kind, id } = invite()
  assert.equal(kind, 'support')
  assert.deepEqual(s.messages.map(m => [m.recipientId, m.targetId]), [['u04', 'support:' + id]])
  assert.throws(invite)
  const host = (await call('u02', 'list')).items[0]
  assert.equal(host.canWithdraw, true)
  const peer = (await call('u04', 'list', { id })).items[0]
  assert.equal(peer.canReply, true)
  assert.equal(peer.partner, '对方负责人')
  assert.deepEqual(peer.give, ['摄影'])
  assert.deepEqual(host.receive, ['摄影'])
  assert.doesNotMatch(JSON.stringify([host, peer, s.messages]), /报名者|西楼|东门|摄像|terms|entries|ownerId/)
  await agree(id)
  assert.equal(s.supports[0].state, 'agreed')
  assert.deepEqual(s.notices, before)
  const agreed = (await call('u04', 'list')).items[0]
  assert.equal(agreed.canCancel, true)
  assert.equal(agreed.partner, '林小满')
  assert.doesNotMatch(JSON.stringify(agreed), /东门|西楼|报名者|摄像/)
  await assert.rejects(agree(id))
  assert.equal(s.messages.length, 2)
})

test('C3 邀请要求圈内不同类别和负责人、有效报名期、互补资源及双方同意，场馆不能夹带集合点', () => {
  assert.throws(() => support.propose(ctx('u04'), option))
  for (const patch of [{ venue: '操场东门b317' }, { resources: [] }, { resources: ['摄像'] }]) {
    assert.throws(() => support.propose(ctx(), { ...option, ...patch }))
  }
  for (const [field, value] of [['category', a.category], ['ownerId', a.ownerId], ['orgId', 'org02'],
    ['flex', { ...b.flex, support: false }], ['merge', false], ['deadline', now]]) {
    const prev = b[field]
    b[field] = value
    assert.throws(invite)
    b[field] = prev
  }
  assert.deepEqual(s.messages, [])
})

test('C3 圈子管理员、其他圈子、未入圈者均不可读取或代为处理，发件方不能同意自己的邀请', async () => {
  const { id } = invite()
  assert.deepEqual((await call('u01', 'list')).items, [])
  for (const uid of ['u01', 'u03']) {
    await assert.rejects(call(uid, 'list', { id }))
    await assert.rejects(call(uid, 'reply', { id, version: 1, decision: 'agree' }))
    await assert.rejects(call(uid, 'cancel', { id, version: 1 }))
  }
  await assert.rejects(call('u02', 'reply', { id, version: 1, decision: 'agree' }))
  await assert.rejects(call('u04', 'cancel', { id, version: 1 }))
  await assert.rejects(call('u01', 'list', { id }, { orgId: 'org02' }))
  await assert.rejects(agree(id, 2))
  assert.equal(s.supports[0].state, 'pending')
})

test('C3 撤回邀请与确认合作后取消区分处理，旧操作不能覆写新版本', async () => {
  const { id } = invite()
  await call('u02', 'cancel', { id, version: 1 })
  assert.equal(s.supports[0].state, 'withdrawn')
  await assert.rejects(agree(id))
  const next = support.propose(ctx(), { ...option, base: s.notices[0], peer: s.notices[1] })
  await agree(next.id)
  await assert.rejects(call('u02', 'cancel', { id: next.id, version: 1 }))
  await call('u04', 'cancel', { id: next.id, version: 2 })
  assert.equal(s.supports[0].state, 'cancelled')
  assert.equal(s.messages[0].recipientId, 'u02')
})

test('C3 拒绝只采用结构化原因，同请求重试不重复发信，对方看不到拒绝原因', async () => {
  const { id } = invite()
  const payload = { id, version: 1, decision: 'reject', reason: 'resource' }
  await assert.rejects(call('u04', 'reply', { ...payload, reason: '私人信息' }))
  const key = { requestId: 'support-repeat-reject' }
  const first = await call('u04', 'reply', payload, key)
  assert.deepEqual(await call('u04', 'reply', payload, key), first)
  assert.equal(first.state, 'rejected')
  assert.equal(s.messages.length, 2)
  const items = (await call('u02', 'list', { id })).items
  assert.doesNotMatch(JSON.stringify([items, s.messages]), /"resource"|不匹配|reason/)
  assert.throws(() => support.propose(ctx(), { ...option, base: s.notices[0], peer: s.notices[1] }))
})

test('C3 拒绝时可跳过反馈，按原场阻止反向再次邀请', async () => {
  const { id } = invite()
  await call('u04', 'reply', { id, version: 1, decision: 'reject' })
  assert.throws(() => support.propose(ctx('u04'), { ...option, base: s.notices[1], peer: s.notices[0] }))
})

test('C3 报名和确认变化不影响资源约定，到报名截止前须回复，达时只处理一次', async () => {
  const { id } = invite()
  b.entries.length = 0
  b.version++
  assert.equal(support.advance(s, clock()), false)
  now = b.deadline
  assert.equal(support.advance(s, clock()), true)
  const mails = s.messages.length
  assert.equal(support.advance(s, clock()), false)
  assert.equal(s.messages.length, mails)
  assert.equal(s.supports[0].state, 'expired')
  await assert.rejects(agree(id))
})

test('C3 双方确认后报名截止仍有效，至协作结束自动完成，不以意向当到场', async () => {
  const { id } = invite()
  await agree(id)
  now = b.deadline
  assert.equal(support.advance(s, clock()), false)
  now = b.end
  assert.equal(support.advance(s, clock()), true)
  assert.equal(s.supports[0].state, 'completed')
  assert.equal(s.fulfillments, undefined)
  await assert.rejects(call('u04', 'cancel', { id, version: 2 }))
})

test('C3 原场改期、隐藏、偏好版本或规则变化、暂停成员使待处理及已确认的资源合作失效', async () => {
  const { id } = invite()
  const pending = structuredClone(s)
  await agree(id)
  for (const copy of [pending, s]) {
    for (const change of [
      x => x.notices[1].start++, x => { x.notices[0].state = 'hidden' },
      x => x.notices[1].flex.version++, x => { x.notices[0].flex.support = false },
      x => x.rules[0].ruleVersion++, x => { x.members.at(-1).status = 'blocked' },
      x => { x.notices[1].cancelledAt = now },
    ]) {
      const other = structuredClone(copy)
      change(other)
      assert.equal(support.advance(other, clock()), true)
      assert.equal(other.supports[0].state, 'invalid')
    }
  }
})

test('C3 旧存档无协作数据时不产生虚构记录，切换隐藏资料不显示姓名', async () => {
  assert.equal(support.advance(s, clock()), false)
  assert.deepEqual((await call('u02', 'list')).items, [])
  const { id } = invite()
  await agree(id)
  s.hidden.push({ orgId, userId: 'u04' })
  assert.doesNotMatch(JSON.stringify(await call('u02', 'list')), /周舟/)
})

const { demo, request } = require('../miniprogram/services/api')
const memory = new Map()
const key = 'circle.identity.demo.v1'
const realTime = Date.now
let errors, modal, pageDefinition
global.getApp = () => ({ globalData: { orgId } })
global.wx = {
  getStorageSync: k => structuredClone(memory.get(k)),
  setStorageSync: (k, v) => memory.set(k, structuredClone(v)),
  showModal(o) { if (o.success) modal(o); else errors.push(o.content) },
  stopPullDownRefresh() {}, showToast() {}, hideShareMenu() {},
}
beforeEach(() => {
  memory.clear()
  Date.now = () => now
  errors = []
  modal = o => o.success({ confirm: true })
})
afterEach(() => { Date.now = realTime })
const raw = () => memory.get(key)
function seed() {
  s.noticeStars = []
  s.noticeReports = []
  a.entries = []
  b.entries = []
  wx.setStorageSync(key, s)
}
async function page(uid, id) {
  demo.switchUser(uid)
  global.Page = def => { pageDefinition = def }
  require('../miniprogram/pages/support/index')
  const p = {
    ...pageDefinition, data: structuredClone(pageDefinition.data),
    setData(data) { Object.assign(this.data, data) },
  }
  p.onLoad({ orgId, id })
  await p.onShow()
  return p
}
const tap = (id, decision) => ({ currentTarget: { dataset: { id, decision } } })

test('C3 本机队列和资源协作页提交拒绝，理由仅本人可读，阻止重复点击', async () => {
  const { id } = invite()
  seed()
  const p = await page(3, id)
  p.reason({ currentTarget: { dataset: { id } }, detail: { value: 1 } })
  await Promise.all([p.decide(tap(id, 'reject')), p.decide(tap(id, 'reject'))])
  assert.deepEqual(errors, [])
  assert.equal(p.data.items[0].state, 'rejected')
  assert.equal(p.data.items[0].myReason, 'time')
  assert.equal(raw().messages.length, 2)
  demo.switchUser(2)
  await p.onShow()
  assert.equal(p.data.items[0].myReason, '')
  assert.equal(p.data.items[0].selection, 0)
  demo.switchUser(1)
  await p.onShow()
  assert.deepEqual(p.data.items, [])
  p.onUnload()
})

test('C3 资源协作页同意和取消须确认，切换身份不能沿用已打开的邀请', async () => {
  const { id } = invite()
  seed()
  const p = await page(3)
  modal = o => o.success({ confirm: false })
  await p.decide(tap(id, 'agree'))
  assert.equal(raw().supports[0].state, 'pending')
  modal = o => { demo.switchUser(2); o.success({ confirm: true }) }
  await p.decide(tap(id, 'agree'))
  assert.deepEqual(p.data.items, [])
  assert.equal(raw().supports[0].state, 'pending')
  assert.match(errors.pop(), /切换/)
  modal = o => o.success({ confirm: true })
  demo.switchUser(3)
  await p.onShow()
  await p.decide(tap(id, 'agree'))
  assert.equal(raw().supports[0].state, 'agreed')
  await p.decide(tap(id, 'cancel'))
  assert.equal(raw().supports[0].state, 'cancelled')
  assert.deepEqual(errors, [])
  p.onUnload()
})

test('C3 资源协作页按身份展示撤回或回复，过期后旧操作不可提交', async () => {
  const { id } = invite()
  seed()
  const p = await page(2, id)
  assert.equal(p.data.items[0].canWithdraw, true)
  await p.showAll()
  demo.switchUser(3)
  await p.onShow()
  assert.equal(p.data.items[0].canReply, true)
  now = b.deadline
  await p.decide(tap(id, 'agree'))
  assert.equal(p.data.items[0].state, 'expired')
  assert.equal(p.data.items[0].canReply, false)
  p.onUnload()
})

if (process.env.WECHAT_WCC)
  test('C3 微信模板渲染资源协作双方、匿名时段、资源和回复入口，确认后可取消', async () => {
    const { execFileSync } = require('node:child_process')
    const { resolve } = require('node:path')
    const vm = require('node:vm')
    const path = 'pages/support/index.wxml'
    const context = { window: {}, console }
    const code = execFileSync(process.env.WECHAT_WCC, [path], {
      cwd: resolve(__dirname, '../miniprogram'), encoding: 'utf8', maxBuffer: 12 * 1024 * 1024,
    })
    vm.runInNewContext(code, context, { timeout: 3000 })
    function render(p) {
      function scan(node) {
        if (typeof node === 'string') return node
        for (const [key, value] of Object.entries(node.attr || {}))
          if (/^(bind|catch)(change|tap)$/.test(key)) assert.equal(typeof p[value], 'function', value)
        return (node.children || []).map(scan).join('')
      }
      return scan(context.$gwx(path)(p.data))
    }
    const { id } = invite()
    seed()
    const sender = await page(2, id)
    const outgoing = render(sender)
    assert.match(outgoing, /对方提供.*摄影.*撤回邀请/)
    assert.doesNotMatch(outgoing, /西楼|东门|周舟/)
    sender.onUnload()
    const p = await page(3)
    assert.match(render(p), /体育馆.*我方提供.*摄影.*拒绝原因.*同意/)
    await p.decide(tap(id, 'agree'))
    assert.match(render(p), /林小满.*取消协作/)
    assert.doesNotMatch(render(p), /东门|西楼|拒绝原因/)
    p.onUnload()
  })

function as(user, action, payload = {}, opts) {
  demo.switchUser(user)
  return request(action, payload, opts)
}
async function prepareOptions() {
  const { rule, activeVersion: version } = await as(1, 'rule.get')
  const { previewId } = await as(1, 'rule.preview', { draft: { ...rule, allowMerge: true }, version })
  await as(1, 'rule.activate', { previewId, version })
  const create = async (uid, event) => {
    const { id: noticeId } = await as(uid, 'notice.create', { draft: {
      kind: 'event', description: '测试跨类资源', area: event.area,
      title: event.title, category: event.category, place: event.place,
      start: event.start, end: event.end, deadline: event.deadline, minMinutes: 30,
      minimum: 1, capacity: 3, merge: true, images: [], reward: '', roles: [],
      requires: event.requires, provides: event.provides,
    } })
    const { version, noticeVersion } = await as(uid, 'flex.get', { noticeId })
    await as(uid, 'flex.save', {
      noticeId, version, noticeVersion, enabled: true, support: true,
      windows: [{ start: a.start, end: a.end }], venues: [{ area: a.area, venue: '体育馆' }],
    })
    return noticeId
  }
  const noticeId = await create(2, a)
  const peerId = await create(3, b)
  const [option] = (await as(2, 'flex.options', { noticeId })).options
  assert.deepEqual(option.resources, ['摄影'])
  return { noticeId, peerId, optionId: option.optionId }
}

test('C3 在本地发布球赛与摄影活动，双向核对资源，重试不重复发送，协作不改变原报名和集合点权限', async () => {
  const params = await prepareOptions()
  const key = { requestId: 'support-invite-retry-01' }
  const result = await as(2, 'flex.propose', params, key)
  assert.equal(result.kind, 'support')
  assert.deepEqual(result, await as(2, 'flex.propose', params, key))
  assert.equal(raw().messages.filter(m => m.targetId === 'support:' + result.id).length, 1)
  await assert.rejects(as(2, 'flex.propose', params))
  const one = () => raw().notices.find(n => n.id === params.noticeId)
  const two = () => raw().notices.find(n => n.id === params.peerId)
  await as(1, 'notice.join', { id: one().id, version: one().version, role: '' })
  await as(5, 'notice.join', { id: two().id, version: two().version, role: '' })
  const before = structuredClone([one(), two()])
  await as(3, 'support.reply', { id: result.id, version: 1, decision: 'agree' })
  assert.deepEqual([one(), two()], before)
  assert.deepEqual((await as(2, 'flex.options', { noticeId: one().id })).options, [])
  const partner = (await as(2, 'support.list')).items[0]
  assert.deepEqual(partner.receive, ['摄影'])
  assert.doesNotMatch(JSON.stringify(partner), /西楼|东门|"u06"|"u01"|entryId/)
  assert.equal((await as(2, 'notice.detail', { id: two().id })).place, '')
  assert.equal((await as(3, 'notice.detail', { id: one().id })).place, '')
  assert.equal((await as(1, 'notice.detail', { id: one().id })).place, a.place)
  assert.equal((await as(1, 'notice.detail', { id: two().id })).place, '')
  assert.equal((raw().merges || []).length, 0)
})

test('C3 拒绝资源邀请仅调整拒绝者的个人权重，不再推荐原活动组合', async () => {
  const params = await prepareOptions()
  const { id } = await as(2, 'flex.propose', params)
  await as(3, 'support.reply', { id, version: 1, decision: 'reject', reason: 'resource' })
  const mine = await as(2, 'flex.options', { noticeId: params.noticeId })
  const peer = await as(3, 'flex.options', { noticeId: params.peerId })
  assert.equal(mine.weights.resource, 1)
  assert.ok(peer.weights.resource > mine.weights.resource)
  assert.deepEqual([mine.options, peer.options], [[], []])
  await assert.rejects(as(2, 'flex.propose', params))
})

test('C3 关闭资源偏好后即时作废已有协作，重新开启不恢复旧约定', async () => {
  const params = await prepareOptions()
  const { id } = await as(2, 'flex.propose', params)
  await as(3, 'support.reply', { id, version: 1, decision: 'agree' })
  const noticeId = params.noticeId
  const { version, noticeVersion, venues, windows } = await as(2, 'flex.get', { noticeId })
  await as(2, 'flex.save', { noticeId, version, noticeVersion, enabled: false })
  assert.equal(raw().supports[0].state, 'invalid')
  await as(2, 'flex.save', { noticeId, version: version + 1, noticeVersion,
    enabled: true, support: true, venues, windows })
  assert.equal(raw().supports[0].state, 'invalid')
  await assert.rejects(as(2, 'flex.propose', params))
})
