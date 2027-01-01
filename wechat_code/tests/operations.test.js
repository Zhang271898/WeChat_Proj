// B4 全部请求进入本地队列，只访问测试进程中的独立存储。
const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { demo, request } = require('../miniprogram/services/api')
const memory = new Map()
const state = () => memory.get('circle.identity.demo.v1')
const app = { globalData: { orgId: 'org01' } }
const nativeNow = Date.now
const day = 86400000
let now, errors, confirm, url
global.getApp = () => app
global.wx = {
  getStorageSync: (key) => structuredClone(memory.get(key)),
  setStorageSync: (key, value) => memory.set(key, structuredClone(value)),
  showModal: (o) => o.success ? o.success({ confirm }) : errors.push(o.content),
  showToast() {},
  stopPullDownRefresh() {},
  redirectTo(o) { url = o.url },
}
beforeEach(() => {
  now = new Date(2030, 2, 21, 9).getTime()
  Date.now = () => now
  memory.clear()
  app.globalData.orgId = 'org01'
  errors = []
  confirm = true
  url = ''
})
afterEach(() => { Date.now = nativeNow })

function call(who, action, payload = {}, orgId = 'org01', requestId) {
  demo.switchUser(who)
  return request(action, payload, { orgId, requestId })
}
const op = (i, action, ...args) => call(i, 'operations.' + action, ...args)
const member = (uid, org = 'org01') => state().members.find((m) => m.orgId === org && m.userId === uid)
const rules = (org = 'org01') => state().rules.filter((r) => r.orgId === org)
const creation = { name: '银杏书社', type: 'community', area: '西广场' }
const target = { userId: 'u04', memberVersion: 1, version: 1 }
const draft = { version: 1, template: 'village', reviewerIds: ['u06'], verifierIds: ['u04'] }

test('B4 外圈账号自主创建本地圈子，重试只建一次，新圈无通用邀请码且可独立审核', async () => {
  const create = () => op(4, 'create', creation, 'org02', 'local-creation-retry-01')
  const [a, b] = await Promise.all([create(), create()])
  assert.deepEqual(a, b)
  const { orgId } = a
  assert.equal(state().orgs.length, 4)
  assert.equal(state().orgs.find((g) => g.orgId === orgId).demo, true)
  assert.equal((await call(4, 'org.list', { keyword: '银杏' })).items[0].orgId, orgId)
  assert.equal(member('u05', orgId).role, 'admin')
  assert.equal(member('u01', orgId), undefined)
  assert.deepEqual(rules(orgId)[0].reviewerIds, ['u05'])
  assert.equal(rules(orgId)[0].inviteMinutes, 30)
  await assert.rejects(call(1, 'org.apply', { method: 'invite', inviteCode: 'JL2026' }, orgId))
  const { membership } = await call(1, 'org.apply', { method: 'review', statement: '加入书社' }, orgId)
  assert.equal(membership.status, 'pending')
  await call(4, 'org.decide', {
    memberId: membership.memberId, version: membership.version, decision: 'approve',
  }, orgId)
  assert.equal(member('u01', orgId).role, 'member')
  assert.equal(member('u01', orgId).status, 'active')
  assert.equal(member('u01').role, 'admin')
  assert.ok((await call(4, 'inbox.list', {}, orgId)).items.every((x) => x.targetId === orgId))
})

test('B4 拒绝空名称、重复名称、未知类型和额外权限字段，校验失败不建组织', async () => {
  await call(3, 'session.open')
  for (const patch of [{ name: ' ' }, { name: ' 青禾校园 ' }, { area: '' }, { type: 'toString' }, { role: 'admin' }])
    await assert.rejects(op(3, 'create', { ...creation, ...patch }), { code: 'INVALID' })
  assert.equal(state().orgs.length, 3)
})

test('B4 名单仅本人可领，拒绝跨圈和伪造身份，不会自动加入、重复授权或重复发信', async () => {
  const { id } = await op(1, 'authorize', { userId: 'u05' })
  assert.equal(member('u05'), undefined)
  assert.equal((await op(1, 'authorize', { userId: 'u05' })).id, id)
  assert.equal((await op(1, 'detail')).invites.length, 1)
  assert.equal((await call(4, 'inbox.list')).items.length, 1)
  assert.equal((await op(4, 'detail')).invite.id, id)
  const stranger = await op(0, 'detail')
  assert.equal(stranger.invite, null)
  assert.doesNotMatch(JSON.stringify(stranger), /u05|members|invites|reviewerIds/)
  await assert.rejects(op(0, 'accept', { id }))
  await assert.rejects(op(4, 'accept', { id }, 'org02'))
  await assert.rejects(op(4, 'accept', { id, role: 'admin' }))
  await op(4, 'accept', { id })
  assert.equal(member('u05').status, 'active')
  assert.equal(member('u05').role, 'member')
  assert.equal((await op(1, 'detail')).invites.length, 0)
  await assert.rejects(op(4, 'accept', { id }))
  assert.equal(state().members.filter((m) => m.userId === 'u05').length, 1)
})

test('B4 审核中的申请人可按本人授权加入，旧审核不能覆盖，暂停后不能重复入圈', async () => {
  const { membership } = await call(4, 'org.apply', { method: 'review', statement: '申请' })
  const { id } = await op(1, 'authorize', { userId: 'u05' })
  await op(4, 'accept', { id })
  const decision = { memberId: membership.memberId, version: 1, decision: 'reject', reason: '测试' }
  await assert.rejects(call(1, 'org.decide', decision), { code: 'STALE' })
  assert.equal(member('u05').statement, undefined)
  await call(1, 'org.decide', { ...decision, version: 2, decision: 'block' })
  await assert.rejects(op(1, 'authorize', { userId: 'u05' }))
  await assert.rejects(op(4, 'accept', { id }), { code: 'DENIED' })
  assert.equal(member('u05').status, 'blocked')
})

test('B4 管理员撤回、授权到期或交接后原名单失效', async () => {
  const give = () => op(1, 'authorize', { userId: 'u03' })
  const a = await give()
  await assert.rejects(op(1, 'revoke', a, 'org02'))
  await op(1, 'revoke', a)
  await assert.rejects(op(0, 'accept', a))
  const b = await give()
  now += 7 * day
  await assert.rejects(op(0, 'accept', b))
  const c = await give()
  await op(1, 'handover', target)
  await assert.rejects(op(0, 'accept', c))
  assert.equal(member('u03'), undefined)
})

test('B4 管理员交接原子完成，原权限立即失效，旧规则与旧场不变', async () => {
  await call(1, 'notice.list')
  const previous = structuredClone(rules()[0])
  const event = structuredClone(state().notices.find((n) => n.id === 'sample-0'))
  await op(1, 'handover', target)
  assert.equal(member('u01').role, 'member')
  assert.equal(member('u04').role, 'admin')
  assert.equal(member('u04').version, 2)
  assert.equal(member('u01', 'org02').role, 'admin')
  assert.deepEqual(rules()[0], previous)
  assert.deepEqual(rules()[1].reviewerIds, ['u04'])
  assert.deepEqual(state().notices.find((n) => n.id === 'sample-0'), event)
  await assert.rejects(call(1, 'org.members'), { code: 'DENIED' })
  await assert.rejects(op(1, 'authorize', { userId: 'u03' }), { code: 'DENIED' })
  assert.equal((await op(3, 'detail')).admin, true)
  assert.equal((await op(1, 'detail')).members, undefined)
})

test('B4 仅在任管理员可增设或交接，限制跨圈、过期版本、不合格对象和手填权限', async () => {
  for (const action of ['handover', 'appoint']) {
    await assert.rejects(op(2, action, target), { code: 'DENIED' })
    await assert.rejects(op(1, action, target, 'org02'))
    for (const patch of [{ userId: 'u01' }, { userId: 'u06' }, { userId: 'u03' },
      { memberVersion: 9 }, { version: 9 }, { role: 'admin' }])
      await assert.rejects(op(1, action, { ...target, ...patch }))
  }
  await op(1, 'appoint', target)
  assert.equal(member('u01').role, 'admin')
  assert.equal(member('u04').role, 'admin')
  assert.equal((await op(3, 'detail')).admin, true)
})

test('B4 校园、社区和乡村模板分别预览，按所选核验人和复核人启用新版本', async () => {
  const variants = new Set()
  for (const template of ['school', 'community', 'village']) {
    const { rule } = await op(1, 'preview', { ...draft, template })
    variants.add(rule.inviteMinutes)
  }
  assert.equal(variants.size, 3)
  const { previewId } = await op(1, 'preview', draft)
  assert.equal(rules().length, 1)
  const input = { version: 1, previewId }
  await assert.rejects(op(5, 'activate', input))
  await assert.rejects(op(1, 'activate', input, 'org02'))
  await assert.rejects(call(1, 'rule.activate', input))
  await op(1, 'activate', input)
  assert.equal(rules().length, 2)
  assert.deepEqual(rules()[1].reviewerIds, ['u06'])
  assert.deepEqual(rules()[1].verifierIds, ['u04'])
  assert.equal(rules()[1].ruleVersion, 2)
  await assert.rejects(op(1, 'activate', input))
  const current = await op(1, 'preview', { ...draft, version: 2, template: 'current', verifierIds: [] })
  assert.equal(current.rule.inviteMinutes, rules()[1].inviteMinutes)
  assert.deepEqual(current.rule.verifierIds, [])
})

test('B4 非管理者不能预览，核验人被暂停、过期预览、缺少复核人均不启用', async () => {
  await assert.rejects(op(2, 'preview', draft), { code: 'DENIED' })
  for (const patch of [{ reviewerIds: ['u04'] }, { reviewerIds: [] }, { verifierIds: ['u03'] },
    { template: '__proto__' }, { verifierIds: ['u04', 'u04'] }, { version: 7 }])
    await assert.rejects(op(1, 'preview', { ...draft, ...patch }))
  const old = await op(1, 'preview', draft)
  now += 600000
  await assert.rejects(op(1, 'activate', { previewId: old.previewId, version: 1 }))
  const recent = await op(1, 'preview', draft)
  await call(1, 'org.decide', {
    memberId: member('u04').memberId, version: 1, decision: 'block', reason: '测试',
  })
  await assert.rejects(op(1, 'activate', { previewId: recent.previewId, version: 1 }))
  await assert.rejects(op(1, 'handover', { ...target, memberVersion: 2 }))
  assert.equal(rules().length, 1)
})

test('B4 被退回后重新提交申请不能恢复上次待审时的名单资格', async () => {
  const apply = () => call(4, 'org.apply', { method: 'review', statement: '测试加入' })
  const { membership } = await apply()
  const grant = await op(1, 'authorize', { userId: 'u05' })
  await call(1, 'org.decide', {
    memberId: membership.memberId, version: membership.version, decision: 'reject', reason: '待补充',
  })
  await apply()
  await assert.rejects(op(4, 'accept', grant))
  assert.equal(member('u05').status, 'pending')
})

let definition
async function page(i, query = {}) {
  demo.switchUser(i)
  global.Page = (definitionOfPage) => { definition = definitionOfPage }
  require('../miniprogram/pages/operations/index')
  const p = {
    ...definition, data: structuredClone(definition.data),
    setData(patch) { Object.assign(this.data, patch) },
  }
  p.onLoad(query)
  await p.onShow()
  return p
}
const change = (key, value) => ({ currentTarget: { dataset: { key } }, detail: { value } })
const tap = (dataset) => ({ currentTarget: { dataset } })

test('B4 创建页预览规则，取消不落库，两次点击只创建一次并转到新圈详情', async () => {
  const p = await page(4, { mode: 'create' })
  p.input(change('name', creation.name))
  p.input(change('area', creation.area))
  p.input(change('typeIndex', '1'))
  assert.match(p.data.initial, /30 分钟/)
  confirm = false
  await p.create()
  assert.equal(url, '')
  confirm = true
  await Promise.all([p.create(), p.create()])
  assert.equal(state().orgs.length, 4)
  const created = state().orgs.find((o) => o.name === creation.name)
  assert.equal(app.globalData.orgId, created.orgId)
  assert.equal(url, '../identity/detail?orgId=' + created.orgId)
  assert.deepEqual(errors, [])
})

test('B4 管理页选择核验和复核人，修改后清除预览，身份切换不保留管理员资料', async () => {
  const p = await page(1)
  p.input(change('templateIndex', '2'))
  p.input(change('verifierIds', ['u04']))
  await p.preview()
  assert.match(p.data.preview.summary, /社区互助/)
  p.input(change('reviewerIds', ['u06']))
  assert.equal(p.data.preview, null)
  await p.preview()
  await p.activate()
  assert.equal(p.data.item.version, 2)
  assert.deepEqual(rules()[1].reviewerIds, ['u06'])
  assert.deepEqual(rules()[1].verifierIds, ['u04'])
  await op(1, 'authorize', { userId: 'u03' })
  demo.switchUser(0)
  await p.onShow()
  assert.equal(p.data.item.admin, false)
  assert.ok(p.data.item.invite)
  assert.doesNotMatch(JSON.stringify(p.data), /u04|u06/)
  await p.accept()
  assert.equal(p.data.item.active, true)
  assert.deepEqual(errors, [])
})

test('B4 管理页名单授权、撤回、管理员交接均需确认，交接后本人仅有成员权限', async () => {
  const p = await page(1)
  p.input(change('account', 'u03'))
  await p.authorize()
  assert.equal(p.data.item.invites.length, 1)
  await p.revoke(tap({ id: p.data.item.invites[0].id }))
  assert.deepEqual(p.data.item.invites, [])
  const selection = tap({ action: 'handover', user: 'u04' })
  confirm = false
  await p.changeAdmin(selection)
  assert.equal(member('u01').role, 'admin')
  confirm = true
  await p.changeAdmin(selection)
  assert.equal(member('u04').role, 'admin')
  assert.equal(p.data.item.admin, false)
  assert.deepEqual(errors, [])
})

if (process.env.WECHAT_WCC)
  test('B4 微信模板渲染创建、管理员职责、名单授权、核验与复核配置、个人确认界面', async () => {
    const { execFileSync } = require('node:child_process')
    const { resolve } = require('node:path')
    const vm = require('node:vm')
    const path = 'pages/operations/index.wxml'
    const grantPath = 'pages/identity/grant.wxml'
    const ctx = { window: {}, console }
    const code = execFileSync(process.env.WECHAT_WCC, [path, grantPath], {
      cwd: resolve(__dirname, '../miniprogram'), encoding: 'utf8', maxBuffer: 12 * 1024 * 1024,
    })
    vm.runInNewContext(code, ctx, { timeout: 3000 })
    function render(p, file = path) {
      function scan(node) {
        if (typeof node === 'string') return node
        for (const [key, value] of Object.entries(node.attr || {}))
          if (/^(bind|catch)(change|input|tap)$/.test(key)) assert.equal(typeof p[value], 'function', value)
        return (node.children || []).map(scan).join('')
      }
      return scan(ctx.$gwx(file)(p.data))
    }
    assert.match(render(await page(3, { mode: 'create' })), /创建.*圈子/)
    const p = await page(1)
    await p.preview()
    assert.match(render(p), /核验人.*复核人.*启用/)
    p.tab(tap({ i: 1 }))
    assert.match(render(p), /授权入圈/)
    p.tab(tap({ i: 2 }))
    assert.match(render(p), /增设.*交接/)
    await op(1, 'authorize', { userId: 'u03' })
    const receiver = render(await page(0))
    assert.match(receiver, /确认加入/)
    assert.doesNotMatch(receiver, /复核人|交接|增设/)
    await call(2, 'grant.change', { agentId: 'u04', decision: 'grant', expiresAt: now + day })
    const grant = await grantPage()
    assert.match(render(grant, grantPath), /事项标题.*请勿.*具体集合点.*旧版全范围授权/)
    scopedFields(grant)
    await grant.save(tap({}))
    assert.match(render(grant, grantPath), /待代发.*临时求助.*搬运图书.*撤销/)
    grant.data.items[0].used = true
    assert.match(render(grant, grantPath), /已代发.*搬运图书.*撤销/)
  })

let grantDefinition
async function grantPage() {
  demo.switchUser(2)
  global.Page = (def) => { grantDefinition = def }
  require('../miniprogram/pages/identity/grant')
  const p = {
    ...grantDefinition, data: structuredClone(grantDefinition.data),
    setData(patch) { Object.assign(this.data, patch) },
  }
  await p.onShow()
  return p
}
function scopedFields(p, title = '搬运图书') {
  p.input(change('agentId', ' u04 '))
  p.input(change('title', title))
  p.change(change('kind', '1'))
  p.change(change('day', '1'))
}
test('B4 授权页仅允许同类型同标题代发一次，授权后覆盖旧范围，发布后仍能撤销', async () => {
  const legacy = await call(2, 'grant.change', { agentId: 'u04', decision: 'grant', expiresAt: now + day })
  const p = await grantPage()
  assert.equal(p.data.items[0].grantId, legacy.grantId)
  scopedFields(p)
  confirm = false
  await p.save(tap({}))
  assert.equal(state().grants.length, 1)
  confirm = true
  await Promise.all([p.save(tap({})), p.save(tap({}))])
  assert.equal(state().grants.length, 2)
  assert.equal(p.data.items.length, 1)
  const g = p.data.items[0]
  assert.deepEqual([g.agentId, g.title, g.kind, g.used, g.expiresAt],
    ['u04', '搬运图书', 'help', false, now + 3 * day])
  const draft = {
    title: g.title, kind: 'help', category: '生活互助', area: '东区', days: 2,
    description: '转交捐赠点', place: '', reward: '', images: [],
  }
  const payload = { draft, grantId: g.grantId }
  const { id } = await call(3, 'notice.create', payload)
  await assert.rejects(call(3, 'notice.create', payload))
  demo.switchUser(2)
  await p.onShow()
  assert.equal(p.data.items[0].used, true)
  await p.save(tap({ id: g.grantId, agent: g.agentId }))
  assert.deepEqual(p.data.items, [])
  assert.equal((await call(2, 'notice.detail', { id })).mine, true)
  assert.deepEqual(errors, [])
})

test('B4 授权页不允许空标题，切换演示身份清空旧事项和表单', async () => {
  const p = await grantPage()
  scopedFields(p, '  ')
  await p.save(tap({}))
  assert.equal(state().grants.length, 0)
  scopedFields(p)
  await p.save(tap({}))
  scopedFields(p, '下一项')
  demo.switchUser(1)
  await p.onShow()
  assert.deepEqual(p.data.items, [])
  assert.deepEqual([p.data.agentId, p.data.title, p.data.day, p.data.kind], ['', '', 0, 0])
})

test('B4 代发确认期间换号不会把原用户的授权写入新账号', async () => {
  const p = await grantPage()
  scopedFields(p)
  const old = wx.showModal
  try {
    wx.showModal = (o) => {
      if (!o.success) return old(o)
      demo.switchUser(1)
      o.success({ confirm: true })
    }
    await p.save(tap({}))
    assert.equal(state().grants.length, 0)
    assert.equal(p.data.title, '')
    assert.match(errors[0], /切换/)
  } finally { wx.showModal = old }
})
