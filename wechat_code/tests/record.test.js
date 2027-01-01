const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { request, demo } = require('../miniprogram/services/api')
const key = 'circle.identity.demo.v1',
  local = new Map()
const app = { globalData: { orgId: 'org01' } }
global.getApp = () => app
let now, answer, errors, removed, copied
const clock = Date.now
global.wx = {
  getStorageSync: (k) => structuredClone(local.get(k)),
  setStorageSync: (k, v) => local.set(k, structuredClone(v)),
  removeStorageSync: (k) => local.delete(k),
  hideShareMenu() {},
  stopPullDownRefresh() {},
  showToast() {},
  showModal(o) {
    if (o.success) o.success({ confirm: answer })
    else errors.push(o.content)
  },
  env: { USER_DATA_PATH: 'wxfile://data' },
  chooseMedia: async () => ({ tempFiles: [{ tempFilePath: 'temp', size: 340 }] }),
  getImageInfo: async () => ({ type: 'jpeg' }),
  getFileSystemManager: () => ({
    copyFileSync: (from, to) => copied.push(to),
    unlinkSync: (path) => removed.push(path),
  }),
}
const definitions = {}
for (const name of ['record', 'identity', 'notice/detail']) {
  global.Page = (p) => {
    definitions[name] = p
  }
  require('../miniprogram/pages/' + name + (name.includes('/') ? '' : '/index'))
}
async function open(query = {}, name = 'record') {
  const def = definitions[name]
  const p = {
    ...def,
    data: structuredClone(def.data),
    setData(d) {
      Object.assign(this.data, d)
    },
  }
  if (p.onLoad) p.onLoad(query)
  await p.onShow()
  return p
}
const as = (i) => demo.switchUser(i)
const tap = (dataset = {}, value) => ({ currentTarget: { dataset }, detail: { value } })
const store = () => local.get(key)
const records = () => request('record.list')
const event = async (id, action, p = {}) => {
  const info = await request('event.detail', { id })
  return request(action === 'join' ? 'notice.join' : 'event.' + action, {
    id,
    version: info.version,
    ...p,
  })
}
// 使用演示场次的真实报名、确认、核验、结案接口，推进测试时钟，不改电脑时间。
async function finish(host = 2, participant = 3, attendance = 'absent') {
  const id = { 1: 'sample-2', 2: 'sample-0', 3: 'sample-1' }[host]
  as(participant)
  const info = await request('event.detail', { id })
  await event(id, 'join', { role: host === 2 ? '讲师' : '' })
  await event(id, 'confirm')
  as(host)
  now = info.end
  await event(id, 'check', { userId: demo.users[participant].userId, attendance })
  await event(id, 'finish', { outcome: '已完成' })
  as(participant)
  return id
}
beforeEach(() => {
  local.clear()
  now = +new Date(2029, 2, 1, 8)
  Date.now = () => now
  answer = true
  errors = []
  removed = []
  copied = []
})
afterEach(() => {
  Date.now = clock
  assert.deepEqual(errors, [])
})
test('入圈权限、旧版数据兼容、只有结案后有记录，主持人和参与者分开统计', async () => {
  await assert.rejects(records(), { code: 'ORG_REQUIRED' })
  as(3)
  const p = await open()
  assert.equal(p.data.stats.rate, '—')
  const id = await finish()
  const old = store()
  old.profiles = old.profiles.filter((x) => x.userId !== 'u06')
  old.members = old.members.filter((x) => x.userId !== 'u06')
  await p.onPullDownRefresh()
  assert.equal(p.data.rows[0].id, id)
  assert.equal(p.data.stats.rate, '0%')
  assert.equal(store().members.filter((x) => x.userId === 'u06').length, 3)
  as(2)
  const host = await open({ record: id })
  assert.equal(host.data.stats.closed, 1)
  assert.equal(host.data.stats.rate, '—')
  assert.equal(host.data.rows[0].canAppeal, false)
  await assert.rejects(request('appeal.create', { eventId: id, reason: '不属于我' }), {
    code: 'NOT_FOUND',
  })
  as(1)
  assert.deepEqual((await records()).items, [])
  assert.deepEqual((await request('record.list', {}, { orgId: 'org02' })).items, [])
})
test('A1 独立复核不授予查看集合点的权限', async () => {
  const eventId = await finish()
  const n = store().notices.find((x) => x.id === eventId)
  n.place = '服务中心D711门'
  n.outcome = '已在' + n.place + '完成'
  await request('appeal.create', { eventId, reason: '请核对' + n.place })
  as(1)
  const data = await records()
  assert.equal(data.reviews.length, 1)
  assert.ok(!JSON.stringify(data).includes(n.place))
})
test('提交、凭证持久化、站内消息定位、改判、名单和统计更新，练习与本地记录隔离', async () => {
  const eventId = await finish()
  const p = await open({ record: eventId })
  assert.equal(p.data.expanded, eventId)
  p.edit(tap({ key: eventId }))
  await p.submit(tap())
  assert.match(errors.shift(), /请填写说明/)
  p.input(tap({}, '现场已签到'))
  await p.choose()
  p.remove()
  assert.equal(p.data.proof, null)
  await p.choose()
  await p.onShow()
  answer = false
  await p.submit(tap())
  assert.equal(copied.length, 0)
  answer = true
  await Promise.all([p.submit(tap()), p.submit(tap())])
  assert.equal(copied.length, 1)
  assert.equal(store().appeals.length, 1)
  assert.equal(p.data.rows[0].appeal.proof, copied[0])
  const fileId = store().appeals[0].fileId
  as(5)
  assert.deepEqual((await records()).reviews, [])
  await assert.rejects(request('file.view', { fileId }), { code: 'DENIED' })
  as(3)
  assert.equal(p.data.stats.pending, 1)
  assert.equal(p.data.stats.rate, '—')
  const id = store().appeals[0].id
  as(1)
  const admin = await open({}, 'identity')
  assert.equal(admin.data.messages[0].recordLink, '../record/index?review=' + id)
  const q = await open({ review: id })
  assert.equal(q.data.rows[0].appeal.proof, copied[0])
  assert.equal(q.data.expanded, id)
  q.edit(tap({ key: id }))
  q.input(tap({}, '签到表已核实'))
  await q.submit(tap({ decision: 'correct' }))
  assert.equal(q.data.filter, 1)
  assert.equal(q.data.waiting, 0)
  assert.equal(q.data.rows[0].result, 'present')
  assert.equal(store().fulfillments.length, 2)
  as(2)
  const n = await request('event.detail', { id: eventId })
  assert.equal(n.roster[0].attendance, 'present')
  assert.equal(n.present, 1)
  assert.doesNotMatch(JSON.stringify(n), /现场已签到|jl-appeal/)
  as(3)
  const member = await open({}, 'identity')
  assert.equal(member.data.messages[0].recordLink, '../record/index?record=' + eventId)
  await p.onShow()
  assert.equal(p.data.stats.rate, '100%')
  assert.equal(p.data.rows[0].appeal.original, '未到场')
  assert.equal(p.data.rows[0].appeal.feedback, '签到表已核实')
  assert.equal(p.data.rows[0].canAppeal, false)
  demo.reset()
  assert.deepEqual(removed, copied)
})
test('不接受跨圈、空理由、伪造身份、未授权材料、重复申诉和重复复核', async () => {
  const eventId = await finish(),
    payload = { eventId, reason: '待核对' }
  const send = (extra = {}) => request('appeal.create', { ...payload, ...extra })
  await assert.rejects(send({ reason: '  ' }), { code: 'INVALID' })
  await assert.rejects(send({ userId: 'u04' }), { code: 'INVALID' })
  await assert.rejects(send({ fileId: 'other' }), { code: 'INVALID' })
  const { id } = await send()
  await assert.rejects(send(), { code: 'STALE' })
  const decision = { id, decision: 'uphold', reason: '签到表没有记录' }
  const decide = (extra = {}) => request('appeal.decide', { ...decision, ...extra })
  await assert.rejects(decide(), { code: 'DENIED' })
  as(5)
  assert.equal((await records()).reviews.length, 0)
  await assert.rejects(decide(), { code: 'DENIED' })
  as(1)
  await assert.rejects(request('appeal.decide', decision, { orgId: 'org02' }), { code: 'DENIED' })
  await assert.rejects(decide({ decision: 'bad' }), { code: 'INVALID' })
  await assert.rejects(decide({ reason: '' }), { code: 'INVALID' })
  assert.equal((await decide()).result, 'absent')
  await assert.rejects(decide(), { code: 'STALE' })
  as(3)
  const p = await open()
  assert.equal(p.data.stats.rate, '0%')
  assert.equal(p.data.rows[0].progress, '维持原记录')
})
test('原管理员是发起人或申诉人时需要回避，只有备用管理员可复核', async () => {
  for (const [host, member] of [
    [1, 3],
    [3, 1], // 管理员在 sample-0 的时段已有其他圈的活动
  ]) {
    local.clear()
    const eventId = await finish(host, member)
    const { id } = await request('appeal.create', { eventId, reason: '请核查' })
    const decide = () => request('appeal.decide', { id, reason: '核实到场', decision: 'correct' })
    as(1)
    assert.equal((await records()).reviews.length, 0)
    await assert.rejects(decide(), { code: 'DENIED' })
    as(5)
    assert.equal((await records()).reviews.length, 1)
    await decide()
  }
})
test('独立练习可按类别和角色筛选、提交和改判，退出后本机存档完全不变', async () => {
  as(3)
  const p = await open(),
    before = structuredClone(store())
  await p.exercise()
  assert.equal(p.data.stats.rate, '67%')
  p.change(tap({}, 1))
  assert.equal(p.data.stats.rate, '50%')
  p.change(tap({ filter: 2 }))
  assert.equal(p.data.rows.length, 0)
  p.change(tap({ filter: 1 }))
  assert.equal(p.data.rows.length, 2)
  const key = p.data.rows[0].key
  p.expand(tap({ key }))
  p.edit(tap({ key }))
  await p.submit(tap())
  p.change(tap({ filter: 3 }))
  assert.equal(p.data.rows.length, 1)
  await p.change(tap({ mode: 'review' }))
  const review = p.data.rows[0].key
  p.expand(tap({ key: review }))
  p.edit(tap({ key: review }))
  await p.submit(tap({ decision: 'correct' }))
  await p.change(tap({ mode: 'mine' }))
  assert.equal(p.data.stats.present, 3)
  await p.exercise()
  assert.equal(p.data.rows.length, 0)
  assert.deepEqual(store(), before)
})
test('从结案详情进入履约，往返同一活动使用已有页面，避免页面栈不断加深', async () => {
  const id = await finish()
  const detail = await open({ id }, 'notice/detail')
  detail.route = 'pages/notice/detail'
  const p = await open({ record: id })
  p.route = 'pages/record/index'
  let stack = [detail],
    back = 0,
    url = ''
  global.getCurrentPages = () => stack
  wx.navigateBack = () => {
    back++
  }
  wx.navigateTo = (options) => {
    url = options.url
    options.complete()
  }
  detail.openRecord(tap({ url: detail.data.recordLink }))
  assert.equal(url, '../record/index?orgId=org01&record=' + id)
  stack = [detail, p]
  p.openActivity(tap({ id, url: p.data.rows[0].link }))
  assert.equal(back, 1)
  stack = [p]
  p.openActivity(tap({ id, url: p.data.rows[0].link }))
  assert.equal(url, '../notice/detail?id=' + id + '&orgId=org01')
  stack = [p, detail]
  detail.openRecord(tap({ url: detail.data.recordLink }))
  assert.equal(back, 2)
  detail.onUnload()
})
test('两个管理员都需回避时不允许自审，也不会产生无人处理的申诉', async () => {
  const eventId = await finish(1, 5)
  const info = await records()
  assert.equal(info.items[0].canAppeal, false)
  await assert.rejects(request('appeal.create', { eventId, reason: '核实' }), { code: 'DENIED' })
  assert.equal(store().appeals, undefined)
})
