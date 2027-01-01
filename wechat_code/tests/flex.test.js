// 用本地 API、隔离的存储和时钟验收灵活协作，保留原有用户数据。
const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { demo, request } = require('../miniprogram/services/api')
const store = new Map()
const orgId = 'org01'
const state = () => store.get('circle.identity.demo.v1')
const notice = (id) => state().notices.find((n) => n.id === id)
const realTime = Date.now
const start = +new Date(2031, 3, 10, 9)
const t = (min) => start + min * 60000
let now, url
global.getApp = () => ({ globalData: { orgId } })
global.wx = {
  getStorageSync: (k) => structuredClone(store.get(k)),
  setStorageSync: (k, v) => store.set(k, structuredClone(v)),
  stopPullDownRefresh() {}, hideKeyboard() {}, showToast() {}, hideShareMenu() {},
  showModal(o) { if (o.success) o.success({ confirm: true }); else assert.fail(o.content) },
  navigateTo(o) { url = o.url },
}
const as = (i, action, payload = {}, opts) => {
  demo.switchUser(i)
  return request(action, payload, opts)
}
async function rule(allowMerge) {
  const { rule, activeVersion: version } = await as(1, 'rule.get')
  const { previewId } = await as(1, 'rule.preview', { draft: { ...rule, allowMerge }, version })
  await as(1, 'rule.activate', { previewId, version })
}
beforeEach(async () => {
  store.clear()
  now = start
  Date.now = () => now
  await rule(true)
})
afterEach(() => { Date.now = realTime })
const draft = (i, fields) => ({
  kind: 'event', category: '体育运动', area: i === 2 ? '东区' : '西区',
  title: '羽毛球' + i, description: '欢迎同学一起参加', place: '保密入口' + i,
  deadline: t(60), start: t(i * 120), end: t(i * 120 + 90), minMinutes: 30,
  capacity: 4, minimum: 2, merge: true, waitlist: true, images: [], reward: '', roles: [],
  ...fields,
})
const publish = async (i, fields = {}) =>
  (await as(i, 'notice.create', { draft: draft(i, fields) })).id
const venues = [
  { area: '东区', venue: '春雨运动场', distance: 2.2 },
  { area: '体育馆', venue: '青禾馆', distance: 0.6 },
]
const windows = [{ start: t(90), end: t(180) }, { start: t(240), end: t(300) }]
const get = (i, noticeId) => as(i, 'flex.get', { noticeId })
async function save(i, noticeId, patch = {}) {
  const { version, noticeVersion } = await get(i, noticeId)
  return as(i, 'flex.save', { noticeId, version, noticeVersion, enabled: true, support: false,
    windows, venues, ...patch })
}
const options = async (i, noticeId) => (await as(i, 'flex.options', { noticeId })).options

test('C3 双方自愿开启后才提供跨原始地点、时间的多个备选方案', async () => {
  const a = await publish(2), b = await publish(3)
  assert.equal((await get(2, a)).enabled, false)
  await save(2, a)
  assert.deepEqual(await options(2, a), [])
  await save(3, b)
  const rows = await options(2, a)
  assert.equal(rows.length, 4)
  assert.equal(new Set(rows.map((x) => x.optionId)).size, 4)
  assert.ok(rows.every((x) => x.kind === 'merge' && x.peerId === b))
  assert.ok(!JSON.stringify(rows).includes('保密入口'))
  assert.equal(notice(b).area, '西区')
  assert.equal(notice(b).start, t(360))
})

test('C3 只允许有效原负责人访问本圈开启合办的活动', async () => {
  const a = await publish(2)
  const payload = { noticeId: a }
  const idle = await publish(2, { merge: false })
  await assert.rejects(get(3, a), { code: 'DENIED' })
  await assert.rejects(as(1, 'flex.get', payload), { code: 'DENIED' })
  await assert.rejects(as(0, 'flex.options', payload), { code: 'ORG_REQUIRED' })
  await assert.rejects(as(1, 'flex.get', payload, { orgId: 'org02' }), { code: 'NOT_FOUND' })
  await assert.rejects(as(3, 'flex.save', { ...payload, enabled: false }), { code: 'DENIED' })
  await assert.rejects(get(2, idle), { code: 'INVALID' })
  await save(2, a)
  await rule(false)
  await assert.rejects(get(2, a), { code: 'INVALID' })
  await rule(true)
  assert.equal((await get(2, a)).enabled, false)
})

test('C3 限制窗口、区域、距离和场馆，避免通过公开场馆重复集合点', async () => {
  const a = await publish(2)
  const venue = venues[0]
  for (const bad of [
    { windows: [] }, { windows: Array(5).fill(windows[0]) },
    { windows: [{ start: t(59), end: t(180) }] },
    { windows: [{ start: t(60), end: t(89) }] },
    { windows: [{ start: t(60), end: t(60 + 1441) }] },
    { windows: [{ start: t(240), end: t(300) }, { start: t(270), end: t(330) }] },
    { windows: [{ start: t(60), end: 9e15 }] },
    { venues: [] }, { venues: [venue, venue] }, { venues: Array(5).fill(venue) },
    { venues: [{ ...venue, area: '未开放区域' }] },
    { venues: [{ ...venue, venue: '保 密 入口2' }] },
    { venues: [{ ...venue, venue: '  ' }] }, { venues: [{ ...venue, distance: -1 }] },
    { venues: [{ ...venue, distance: 50001 }] }, { venues: [{ ...venue, distance: '2.1' }] },
    { venues: [{ ...venue, distance: 0.34567 }] }, { support: 1 }, { enabled: 'yes' },
  ]) await assert.rejects(save(2, a, bad), { code: 'INVALID' })
  assert.equal((await get(2, a)).version, 0)
})

test('C3 偏好版本和活动版本双重检查，重试只保存一次，关闭后丢弃距离', async () => {
  const a = await publish(2)
  const init = await get(2, a)
  const data = { noticeId: a, version: 0, noticeVersion: init.noticeVersion, enabled: true, windows, venues }
  const act = () => as(2, 'flex.save', data, { requestId: 'flex-auto-retry-001' })
  assert.deepEqual(await act(), await act())
  assert.equal((await get(2, a)).version, 1)
  await assert.rejects(as(2, 'flex.save', data), { code: 'STALE' })
  await as(3, 'notice.join', { id: a, version: notice(a).version, role: '' })
  await assert.rejects(as(2, 'flex.save', { ...data, version: 1 }), { code: 'STALE' })
  const current = await get(2, a)
  assert.equal(current.enabled, true)
  await as(2, 'flex.save', { noticeId: a, version: 1, noticeVersion: current.noticeVersion, enabled: false })
  assert.deepEqual(notice(a).flex, { enabled: false, version: 2 })
})

test('C3 编辑原场再改回、下架均不会复用旧偏好', async () => {
  const a = await publish(2)
  const update = (patch) => as(2, 'notice.update', { id: a, version: notice(a).version, draft: draft(2, patch) })
  await save(2, a)
  await update({ minMinutes: 55 })
  await update({})
  assert.equal((await get(2, a)).enabled, false)
  await save(2, a)
  const state = (state) => as(2, 'notice.state', { id: a, version: notice(a).version, state })
  await state('hidden')
  assert.equal(notice(a).flex.enabled, false)
  await assert.rejects(get(2, a))
})

test('C3 交集满足双方最短时长，区域场馆均一致，距离基于本人，不能推断对方距离', async () => {
  const a = await publish(2), b = await publish(3, { minMinutes: 50 })
  const c = { area: '东区', venue: '小球馆' }
  await save(2, a, { venues: [...venues, c] })
  const other = {
    windows: [{ start: t(130), end: t(200) }, { start: t(255), end: t(330) }],
    venues: [{ ...venues[0], distance: 83.1 }, { ...venues[1], distance: 245.7 }, c],
  }
  await save(3, b, other)
  const rows = await options(2, a)
  assert.equal(rows.length, 3)
  assert.ok(rows.every((r) => r.start === t(130) && r.end === t(180)))
  assert.deepEqual(rows.map((r) => r.distance), [0.6, 2.2, null])
  assert.doesNotMatch(JSON.stringify(rows), /245\.7|83\.1|ownerId|userId|description|place"|title|entries|windows/)
  await save(3, b, { ...other, venues: [{ ...c, area: '西区' }] })
  assert.equal((await options(2, a)).length, 0)
})

test('C3 同类合办遵守岗位、场地容量和必要资源要求', async () => {
  const role = { name: '教练', minimum: 3, skill: '能教学' }
  const a = await publish(2, { roles: [role], requires: '球网' })
  await save(2, a)
  for (const patch of [
    { roles: [role], provides: '球网', venueLimit: 4 },
    { roles: [{ ...role, skill: '专业教练' }], provides: '球网' },
    {},
  ]) await save(3, await publish(3, patch))
  assert.equal((await options(2, a)).length, 0)
  const b = await publish(3, { roles: [role], provides: '球网' })
  await save(3, b)
  const [x] = await options(2, a)
  assert.equal(x.peerId, b)
  assert.deepEqual(x.resources, ['球网'])
  const { resolve } = require('../miniprogram/services/domain/flex')
  const { plan } = resolve({ state: state(), userId: 'u02', orgId, now }, a, b, x.optionId)
  assert.equal(plan.roles[0].minimum, 6)
  assert.equal(plan.start, x.start)
  assert.equal(plan.end, x.end)
})

test('C3 跨类别必须双方明确允许且有安全的互补资源，不复用同类名额或名单', async () => {
  const a = await publish(2, { requires: '摄影、保密入口2、保密入口3' })
  const b = await publish(3, { category: '社区服务', provides: '摄影、保密入口2、保密入口3' })
  await save(2, a, { support: true })
  await save(3, b)
  assert.deepEqual(await options(2, a), [])
  await save(3, b, { support: true })
  const [x] = await options(2, a)
  assert.equal(x.kind, 'support')
  assert.deepEqual(x.resources, ['摄影'])
  const { resolve } = require('../miniprogram/services/domain/flex')
  const ctx = { state: state(), userId: 'u02', orgId, now }
  assert.equal(resolve(ctx, a, b, x.optionId).plan, null)
  await save(3, b, { enabled: false })
  await save(3, await publish(3, { category: '社区服务', provides: '记分板' }), { support: true })
  assert.deepEqual(await options(2, a), [])
})

test('C3 同一候选方案不能伪造、更换对方、复用旧偏好或绕过失效和过期', async () => {
  const a = await publish(2), b = await publish(3), c = await publish(5)
  for (const [i, id] of [[2, a], [3, b], [5, c]]) await save(i, id)
  const { resolve } = require('../miniprogram/services/domain/flex')
  const row = async () => (await options(2, a)).find((o) => o.peerId === b)
  const use = (id, peer = b) => resolve({ state: state(), userId: 'u02', orgId, now }, a, peer, id)
  const first = (await row()).optionId
  assert.throws(() => use(first + 'x'), { apiCode: 'STALE' })
  assert.throws(() => use(first, c), { apiCode: 'STALE' })
  await save(3, b, { support: true })
  assert.throws(() => use(first), { apiCode: 'STALE' })
  const second = (await row()).optionId
  now = t(60)
  assert.throws(() => use(second))
  await assert.rejects(options(2, a))
})

const propose = (i, noticeId, { peerId, optionId }) => as(i, 'flex.propose', { noticeId, peerId, optionId })

test('C3 协商发起后不重复显示同一对，拒绝旧场不会影响其他场，反馈只影响本人排序', async () => {
  const a = await publish(2), b = await publish(3), c = await publish(3), d = await publish(3)
  const near = { ...venues[0], distance: 1 }, far = { ...venues[1], distance: 3 }
  await save(2, a, { venues: [near, far] })
  await save(3, b)
  await save(3, c, { venues: [near], windows: [{ start: t(90), end: t(150) }] })
  await save(3, d, { venues: [far], windows: [{ start: t(90), end: t(175) }] })
  const ids = async () => (await options(2, a)).map((x) => x.peerId).filter((id) => id !== b)
  assert.deepEqual(await ids(), [d, c])
  const original = (await options(3, b))[0]
  const { id } = await propose(3, b, original)
  assert.deepEqual(await options(3, b), [])
  await assert.rejects(propose(3, b, original), { code: 'STALE' })
  await as(2, 'merge.reply', { id, decision: 'reject', reason: 'place' })
  assert.deepEqual(await options(3, b), [])
  assert.deepEqual(await ids(), [c, d])
  const mine = await as(2, 'flex.options', { noticeId: a })
  const peer = await as(3, 'flex.options', { noticeId: b })
  assert.equal(mine.weights.place, 1.25)
  assert.equal(peer.weights.place, 1)
  await assert.rejects(propose(3, b, original), { code: 'STALE' })
})

test('C3 资源双方有未完协作、撤回偏好或暂停成员后不再展示旧方案', async () => {
  const a = await publish(2, { requires: '摄影' })
  const b = await publish(3, { category: '社区服务', provides: '摄影' })
  await save(2, a, { support: true })
  await save(3, b, { support: true })
  const [row] = await options(2, a)
  const { kind, id } = await propose(2, a, row)
  assert.equal(kind, 'support')
  assert.deepEqual(await options(3, b), [])
  await assert.rejects(propose(2, a, row), { code: 'STALE' })
  await save(2, a, { support: false })
  assert.equal(state().supports.find((x) => x.id === id).state, 'invalid')
  await save(2, a, { support: true })
  const [updated] = await options(2, a)
  assert.notEqual(updated.optionId, row.optionId)
  await as(1, 'org.decide', { memberId: 'mu04', version: 1, decision: 'block', reason: '暂停' })
  assert.deepEqual(await options(2, a), [])
  await assert.rejects(propose(2, a, updated), { code: 'STALE' })
})
const input = (dataset, value) => ({ currentTarget: { dataset }, detail: { value } })
let pageDef
async function page(i, id) {
  if (!pageDef) {
    global.Page = (p) => { pageDef = p }
    require('../miniprogram/pages/flex/index')
  }
  demo.switchUser(i)
  const p = { ...pageDef, data: structuredClone(pageDef.data), setData(d) { Object.assign(this.data, d) } }
  p.onLoad({ orgId, id })
  await p.onShow()
  return p
}

test('C3 页面开关、编辑时间地点、距离排序和提议跳转，切换身份清空旧数据', async () => {
  const a = await publish(2), b = await publish(3)
  await save(3, b)
  const p = await page(2, a)
  assert.ok(!p.data.enabled)
  p.toggle(input({ field: 'enabled' }, true))
  p.time(input({ i: 0, key: 'start', field: 'time' }, '10:30'))
  p.time(input({ i: 0, key: 'end', field: 'time' }, '12:00'))
  p.location(input({ i: 0, field: 'venue' }, venues[0].venue))
  p.location(input({ i: 0, field: 'distance' }, '7.2'))
  p.add(input({ field: 'venues' }))
  p.location(input({ i: 1, field: 'area' }, p.data.item.areas.indexOf('体育馆')))
  p.location(input({ i: 1, field: 'venue' }, venues[1].venue))
  p.location(input({ i: 1, field: 'distance' }, '1.2'))
  p.add(input({ field: 'windows' }))
  p.remove(input({ field: 'windows', i: 1 }))
  await Promise.all([p.save(), p.save()])
  assert.equal(notice(a).flex.version, 1)
  assert.equal(p.data.options.length, 2)
  p.sort(input({ mode: 'distance' }))
  assert.deepEqual(p.data.options.map((r) => r.distance), [1.2, 7.2])
  await p.propose(input({ i: 0 }))
  assert.ok(url.startsWith('../merge/detail?id='))
  assert.ok(url.includes('orgId=org01'))
  const original = wx.showModal
  wx.showModal = () => {}
  try {
    demo.switchUser(3)
    await p.onShow()
    assert.equal(p.data.item, null)
    assert.deepEqual(p.data.options, [])
  } finally {
    wx.showModal = original
    p.onUnload()
  }
})

test('C3 相同设置和距离变动保留已同意的资源协作，变更时段须提醒失效', async () => {
  const a = await publish(2, { requires: '摄影' })
  const b = await publish(3, { category: '社区服务', provides: '摄影' })
  for (const [i, id] of [[2, a], [3, b]]) await save(i, id, { support: true })
  const { id } = await propose(2, a, (await options(2, a))[0])
  await as(3, 'support.reply', { id, version: 1, decision: 'agree' })
  const support = () => state().supports.find((m) => m.id === id)
  const version = notice(a).flex.version
  const same = await save(2, a, { support: true, venues: venues.slice().reverse() })
  assert.equal(same.version, version)
  assert.equal(support().state, 'agreed')
  const original = wx.showModal
  const p = await page(2, a)
  const dialogs = []
  let confirm = true
  wx.showModal = (o) => { dialogs.push(o.content); o.success({ confirm }) }
  try {
    p.edit()
    p.location(input({ i: 0, field: 'distance' }, '3.1'))
    await p.save()
    assert.doesNotMatch(dialogs.at(-1), /失效/)
    assert.equal(notice(a).flex.version, version)
    assert.equal(support().state, 'agreed')
    assert.equal((await get(2, a)).venues[0].distance, 3.1)
    p.edit()
    p.time(input({ i: 0, key: 'start', field: 'time' }, '10:50'))
    confirm = false
    await p.save()
    assert.match(dialogs.at(-1), /资源协作.*失效/)
    assert.equal(support().state, 'agreed')
    confirm = true
    await p.save()
    assert.equal(support().state, 'invalid')
  } finally {
    wx.showModal = original
    p.onUnload()
  }
})

test('C3 修改多行时段与场馆时行标识不重复且删除后保留其他输入', async () => {
  const a = await publish(2)
  const p = await page(2, a)
  p.toggle(input({ field: 'enabled' }, true))
  for (const field of ['windows', 'venues']) {
    p.add(input({ field }))
    const key = p.data[field][1].key
    assert.notEqual(key, p.data[field][0].key)
    p.remove(input({ field, i: 0 }))
    p.add(input({ field }))
    assert.equal(p.data[field][0].key, key)
    assert.notEqual(p.data[field][1].key, key)
  }
  p.onUnload()
})

test('C3 页面跨类协作明确保留名单并跳转到对接详情', async () => {
  const a = await publish(2, { requires: '摄影' })
  const b = await publish(3, { category: '社区服务', provides: '摄影' })
  for (const [i, id] of [[2, a], [3, b]]) await save(i, id, { support: true })
  const p = await page(2, a)
  await p.propose(input({ i: 0 }))
  assert.ok(url.startsWith('../support/index?id='))
  assert.ok(url.includes('orgId=org01'))
  p.onUnload()
})

if (process.env.WECHAT_WCC)
  test('C3 微信模板渲染灵活协作开关、备选时段与场馆、距离排序及两类协作入口', async () => {
    const path = 'pages/flex/index.wxml'
    const code = require('node:child_process').execFileSync(process.env.WECHAT_WCC, [path], {
      cwd: require('node:path').resolve(__dirname, '../miniprogram'), encoding: 'utf8',
    })
    const context = { window: {}, console }
    require('node:vm').runInNewContext(code, context, { timeout: 3000 })
    const render = (p) => {
      function scan(node) {
        if (typeof node === 'string') return node
        for (const [k, v] of Object.entries(node.attr || {}))
          if (/^(bind|catch)(tap|input|change)$/.test(k)) assert.equal(typeof p[v], 'function', v)
        return (node.children || []).map(scan).join('')
      }
      return scan(context.$gwx(path)(p.data))
    }
    const a = await publish(2, { requires: '摄影' })
    const b = await publish(3, { category: '社区服务', provides: '摄影' })
    const c = await publish(5, { provides: '摄影' })
    const p = await page(2, a)
    assert.match(render(p), /开启灵活协作/)
    p.toggle(input({ field: 'enabled' }, true))
    assert.match(render(p), /跨类别.*备选时段.*开始.*13:00.*结束.*14:30.*备选场馆.*保存/)
    for (const [i, id] of [[2, a], [3, b], [5, c]]) await save(i, id, { support: true })
    demo.switchUser(2)
    await p.onShow()
    const text = render(p)
    assert.match(text, /距离优先/)
    assert.match(text, /发起合办/)
    assert.match(text, /发起资源协作/)
    assert.doesNotMatch(text, /保密入口|周舟|陈雨/)
    p.onUnload()
  })
