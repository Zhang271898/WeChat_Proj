const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { request, demo } = require('../miniprogram/services/api')
const { call, split, stamp } = require('../miniprogram/pages/event/common')
const { call: notice } = require('../miniprogram/pages/notice/common')
const cache = new Map()
const app = { globalData: { orgId: 'org01' } }
const key = 'circle.identity.demo.v1'
const store = () => cache.get(key)
const errors = [],
  pages = []
let answer, now
const real = Date.now
const minute = 60000
const base = +new Date(2029, 1, 11, 9)
global.getApp = () => app
global.wx = {
  getStorageSync: (k) => structuredClone(cache.get(k)),
  setStorageSync: (k, v) => cache.set(k, structuredClone(v)),
  removeStorageSync: (k) => cache.delete(k),
  stopPullDownRefresh() {},
  hideKeyboard() {},
  showToast() {},
  showModal(o) {
    if (o.success) o.success(answer)
    else errors.push(o.content)
  },
}
const defs = {}
for (const path of [
  'event/index',
  'event/detail',
  'identity/index',
  'notice/index',
  'notice/detail',
]) {
  global.Page = (d) => {
    defs[path] = d
  }
  require('../miniprogram/pages/' + path)
}
wx.showShareMenu = wx.hideShareMenu = () => {}
async function open(path, query = {}) {
  const def = defs[path]
  const p = {
    ...def,
    data: structuredClone(def.data),
    setData(d) {
      Object.assign(this.data, d)
    },
  }
  pages.push(p)
  if (p.onLoad) p.onLoad(query)
  await p.onShow()
  return p
}
const as = (i) => demo.switchUser(i)
const ev = (dataset, value) => ({ currentTarget: { dataset }, detail: { value } })
const create = async (patch = {}) =>
  (
    await notice('create', {
      draft: {
        kind: 'event',
        category: '活动招募',
        title: '测试课堂',
        description: '模拟授课',
        area: '东区',
        place: '教学楼',
        deadline: base + 60 * minute,
        start: base + 120 * minute,
        end: base + 180 * minute,
        capacity: 1,
        minimum: 1,
        roles: [],
        images: [],
        reward: '',
        waitlist: true,
        ...patch,
      },
    })
  ).id
const detail = (id) => call('detail', { id })
async function join(id, role = '') {
  const { version } = await detail(id)
  return notice('join', { id, version, role })
}
async function act(id, op, data = {}) {
  const { version } = await detail(id)
  return call(op, { id, version, ...data })
}
async function withMembers() {
  for (const i of [0, 4]) {
    as(i)
    await request('org.apply', { method: 'invite', inviteCode: 'JL2026' })
  }
  as(2)
}
beforeEach(() => {
  now = base
  Date.now = () => now
  app.globalData.orgId = 'org01'
  cache.clear()
  as(2)
  answer = { confirm: true }
})
afterEach(() => {
  Date.now = real
  for (const p of pages.splice(0)) if (p.onUnload) p.onUnload()
  assert.deepEqual(errors.splice(0), [])
})

test('退出提示区分普通候补、拒绝补位、正式报名、变更和转场', async (t) => {
  const shown = []
  t.mock.method(wx, 'showModal', (o) => {
    shown.push([o.title, o.content])
    o.success({ confirm: false })
  })
  const id = await create()
  as(3)
  await join(id)
  as(1)
  await join(id)
  const p = await open('notice/detail', { id })
  const leave = () => p.act(ev({ op: 'leave' }))
  await leave()
  assert.equal(shown[0][0], '退出候补？')
  assert.doesNotMatch(shown[0][1], /释放名额/)
  as(3)
  await act(id, 'leave')
  as(1)
  await p.onShow()
  await leave()
  assert.equal(shown[1][0], '拒绝补位？')
  assert.match(shown[1][1], /退出本场候补/)
  await act(id, 'accept')
  await p.onShow()
  await leave()
  assert.match(shown[2][1], /释放名额/)
  p.data.item.entry.reconfirm = true
  await leave()
  assert.match(shown[3][0], /无责退出/)
  p.data.item.provisional = true
  await leave()
  assert.match(shown[4][1], /恢复/)
  assert.ok((await detail(id)).entry.confirmedAt)
})

test('日程只显示定时活动，按日期、我的、我发起、待办和跨日筛选', async () => {
  const id = await create({ end: base + 1440 * minute })
  const p = await open('notice/index', { view: 'calendar' })
  assert.equal(p.data.rows.length, 4)
  assert.equal(p.data.days.length, 7)
  p.switchTab(ev({ i: 1 }))
  p.calendar()
  assert.ok(p.data.rows.every((n) => n.host))
  p.pickDay(ev({}, split(base + 1440 * minute).date))
  assert.ok(p.data.rows.some((n) => n.id === id))
  p.selectDay(ev({ day: '' }))
  as(3)
  await join(id)
  const mine = await open('notice/index', { tab: 'schedule' })
  assert.ok(mine.data.rows.some((n) => n.id === id))
  mine.switchTab(ev({ i: 4 }))
  assert.deepEqual(
    mine.data.rows.map((n) => n.id),
    [id]
  )
  await act(id, 'confirm')
  await mine.onPullDownRefresh()
  assert.equal(mine.data.rows.length, 0)
  assert.equal(stamp(split(base)), base)
})
test('名额和岗位均达标才可开展，退出优先补关键岗，邀请保留席位', async () => {
  await withMembers()
  const id = await create({
    capacity: 2,
    minimum: 1,
    roles: [
      { name: '讲师', minimum: 1, skill: '' },
      { name: '助教', minimum: 1, skill: '' },
    ],
  })
  as(3)
  await join(id, '讲师')
  await act(id, 'confirm')
  assert.equal((await detail(id)).ready, false)
  as(1)
  await join(id, '助教')
  await act(id, 'confirm')
  assert.equal((await detail(id)).phase, '可开展')
  as(0)
  await join(id, '助教')
  as(4)
  await join(id, '讲师')
  as(3)
  await act(id, 'leave')
  assert.equal((await notice('detail', { id })).status, '可候补')
  as(0)
  assert.equal((await detail(id)).action, '')
  as(4)
  assert.equal((await detail(id)).action, 'accept')
  const inbox = await open('identity/index')
  assert.equal(inbox.data.messages[0].eventId, id)
  await act(id, 'accept')
  const me = await detail(id)
  assert.equal(me.ready, true)
  assert.equal(me.confirmed, 2)
  assert.equal(me.waiting, 1)
  assert.equal(me.roster.length, 0)
  await assert.rejects(act(id, 'accept'), /失效/)
  as(2)
  assert.equal((await detail(id)).history[0].reason, '主动退出')
})
test('邀请到期及拒绝后自动顺延，旧页面不能挤占新名额', async () => {
  await withMembers()
  const id = await create()
  for (const i of [3, 0, 1, 4]) {
    as(i)
    await join(id)
  }
  as(3)
  await notice('leave', { id, version: (await detail(id)).version })
  as(0)
  const first = await detail(id)
  assert.equal(first.entry.inviteUntil, base + 15 * minute)
  now += 15 * minute
  await assert.rejects(call('accept', { id, version: first.version }), { code: 'STALE' })
  assert.match((await detail(id)).prior, /过期/)
  as(1)
  assert.equal((await detail(id)).action, 'accept')
  await act(id, 'leave')
  as(4)
  assert.equal((await detail(id)).action, 'accept')
  await act(id, 'accept')
  assert.equal((await detail(id)).confirmed, 1)
})
test('确认超时使用发布时规则，新规则不释放时允许截止后确认', async () => {
  const old = await create()
  as(1)
  const { rule } = await request('rule.get')
  const { previewId } = await request('rule.preview', {
    version: 1,
    draft: { ...rule, confirmRelease: false, inviteMinutes: 3 },
  })
  await request('rule.activate', { version: 1, previewId })
  as(2)
  const fresh = await create({ start: base + 210 * minute, end: base + 240 * minute })
  as(3)
  await join(old)
  await join(fresh)
  as(1)
  await join(old)
  now = base + 60 * minute
  assert.equal((await detail(old)).entry.inviteUntil, now + 15 * minute)
  as(3)
  assert.equal((await detail(old)).entry, null)
  assert.equal((await detail(fresh)).action, 'confirm')
  await act(fresh, 'confirm')
  assert.equal((await detail(fresh)).ready, true)
})
test('跨活动冲突在报名、候补接受、改期和重新确认时复查，首尾相接允许', async () => {
  const id = await create()
  const overlap = await create({ start: base + 140 * minute })
  const adjacent = await create({ start: base + 180 * minute, end: base + 200 * minute })
  as(3)
  await join(id)
  await assert.rejects(join(overlap), /已有其他活动/)
  await join(adjacent)
  as(2)
  await assert.rejects(
    act(id, 'change', {
      start: base + 125 * minute,
      end: base + 190 * minute,
      deadline: base + 10 * minute,
      place: '楼下',
    }),
    /已有其他活动/
  )
  as(1)
  await join(id)
  as(3)
  await act(id, 'leave')
  as(1)
  await join(overlap)
  await assert.rejects(act(id, 'accept'), /已有其他活动/)
})
test('变更地点需重新确认，旧安排可见，不同意可退出，非本人不能改期', async () => {
  const id = await create()
  as(3)
  await join(id)
  await act(id, 'confirm')
  const change = {
    place: '西门',
    start: base + 120 * minute,
    end: base + 180 * minute,
    deadline: base + 60 * minute,
  }
  await assert.rejects(act(id, 'change', change), { code: 'DENIED' })
  as(2)
  await act(id, 'change', change)
  as(3)
  const p = await open('notice/detail', { id })
  assert.equal(p.data.item.entry.reconfirm, true)
  assert.equal(p.data.item.confirmed, 0)
  assert.match(p.data.item.previous, /教学楼/)
  await p.act(ev({ op: 'leave' }))
  assert.match(p.data.item.prior, /不同意/)
})
test('提醒、移除原因、主持权限、退出、暂停权限、跨圈和取消保护', async () => {
  const id = await create()
  as(3)
  await join(id)
  await assert.rejects(act(id, 'check', { userId: 'u04', attendance: 'present' }), {
    code: 'DENIED',
  })
  await assert.rejects(act(id, 'cancel'), { code: 'DENIED' })
  as(2)
  await act(id, 'remind')
  await assert.rejects(act(id, 'remind'), /刚刚/)
  await assert.rejects(act(id, 'remove', { userId: 'u04', reason: '' }), /移除原因/)
  await act(id, 'remove', { userId: 'u04', reason: '选错场次' })
  as(3)
  assert.match((await detail(id)).prior, /选错场次/)
  await join(id)
  as(1)
  await assert.rejects(call('detail', { id }, 'org02'), { code: 'NOT_FOUND' })
  await request('org.decide', { memberId: 'mu04', version: 1, decision: 'block', reason: '暂停' })
  assert.equal((await detail(id)).count, 0)
  as(3)
  await assert.rejects(detail(id), { code: 'DENIED' })
  as(2)
  await act(id, 'cancel')
  assert.equal((await detail(id)).phase, '已取消')
  await assert.rejects(act(id, 'finish', { outcome: '结束' }), /取消/)
  as(4)
  await assert.rejects(call('list'), { code: 'ORG_REQUIRED' })
})
test('权限恢复后广场和详情标明历史退出原因，重新报名后改为确认提示', async () => {
  const id = await create()
  as(3)
  await join(id)
  await act(id, 'confirm')
  as(1)
  await request('org.decide', { memberId: 'mu04', version: 1, decision: 'block', reason: '暂停' })
  assert.equal((await detail(id)).count, 0)
  await request('org.decide', { memberId: 'mu04', version: 2, decision: 'restore', reason: '复核通过' })
  as(3)
  const hub = await open('notice/index')
  const page = await open('notice/detail', { id })
  const row = () => hub.data.rows.find((n) => n.id === id)
  assert.equal(row().brief, '上次退出原因 · 成员权限已暂停')
  assert.equal(page.data.item.brief, row().brief)
  assert.equal(page.data.item.entry, null)
  assert.equal(page.data.item.canJoin, true)
  await page.act(ev({ op: 'join' }))
  await hub.onShow()
  assert.match(row().brief, /前确认/)
  assert.equal(page.data.item.brief, row().brief)
})
test('下架不影响已报成员，开始前不能签到，结束后逐一核验和更正，结案只生成一次', async () => {
  const id = await create({ minimum: 2, capacity: 2 })
  for (const i of [1, 3]) {
    as(i)
    await join(id)
  }
  as(2)
  await notice('state', { id, version: (await detail(id)).version, state: 'hidden' })
  for (const i of [1, 3]) {
    as(i)
    await act(id, 'confirm')
  }
  as(2)
  const check = (userId, attendance) => act(id, 'check', { userId, attendance })
  await assert.rejects(check('u04', 'present'), /开始后/)
  now = base + 125 * minute
  await check('u04', 'absent')
  await check('u04', 'present')
  await assert.rejects(act(id, 'cancel'), /核验/)
  await assert.rejects(act(id, 'finish', { outcome: '完成' }), /结束后/)
  now = base + 180 * minute
  await assert.rejects(act(id, 'finish', { outcome: '完成' }), /逐一核验/)
  await check('u01', 'absent')
  await assert.rejects(act(id, 'finish', { outcome: ' ' }), /结果/)
  const p = await open('notice/detail', { id })
  answer = { confirm: true, content: '完成课堂' }
  await p.act(ev({ op: 'finish' }))
  assert.equal(p.data.item.phase, '已结案')
  assert.equal(p.data.item.present, 1)
  assert.equal(p.data.item.outcome, '完成课堂')
  await assert.rejects(act(id, 'finish', { outcome: '重复' }), /结束/)
  await assert.rejects(check('u04', 'absent'), /结束/)
  assert.deepEqual(
    store().fulfillments.map((r) => r.result),
    ['closed', 'absent', 'present']
  )
  as(3)
  const record = await detail(id)
  assert.equal(record.entry.attendance, 'present')
  assert.equal(record.history.length, 0)
})
test('页面确认、取消弹窗、重复点击、名单切换和管理页面改期', async () => {
  const id = await create()
  as(3)
  await join(id)
  const p = await open('notice/detail', { id })
  answer = { confirm: false }
  await p.act(ev({ op: 'confirm' }))
  assert.equal(p.data.item.confirmed, 0)
  answer = { confirm: true }
  await Promise.all([p.act(ev({ op: 'confirm' })), p.act(ev({ op: 'confirm' }))])
  assert.equal(p.data.item.confirmed, 1)
  as(2)
  const host = await open('notice/detail', { id })
  host.tab(ev({ i: 2 }))
  assert.equal(host.data.item.groups[host.data.tab][0].name, '周舟')
  host.toggle()
  host.place(ev({}, '体育馆'))
  host.pick(ev({ i: 2, field: 'time' }, '13:00'))
  await host.act(ev({ op: 'change' }))
  assert.equal(host.data.item.place, '体育馆')
  assert.equal(host.data.item.confirmed, 0)
  assert.equal(host.data.changing, false)
})
test('页面事件和导航链接可解析，空页面与下架隐藏', async () => {
  const fs = require('node:fs')
  const path = require('node:path')
  for (const [file, page] of Object.entries(defs)) {
    const xml = fs.readFileSync(
      path.join(__dirname, '../miniprogram/pages/' + file + '.wxml'),
      'utf8'
    )
    for (const [, method] of xml.matchAll(/(?:bind|catch)[a-z]+="(\w+)"/g))
      assert.equal(typeof page[method], 'function', method)
  }
  const id = await create()
  const view = await open('notice/detail', { id })
  assert.equal(view.data.item.host, true)
  assert.equal(view.data.item.id, id)
  assert.equal(view.data.item.canChange, true)
  assert.equal(view.data.item.canCancel, true)
  await notice('state', { id, version: 1, state: 'hidden' })
  as(3)
  await assert.rejects(detail(id), { code: 'NOT_FOUND' })
})

test('取消或下架与取消顺序交错，邀请立即失效，不能通过任一入口重新报名', async () => {
  const id = await create()
  as(3)
  await join(id)
  as(1)
  await join(id)
  as(3)
  await act(id, 'leave')
  as(1)
  assert.equal((await detail(id)).action, 'accept')
  as(2)
  await notice('state', { id, state: 'cancelled', version: (await detail(id)).version })
  await notice('state', { id, state: 'hidden', version: (await detail(id)).version })
  as(1)
  assert.equal((await detail(id)).phase, '已取消')
  assert.equal((await detail(id)).nextInvite, 0)
  await assert.rejects(act(id, 'accept'), /取消/)
  as(2)
  await assert.rejects(act(id, 'change', {}), /取消/)
})

test('发起人改期导致冲突时，成员需要先处理已有日程；延期补招保留已确认成员', async () => {
  const id = await create()
  as(1)
  const other = await create({ start: base + 240 * minute, end: base + 270 * minute })
  as(3)
  await join(id)
  await act(id, 'confirm')
  await join(other)
  await act(other, 'confirm')
  as(2)
  const plan = {
    start: base + 120 * minute,
    end: base + 180 * minute,
    deadline: base + 90 * minute,
    place: '教学楼',
  }
  await act(id, 'change', plan)
  assert.equal((await detail(id)).confirmed, 1)
  await act(id, 'change', { ...plan, start: base + 240 * minute, end: base + 300 * minute })
  as(3)
  assert.equal((await detail(id)).conflict, true)
  await assert.rejects(act(id, 'confirm'), /已有其他活动/)
  await act(other, 'leave')
  await act(id, 'confirm')
  assert.equal((await detail(id)).ready, true)
})

test('活动到点清理未确认和未获补位者，不把候补或退出记成缺席', async () => {
  const id = await create({ deadline: base + 120 * minute })
  as(3)
  await join(id)
  as(1)
  await join(id)
  now = base + 120 * minute
  const info = await detail(id)
  assert.equal(info.count, 0)
  assert.equal(info.waiting, 0)
  assert.equal(info.action, '')
  as(2)
  now = base + 180 * minute
  await assert.rejects(act(id, 'finish', { outcome: '测试' }), /无人确认/)
  await act(id, 'cancel')
  assert.equal(store().fulfillments, undefined)
})

test('切换角色走完整页面流程，报名、候补、接受、核验和结案', async () => {
  const id = await create()
  for (const i of [3, 1]) {
    as(i)
    const p = await open('notice/detail', { id })
    await p.act(ev({ op: 'join' }))
    p.onHide()
  }
  as(3)
  const member = await open('notice/detail', { id })
  await member.act(ev({ op: 'leave' }))
  as(1)
  const wait = await open('notice/detail', { id })
  assert.equal(wait.data.item.action, 'accept')
  await wait.act(ev({ op: 'accept' }))
  assert.equal(wait.data.item.label, '已确认')
  as(2)
  now = base + 130 * minute
  const host = await open('notice/detail', { id })
  await host.act(ev({ op: 'check', user: 'u01', mark: 'present' }))
  assert.equal(host.data.item.verified, 1)
  now = base + 200 * minute
  await host.onPullDownRefresh()
  answer = { confirm: true, content: '完成' }
  await host.act(ev({ op: 'finish' }))
  assert.equal(host.data.item.phase, '已结案')
  assert.equal(store().fulfillments.length, 2)
})

test('合并后圈子只有一个入口，旧日程、消息和分享链接均进入统一页面', async () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const read = (file) =>
    fs.readFileSync(path.join(__dirname, '../miniprogram/pages', file + '.wxml'), 'utf8')
  const circle = read('identity/detail')
  assert.equal(circle.match(/data-url="..\/notice\/index"/g).length, 1)
  for (const page of ['identity/index', 'identity/detail', 'notice/index', 'notice/detail']) {
    assert.doesNotMatch(read(page), /data-url="[^"]*event\/(index|detail)/)
  }
  const routes = []
  wx.redirectTo = ({ url }) => routes.push(url)
  defs['event/index'].onLoad({})
  defs['event/index'].onLoad({ tab: 'mine' })
  defs['event/detail'].onLoad({ id: 'sample-0', orgId: 'org01' })
  assert.deepEqual(routes, [
    '../notice/index?view=calendar',
    '../notice/index?tab=schedule',
    '../notice/detail?id=sample-0&orgId=org01',
  ])
  const id = await create({ publicSummary: true })
  const page = await open('notice/detail', { id })
  assert.equal(page.onShareAppMessage().path, '/pages/notice/detail?orgId=org01&id=' + id)
})

test('统一详情不跳页即可选岗位、收藏、报名、确认、退出，报名者无管理权', async () => {
  const id = await create({
    capacity: 2,
    roles: [
      { name: '讲师', skill: '', minimum: 1 },
      { name: '助教', skill: '', minimum: 1 },
    ],
  })
  as(3)
  const p = await open('notice/detail', { id })
  p.pickRole(ev({}, 1))
  await p.act(ev({ op: 'star' }))
  assert.equal(p.data.role, 1)
  await p.act(ev({ op: 'join' }))
  assert.equal(p.data.item.action, 'confirm')
  assert.equal(p.data.item.entry.role, '助教')
  assert.equal(p.data.item.mine, false)
  assert.equal(p.data.item.host, false)
  assert.equal(p.data.item.groups[0].length, 0)
  const hub = await open('notice/index', { tab: 'pending' })
  assert.equal(hub.data.pending, 1)
  await p.act(ev({ op: 'confirm' }))
  assert.equal(p.data.item.label, '已确认')
  assert.equal(p.data.item.confirmed, 1)
  await hub.onShow()
  assert.equal(hub.data.rows.length, 0)
  hub.switchTab(ev({ i: 3 }))
  assert.equal(hub.data.rows[0].id, id)
  await p.act(ev({ op: 'leave' }))
  assert.equal(p.data.item.entry, null)
  assert.equal(p.data.item.canJoin, true)
})

test('广场与日程共用关键词和日历，临时求助可响应但不占日历，刷新保留选择', async () => {
  const id = await create()
  as(3)
  await join(id)
  const help = await open('notice/detail', { id: 'sample-3' })
  assert.equal(help.data.item.kind, 'help')
  await help.act(ev({ op: 'join' }))
  const hub = await open('notice/index')
  assert.ok(hub.data.rows.some((n) => n.id === 'sample-3'))
  hub.calendar()
  assert.ok(hub.data.rows.every((n) => n.kind === 'event'))
  hub.search(ev({}, '测试课堂'))
  hub.pickDay(ev({}, split(base).date))
  await hub.onShow()
  assert.deepEqual(
    hub.data.rows.map((n) => n.id),
    [id]
  )
  hub.switchTab(ev({ i: 2 }))
  assert.equal(hub.data.word, '测试课堂')
  hub.clear()
  assert.ok(hub.data.rows.every((n) => n.kind === 'event'))
  hub.scope(ev({ i: 2 }))
  assert.deepEqual(
    hub.data.rows.map((n) => n.id),
    ['sample-3']
  )
  assert.equal(hub.data.calendar, false)
})

test('已满员不混入招募中，待处理和我的日程展示下架活动，广场隐藏', async () => {
  const id = await create({ waitlist: false })
  as(3)
  await join(id)
  const hub = await open('notice/index')
  hub.pick(ev({ key: 'status' }, 1))
  assert.ok(!hub.data.rows.some((n) => n.id === id))
  hub.reset()
  as(2)
  await notice('state', { id, version: (await detail(id)).version, state: 'hidden' })
  as(3)
  await hub.onShow()
  assert.ok(!hub.data.rows.some((n) => n.id === id))
  hub.switchTab(ev({ i: 4 }))
  assert.ok(hub.data.rows.some((n) => n.id === id))
  const p = await open('notice/detail', { id })
  await p.act(ev({ op: 'confirm' }))
  assert.equal(p.data.item.confirmed, 1)
  await p.act(ev({ op: 'leave' }))
  assert.equal((await detail(id)).entry, null)
  assert.equal(p.data.summary.withdrawn, true)
  const receipt = await open('notice/detail', { id })
  assert.equal(receipt.data.item, null)
  assert.equal(receipt.data.summary.reason, '主动退出')
  assert.equal(receipt.data.summary.entries, undefined)
  as(1)
  await assert.rejects(notice('detail', { id }), { code: 'NOT_FOUND' })
})
