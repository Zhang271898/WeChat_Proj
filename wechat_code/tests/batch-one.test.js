// 第一批跨模块验收。所有读写经本地队列，只使用当前测试进程的内存存档。
const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { request, demo } = require('../miniprogram/services/api')
const key = 'circle.identity.demo.v1'
const storage = new Map()
const app = { globalData: { orgId: 'org01' } }
const minute = 60000
const base = +new Date(2030, 2, 12, 9)
const realNow = Date.now
let now
global.getApp = () => app
global.wx = {
  getStorageSync: (k) => structuredClone(storage.get(k)),
  setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
  stopPullDownRefresh() {},
  hideShareMenu() {},
  showShareMenu() {},
  showModal(o) { assert.fail(o.content) },
}
const as = (i) => demo.switchUser(i)
const state = () => storage.get(key)
const detail = (id) => request('notice.detail', { id })
const schedule = {
  area: '东区', venue: '文体中心', place: '北门 B317',
  deadline: base + 60 * minute, start: base + 120 * minute, end: base + 180 * minute,
  minimum: 1, capacity: 1, waitlist: true,
}
const draft = {
  ...schedule, kind: 'event', category: '体育运动', title: '篮球练习',
  description: '练习传球', roles: [], images: [], reward: '',
}
async function create(user, changes = {}) {
  as(user)
  return (await request('notice.create', { draft: { ...draft, ...changes } })).id
}
async function act(user, id, action = 'notice.join', extra = {}) {
  as(user)
  const { version } = await detail(id)
  return request(action, { id, version, ...extra })
}
async function enableMerge() {
  as(1)
  const { rule, activeVersion: version } = await request('rule.get')
  const { previewId } = await request('rule.preview', { version, draft: { ...rule, allowMerge: true } })
  await request('rule.activate', { version, previewId })
}
async function stats(payload = {}) {
  as(1)
  return request('statistics.summary', payload)
}
beforeEach(() => {
  storage.clear()
  now = base
  Date.now = () => now
  as(2)
})
afterEach(() => { Date.now = realNow })

test('实际空缺只采集一次，候补拒绝后顺延，最终接受才成功', async () => {
  const id = await create(2)
  for (const i of [1, 3, 5]) await act(i, id)
  await act(1, id, 'notice.leave')
  assert.equal(state().vacancies.length, 1)
  assert.equal(state().vacancies[0].filledAt, 0)
  await act(3, id, 'event.leave')
  assert.equal(state().vacancies.length, 1)
  assert.equal((await stats()).fillRate, 0)
  now += minute
  await act(5, id, 'event.accept')
  assert.equal(state().vacancies[0].filledAt, now)
  const report = await stats()
  assert.deepEqual([report.vacancies, report.filled, report.fillRate], [1, 1, 100])
  assert.equal((await stats({ category: '生活互助' })).fillRate, null)
})

test('移除与主动退出产生不同空缺，重试不会重复采集，直接补招可填补', async () => {
  const id = await create(2)
  await act(3, id)
  as(2)
  const remove = { id, version: (await detail(id)).version, userId: 'u04', reason: '请假' }
  for (let i = 0; i < 2; i++)
    await request('event.remove', remove, { requestId: 'batch-one-removal-1' })
  assert.equal(state().vacancies.length, 1)
  await act(1, id)
  assert.ok(state().vacancies[0].filledAt)
  await act(1, id, 'event.leave')
  const report = await stats()
  assert.deepEqual([report.vacancies, report.filled, report.fillRate], [2, 1, 50])
  assert.doesNotMatch(JSON.stringify(state().vacancies), /userId|u04|B317|请假/)
})

test('两次空缺按释放时间分开统计，乱序接受与过期顺延不串位，名单不返回统计标识', async () => {
  for (const user of [0, 4]) {
    as(user)
    await request('org.apply', { method: 'invite', inviteCode: 'JL2026' })
  }
  const id = await create(2, { capacity: 2 })
  for (const user of [1, 3, 5, 0, 4]) await act(user, id)
  await act(1, id, 'event.leave')
  now += minute
  await act(3, id, 'event.leave')
  const invited = await detail(id)
  as(2)
  const roster = await detail(id)
  as(5)
  const first = await detail(id)
  assert.ok(first.entry.inviteUntil)
  await act(0, id, 'event.accept')
  assert.equal((await stats({ to: base + minute })).filled, 0)
  assert.equal((await stats({ from: base + minute })).filled, 1)
  now = first.entry.inviteUntil
  await act(4, id, 'event.accept')
  const all = await stats()
  assert.deepEqual([all.vacancies, all.filled, all.fillRate], [2, 2, 100])
  assert.doesNotMatch(JSON.stringify([invited, roster, first]), /vacancyId/)
})

test('关联活动在无人报名时也不能经普通编辑绕过发起人的时间冲突校验', async () => {
  await create(2)
  const id = await create(2, { kind: 'help', days: 1 })
  const later = { ...schedule, start: base + 210 * minute, end: base + 240 * minute }
  const { eventId } = await act(2, id, 'help.convert', { draft: later })
  await assert.rejects(act(2, eventId, 'notice.update', { draft }), /其他活动|冲突/)
  assert.equal((await detail(eventId)).start, later.start)
})

test('求助转场仅正式成员可入群，已拒绝、冲突和候补者无群资格', async () => {
  const id = await create(2, { kind: 'help', days: 2, place: '原书库', publicSummary: true })
  for (const i of [3, 1, 5]) await act(i, id)
  const conflictId = await create(5)
  const { eventId } = await act(2, id, 'help.convert', { draft: schedule })
  const old = await detail(id)
  assert.equal(old.convertedEventId, eventId)
  assert.equal(old.status, '已转活动')
  await assert.rejects(request('notice.form', { id }))
  await assert.rejects(act(2, id, 'notice.state', { state: 'solved' }))
  await assert.rejects(act(2, eventId, 'notice.update', { draft: { ...draft, kind: 'help', days: 1 } }))
  const { groupId } = await request('group.open', { noticeId: eventId })
  const reply = async (user, decision) => {
    as(user)
    return request('help.reply', { id, decision, version: (await detail(eventId)).version })
  }
  await reply(1, 'decline')
  await assert.rejects(request('group.detail', { groupId }))
  await assert.rejects(reply(5, 'accept'), /冲突|已有其他活动/)
  await assert.rejects(request('group.detail', { groupId }))
  assert.equal((await detail(eventId)).signed, 0)
  await reply(3, 'accept')
  assert.equal((await detail(eventId)).place, schedule.place)
  assert.equal((await request('group.open', { noticeId: eventId })).groupId, groupId)
  await act(1, eventId)
  assert.equal((await detail(eventId)).entry.waiting, true)
  await assert.rejects(request('group.open', { noticeId: eventId }))
  await act(3, eventId, 'event.leave')
  as(1)
  await assert.rejects(request('group.detail', { groupId }))
  await act(1, eventId, 'event.accept')
  assert.equal((await request('group.open', { noticeId: eventId })).groupId, groupId)
  await act(5, id, 'notice.leave')
  await assert.rejects(act(5, id))
  assert.ok((await detail(conflictId)).mine)
})

test('旧存档保留原场报名、消息与规则，不回填历史空缺或耗时', async () => {
  const id = await create(2)
  await act(3, id)
  const old = wx.getStorageSync(key)
  for (const field of ['groups', 'vacancies', 'pilotRecords', 'helpInvitations']) delete old[field]
  wx.setStorageSync(key, old)
  const report = await stats()
  assert.equal(report.fillRate, null)
  assert.equal(report.averageMinutes, null)
  as(3)
  assert.equal((await detail(id)).place, schedule.place)
  await request('group.list')
  for (const k of ['notices', 'messages', 'rules']) assert.deepEqual(state()[k], old[k])
  await act(3, id, 'event.leave')
  assert.equal((await stats()).vacancies, 1)
})

test('群内复办走当前规则，圈外和同圈非群员不能通过普通接口越权，补招不重复记空缺', async () => {
  const noticeId = await create(2, { capacity: 3 })
  for (const i of [3, 5]) await act(i, noticeId)
  as(2)
  const { groupId } = await request('group.open', { noticeId })
  const { draft: copy } = await request('group.draft', { groupId, noticeId })
  assert.doesNotMatch(JSON.stringify(copy), /北门 B317|entryId|userId|grantId/)
  await enableMerge()
  as(2)
  const next = {
    ...copy, ...schedule, place: '新楼 501', deadline: base + 200 * minute,
    start: base + 240 * minute, end: base + 300 * minute,
  }
  const { id } = await request('group.repeat', { groupId, noticeId, draft: next })
  const item = await detail(id)
  assert.equal(item.signed, 0)
  assert.equal(item.ruleVersion, (await request('rule.get')).activeVersion)
  assert.equal(item.groupOnly, true)
  assert.equal(item.canMerge, false)
  assert.equal(item.publicSummary, false)
  await assert.rejects(act(2, id, 'notice.update', {
    draft: { ...draft, ...next, merge: true, publicSummary: true },
  }))
  for (const i of [1, 0]) {
    as(i)
    await assert.rejects(detail(id))
    await assert.rejects(request('event.detail', { id }))
    await assert.rejects(request('notice.join', { id, version: item.version }))
    if (i === 1)
      for (const action of ['notice.list', 'event.list'])
        assert.ok(!(await request(action)).items.some((x) => x.id === id))
  }
  as(3)
  assert.equal((await detail(id)).place, '')
  await act(3, id)
  assert.equal((await detail(id)).place, '新楼 501')
  await act(3, id, 'event.leave')
  as(2)
  for (const userId of ['u04', 'u06'])
    await request('group.recruit', { groupId, noticeId: id, userId })
  assert.equal((await stats()).vacancies, 1)
  await act(5, id)
  await request('group.leave', { groupId })
  await assert.rejects(request('group.detail', { groupId }))
  await act(5, id, 'event.confirm')
  assert.equal((await stats()).fillRate, 100)
  as(5)
  let def
  global.Page = (p) => { def = p }
  require('../miniprogram/pages/notice/detail')
  const p = { ...def, data: structuredClone(def.data), setData(data) { Object.assign(this.data, data) } }
  p.onLoad({ id })
  await p.onShow()
  const modal = wx.showModal
  wx.showModal = (o) => o.success ? o.success({ confirm: true }) : modal(o)
  wx.showToast = () => {}
  try {
    await p.act({ currentTarget: { dataset: { op: 'leave' } } })
    assert.equal(p.data.item, null)
    assert.equal(p.data.summary.withdrawn, true)
  } finally {
    p.onUnload()
    wx.showModal = modal
    delete require.cache[require.resolve('../miniprogram/pages/notice/detail')]
  }
  await assert.rejects(detail(id))
})

async function startMerge() {
  await enableMerge()
  const a = await create(2, { merge: true, capacity: 2, title: '篮球练习甲' })
  const b = await create(3, { merge: true, capacity: 2, title: '篮球练习乙' })
  await act(1, a)
  await act(5, b)
  as(2)
  const { groupId } = await request('group.open', { noticeId: a })
  await request('group.send', { groupId, text: '原场专属讨论' })
  const { id } = await request('merge.suggest', { noticeId: a, noticeIds: [b] })
  for (const user of [3, 2]) {
    as(user)
    await request('merge.reply', { id, decision: 'agree' })
  }
  await request('merge.confirm', {
    id, title: '合办篮球', hostId: 'u02', venueLimit: 4, capacity: 4,
    start: schedule.start, end: schedule.end,
  })
  as(3)
  const { config } = await request('merge.detail', { id })
  await request('merge.review', { id, planId: config.planId, decision: 'agree' })
  for (const user of [1, 5]) {
    as(user)
    await request('merge.transfer', { id, decision: true })
  }
  as(2)
  const result = await request('merge.activate', { id })
  return { a, b, groupId, newId: result.id }
}

test('三场自动合办重组与随后人工拒绝分列，只计同一批建议', async () => {
  await enableMerge()
  for (const user of [0, 4]) {
    as(user)
    await request('org.apply', { method: 'invite', inviteCode: 'JL2026' })
  }
  const ids = []
  for (const user of [2, 3, 1])
    ids.push(await create(user, {
      title: '篮球约球', minimum: 3, capacity: 4, venueLimit: 8, merge: true,
    }))
  for (const [i, user] of [0, 4, 5].entries()) await act(user, ids[i])
  const closed = state().merges.filter((m) => m.state === 'invalid')
  assert.ok(closed.length > 0)
  assert.ok(closed.every((m) => m.invalidReason === 'regrouped'))
  const pending = state().merges.filter((m) => m.state === 'pending')
  assert.equal(pending.length, 1)
  assert.equal(pending[0].sources.length, 3)
  now += minute
  as(2)
  await request('merge.reply', { id: pending[0].id, decision: 'reject' })
  const r = await stats({ category: draft.category, from: base, to: now })
  assert.equal(r.suggestions, closed.length + 1)
  assert.deepEqual([r.failures.regrouped, r.failures.rejected, r.failures.invalid], [closed.length, 1, 0])
  assert.equal((await stats({ from: now })).suggestions, 0)
})

test('合办失败恢复原群资格和原报名，不共享聊天、不虚增空缺或实际开展', async () => {
  const { a, groupId, newId } = await startMerge()
  as(1)
  await assert.rejects(request('group.detail', { groupId }))
  await assert.rejects(request('group.open', { noticeId: newId }))
  await act(1, newId, 'event.leave')
  assert.equal((await detail(a)).entry.userId, 'u01')
  assert.match(JSON.stringify(await request('group.detail', { groupId })), /原场专属讨论/)
  as(5)
  await assert.rejects(request('group.detail', { groupId }))
  const r = await stats()
  assert.deepEqual([r.activated, r.held, r.present, r.vacancies], [0, 0, 0, 0])
  assert.equal(r.failures.failed, 1)
})

test('成功转场只记录已释放的原名额，新群无原讨论，核验并结案后才计实际开展', async () => {
  const { groupId, newId } = await startMerge()
  await act(1, newId, 'event.confirm')
  await act(5, newId, 'event.confirm')
  const { groupId: next } = await request('group.open', { noticeId: newId })
  assert.notEqual(next, groupId)
  assert.doesNotMatch(JSON.stringify(await request('group.detail', { groupId: next })), /原场专属讨论/)
  const before = await stats()
  assert.deepEqual([before.activated, before.held, before.vacancies], [1, 0, 2])
  now = schedule.end
  await act(2, newId, 'event.check', { userId: 'u01', attendance: 'present' })
  await act(2, newId, 'event.check', { userId: 'u06', attendance: 'absent' })
  await act(2, newId, 'event.finish', { outcome: '练习完成' })
  const after = await stats()
  assert.deepEqual([after.activated, after.held, after.present], [1, 1, 1])
  assert.equal(after.averageMinutes, null)
  await request('statistics.record', { category: '体育运动', observedAt: now, minutes: 12 })
  assert.equal((await stats({ category: '体育运动' })).averageMinutes, 12)
})

test('A1/A2 联动：转场旧消息不泄露集合点，隐藏后保留已有报名者确认和退出', async () => {
  const id = await create(2, { kind: 'help', days: 1, place: '门厅 501' })
  await act(3, id)
  const { eventId } = await act(2, id, 'help.convert', { draft: schedule })
  as(3)
  await request('help.reply', { id, decision: 'accept', version: (await detail(eventId)).version })
  const { groupId } = await request('group.open', { noticeId: eventId })
  as(2)
  await request('group.send', { groupId, text: '集合于 北门 B317', announcement: true })
  as(5)
  const { reportId } = await request('notice.report', { id: eventId, reason: '私有举报内容' })
  as(1)
  const { version } = await request('report.detail', { reportId })
  await request('report.decide', { reportId, version, decision: 'hide', reason: '停止公开招募' })
  await assert.rejects(detail(eventId))
  await act(3, eventId, 'event.confirm')
  assert.equal((await detail(eventId)).canOpenGroup, false)
  await act(3, eventId, 'event.leave')
  await assert.rejects(request('group.detail', { groupId }))
  assert.doesNotMatch(JSON.stringify(await request('inbox.list')), /B317|私有举报内容/)
  assert.deepEqual((await detail(eventId)).withdrawn, true)
})

if (process.env.WECHAT_WCC)
  test('微信模板联调：从圈子、我的、活动与互助和消息进入新功能，按身份显示入口', async () => {
    const { execFileSync } = require('node:child_process')
    const { resolve } = require('node:path')
    const vm = require('node:vm')
    const pages = ['identity/index', 'identity/detail', 'notice/detail']
    const files = pages.map((name) => 'pages/' + name + '.wxml')
    const code = execFileSync(process.env.WECHAT_WCC, files, {
      cwd: resolve(__dirname, '../miniprogram'), encoding: 'utf8', maxBuffer: 12 * 1024 * 1024,
    })
    const context = { window: {}, console }
    vm.runInNewContext(code, context, { timeout: 3000 })
    const defs = {}
    for (const name of pages) {
      global.Page = (def) => { defs[name] = def }
      require('../miniprogram/pages/' + name)
    }
    async function render(user, name, query = {}, mode = 0) {
      as(user)
      const def = defs[name]
      const p = { ...def, data: structuredClone(def.data), setData(d) { Object.assign(this.data, d) } }
      if (p.onLoad) p.onLoad(query)
      await p.onShow()
      p.data.mode = mode
      const links = []
      function scan(node) {
        if (typeof node === 'string') return node
        const attrs = node.attr || {}
        if (attrs['data-url']) links.push(attrs['data-url'])
        for (const k of ['catchtap', 'bindtap', 'bindinput', 'bindchange'])
          if (attrs[k]) assert.equal(typeof p[attrs[k]], 'function', name + ' ' + attrs[k])
        return (node.children || []).map(scan).join('')
      }
      const text = scan(context.$gwx('pages/' + name + '.wxml')(p.data))
      if (p.onUnload) p.onUnload()
      return { text, links }
    }
    for (const name of ['identity/detail', 'identity/index']) {
      const admin = await render(1, name, {}, 2)
      assert.match(admin.text, /协作效益/)
      assert.match(admin.text, /活动群/)
      assert.doesNotMatch((await render(3, name, {}, 2)).text, /协作效益/)
    }
    const id = await create(2, { kind: 'help', days: 1 })
    await act(3, id)
    const link = (page, key, value) => '../' + page + '/index?orgId=org01&' + key + '=' + value
    const helpLink = link('help', 'noticeId', id)
    assert.ok((await render(2, 'notice/detail', { id })).links.includes(helpLink))
    const { eventId } = await act(2, id, 'help.convert', { draft: schedule })
    const source = await render(3, 'notice/detail', { id })
    assert.ok(source.links.includes(helpLink))
    assert.doesNotMatch(source.text, /我能帮忙|标记已解决/)
    assert.ok(!(await render(3, 'notice/detail', { id: eventId })).text.includes('进入活动群'))
    await act(3, eventId)
    assert.ok((await render(3, 'notice/detail', { id: eventId })).links.includes(link('group', 'noticeId', eventId)))
    as(2)
    const { groupId } = await request('group.open', { noticeId: eventId })
    await request('group.send', { groupId, announcement: true, text: '准备开始' })
    const mail = await render(3, 'identity/index', {}, 1)
    assert.ok(mail.links.includes(helpLink))
    assert.ok(mail.links.includes(link('group', 'groupId', groupId)))
    assert.doesNotMatch(mail.links.join(' '), /detail\?id=(help|group):|&amp;/)
  })
