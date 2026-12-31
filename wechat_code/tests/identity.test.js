// 在 wechat_code 下执行 node --test 即可。使用内存状态，绝不连接真实云数据库。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const root = '../cloudfunctions/collabApi/modules/identity/'
const { createState } = require(root + 'seed')
const { spec } = require(root + 'contract')
const { run, internal } = require(root + 'identity')
const admin = 'u01',
  user = 'u03'
const apply = { method: 'invite', inviteCode: 'ok' }
function setup() {
  let state = createState(admin, 1),
    seq = 0,
    now = 1700000000000
  const id = () => String(++seq).padStart(16, '0')
  const call = async (userId, action, payload = {}, extra = {}) => {
    const ctx = {
      userId,
      traceId: id(),
      now,
      id,
      fingerprint: (v) => v,
      invite: (org, c) => c === 'ok',
      verify: async (f, p) => p,
      view: async (p) => 'preview-' + p,
    }
    const input = { apiVersion: 'v1', action, payload, requestId: id(), ...extra }
    if (!spec[action]?.global) input.orgId = extra.orgId || 'org01'
    const out = await run(state, input, ctx)
    state = out.state
    return out.result
  }
  async function ok(...args) {
    const r = await call(...args)
    assert.equal(r.code, 'OK', JSON.stringify(r))
    return r.data
  }
  return {
    ok,
    call,
    read: () => state,
    advance: (ms) => {
      now += ms
    },
    tools: (uid) => internal(state, { userId: uid, now, id }, 'org01'),
  }
}

test('A05 搜索覆盖未加载的成员，限制圈子、分类和管理员权限', async () => {
  const { ok, call, read } = setup()
  const state = read()
  for (let i = 0; i < 25; i++) {
    const userId = 'member-' + i
    state.members.push({
      orgId: 'org01',
      memberId: 'm' + i,
      userId,
      status: 'active',
      role: 'member',
      createdAt: 100 - i,
      version: 1,
    })
  }
  state.profiles.push({ userId: 'member-24', name: '张小满' })
  const find = (keyword, status = 'active') => ok(admin, 'org.members', { status, keyword })
  assert.equal((await find(' 小满 ')).items[0].membership.userId, 'member-24')
  assert.equal((await find('MEMBER-24')).items.length, 1)
  assert.equal((await find('小满', 'pending')).items.length, 0)
  assert.equal(
    (await ok(admin, 'org.members', { keyword: '小满' }, { orgId: 'org02' })).items.length,
    0,
  )
  assert.equal((await call('member-24', 'org.members', { keyword: '小满' })).code, 'DENIED')
  assert.equal((await call(admin, 'org.members', { keyword: {} })).code, 'INVALID')
  const first = await find('member-')
  assert.equal(first.items.length, 20)
  const next = await ok(admin, 'org.members', { keyword: 'member-', cursor: first.nextCursor })
  assert.equal(next.items.length, 5)
})

test('A05 全部分类用同一个关键词查到四种状态，排除其他圈子', async () => {
  const { read, ok } = setup()
  const statuses = ['pending', 'active', 'rejected', 'blocked']
  for (const [i, status] of statuses.entries()) {
    const userId = 'search-' + i
    read().profiles.push({ userId, name: '小禾' + i })
    read().members.push({
      orgId: 'org01', memberId: 'm' + i, userId, status, role: 'member', createdAt: 10 - i, version: 1,
    })
  }
  read().members.push({ ...read().members.at(-1), orgId: 'org02', memberId: 'outside' })
  for (const keyword of ['小禾', 'SEARCH-']) {
    const result = await ok(admin, 'org.members', { keyword })
    assert.deepEqual(result.items.map((x) => x.membership.status), statuses)
  }
})

test('A01–A03 会话、分页、跨圈身份及请求参数', async () => {
  const { ok, call } = setup()
  assert.deepEqual((await ok(user, 'session.open')).memberships, [])
  assert.equal((await call('', 'session.open')).code, 'LOGIN_REQUIRED')
  assert.equal((await call(user, 'org.detail', {}, { apiVersion: 'v0' })).code, 'BAD_VERSION')
  assert.equal((await call(user, 'org.apply', { ...apply, userId: admin })).code, 'INVALID')
  assert.equal((await call(user, 'access.check')).code, 'NOT_FOUND')
  const first = await ok(user, 'org.list', { limit: 1 })
  assert.equal(first.items[0].orgId, 'org01')
  assert.equal((await ok(user, 'org.list', { cursor: first.nextCursor })).items.length, 2)
  assert.equal((await ok(user, 'org.list', { type: 'village' })).items.length, 1)
  await ok(user, 'org.apply', apply)
  assert.equal((await ok(user, 'org.detail')).membership.role, 'member')
  assert.equal((await ok(user, 'org.detail', {}, { orgId: 'org02' })).membership, undefined)
  assert.equal((await call(user, 'org.members')).code, 'DENIED')
})
test('A04 无效码限速，同一请求重试不新增成员或消息', async () => {
  const { call, ok, advance, read } = setup()
  const wrong = { ...apply, inviteCode: 'wrong' }
  for (let i = 0; i < 5; i++)
    assert.equal((await call(user, 'org.apply', wrong)).code, 'INVITE_INVALID')
  assert.equal((await call(user, 'org.apply', apply)).code, 'LIMIT')
  advance(600001)
  const options = { requestId: 'request-for-test-001' }
  const result = await ok(user, 'org.apply', apply, options)
  assert.deepEqual(await ok(user, 'org.apply', apply, options), result)
  assert.equal((await call(user, 'org.apply', wrong, options)).code, 'KEY_REUSED')
  assert.equal(read().messages.length, 1)
})
test('A05/A06 退回、重提、版本冲突、禁用和恢复', async () => {
  const { call, ok, read } = setup()
  const p = { method: 'review', statement: '我想参加志愿服务' }
  const { membership: m } = await ok(user, 'org.apply', p)
  const decide = (decision, version) => ({
    memberId: m.memberId,
    version,
    decision,
    reason: '测试理由',
  })
  assert.equal(
    (await ok(admin, 'org.members', { status: 'pending' })).items[0].statement,
    p.statement,
  )
  await ok(admin, 'org.decide', decide('reject', 1))
  assert.equal(
    (await ok(admin, 'org.members', { status: 'rejected' })).items[0].statement,
    undefined,
  )
  await ok(user, 'org.apply', p)
  assert.equal((await call(admin, 'org.decide', decide('approve', 1))).code, 'STALE')
  await ok(admin, 'org.decide', decide('approve', 3))
  await ok(admin, 'org.decide', decide('block', 4))
  assert.equal((await call(user, 'rule.get')).code, 'DENIED')
  assert.equal((await call(user, 'org.apply', apply)).code, 'DENIED')
  await ok(admin, 'org.decide', decide('restore', 5))
  assert.equal(read().outbox.length, 4)
  assert.equal((await ok(user, 'rule.get')).activeVersion, 1)
  assert.equal(
    (await call(admin, 'org.decide', { ...decide('block', 1), memberId: 'admin-org01' })).code,
    'DENIED',
  )
})
test('A07–A09 消息接收人隔离及提醒偏好', async () => {
  const { call, ok, tools } = setup()
  await ok(user, 'org.apply', apply)
  const notify = {
    kind: 'event',
    recipientId: user,
    targetId: 'e01',
    title: '活动更新',
    eventKey: 'once',
  }
  tools(admin).notify(notify)
  tools(admin).notify(notify)
  const list = await ok(user, 'inbox.list')
  assert.equal(list.items.length, 2)
  const p = { messageId: list.items[0].messageId }
  assert.equal((await call(admin, 'inbox.read', p)).code, 'NOT_FOUND')
  await ok(user, 'inbox.read', p)
  await ok(user, 'inbox.preference', { kind: 'event', enabled: true })
  const state = await ok(user, 'inbox.list', { unreadOnly: true })
  assert.equal(state.preferences[0].enabled, true)
  assert.equal(state.items.length, 1)
})
test('A10–A12 预览、过期、启用、历史快照和回退', async () => {
  const { ok, call, advance } = setup()
  const { rule } = await ok(admin, 'rule.get')
  async function preview(minutes) {
    return ok(admin, 'rule.preview', { version: 1, draft: { ...rule, inviteMinutes: minutes } })
  }
  assert.ok((await preview(-1)).issues.length)
  const old = await preview(30)
  advance(600001)
  assert.equal(
    (await call(admin, 'rule.activate', { version: 1, previewId: old.previewId })).code,
    'STALE',
  )
  const valid = await preview(30)
  const next = await ok(admin, 'rule.activate', { version: 1, previewId: valid.previewId })
  assert.equal(next.rule.inviteMinutes, 30)
  assert.equal((await ok(admin, 'rule.get', { ruleVersion: 1 })).rule.inviteMinutes, 15)
  const restored = await ok(admin, 'rule.activate', { version: 2, restoreVersion: 1 })
  assert.equal(restored.rule.ruleVersion, 3)
  assert.equal(restored.rule.inviteMinutes, 15)
})
test('A13 代发授权限本人管理，禁用后不复活', async () => {
  const { ok, tools } = setup()
  const { membership: m } = await ok(user, 'org.apply', apply)
  const grant = () =>
    ok(admin, 'grant.change', { agentId: user, decision: 'grant', expiresAt: 1700000001000 })
  const one = await grant()
  assert.equal(tools(user).checkGrant(one.grantId), admin)
  await ok(admin, 'grant.change', { agentId: user, grantId: one.grantId, decision: 'revoke' })
  assert.throws(() => tools(user).checkGrant(one.grantId))
  await grant()
  for (const [decision, version] of [
    ['block', 1],
    ['restore', 2],
  ])
    await ok(admin, 'org.decide', { memberId: m.memberId, version, decision, reason: '复核' })
  assert.equal((await ok(admin, 'grant.list')).items.length, 0)
})
test('A14/A15 绑定已上传的材料，仅本人和当前审核员能看', async () => {
  const { ok, call } = setup()
  const data = { purpose: 'org', mime: 'image/png', bytes: 25 }
  assert.equal((await call(user, 'file.prepare', { ...data, bytes: 6000000 })).code, 'INVALID')
  const { fileId } = await ok(user, 'file.prepare', data)
  const applyReview = { method: 'review', statement: '验证', fileIds: [fileId] }
  assert.equal((await call(user, 'org.apply', applyReview)).code, 'INVALID')
  await ok(user, 'file.complete', { fileId, storageId: 'a.png' })
  assert.equal((await call(admin, 'file.view', { fileId })).code, 'DENIED')
  const { membership: m } = await ok(user, 'org.apply', applyReview)
  assert.equal((await ok(admin, 'file.view', { fileId })).viewUrl, 'preview-a.png')
  assert.equal((await call('u05', 'file.view', { fileId })).code, 'DENIED')
  await ok(admin, 'org.decide', { memberId: m.memberId, version: 1, decision: 'approve' })
  assert.equal((await call(admin, 'file.view', { fileId })).code, 'DENIED')
})
test('I01 / I07 / I08 资源归属和快照隔离', async () => {
  const { ok, tools } = setup()
  await ok(user, 'org.apply', apply)
  assert.throws(() => tools(user).access('event.roster', { orgId: 'org01', hostId: admin }))
  assert.throws(() => tools(user).access('event.roster', { orgId: 'org02', hostId: user }))
  assert.equal(tools(user).access('event.roster', { orgId: 'org01', hostId: user }).userId, user)
  tools(user).snapshot().reviewerIds.pop()
  assert.deepEqual(tools(user).snapshot().reviewerIds, [admin])
  const input = { targetType: 'profile', targetId: user, reportId: 'r01' }
  assert.throws(() => tools(user).hide(input))
  assert.ok(tools(admin).hide(input).hidden)
})
test('本地演示逻辑与云端一致，所有页面文件存在', () => {
  for (const file of ['seed', 'identity', 'contract']) {
    assert.equal(
      fs.readFileSync(path.join(__dirname, root, file + '.js'), 'utf8'),
      fs.readFileSync(path.join(__dirname, '../miniprogram/services/domain', file + '.js'), 'utf8'),
    )
  }
  for (const page of require('../miniprogram/app.json').pages) {
    for (const ext of ['js', 'wxml', 'json'])
      assert.ok(fs.existsSync(path.join(__dirname, '../miniprogram', page + '.' + ext)))
  }
})
