const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { request, demo } = require('../miniprogram/services/api')
const { call: notice } = require('../miniprogram/pages/notice/common')

const cache = new Map()
const app = { globalData: { orgId: 'org01' } }
const key = 'circle.identity.demo.v1'
const real = Date.now
const minute = 60000
const base = +new Date(2029, 1, 11, 9)
let now

global.getApp = () => app
global.wx = {
  getStorageSync: (k) => structuredClone(cache.get(k)),
  setStorageSync: (k, v) => cache.set(k, structuredClone(v)),
  removeStorageSync: (k) => cache.delete(k),
  stopPullDownRefresh() {},
  hideKeyboard() {},
  showToast() {},
  showModal(o) {
    if (o.success) o.success({ confirm: true })
  },
}
const as = (i) => demo.switchUser(i)

async function enableMerge() {
  as(1)
  const { rule, activeVersion } = await request('rule.get')
  const draft = { ...rule, allowMerge: true }
  const preview = await request('rule.preview', { draft, version: activeVersion })
  assert.deepEqual(preview.issues, [])
  await request('rule.activate', { version: activeVersion, previewId: preview.previewId })
}

async function joinOrg(i) {
  as(i)
  await request('org.apply', { method: 'invite', inviteCode: 'JL2026' })
}

async function create(owner, patch = {}) {
  as(owner)
  const res = await notice('create', {
    draft: {
      kind: 'event',
      category: '体育运动',
      title: '旧城三分队',
      description: '合办测试活动',
      area: '东区',
      place: '田径场',
      deadline: base + 60 * minute,
      start: base + 120 * minute,
      end: base + 180 * minute,
      capacity: 4,
      minimum: 1,
      roles: [],
      images: [],
      reward: '',
      waitlist: true,
      merge: true,
      ...patch,
    },
  })
  return res.id
}

async function joined(id, userIndex, role = '') {
  as(userIndex)
  const { version } = await notice('detail', { id })
  return notice('join', { id, version, role })
}

async function setupPair(patchA = {}, patchB = {}) {
  await enableMerge()
  await joinOrg(0)
  await joinOrg(4)
  const A = await create(2, { title: '篮球A', minimum: 2, capacity: 4, ...patchA })
  const B = await create(3, { title: '篮球B', minimum: 1, capacity: 3, ...patchB })
  return { A, B }
}

beforeEach(() => {
  now = base
  Date.now = () => now
  app.globalData.orgId = 'org01'
  cache.clear()
  as(2)
})
afterEach(() => {
  Date.now = real
})

test('候选只选同圈同类同地点且时段重合、明确允许合办的活动，并给出缺口与理由', async () => {
  await enableMerge()
  await joinOrg(0)
  await joinOrg(4)
  const A = await create(2, { title: '篮球A', minimum: 2, capacity: 4 })
  const B = await create(3, {
    title: '篮球B',
    minimum: 2,
    capacity: 5,
    start: base + 150 * minute,
    end: base + 210 * minute,
  })
  await create(3, { title: '英语C', category: '学习组队' })
  await create(3, { title: '篮球D', merge: false })
  await create(3, { title: '篮球E', place: '西区' })
  await create(3, {
    title: '篮球F',
    start: base + 300 * minute,
    end: base + 360 * minute,
    deadline: base + 200 * minute,
  })
  await joined(A, 0)
  await joined(A, 4)
  await joined(B, 1)
  as(2)
  const res = await request('merge.candidates', { noticeId: A })
  assert.deepEqual(
    res.candidates.map((c) => c.noticeId),
    [B]
  )
  const c = res.candidates[0]
  assert.equal(c.overlapMinutes, 30)
  assert.equal(c.distinct, 3)
  assert.equal(c.minimum, 4)
  assert.equal(c.gap, 1)
  assert.ok(c.reasons.some((r) => r.includes('仍缺 1 人')))
  assert.ok(c.reasons.some((r) => r.includes('重合 30 分钟')))
})

test('各方同意后确认细节，成员逐一转场，达标后启用且原场保留未转场成员', async () => {
  await enableMerge()
  await joinOrg(0)
  await joinOrg(4)
  const role = [{ name: '讲师', minimum: 1, skill: '' }]
  const A = await create(2, { title: '联合篮球A', minimum: 2, capacity: 4, roles: role })
  const B = await create(3, { title: '联合篮球B', minimum: 1, capacity: 3, roles: role })
  await joined(A, 0, '讲师')
  await joined(A, 4, '讲师')
  await joined(A, 1, '讲师')
  await joined(B, 5, '讲师')

  as(2)
  const res = await request('merge.suggest', { noticeId: A, noticeIds: [B] })
  const id = res.id
  let d = await request('merge.detail', { id })
  assert.equal(d.state, 'pending')
  assert.equal(d.canReply, true)
  assert.equal(d.canConfirm, false)
  assert.equal(d.roles[0].minimum, 2)

  // 非发起人不能回复
  as(0)
  await assert.rejects(request('merge.reply', { id, decision: 'agree' }), /发起人可以回复/)
  // 未全部同意前不能确认细节
  as(2)
  await assert.rejects(
    request('merge.confirm', {
      id,
      title: '周三晚联合篮球',
      hostId: 'u02',
      capacity: 5,
      start: base + 120 * minute,
      end: base + 180 * minute,
    }),
    /等待各方/
  )

  as(3)
  const r1 = await request('merge.reply', { id, decision: 'agree' })
  assert.equal(r1.state, 'pending')
  as(2)
  const r2 = await request('merge.reply', { id, decision: 'agree' })
  assert.equal(r2.state, 'agreed')
  d = await request('merge.detail', { id })
  assert.equal(d.canConfirm, true)

  // 名额低于合计最低人数应被拒绝
  await assert.rejects(
    request('merge.confirm', {
      id,
      title: '周三晚联合篮球',
      hostId: 'u02',
      capacity: 1,
      start: base + 120 * minute,
      end: base + 180 * minute,
    }),
    /不能低于/
  )
  await request('merge.confirm', {
    id,
    title: '周三晚联合篮球',
    hostId: 'u02',
    venueLimit: 8,
    capacity: 5,
    start: base + 120 * minute,
    end: base + 180 * minute,
  })
  as(3)
  const review = await request('merge.detail', { id })
  assert.equal(review.state, 'review')
  await request('merge.review', { id, planId: review.config.planId, decision: 'agree' })
  as(2)
  d = await request('merge.detail', { id })
  assert.equal(d.state, 'transferring')

  // 只有两名成员同意时仍缺 1 人
  as(0)
  await request('merge.transfer', { id, decision: true })
  as(4)
  await request('merge.transfer', { id, decision: true })
  as(2)
  await assert.rejects(request('merge.activate', { id }), /仍缺 1 人/)

  // 第三名成员同意后可启用
  as(5)
  await request('merge.transfer', { id, decision: true })
  as(2)
  const out = await request('merge.activate', { id })
  d = await request('merge.detail', { id })
  assert.equal(d.state, 'confirming')
  assert.equal(d.newId, out.id)
  assert.equal(d.transferCounts.yes, 3)
  assert.equal(d.distinctIntentions, 4)
  assert.equal(d.gap, 0)
  assert.equal(d.roles[0].got, 3)
  // 重复点击只返回同一新场次
  const again = await request('merge.activate', { id })
  assert.equal(again.id, out.id)
  assert.equal(again.already, true)

  // 新场次：确认人数从 0 开始，同意转场者进入并记录来源
  const nd = await notice('detail', { id: out.id })
  assert.equal(nd.session.confirmed, 0)
  assert.equal(nd.session.count, 3)
  assert.deepEqual(nd.session.roster.map((e) => e.userId).sort(), ['u03', 'u05', 'u06'])
  for (const e of nd.session.roster) {
    assert.ok(!e.confirmedAt)
    assert.deepEqual(e.source, [e.userId === 'u06' ? B : A])
  }
  for (const i of [0, 4, 5]) {
    as(i)
    const { version } = await notice('detail', { id: out.id })
    await request('event.confirm', { id: out.id, version })
  }
  as(2)
  assert.equal((await request('merge.detail', { id })).state, 'activated')
  assert.equal(nd.minimum, 3)
  assert.equal(nd.roles[0].minimum, 2)

  // 未转场的 u01 留在原场 A；B 中已转场的 u06 被移除
  const ad = await notice('detail', { id: A })
  assert.deepEqual(
    ad.entries.map((e) => e.userId),
    ['u01']
  )
  as(3)
  const bd = await notice('detail', { id: B })
  assert.deepEqual(bd.entries, [])
})

test('任一方拒绝则关闭建议，原场次与报名保持不变', async () => {
  const { A, B } = await setupPair()
  await joined(A, 0)
  await joined(B, 5)
  as(2)
  const { id } = await request('merge.suggest', { noticeId: A, noticeIds: [B] })
  const before = JSON.stringify(cache.get(key).notices)
  as(3)
  await request('merge.reply', { id, decision: 'reject' })
  as(2)
  const d = await request('merge.detail', { id })
  assert.equal(d.state, 'rejected')
  assert.equal(JSON.stringify(cache.get(key).notices), before)
  await assert.rejects(request('merge.reply', { id, decision: 'agree' }), /结束或已超时/)
})

test('协商超时后建议关闭，原场次保留', async () => {
  const { A, B } = await setupPair()
  await joined(A, 0)
  await joined(B, 5)
  as(2)
  const { id } = await request('merge.suggest', { noticeId: A, noticeIds: [B] })
  now += 86400000 + 1
  as(2)
  const d = await request('merge.detail', { id })
  assert.equal(d.state, 'expired')
  assert.equal(d.canReply, false)
  await assert.rejects(request('merge.reply', { id, decision: 'agree' }), /结束或已超时/)
  const a = cache.get(key).notices.find((n) => n.id === A)
  assert.equal(a.state, 'open')
})

test('非发起人不能发起或回复，非参与成员不能转场，未报名不能冒充', async () => {
  const { A, B } = await setupPair()
  await joined(A, 0)
  // 非发起人尝试对他人的活动发起合办
  as(3)
  await assert.rejects(request('merge.suggest', { noticeId: A, noticeIds: [B] }), /无权/)
  as(2)
  const { id } = await request('merge.suggest', { noticeId: A, noticeIds: [B] })
  // 没有正式报名的人不能转场/表态
  as(5)
  await assert.rejects(request('merge.transfer', { id, decision: true }), /不在征集|没有可转场/)
  as(4)
  await assert.rejects(request('merge.transfer', { id, decision: true }), /不在征集|没有可转场/)
})
