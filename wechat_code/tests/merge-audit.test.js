// 将 logs/merge-audit.cjs 的验收场景迁移到共同确认流程，保留原脚本供对照。
// 完全独立于微信开发者工具。仅模拟 wx 存储、时钟与页面交互，全部业务数据由现有接口产生。
const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { request, demo } = require('../miniprogram/services/api')
assert.ok(demo, '只允许在本地演示模式下核验')
const key = 'circle.identity.demo.v1'
const originalNow = Date.now
const base = +new Date(2029, 1, 11, 9)
const time = (minutes) => base + minutes * 60000
const cache = new Map()
const app = { globalData: { orgId: 'org01' } }
let now
const state = () => cache.get(key)
const notice = (id) => state().notices.find((n) => n.id === id)
const merge = (id) => state().merges.find((m) => m.id === id)
const user = (i) => demo.users[i].userId
const act = (i, action, payload = {}, options = {}) => {
  demo.switchUser(i)
  return request(action, payload, options)
}
const event = (i, id, op, extra = {}) =>
  act(i, 'event.' + op, { id, version: notice(id).version, ...extra })
const join = (i, id, role = '') => act(i, 'notice.join', { id, version: notice(id).version, role })
const answer = (i, id, decision = true) => act(i, 'merge.transfer', { id, decision })
const launch = (id, i = 2) => act(i, 'merge.activate', { id })
const detail = (i, id) => act(i, 'merge.detail', { id })
const propose = (a, b) => act(2, 'merge.suggest', { noticeId: a, noticeIds: [b] })
const snapshot = () => structuredClone(state().notices)
global.getApp = () => app
global.wx = {
  getStorageSync: (k) => structuredClone(cache.get(k)),
  setStorageSync: (k, v) => cache.set(k, structuredClone(v)),
  stopPullDownRefresh() {},
  showToast() {},
  navigateTo() {},
  showModal(o) {
    if (o.success) o.success({ confirm: true })
    else assert.fail(o.content)
  },
}
const definitions = {}
for (const name of ['merge/index', 'merge/detail', 'identity/index']) {
  global.Page = (d) => {
    definitions[name] = d
  }
  require('../miniprogram/pages/' + name)
}
async function page(i, name, query = {}) {
  demo.switchUser(i)
  const d = definitions[name]
  const p = {
    ...d,
    data: structuredClone(d.data),
    setData(x) {
      Object.assign(this.data, x)
    },
  }
  if (p.onLoad) p.onLoad(query)
  await p.onShow()
  return p
}
const tap = (dataset) => ({ currentTarget: { dataset } })
beforeEach(async () => {
  cache.clear()
  now = base
  Date.now = () => now
  const { rule, activeVersion: version } = await act(1, 'rule.get')
  const { previewId } = await act(1, 'rule.preview', {
    draft: { ...rule, allowMerge: true },
    version,
  })
  await act(1, 'rule.activate', { previewId, version })
  for (const i of [0, 4]) await act(i, 'org.apply', { method: 'invite', inviteCode: 'JL2026' })
})
afterEach(() => {
  Date.now = originalNow
})
async function create(i, title, overrides = {}) {
  const draft = {
    kind: 'event',
    category: '体育运动',
    title,
    description: '独立核验',
    area: '东区',
    place: '田径场',
    start: time(120),
    end: time(180),
    deadline: time(60),
    capacity: 4,
    minimum: 1,
    roles: [],
    images: [],
    reward: '',
    waitlist: true,
    merge: true,
    ...overrides,
  }
  return (await act(i, 'notice.create', { draft })).id
}
async function pair(a = {}, b = {}) {
  return { A: await create(2, '活动甲', a), B: await create(3, '活动乙', b) }
}
async function agree(A, B, capacity = 2, approve = true) {
  const { id } = await propose(A, B)
  for (const i of [2, 3]) await act(i, 'merge.reply', { id, decision: 'agree' })
  await act(2, 'merge.confirm', {
    id,
    title: '新场',
    hostId: user(2),
    start: time(120),
    end: time(180),
    capacity,
    venueLimit: 8,
  })
  if (approve)
    await act(3, 'merge.review', { id, planId: merge(id).config.planId, decision: 'agree' })
  return id
}
async function ready(capacity = 2) {
  const { A, B } = await pair()
  await join(0, A)
  await join(4, B)
  const id = await agree(A, B, capacity)
  for (const i of [0, 4]) await answer(i, id)
  return { A, B, id }
}
const ids = (n) => n.entries.map((e) => e.userId)
// 只将明确的业务拒绝视为阻断，未知异常仍然使检查失败。
async function attempt(p) {
  try {
    return await p
  } catch (e) {
    if (!['INVALID', 'STALE', 'DENIED', 'NOT_FOUND', 'ORG_REQUIRED'].includes(e.code)) throw e
    return null
  }
}

test('A1 精确匹配不公开集合点，转场待确认不提前授权，合办失败恢复原场权限', async () => {
  const place = '校内篮球馆B17号门'
  const opts = { place, venue: '运动中心' }
  const A = await create(2, '周末篮球组队', opts)
  const B = await create(3, '篮球约球', opts)
  const safe = (data) => assert.ok(!JSON.stringify(data).includes(place), '合办返回了受限集合点')
  await create(3, '篮球约球', { ...opts, place: '校内篮球馆C19号门' })
  const options = await act(2, 'merge.candidates', { noticeId: A })
  assert.deepEqual(options.candidates.map((c) => c.noticeId), [B])
  safe(options)
  const listing = await act(2, 'merge.list')
  safe(listing)
  assert.ok(listing.rows[0].recommendation)
  safe(await detail(2, listing.rows[0].id))
  await join(0, A)
  await join(4, B)
  const id = await agree(A, B)
  for (const i of [0, 4]) {
    safe(await detail(i, id))
    await answer(i, id)
  }
  const { id: newId } = await launch(id)
  safe(await act(0, 'notice.detail', { id: newId }))
  safe(await act(0, 'notice.detail', { id: A }))
  await act(2, 'merge.cancel', { id })
  assert.equal((await act(0, 'notice.detail', { id: A })).place, place)
  safe(await act(0, 'notice.detail', { id: newId }))
  safe(await detail(0, id))
})
test('转场期间原场与新场不显示招募中，主办人、待确认、已确认和旁观者提示分开', async () => {
  const { describe } = require('../miniprogram/pages/event/actions')
  const { A, id } = await ready()
  const { id: newId } = await launch(id)
  async function view(i, noticeId) {
    const item = await act(i, 'notice.detail', { id: noticeId })
    const info = describe(item.session)
    assert.equal(info.phase, item.status)
    assert.equal(info.canJoin, false)
    return info
  }
  assert.equal((await view(2, A)).phase, '名额预留中')
  const host = await view(2, newId)
  assert.equal(host.phase, '转场待确认')
  assert.match(host.transferHint, /等待成员逐一确认/)
  assert.match((await view(1, newId)).transferHint, /暂不接受新报名/)
  const pending = await view(0, newId)
  assert.equal(pending.action, 'confirm')
  assert.match(pending.transferHint, /请在截止前确认新场/)
  await event(0, newId, 'confirm')
  const confirmed = await view(0, newId)
  assert.equal(confirmed.action, '')
  assert.match(confirmed.transferHint, /你已确认参加/)
  assert.match((await view(4, newId)).transferHint, /请在截止前确认新场/)
  await event(4, newId, 'confirm')
  const settled = describe((await act(0, 'notice.detail', { id: newId })).session)
  assert.equal(settled.transferHint, '')
  assert.equal(settled.phase, '可开展')
})
test('本人原场预留不自报冲突，其他重叠活动仍不可报名，恢复后清除预留提示', async () => {
  const { describe } = require('../miniprogram/pages/event/actions')
  const { A, B, id } = await ready()
  await launch(id)
  const view = (index, id) => act(index, 'event.detail', { id })
  const old = describe(await view(0, A))
  assert.equal(old.transferReserved, true)
  assert.equal(old.conflict, false)
  assert.equal(old.canJoin, false)
  assert.equal(old.place, '')
  assert.match(old.transferHint, /你的原名额已预留/)
  assert.equal((await view(0, B)).transferReserved, false)
  assert.equal((await view(1, A)).transferReserved, false)
  const extra = await create(1, '同一时间的其他活动', { merge: false })
  assert.equal((await view(0, extra)).conflict, true)
  await assert.rejects(join(0, extra), { code: 'INVALID' })
  await act(2, 'merge.cancel', { id })
  const restored = describe(await view(0, A))
  assert.equal(restored.transferReserved, false)
  assert.equal(restored.transferHint, '')
  assert.ok(restored.entry)
})
test('A1 旧合办快照、岗位说明和转场凭证不回传具体地点', async () => {
  const place = '小门E007'
  const role = { name: place + '引导员', skill: place + '值班', minimum: 1 }
  const { A, B } = await pair({ place, roles: [role] }, { place })
  const view = await act(0, 'notice.detail', { id: A })
  await join(0, A, view.roles[0].name)
  await join(4, B)
  const id = await agree(A, B)
  for (const x of merge(id).sources) x.place = place
  const info = await detail(0, id)
  assert.ok(!JSON.stringify(info).includes(place))
  await act(0, 'merge.transfer', { id, decision: true, ticket: info.my.ticket })
  await answer(4, id)
  const { id: newId } = await launch(id)
  assert.equal(notice(newId).entries.find((e) => e.userId === user(0)).role, role.name)
})
test('C01 拒绝保持原名单，拒绝后无法启用', async () => {
  const { A, B } = await pair()
  await join(0, A)
  await join(4, B)
  const before = snapshot()
  const { id } = await propose(A, B)
  await act(3, 'merge.reply', { id, decision: 'reject' })
  assert.equal(await attempt(launch(id)), null)
  assert.deepEqual(snapshot(), before)
})
test('C02 主办人取消，正式报名保留，其他人不能代取消', async () => {
  const { id } = await ready()
  const before = snapshot()
  assert.equal(await attempt(act(3, 'merge.cancel', { id })), null)
  await act(2, 'merge.cancel', { id })
  assert.equal((await detail(0, id)).state, 'cancelled')
  assert.deepEqual(snapshot(), before)
})
test('C03 征集中拒绝无报名者、候补、非主办人；重复启用不多建场', async () => {
  const { A, B } = await pair({ capacity: 1 })
  await join(0, A)
  await join(1, A)
  await join(4, B)
  assert.equal(notice(A).entries[1].waiting, true)
  const id = await agree(A, B)
  assert.equal(await attempt(answer(1, id)), null)
  assert.equal(await attempt(answer(5, id)), null)
  for (const i of [0, 4]) await answer(i, id)
  assert.equal(await attempt(launch(id, 3)), null)
  const { id: N } = await launch(id)
  assert.equal((await launch(id)).id, N)
  assert.equal((await act(2, 'event.detail', { id: N })).confirmed, 0)
  assert.equal(notice(N).entries.length, 2)
  assert.deepEqual(ids(notice(A)), [user(1)])
})
test('C04 缺关键岗位时阻止启用，未同意者留在原场', async () => {
  const { A, B } = await pair({
    roles: [
      { name: '领队', minimum: 1, skill: '' },
      { name: '助教', minimum: 1, skill: '' },
    ],
  })
  await join(0, A, '领队')
  await join(1, A, '领队')
  await join(4, B)
  const id = await agree(A, B, 4)
  await answer(0, id)
  await answer(4, id)
  await answer(1, id, false)
  assert.equal((await detail(2, id)).canActivate, false)
  await assert.rejects(launch(id), /岗位/)
  await join(5, A, '助教')
  await answer(5, id)
  await launch(id)
  assert.deepEqual(ids(notice(A)), [user(1)])
})
test('C05 消息能定位到合办，未参与成员不能读详情，外圈不列出建议', async () => {
  const { id } = await ready()
  const p = await page(0, 'identity/index')
  assert.ok(p.data.messages.some((x) => x.mergeId === id))
  assert.equal(await attempt(detail(5, id)), null)
  assert.deepEqual((await act(1, 'merge.list', {}, { orgId: 'org02' })).rows, [])
  assert.equal(await attempt(act(1, 'merge.detail', { id }, { orgId: 'org02' })), null)
})
test('C06 24小时协商超时后不接受回复，未到截止的原场不变', async () => {
  const future = { start: time(3000), end: time(3100), deadline: time(2900) }
  const { A, B } = await pair(future, future)
  await join(0, A)
  const before = snapshot()
  const { id } = await propose(A, B)
  now = time(1441)
  assert.equal((await detail(2, id)).state, 'expired')
  assert.equal(await attempt(act(3, 'merge.reply', { id, decision: 'agree' })), null)
  assert.deepEqual(snapshot(), before)
})
test('C07 条件匹配时只展示同圈、同类、允许合办且时段相交的候选', async () => {
  const { A, B } = await pair()
  await create(3, '关闭', { merge: false })
  await create(3, '其他地点', { place: '操场' })
  await create(3, '其他类别', { category: '学习组队' })
  await create(3, '时段相邻', { start: time(180), end: time(200) })
  const { candidates } = await act(2, 'merge.candidates', { noticeId: A })
  assert.deepEqual(
    candidates.map((c) => c.noticeId),
    [B]
  )
})
test('R01 新场名额为2，3人表示愿意转场，不得转入3个正式名额', async () => {
  const { A, id } = await ready()
  await join(1, A)
  await answer(1, id)
  assert.equal((await detail(2, id)).canActivate, false)
  const original = snapshot()
  const out = await attempt(launch(id))
  assert.equal(out, null)
  assert.deepEqual(snapshot(), original)
  await answer(1, id, false)
  assert.ok((await detail(2, id)).canActivate)
})
test('R02 转场成员确认新场后，不能重新报名并确认同一时段的原场', async () => {
  const { A, id } = await ready()
  const { id: N } = await launch(id)
  await event(0, N, 'confirm')
  await event(4, N, 'confirm')
  assert.equal(merge(id).state, 'activated')
  await assert.rejects(join(0, A), /其他活动/)
  await attempt(event(0, A, 'confirm'))
  const both = [A, N]
    .map(notice)
    .filter((n) => n.entries.some((e) => e.userId === user(0) && !e.waiting))
  assert.ok(
    both.length <= 1,
    '同一人同时占用 ' +
      both.length +
      ' 个正式名额，已确认 ' +
      both.filter((n) => n.entries.some((e) => e.userId === user(0) && e.confirmedAt)).length +
      ' 场'
  )
})
test('R03 原场已签到，不得再转移并丢失核验记录', async () => {
  const { A, B, id } = await ready()
  await event(0, A, 'confirm')
  await event(4, B, 'confirm')
  now = time(121)
  await event(2, A, 'check', { userId: user(0), attendance: 'present' })
  const out = await attempt(launch(id))
  if (!out) return
  const n = notice(out.id)
  assert.ok(
    notice(A).entries.some((e) => e.attendance === 'present'),
    '合办状态 ' +
      merge(id).state +
      '，原甲、原乙、新场人数 ' +
      [A, B, n.id].map((x) => notice(x).entries.length).join('/') +
      '，原到场记录消失'
  )
})
test('合办结束后负责人补报其他原场不会改写历史转场身份和意愿', async () => {
  const { B, id } = await ready()
  const { id: newId } = await launch(id)
  await event(0, newId, 'confirm')
  await event(4, newId, 'confirm')
  const before = await detail(2, id)
  assert.equal(before.state, 'activated')
  assert.equal(before.my.participant, false)
  await event(3, B, 'change', {
    place: '篮球馆', deadline: time(230), start: time(300), end: time(350),
  })
  await join(2, B)
  const later = await detail(2, id)
  assert.equal(later.sources.find((x) => x.noticeId === B).signed, 1)
  assert.equal(later.my.isHost, true)
  assert.equal(later.my.participant, false)
  assert.equal(later.participant, false)
  assert.equal(later.my.ticket, '')
  assert.equal(later.canTransfer, false)
  assert.deepEqual(later.transferCounts, before.transferCounts)
  const moved = await detail(0, id)
  assert.equal(moved.participant, true)
  assert.equal(moved.my.transfer, true)
  await join(5, B)
  assert.equal(await attempt(detail(5, id)), null)
})
test('R04 来源改期、换地点后应重新征得同意', async () => {
  const { B, id } = await ready()
  await event(3, B, 'change', {
    place: '图书馆',
    deadline: time(230),
    start: time(300),
    end: time(350),
  })
  const out = await attempt(launch(id))
  assert.ok(!out, '来源已换到图书馆，仍按田径场方案启用并转走了成员')
})
test('R05 原活动关闭合办开关后，旧方案不能直接启用', async () => {
  const { B, id } = await ready()
  const n = notice(B)
  await act(3, 'notice.update', { id: B, version: n.version, draft: { ...n, merge: false } })
  assert.equal(notice(B).merge, false)
  assert.ok(!(await attempt(launch(id))), '来源关闭合办后仍然启用成功')
})
test('R06 新场逐人保留本人原报名来源', async () => {
  const { A, B, id } = await ready()
  const { id: N } = await launch(id)
  const entry = notice(N).entries.find((e) => e.userId === user(0))
  assert.ok(
    entry.source.includes(A) && !entry.source.includes(B),
    '只报甲的成员被标记为同时来自甲、乙'
  )
})
test('R07 原场名单变化后版本须递增，旧版操作不能覆盖新状态', async () => {
  const { A, id } = await ready()
  const version = notice(A).version
  await launch(id)
  const updated = notice(A).version
  const oldAction = await attempt(act(2, 'event.cancel', { id: A, version }))
  assert.ok(
    updated > version && !oldAction,
    '版本 ' + version + ' → ' + updated + '，旧版取消操作 ' + (oldAction ? '成功' : '被拒')
  )
})
test('R08 退出原场再报名不应沿用上一次报名的转场同意', async () => {
  const { A, id } = await ready()
  await event(0, A, 'leave')
  now = time(1)
  await join(0, A)
  const out = await attempt(launch(id))
  assert.ok(!out || !ids(notice(out.id)).includes(user(0)), '重报后未重新表态，仍被转走')
})
test('R09 未参与的圈内成员不得从重复启用接口取得结果', async () => {
  const { A, id } = await ready()
  const { id: N } = await launch(id)
  assert.equal(await attempt(detail(5, id)), null)
  assert.ok(!(await attempt(launch(id, 5))), '读取详情被拒，启用接口仍返回了新场ID')
  for (const i of [0, 4]) await event(i, N, 'confirm')
  await join(5, A)
  await assert.rejects(detail(5, id), { code: 'DENIED' })
  await assert.rejects(launch(id, 5), { code: 'DENIED' })
})
test('R10 双方无人报名时不能声称可补齐全部缺额', async () => {
  const { A } = await pair()
  const {
    candidates: [c],
  } = await act(2, 'merge.candidates', { noticeId: A })
  assert.equal(c.filled, 0)
  assert.ok(!c.reasons.some((r) => r.includes('可补齐')), c.reasons.join(' / '))
})
test('R11 从建议详情返回、下拉刷新后，应清除已提交的候选和勾选', async () => {
  const { A, B } = await pair()
  const p = await page(2, 'merge/index', { noticeId: A })
  p.pick(tap({ i: 0 }))
  await p.submit()
  await p.onShow()
  await p.onPullDownRefresh()
  const actual = (await act(2, 'merge.candidates', { noticeId: A })).candidates
  assert.equal(actual.length, 0)
  assert.ok(
    !p.data.candidates.some((c) => c.noticeId === B) && p.data.picked === 0,
    '服务端候选0，页面仍有' + p.data.candidates.length + '条且已选' + p.data.picked + '条'
  )
})
test('R12 已启用的原组合不应立即原样重复推荐', async () => {
  const { A, B, id } = await ready()
  const { id: N } = await launch(id)
  for (const i of [0, 4]) await event(i, N, 'confirm')
  assert.equal(merge(id).state, 'activated')
  const { candidates } = await act(2, 'merge.candidates', { noticeId: A })
  assert.ok(
    !candidates.some((c) => c.noticeId === B),
    '刚合办成功的甲乙在没有新增需求时立即又互相推荐'
  )
})
test('C08 三方共同合办，按最低人数启用、确认、核验、结案并生成个人记录', async () => {
  const { A, B } = await pair()
  const C = await create(1, '活动丙')
  for (const [i, n] of [
    [0, A],
    [4, B],
    [5, C],
  ])
    await join(i, n)
  const { id } = await act(2, 'merge.suggest', { noticeId: A, noticeIds: [B, C] })
  for (const i of [2, 3, 1]) await act(i, 'merge.reply', { id, decision: 'agree' })
  await act(2, 'merge.confirm', {
    id,
    title: '三场合办',
    venueLimit: 12,
    hostId: user(3),
    capacity: 3,
    start: time(120),
    end: time(180),
  })
  for (const i of [3, 1])
    await act(i, 'merge.review', { id, planId: merge(id).config.planId, decision: 'agree' })
  for (const i of [0, 4, 5]) await answer(i, id)
  const { id: N } = await launch(id, 3)
  for (const i of [0, 4, 5]) await event(i, N, 'confirm')
  assert.equal((await act(3, 'event.detail', { id: N })).ready, true)
  now = time(130)
  for (const i of [0, 4, 5]) await event(3, N, 'check', { userId: user(i), attendance: 'present' })
  now = time(181)
  await event(3, N, 'finish', { outcome: '正常结束' })
  for (const i of [0, 4, 5]) {
    const { items } = await act(i, 'record.list')
    assert.deepEqual(
      items.map((r) => [r.id, r.result]),
      [[N, 'present']]
    )
  }
})
test('C09 同一组重复提议和三场没有共同交集时均阻断', async () => {
  const { A, B } = await pair({}, { end: time(145) })
  const C = await create(1, '另一时段', { start: time(150) })
  assert.equal(await attempt(act(2, 'merge.suggest', { noticeId: A, noticeIds: [B, C] })), null)
  await propose(A, B)
  assert.equal(await attempt(propose(A, B)), null)
})
test('C10 原场下架后不可再启用', async () => {
  const { A, id } = await ready()
  await act(2, 'notice.state', { id: A, version: notice(A).version, state: 'hidden' })
  assert.equal(await attempt(launch(id)), null)
})
test('C11 原场取消后不可再启用', async () => {
  const { A, id } = await ready()
  await event(2, A, 'cancel')
  assert.equal(await attempt(launch(id)), null)
})
test('R13 转场后无人再次确认，到新场开始时不应只剩已启用的空场', async () => {
  const { A, B, id } = await ready()
  await event(0, A, 'confirm')
  await event(4, B, 'confirm')
  const { id: N } = await launch(id)
  now = time(121)
  const d = await detail(2, id)
  assert.equal(d.state, 'failed')
  assert.equal(notice(A).entries[0].confirmedAt, base)
  assert.equal(notice(B).entries[0].confirmedAt, base)
  assert.ok(
    d.state !== 'activated' || [A, B, N].some((x) => ids(notice(x)).length),
    '原先已有两人确认，新场无人二次确认。三场剩余人数 ' +
      [A, B, N].map((x) => ids(notice(x)).length).join('/') +
      '，合办仍显示 ' +
      d.stateLabel
  )
})
test('R14 新场名额不得低于所有必需岗位数之和', async () => {
  const { A, B } = await pair(
    { roles: [{ name: '领队', minimum: 2, skill: '' }] },
    { roles: [{ name: '后勤', minimum: 1, skill: '' }] }
  )
  const id = await attempt(agree(A, B, 2))
  assert.ok(!id, '2 个名额却要求至少 2 名领队和 1 名后勤，方案仍进入征集')
})
test('R15 同名岗位的不同技能条件不能被静默丢弃', async () => {
  const { A, B } = await pair(
    { roles: [{ name: '讲师', minimum: 1, skill: '英语' }] },
    { roles: [{ name: '讲师', minimum: 1, skill: '日语' }] }
  )
  const { candidates } = await act(2, 'merge.candidates', { noticeId: A })
  const c = candidates.find((x) => x.noticeId === B)
  if (!c) return
  const skills = c.roles.map((r) => r.skill).join(',')
  assert.ok(skills.includes('英语') && skills.includes('日语'), '汇总后技能条件只剩 ' + skills)
})
test('R16 转场意愿不能隐藏同一人已在其他圈子新发起的重叠活动', async () => {
  const { A, B } = await pair()
  await join(1, A)
  await join(0, B)
  const id = await agree(A, B)
  await answer(1, id)
  await answer(0, id)
  await act(
    1,
    'notice.create',
    {
      draft: {
        ...notice(B),
        title: '在社区新发起的活动',
        area: '邻里中心',
        place: '活动室',
        merge: false,
      },
    },
    { orgId: 'org02' }
  )
  const out = await attempt(launch(id))
  if (!out || !ids(notice(out.id)).includes(user(1))) return
  const newEvent = await act(1, 'event.detail', { id: out.id })
  assert.ok(!newEvent.conflict, '启用时分给同意者一个普通活动接口判为时间冲突的正式名额')
})
test('R17 候选阶段只看匿名摘要，在协商阶段前不展示对方发起人姓名', async () => {
  const { A } = await pair()
  const p = await page(2, 'merge/index', { noticeId: A })
  assert.ok(
    !p.data.candidates[0].ownerName || p.data.candidates[0].ownerName !== demo.users[3].name,
    '候选阶段直接展示了对方姓名'
  )
})
test('R18 多方同意合办后，最终细节应共同确认', async () => {
  const { A, B } = await pair()
  await join(0, A)
  const id = await agree(A, B, 2, false)
  const d = await detail(3, id)
  assert.equal(d.state, 'review')
  assert.ok(!d.reasons.some((text) => text.includes('待核对')))
  await assert.rejects(answer(0, id), /共同确认/)
  await assert.rejects(launch(id), /共同确认/)
  assert.ok(d.state !== 'transferring', '另一方未确认最终名额和主办人，已开始征集转场意愿')
})
test('R19 超时后尝试写入时是否按日志将状态存为 expired', async () => {
  const { A, B } = await pair()
  const { id } = await propose(A, B)
  now = time(1441)
  await attempt(act(3, 'merge.reply', { id, decision: 'agree' }))
  const d = await detail(3, id)
  assert.equal(merge(id).state, 'expired', '界面 ' + d.state + '，缓存 ' + merge(id).state)
})
test('R20 一方发起人已被暂停圈子权限，不应再用其原同意直接转走成员', async () => {
  const { id } = await ready()
  const { memberId, version } = state().members.find(
    (m) => m.orgId === 'org01' && m.userId === user(3)
  )
  await act(1, 'org.decide', { memberId, version, decision: 'block', reason: '测试暂停权限' })
  await assert.rejects(detail(3, id), { code: 'DENIED' })
  assert.ok(!(await attempt(launch(id))), '原发起人已无查看权限，仍以原同意完成启用')
})

// 新流程额外验收
test('页面串联：双方回复、选另一位主办、调时间、二次确认、成员改选与正式成行', async () => {
  wx.hideShareMenu = () => {}
  global.Page = (d) => {
    definitions['notice/detail'] = d
  }
  require('../miniprogram/pages/notice/detail')
  const { A, B } = await pair()
  await join(0, A)
  await join(4, B)
  const { id } = await propose(A, B)
  const open = (i) => page(i, 'merge/detail', { id })
  const yes = tap({ decision: 'agree' })
  for (const i of [2, 3]) {
    const p = await open(i)
    assert.ok(p.data.m.canReply)
    await p.reply(yes)
    p.onUnload()
  }
  const p = await open(2)
  assert.ok(p.data.m.canConfirm)
  p.pickHost(tap({ id: user(3) }))
  p.pick({ ...tap({ i: 0, field: 'time' }), detail: { value: '11:10' } })
  p.input({ ...tap({ key: 'venueLimit' }), detail: { value: '4' } })
  await p.confirm()
  assert.equal(p.data.m.state, 'review')
  assert.equal(p.data.m.start, time(130))
  assert.equal(p.data.m.config.hostId, user(3))
  p.onUnload()
  const q = await open(3)
  assert.ok(q.data.m.canReview)
  await q.review(yes)
  assert.equal(q.data.m.state, 'transferring')
  assert.equal(q.data.m.canActivate, false)
  for (const i of [0, 4]) {
    const r = await open(i)
    await r.transfer(tap({ decision: 'no' }))
    assert.equal(r.data.m.my.transfer, false)
    await r.transfer(tap({ decision: 'yes' }))
    assert.equal(r.data.m.my.transfer, true)
    r.onUnload()
  }
  demo.switchUser(3)
  await q.onPullDownRefresh()
  assert.ok(q.data.m.canActivate)
  await q.activate()
  assert.equal(q.data.m.state, 'confirming')
  const N = q.data.m.newId
  for (const i of [0, 4]) {
    const r = await page(i, 'notice/detail', { id: N })
    assert.equal(r.data.item.action, 'confirm')
    assert.equal(r.data.item.conflict, false)
    await r.act(tap({ op: 'confirm' }))
    assert.ok(r.data.item.entry.confirmedAt)
    r.onUnload()
  }
  demo.switchUser(3)
  await q.onShow()
  assert.equal(q.data.m.state, 'activated')
  assert.equal(q.data.m.confirmed, 2)
  assert.equal(await attempt(launch(id, 2)), null)
  assert.equal((await launch(id, 3)).id, N)
  q.onUnload()
})
test('二次确认超时时达标者转入，其他成员保留原确认时间', async () => {
  const { id, A, B } = await ready(3)
  await join(1, A)
  await event(1, A, 'confirm')
  await answer(1, id)
  const old = structuredClone(notice(A).entries[1])
  const { id: N } = await launch(id)
  await event(0, N, 'confirm')
  assert.equal((await act(0, 'notice.detail', { id: N })).place, notice(N).place)
  assert.equal((await act(1, 'notice.detail', { id: N })).place, '')
  await event(4, N, 'confirm')
  assert.equal(merge(id).state, 'confirming')
  now = merge(id).expiresAt
  assert.ok(now < notice(A).deadline)
  assert.equal((await detail(2, id)).state, 'activated')
  assert.deepEqual(notice(A).entries, [old])
  assert.deepEqual(ids(notice(B)), [])
  assert.deepEqual(ids(notice(N)), [user(0), user(4)])
  assert.equal((await act(0, 'notice.detail', { id: A })).place, '')
  assert.equal((await act(1, 'notice.detail', { id: A })).place, notice(A).place)
  assert.equal((await act(1, 'notice.detail', { id: N })).place, '')
  assert.equal(merge(id).holds, undefined)
})
test('退出新场立即恢复原报名，剩余人数不足时整体回退，允许原场再确认', async () => {
  const { id, A, B } = await ready(3)
  await join(1, A)
  await answer(1, id)
  const old = snapshot()
  const { id: N } = await launch(id)
  await event(1, N, 'leave')
  assert.equal(merge(id).state, 'confirming')
  assert.deepEqual(ids(notice(A)), [user(1)])
  await event(1, A, 'confirm')
  await event(0, N, 'leave')
  assert.equal(merge(id).state, 'failed')
  assert.equal(notice(N).state, 'cancelled')
  assert.deepEqual(ids(notice(A)), [user(0), user(1)])
  assert.ok(notice(A).entries[1].confirmedAt)
  assert.deepEqual(notice(B).entries, old.find((n) => n.id === B).entries)
})
for (const method of ['merge.cancel', 'event.cancel', '暂停另一方发起人'])
  test('转场中止恢复原场和名额 · ' + method, async () => {
    const { id, A, B } = await ready()
    await event(0, A, 'confirm')
    const entries = [notice(A).entries, notice(B).entries]
    const { id: N } = await launch(id)
    await event(4, N, 'confirm')
    assert.equal(await attempt(event(2, A, 'cancel')), null)
    assert.equal(await attempt(join(1, A)), null)
    assert.equal(await attempt(join(1, N)), null)
    if (method === 'merge.cancel') await act(2, 'merge.cancel', { id })
    else if (method === 'event.cancel') await event(2, N, 'cancel')
    else {
      const { memberId, version } = state().members.find(
        (m) => m.orgId === 'org01' && m.userId === user(3)
      )
      await act(1, 'org.decide', { memberId, version, decision: 'block', reason: '测试暂停权限' })
    }
    assert.equal(merge(id).state, 'failed')
    assert.match(merge(id).result, method === '暂停另一方发起人' ? /权限/ : /取消/)
    assert.deepEqual([notice(A).entries, notice(B).entries], entries)
    assert.equal(notice(N).state, 'cancelled')
    assert.ok(!notice(A).mergeLock && !notice(B).mergeLock)
  })
test('拒绝过期方案与重复表态，记录最终拒绝人', async () => {
  const { A, B } = await pair()
  const id = await agree(A, B, 2, false)
  const review = (i, planId) => act(i, 'merge.review', { id, decision: 'reject', planId })
  await assert.rejects(review(3, 'old'), { code: 'STALE' })
  const plan = merge(id).config.planId
  assert.equal(await attempt(review(2, plan)), null)
  assert.equal(await attempt(review(1, plan)), null)
  await review(3, plan)
  const d = await detail(2, id)
  assert.equal(d.state, 'rejected')
  assert.ok(d.consents.find((o) => o.userId === user(3)).rejected)
})
test('资源、时长、真实场地上限以及最低人数约束在推荐和提交时均校验', async () => {
  const { A, B } = await pair(
    { minMinutes: 45, requires: '球， 水', provides: '水', venueLimit: 5 },
    { provides: '球', venueLimit: 6 }
  )
  await create(3, '太短', { start: time(150), provides: '球' })
  await create(3, '缺球', { provides: '水' })
  await assert.rejects(create(3, '过小', { venueLimit: 3 }), /场地/)
  const res = await act(2, 'merge.candidates', { noticeId: A })
  assert.deepEqual(
    res.candidates.map((x) => x.noticeId),
    [B]
  )
  assert.equal(res.candidates[0].capacity, 5)
  const { id } = await propose(A, B)
  for (const i of [2, 3]) await act(i, 'merge.reply', { id, decision: 'agree' })
  const submit = (fields) =>
    act(2, 'merge.confirm', {
      id,
      title: '新场',
      hostId: user(2),
      start: time(120),
      end: time(180),
      minimum: 1,
      capacity: 4,
      venueLimit: 5,
      ...fields,
    })
  for (const fields of [
    { end: time(160) },
    { minimum: 0 },
    { venueLimit: 0 },
    { venueLimit: 3 },
    { venueLimit: 6 },
    { capacity: 6 },
  ])
    await assert.rejects(submit(fields), { code: 'INVALID' })
  await submit({ minimum: 1 })
  assert.equal(merge(id).config.minimum, 1)
})
test('旧协商缺少快照会失效，既有已启用记录仍可读取，旧组合有新增报名后恢复推荐', async () => {
  const { id, A, B } = await ready()
  const { id: N } = await launch(id)
  await event(0, N, 'confirm')
  await event(4, N, 'confirm')
  const m = merge(id)
  delete m.after
  delete m.approvals
  delete m.requires
  delete m.provides
  delete m.config.planId
  assert.equal((await detail(2, id)).state, 'activated')
  assert.equal((await detail(2, id)).legacy, true)
  const matches = async () =>
    (await act(2, 'merge.candidates', { noticeId: A })).candidates.some((x) => x.noticeId === B)
  assert.equal(await matches(), false)
  now = time(1)
  await join(1, A)
  assert.equal(await matches(), true)
  const next = await propose(A, B)
  delete merge(next.id).sources[0].terms
  assert.equal((await detail(2, next.id)).state, 'invalid')
  assert.deepEqual(ids(notice(A)), [user(1)])
  assert.equal(notice(N).entries.length, 2)
})
test('候补在确认窗口期间不递补，转场成功后才收到原场名额邀请', async () => {
  const { A, B } = await pair({ capacity: 1 })
  await join(0, A)
  await join(1, A)
  await join(4, B)
  const id = await agree(A, B)
  for (const i of [0, 4]) await answer(i, id)
  const { id: N } = await launch(id)
  assert.ok(!notice(A).entries[0].inviteUntil)
  await event(0, N, 'confirm')
  await event(4, N, 'confirm')
  assert.ok(notice(A).entries[0].inviteUntil)
  await event(1, A, 'accept')
  assert.ok(notice(A).entries[0].confirmedAt)
  assert.ok(!(await act(2, 'event.detail', { id: N })).conflict)
})
test('人数够但关键岗位没有二次确认时，全部回退并保留岗位', async () => {
  const { A, B } = await pair({ roles: [{ name: '领队', minimum: 1, skill: '急救' }] })
  await join(0, A, '领队')
  await join(1, B)
  await join(4, B)
  await event(0, A, 'confirm')
  const id = await agree(A, B, 3)
  for (const i of [0, 1, 4]) await answer(i, id)
  const { id: N } = await launch(id)
  await event(1, N, 'confirm')
  await event(4, N, 'confirm')
  now = merge(id).expiresAt
  assert.equal((await detail(2, id)).state, 'failed')
  assert.match(merge(id).result, /必要岗位确认不足/)
  assert.equal(notice(A).entries[0].role, '领队')
  assert.equal(notice(A).entries[0].confirmedAt, base)
  assert.equal(notice(B).entries.length, 2)
  assert.equal(notice(N).state, 'cancelled')
})
test('临近原场截止，给原报名留出一半时间，失败回退后仍可确认', async () => {
  const { id, A } = await ready()
  now = time(54)
  await launch(id)
  assert.equal(merge(id).expiresAt, time(57))
  now = time(58)
  await detail(2, id)
  await event(0, A, 'confirm')
  assert.equal(notice(A).entries[0].confirmedAt, now)
})
test('发布表单保存场地、资源与最短时长，切到临时求助不允许合办', async () => {
  global.Page = (d) => {
    definitions['notice/edit'] = d
  }
  require('../miniprogram/pages/notice/edit')
  wx.hideKeyboard = () => {}
  wx.redirectTo = () => {}
  demo.switchUser(2)
  const def = definitions['notice/edit']
  for (const kind of [0, 1]) {
    const p = {
      ...def,
      data: structuredClone(def.data),
      setData(fields) {
        Object.assign(this.data, fields)
      },
    }
    await p.onLoad({})
    const { split } = require('../miniprogram/pages/event/common')
    p.setData({ times: [60, 120, 180].map((t) => split(time(t))) })
    for (const [key, value] of Object.entries({
      title: '表单' + kind,
      description: '说明',
      place: '球场',
      merge: true,
      venueLimit: '8',
      minMinutes: '20',
      requires: '球，水',
      provides: '球',
    })) {
      p.input({ ...tap({ key }), detail: { value } })
    }
    p.kind(tap({ i: kind }))
    await p.submit()
    assert.ok(p.saved)
    const n = state().notices.find((n) => n.title === '表单' + kind)
    assert.equal(n.merge, !kind)
    assert.equal((await act(2, 'notice.detail', { id: n.id })).canMerge, !kind)
    if (!kind) {
      assert.equal(n.venueLimit, 8)
      assert.equal(n.minMinutes, 20)
      assert.equal(n.requires, '球、水')
      assert.equal(n.provides, '球')
    }
  }
})
test('无实测容量时，提交最终方案必须先填写场地上限', async () => {
  const { A, B } = await pair()
  const { id } = await propose(A, B)
  for (const i of [2, 3]) await act(i, 'merge.reply', { id, decision: 'agree' })
  await assert.rejects(
    act(2, 'merge.confirm', {
      id,
      title: '新场',
      hostId: user(2),
      capacity: 3,
      start: time(120),
      end: time(180),
    }),
    /场地/
  )
  assert.equal(merge(id).state, 'agreed')
  assert.equal(merge(id).config, null)
})

async function trio() {
  const ids = []
  for (const i of [2, 3, 1]) ids.push(await create(i, '篮球约球', { minimum: 3, venueLimit: 8 }))
  for (const [index, id] of ids.entries()) await join([0, 4, 5][index], id)
  const active = state().merges.filter((m) => m.state === 'pending')
  assert.equal(active.length, 1)
  assert.equal(active[0].sources.length, 3)
  return { id: active[0].id, ids }
}
test('正式报名凑齐三场时只保留一个有效建议，匿名通知三人，草稿按合办门槛预填', async (t) => {
  // 全文检查匿名性时，随机单号也可能恰含账号短串（如 u04）。仅为本例固定可复现的单号序列。
  let serial = 0
  t.mock.method(Math, 'random', () => ++serial / 65536)
  const { id, ids } = await trio()
  const before = snapshot()
  assert.equal(state().messages.filter((m) => m.eventKey === 'recommend:' + id).length, 3)
  const first = await detail(2, id)
  assert.equal(first.benefit.gain, 3)
  assert.equal(new Set(first.consents.map((x) => x.userId)).size, 3)
  assert.ok(!JSON.stringify(first).includes(user(3)))
  assert.equal(first.sources.filter((x) => x.ownerId).length, 1)
  await assert.rejects(detail(0, id))
  await event(0, ids[0], 'confirm')
  assert.equal(state().merges.filter((m) => m.state === 'pending').length, 1)
  for (const i of [2, 3, 1]) await act(i, 'merge.reply', { id, decision: 'agree' })
  const p = await page(2, 'merge/detail', { id })
  assert.equal(p.data.minimum, '3')
  assert.equal(p.data.capacity, '3')
  assert.deepEqual(
    snapshot().map((x) => x.minimum),
    before.map((x) => x.minimum)
  )
  p.onUnload()
})

async function approveTrio() {
  const { id, ids } = await trio()
  for (const i of [2, 3, 1]) await act(i, 'merge.reply', { id, decision: 'agree' })
  const p = await page(2, 'merge/detail', { id })
  await p.confirm()
  const planId = merge(id).config.planId
  p.onUnload()
  await act(3, 'merge.review', { id, planId, decision: 'agree' })
  assert.equal(merge(id).state, 'review')
  assert.equal(await attempt(answer(0, id)), null)
  await act(1, 'merge.review', { id, planId, decision: 'agree' })
  assert.equal(merge(id).state, 'transferring')
  return { id, ids, planId }
}
test('三场已有三人报名但只有一人愿意转场，成员页不能宣称意向已达标', async () => {
  const { id } = await approveTrio()
  await answer(0, id)
  const d = await detail(0, id)
  assert.equal(d.distinctIntentions, 3)
  assert.equal(d.transferYes, 1)
  assert.equal(d.transferCounts.undecided, 2)
  assert.equal(d.confirmed, 0)
  assert.doesNotMatch(d.reasons.join(' '), /意向人数达标/)
  assert.match(d.reasons.join(' '), /原场报名/)
  assert.equal((await detail(2, id)).canActivate, false)
})
test('自动三场检查同一方案、原报名凭证、二次确认和履约提示可见范围', async () => {
  const { id, ids, planId } = await approveTrio()
  const p = await page(0, 'merge/detail', { id })
  assert.equal(p.data.m.risk, null)
  const ticket = p.data.m.my.ticket
  assert.ok(ticket)
  await assert.rejects(act(0, 'merge.transfer', { id, decision: true, ticket, planId: 'old' }), {
    code: 'STALE',
  })
  await event(0, ids[0], 'leave')
  await join(0, ids[0])
  await assert.rejects(act(0, 'merge.transfer', { id, decision: true, ticket, planId }), {
    code: 'STALE',
  })
  await p.onShow()
  await p.transfer(tap({ decision: 'yes' }))
  p.onUnload()
  const d = await detail(2, id)
  assert.equal(d.risk.count, 1)
  assert.equal(d.risk.available, false)
  for (const i of [4, 5]) await answer(i, id)
  await assert.rejects(act(2, 'merge.activate', { id, planId: 'obsolete' }), { code: 'STALE' })
  const { id: n } = await act(2, 'merge.activate', { id, planId })
  for (const i of [0, 4]) await event(i, n, 'confirm')
  assert.equal(merge(id).state, 'confirming')
  await event(5, n, 'confirm')
  assert.equal(merge(id).state, 'activated')
  assert.deepEqual(
    notice(n)
      .entries.map((e) => e.source[0])
      .sort(),
    ids.sort()
  )
})
test('三场有一人未确认而超时，完整恢复三份报名与原确认时间', async () => {
  const { id, ids } = await approveTrio()
  await event(0, ids[0], 'confirm')
  const entries = structuredClone(ids.map((n) => notice(n).entries))
  for (const i of [0, 4, 5]) await answer(i, id)
  const { id: n } = await launch(id)
  for (const i of [0, 4]) await event(i, n, 'confirm')
  now = merge(id).expiresAt
  const d = await detail(2, id)
  assert.equal(d.state, 'failed')
  assert.equal(d.restored, 3)
  assert.match(d.result, /确认截止.*2 人.*最低 3 人/)
  assert.deepEqual(
    ids.map((x) => notice(x).entries),
    entries
  )
  assert.equal(notice(n).state, 'cancelled')
  for (const x of ids) assert.ok(!notice(x).mergeLock)
})
test('已同意的负责人可在转场前撤回，普通成员不能代为撤回', async () => {
  const { id } = await approveTrio()
  const before = snapshot()
  assert.equal(await attempt(act(0, 'merge.withdraw', { id })), null)
  const p = await page(3, 'merge/detail', { id })
  assert.ok(p.data.m.canWithdraw)
  await p.withdraw()
  assert.equal(p.data.m.state, 'cancelled')
  p.onUnload()
  assert.deepEqual(snapshot(), before)
  assert.equal(await attempt(answer(4, id)), null)
})
test('同一来源只进入一份已同意方案，旧建议无法再确认或手动绕过', async () => {
  const a = await create(2, '篮球约球')
  const b = await create(3, '篮球约球')
  const c = await create(1, '篮球约球')
  const { id } = await propose(a, b)
  const { id: other } = await propose(a, c)
  for (const i of [2, 3]) await act(i, 'merge.reply', { id, decision: 'agree' })
  assert.equal(merge(other).state, 'invalid')
  assert.equal(await attempt(act(1, 'merge.reply', { id: other, decision: 'agree' })), null)
  assert.equal(await attempt(propose(a, c)), null)
})
test('有人已经回复时不替换原建议，拒绝的活动对不能通过第三场重新自动聚合', async () => {
  const [a, b, c] = await Promise.all([2, 3, 1].map((i) => create(i, '篮球约球', { minimum: 3 })))
  const { id } = await propose(a, b)
  await act(2, 'merge.reply', { id, decision: 'agree' })
  for (const [i, n] of [
    [0, a],
    [4, b],
    [5, c],
  ])
    await join(i, n)
  assert.equal(merge(id).state, 'pending')
  await act(3, 'merge.reply', { id, decision: 'reject' })
  await event(5, c, 'confirm')
  assert.ok(!state().merges.some((m) => m.sources.length > 2))
})

test('真实结案和申诉更正会改变合办风险汇总，不改变报名资格', async () => {
  const history = []
  for (let i = 0; i < 3; i++) {
    const offset = i * 240
    const id = await create(2, '篮球训练', {
      start: time(120 + offset),
      end: time(180 + offset),
      deadline: time(90 + offset),
      merge: false,
    })
    history.push(id)
    for (const who of [0, 4, 5]) {
      await join(who, id)
      await event(who, id, 'confirm')
    }
    now = time(181 + offset)
    for (const who of [0, 4, 5])
      await event(2, id, 'check', {
        userId: user(who),
        attendance: who === 0 ? 'absent' : 'present',
      })
    await event(2, id, 'finish', { outcome: '已结束' })
  }
  const patch = { start: time(800), end: time(880), deadline: time(790), minimum: 2 }
  const a = await create(2, '篮球约球', patch)
  const b = await create(3, '篮球约球', patch)
  await join(0, a)
  await join(4, b)
  const { id } = await propose(a, b)
  const risk = async () => (await detail(2, id)).risk
  const original = await risk()
  assert.equal(original.samples, 9)
  assert.equal(original.expected, 1.3)
  assert.match(original.hint, /准备候补/)
  const { id: appeal } = await act(0, 'appeal.create', {
    eventId: history[0],
    reason: '请复核到场情况',
  })
  assert.equal((await risk()).samples, 8)
  const reviewer = state().appeals[0].reviewerId
  await act(
    demo.users.findIndex((u) => u.userId === reviewer),
    'appeal.decide',
    { id: appeal, decision: 'correct', reason: '已核实' }
  )
  const updated = await risk()
  assert.equal(updated.samples, 9)
  assert.ok(updated.expected > original.expected)
  assert.equal(notice(a).entries[0].userId, user(0))
})
test('五场分别提供必要资源时自动通知五位负责人，每人仅一封有效邀请', async () => {
  const tools = ['球', '球网', '背心', '哨子', '记分板']
  const hosts = [2, 3, 1, 0, 4]
  for (const [i, host] of hosts.entries())
    await create(host, '篮球约球', {
      requires: tools.join('、'),
      provides: tools[i],
    })
  assert.equal(state().merges.length, 1)
  const m = state().merges[0]
  assert.equal(m.sources.length, 5)
  const mail = state().messages.filter((x) => x.eventKey === 'recommend:' + m.id)
  assert.deepEqual(mail.map((x) => x.recipientId).sort(), hosts.map(user).sort())
  for (const i of hosts) assert.equal((await detail(i, m.id)).canReply, true)
  await act(4, 'merge.reply', { id: m.id, decision: 'reject' })
  assert.equal(merge(m.id).state, 'rejected')
  assert.equal(await attempt(act(2, 'merge.reply', { id: m.id, decision: 'agree' })), null)
})
