// B2 仅在此进程使用模拟时钟和内存存档，公共操作均走 demo 请求队列。
const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { request, demo } = require('../miniprogram/services/api')
const orgId = 'org01'
const cache = new Map()
const state = () => cache.get('circle.identity.demo.v1')
const event = (id) => state().notices.find((n) => n.id === id)
const base = +new Date(2030, 1, 12, 9)
const hour = 3600000
const teacher = { name: '讲师', minimum: 1, skill: '会编程' }
const helper = { name: '签到', minimum: 1, skill: '' }
const start = base + 4 * hour, end = base + 6 * hour
let now, errors, agree
global.getApp = () => ({ globalData: { orgId } })
global.wx = {
  getStorageSync: (k) => structuredClone(cache.get(k)),
  setStorageSync: (k, data) => cache.set(k, structuredClone(data)),
  showModal(o) { if (o.success) o.success({ confirm: agree }); else errors.push(o.content) },
  stopPullDownRefresh() {},
  showToast() {},
}
beforeEach((t) => {
  cache.clear()
  errors = []
  now = base
  agree = true
  t.mock.method(Date, 'now', () => now)
})
afterEach(() => assert.deepEqual(errors, []))
const as = (i, action, payload = {}, options = {}) => {
  demo.switchUser(i)
  return request(action, payload, options)
}
const act = (i, action, id, payload = {}) =>
  as(i, action, { id, version: event(id).version, ...payload })
const detail = (i, id) => as(i, 'position.detail', { id })
const qualify = (i, id, role = '讲师') => act(i, 'position.qualify', id, { role })
const join = (i, id, role = '讲师') => act(i, 'notice.join', id, { role })
const change = (id, roles, extra = {}) => act(2, 'position.change', id, { roles, ...extra })
const save = (i, windows, version = 0) => as(i, 'position.save', { windows, version })
const create = async (overrides = {}) => (await as(2, 'notice.create', {
  draft: {
    kind: 'event', area: '东区', category: '社区服务', place: '东厅 B315',
    title: '公益课 东厅 B315', description: '面向长者', reward: '', images: [],
    start, end, deadline: start - hour, minimum: 1, capacity: 3,
    roles: [teacher, helper], waitlist: true, ...overrides,
  },
})).id

test('B2 无旧时段默认不限，连续时段合并，按圈子与本人隔离，时段必须覆盖整场', async () => {
  const id = await create()
  const half = start + hour
  const initial = await as(3, 'position.get')
  assert.equal(initial.version, 0)
  assert.deepEqual(initial.windows, [])
  await save(3, [{ start: half, end }, { start, end: half }])
  assert.deepEqual((await as(3, 'position.get')).windows, [{ start, end }])
  assert.deepEqual((await as(2, 'position.get')).windows, [])
  await assert.rejects(save(3, [], 0), { code: 'STALE' })
  await save(3, [{ start, end: half }, { start: half + 1, end }], 1)
  assert.equal((await detail(3, id)).available, false)
  assert.doesNotMatch(JSON.stringify(await detail(2, id)), new RegExp(String(half)))
  await assert.rejects(join(3, id), /时段/)
  await save(3, [], 2)
  await join(3, id)
  await save(1, [{ start, end }])
  assert.deepEqual((await as(1, 'position.get', {}, { orgId: 'org02' })).windows, [])
})

test('B2 非法时段、冒用他人身份、非成员和跨圈读取无效', async () => {
  for (const windows of [null, [null], [{ start, end: start }], [{ start: 'a', end }], [{ start, end: 1e16 }]])
    await assert.rejects(save(3, windows), { code: 'INVALID' })
  await assert.rejects(as(3, 'position.get', { userId: 'u01' }), { code: 'INVALID' })
  await assert.rejects(as(4, 'position.get'), { code: 'ORG_REQUIRED' })
  const id = await create()
  await assert.rejects(as(1, 'position.detail', { id }, { orgId: 'org02' }), { code: 'NOT_FOUND' })
  state().members.find((m) => m.userId === 'u04').status = 'blocked'
  await assert.rejects(detail(3, id), { code: 'DENIED' })
})

test('B2 本人声明只对本场和该岗位有效，不展示集合点，不能跨岗、跨场复用', async () => {
  const id = await create({ requireQualification: true })
  const other = await create({ requireQualification: true })
  const info = await detail(3, id)
  assert.equal(info.requireQualification, true)
  assert.doesNotMatch(JSON.stringify(info), /B315/)
  await assert.rejects(join(3, id), /岗位|资格/)
  await assert.rejects(qualify(3, id, '伪造'), { code: 'INVALID' })
  await qualify(3, id)
  assert.equal((await detail(3, id)).roles[0].qualified, true)
  assert.equal((await detail(1, id)).roles[0].qualified, false)
  await assert.rejects(join(3, id, '签到'), /岗位|资格/)
  await assert.rejects(join(3, other), /岗位|资格/)
  await join(3, id)
  assert.equal(event(id).entries.length, 1)
})

test('B2 变更技能仅通知受影响者，旧声明失效，需按新要求声明并重新确认，原凭证保留', async () => {
  const id = await create({ requireQualification: true })
  for (const [i, role] of [[3, '讲师'], [1, '签到']]) {
    await qualify(i, id, role)
    await join(i, id, role)
    await act(i, 'event.confirm', id)
  }
  const before = structuredClone(event(id))
  await change(id, [{ ...teacher, skill: '熟悉东厅 B315 的设备' }, helper])
  const n = event(id)
  assert.equal(n.ruleVersion, before.ruleVersion)
  assert.equal(n.entries[0].entryId, before.entries[0].entryId)
  assert.equal(n.entries[0].reconfirm, true)
  assert.equal(n.entries[0].confirmedAt, undefined)
  assert.equal(n.entries[1].confirmedAt, before.entries[1].confirmedAt)
  const changed = await detail(3, id)
  assert.equal(changed.roleChange.before[0].skill, teacher.skill)
  assert.match(changed.roleChange.after[0].skill, /设备/)
  assert.doesNotMatch(JSON.stringify(changed), /B315/)
  const mail = state().messages.filter((m) => m.targetId === 'position:' + id)
  assert.deepEqual(mail.map((m) => m.recipientId), ['u04'])
  assert.doesNotMatch(JSON.stringify(mail), /B315/)
  await assert.rejects(act(3, 'event.confirm', id), /岗位|资格/)
  await qualify(3, id)
  await act(3, 'event.confirm', id)
  assert.ok(event(id).entries[0].confirmedAt)
})

test('B2 岗位更名与删除均有明确去向，允许无责退出，不产生缺席记录', async () => {
  const id = await create()
  await join(3, id)
  await act(3, 'event.confirm', id)
  await change(id, [{ ...teacher, previous: '讲师', name: '助教' }, helper])
  assert.equal(event(id).entries[0].role, '助教')
  await assert.rejects(change(id, [helper]), { code: 'INVALID' })
  await change(id, [helper], { fallback: '签到' })
  assert.equal(event(id).entries[0].role, '签到')
  await act(3, 'event.leave', id)
  assert.equal(event(id).entries.length, 0)
  assert.equal(state().fulfillments, undefined)
  assert.equal(state().vacancies.length, 1)
})

test('B2 本人换岗需重新确认，不可替他人操作或无资格换岗', async () => {
  const id = await create({ requireQualification: true })
  await qualify(3, id)
  await join(3, id)
  await act(3, 'event.confirm', id)
  const swap = (i) => act(i, 'position.switch', id, { role: '签到' })
  await assert.rejects(swap(1))
  await assert.rejects(swap(3))
  await qualify(3, id, '签到')
  await swap(3)
  const n = event(id)
  assert.equal(n.entries[0].role, '签到')
  assert.equal(n.entries[0].reconfirm, true)
  assert.equal(n.entries[0].confirmedAt, undefined)
  await act(3, 'event.confirm', id)
})

test('B2 岗位更新限本人，重复、超额、过时及锁定的变更整笔拒绝', async () => {
  const id = await create()
  await assert.rejects(act(1, 'position.change', id, { roles: [teacher] }), { code: 'DENIED' })
  for (const roles of [[null], [teacher, teacher], [{ ...teacher, minimum: 4 }], [teacher, helper], [teacher, { ...helper, skill: '超'.repeat(61) }]])
    await assert.rejects(change(id, roles), { code: 'INVALID' })
  await assert.rejects(change(id, [teacher], { version: 100 }), { code: 'STALE' })
  assert.equal(event(id).version, 1)
  event(id).mergeLock = 'lock'
  await assert.rejects(change(id, [teacher]))
  delete event(id).mergeLock
  now = start
  await assert.rejects(change(id, [teacher]))
})

test('B2 隐藏与群内场次无权者看不到岗位，报名人保留必要对照', async () => {
  const id = await create()
  await join(3, id)
  event(id).state = 'hidden'
  await assert.rejects(detail(1, id), { code: 'NOT_FOUND' })
  assert.equal((await detail(3, id)).role, '讲师')
  event(id).state = 'open'
  event(id).groupId = 'private'
  await assert.rejects(detail(1, id), { code: 'NOT_FOUND' })
})

test('B2 可用时段改变后释放待接受的邀请，原候补不能持过期版本转正，空缺不重复采集', async () => {
  const id = await create({ capacity: 1, roles: [teacher] })
  for (const i of [3, 1, 5]) await join(i, id)
  await act(3, 'event.leave', id)
  const version = event(id).version
  assert.ok(event(id).entries[0].inviteUntil)
  await save(1, [{ start: start + 1, end }])
  assert.equal(event(id).entries[0].inviteUntil, undefined)
  assert.equal(event(id).entries[0].vacancyId, undefined)
  assert.ok(event(id).entries[1].inviteUntil)
  await assert.rejects(as(1, 'event.accept', { id, version }))
  await act(5, 'event.accept', id)
  assert.equal(state().vacancies.length, 1)
  assert.ok(state().vacancies[0].filledAt)
})

test('B2 不能借换岗侵占其他岗位保留名额，候补改报其他岗则排队至末尾', async () => {
  const id = await create({ capacity: 2 })
  await join(3, id)
  await join(5, id, '签到')
  await assert.rejects(act(3, 'position.switch', id, { role: '签到' }), /岗位|名额/)
  await as(0, 'org.apply', { method: 'invite', inviteCode: 'JL2026' })
  await join(0, id)
  await join(1, id, '签到')
  await act(0, 'position.switch', id, { role: '签到' })
  assert.deepEqual(event(id).entries.filter((e) => e.waiting).map((e) => e.userId), ['u01', 'u03'])
})

test('B2 必要岗位不足时保留对应空缺，不给排在前面的其他岗位候补发邀请', async () => {
  const id = await create({ roles: [{ ...teacher, minimum: 2 }, helper] })
  for (const i of [0, 4]) await as(i, 'org.apply', { method: 'invite', inviteCode: 'JL2026' })
  await join(1, id)
  await join(3, id)
  await join(5, id, '签到')
  await join(0, id, '签到')
  await join(4, id)
  await act(3, 'event.leave', id)
  const waiting = event(id).entries.filter((e) => e.waiting)
  assert.equal(waiting[0].inviteUntil, undefined)
  assert.ok(waiting[1].inviteUntil)
  const version = event(id).version
  now = waiting[1].inviteUntil
  await assert.rejects(as(4, 'event.accept', { id, version }))
  assert.equal(event(id).entries.find((e) => e.userId === 'u03').inviteUntil, undefined)
})

test('B2 发起人仅核对名单里的资格状态，未报名声明与个人可用时段不进入名单', async () => {
  const id = await create({ requireQualification: true })
  await qualify(1, id)
  await qualify(3, id)
  await save(3, [{ start: start - 73, end }])
  await join(3, id)
  const first = await detail(2, id)
  assert.deepEqual(first.checks, [{ name: '周舟', role: '讲师', waiting: false, qualified: true }])
  assert.doesNotMatch(JSON.stringify(first), new RegExp(String(start - 73)))
  await change(id, [{ ...teacher, skill: '新要求' }, helper])
  assert.equal((await detail(2, id)).checks[0].qualified, false)
  assert.deepEqual((await detail(1, id)).checks, [])
  await qualify(3, id)
  assert.equal((await detail(2, id)).checks[0].qualified, true)
})

test('B2 资格变更撤回不匹配的邀请，本人重新核对才再次受邀，不能接受旧邀请', async () => {
  const id = await create({ capacity: 1, roles: [teacher], requireQualification: true })
  for (const i of [3, 1]) {
    await qualify(i, id)
    await join(i, id)
  }
  await act(3, 'event.leave', id)
  const version = event(id).version
  assert.ok(event(id).entries[0].inviteUntil)
  await change(id, [{ ...teacher, skill: '修改后的要求' }])
  assert.equal(event(id).entries[0].inviteUntil, undefined)
  await qualify(1, id)
  assert.ok(event(id).entries[0].inviteUntil)
  await assert.rejects(as(1, 'event.accept', { id, version }), { code: 'STALE' })
  await act(1, 'event.accept', id)
  assert.ok(event(id).entries[0].confirmedAt)
  assert.equal(state().vacancies.length, 1)
})

const input = (dataset, value) => ({ currentTarget: { dataset }, detail: { value } })
let def
async function page(i, noticeId) {
  if (!def) {
    global.Page = (p) => { def = p }
    require('../miniprogram/pages/positions/index')
  }
  demo.switchUser(i)
  const p = { ...def, data: structuredClone(def.data), setData(d) { Object.assign(this.data, d) } }
  p.onLoad({ orgId, noticeId })
  await p.onShow()
  return p
}
test('B2 页面个人时段增删、重复保存和切换身份清空，变更需本人确认', async () => {
  const p = await page(3)
  p.add()
  assert.equal(p.data.windows.length, 1)
  p.pick(input({ i: 0, k: 'start', field: 'time' }, '11:00'))
  p.pick(input({ i: 0, k: 'end', field: 'time' }, '15:00'))
  agree = false
  await p.save()
  assert.equal((await as(3, 'position.get')).version, 0)
  agree = true
  await Promise.all([p.save(), p.save()])
  assert.equal((await as(3, 'position.get')).version, 1)
  p.remove(input({ i: 0 }))
  assert.equal(p.data.windows.length, 0)
  await p.onShow()
  assert.equal(p.data.windows.length, 1)
  demo.switchUser(1)
  await p.onShow()
  assert.equal(p.data.windows.length, 0)
  p.onUnload()
})

test('B2 仅改技能或资格开关时，确认弹窗明确列出差异，取消后原要求保留', async (t) => {
  const id = await create({ requireQualification: true })
  const host = await page(2, id)
  const previews = []
  t.mock.method(wx, 'showModal', (o) => {
    previews.push(o.content)
    if (o.success) o.success({ confirm: false })
  })
  host.edit()
  host.field(input({ i: 0, key: 'skill' }, '  会讲解分类  '))
  await host.publish()
  assert.match(previews[0], /讲师技能由「会编程」改为「会讲解分类」/)
  assert.doesNotMatch(previews[0], /签到/)
  host.edit()
  host.field(input({ key: 'required' }, false))
  await host.publish()
  assert.match(previews[1], /无需确认资格/)
  host.edit()
  await host.publish()
  assert.match(previews[2], /没有变化/)
  assert.equal((await detail(2, id)).roles[0].skill, teacher.skill)
  host.onUnload()
})

test('B2 页面声明、负责人编辑岗位，撤回旧授权后页面不显示历史内容', async () => {
  const id = await create({ requireQualification: true })
  const p = await page(3, id)
  await p.qualify(input({ i: 0 }))
  await join(3, id)
  const host = await page(2, id)
  host.edit()
  host.field(input({ i: 0, key: 'name' }, '新岗位'))
  await host.publish()
  assert.equal(event(id).entries[0].role, '新岗位')
  demo.switchUser(3)
  await p.onShow()
  assert.ok(p.data.item.reconfirm)
  assert.equal(p.data.item.roles[0].qualified, false)
  state().members.find((m) => m.userId === 'u04').status = 'blocked'
  await p.onShow()
  assert.ok(errors.shift())
  assert.equal(p.data.item, null)
  p.onUnload()
  host.onUnload()
})

if (process.env.WECHAT_WCC)
  test('B2 微信模板渲染个人时段、本人声明、负责人编辑、变更前后和无责退出入口', async () => {
    const path = 'pages/positions/index.wxml'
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
    const profile = await page(3)
    assert.match(render(profile), /不限时段/)
    profile.add()
    assert.match(render(profile), /开始.*结束.*保存/)
    const id = await create({ requireQualification: true })
    const p = await page(3, id)
    assert.match(render(p), /确认资格/)
    assert.doesNotMatch(render(p), /B315|调整岗位/)
    await qualify(3, id)
    await join(3, id)
    const host = await page(2, id)
    assert.match(render(host), /调整岗位/)
    host.edit()
    assert.match(render(host), /保存变更/)
    await change(id, [helper], { fallback: '签到' })
    await host.onShow()
    assert.match(render(host), /资格核对.*周舟.*待确认/)
    demo.switchUser(3)
    await p.onShow()
    assert.match(render(p), /变更前.*讲师.*变更后.*签到/)
    assert.match(render(p), /无责退出/)
    assert.doesNotMatch(render(p), /周舟/)
    for (const view of [profile, host, p]) view.onUnload()
  })
