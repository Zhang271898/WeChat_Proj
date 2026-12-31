// 在项目根目录执行 node --test logs/merge-audit.cjs 。失败项表示当前实现没有满足该检查。
// 完全独立于微信开发者工具。仅模拟 wx 存储、时钟与页面交互，全部业务数据由现有接口产生。
const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { request, demo } = require('../wechat_code/miniprogram/services/api')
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
  require('../wechat_code/miniprogram/pages/' + name)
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
async function agree(A, B, capacity = 2) {
  const { id } = await propose(A, B)
  for (const i of [2, 3]) await act(i, 'merge.reply', { id, decision: 'agree' })
  await act(2, 'merge.confirm', {
    id,
    title: '新场',
    hostId: user(2),
    start: time(120),
    end: time(180),
    capacity,
  })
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
  const out = await attempt(launch(id))
  if (!out) return
  const n = notice(out.id)
  assert.ok(
    n.entries.filter((e) => !e.waiting).length <= n.capacity,
    '核定 ' + n.capacity + ' 人，实际转入 ' + n.entries.length + ' 人'
  )
})
test('R02 转场成员确认新场后，不能重新报名并确认同一时段的原场', async () => {
  const { A, id } = await ready()
  const { id: N } = await launch(id)
  await event(0, N, 'confirm')
  if (!(await attempt(join(0, A)))) return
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
  const { id } = await ready()
  await launch(id)
  assert.equal(await attempt(detail(5, id)), null)
  assert.ok(!(await attempt(launch(id, 5))), '读取详情被拒，启用接口仍返回了新场ID')
})
test('R10 双方无人报名时不能声称可补齐全部缺额', async () => {
  const { A } = await pair()
  const {
    candidates: [c],
  } = await act(2, 'merge.candidates', { noticeId: A })
  assert.ok(!c.reasons.some((r) => r.includes('可补齐原场次缺口合计 2 个')), c.reasons.join(' / '))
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
  await launch(id)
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
    hostId: user(3),
    capacity: 3,
    start: time(120),
    end: time(180),
  })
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
  const id = await agree(A, B)
  const d = await detail(3, id)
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
