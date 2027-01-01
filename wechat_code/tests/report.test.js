// 使用隔离的微信存储和本地请求队列，不读取开发者工具中的演示数据。
const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { request, demo } = require('../miniprogram/services/api')
const cache = new Map()
const state = () => cache.get('circle.identity.demo.v1')
const notice = (id) => state().notices.find((n) => n.id === id)
const app = { globalData: { orgId: 'org01' } }
let errors, url, current, consent
global.getApp = () => app
global.getCurrentPages = () => [current]
global.wx = {
  getStorageSync: (key) => structuredClone(cache.get(key)),
  setStorageSync: (key, value) => cache.set(key, structuredClone(value)),
  stopPullDownRefresh() {},
  hideShareMenu() {},
  showShareMenu() {},
  showToast() {},
  showModal(options) {
    if (options.success) options.success({ confirm: consent })
    else errors.push(options.content)
  },
  navigateTo(options) {
    url = options.url
    if (options.complete) options.complete()
  },
}
beforeEach(() => {
  cache.clear()
  errors = []
  consent = true
  url = ''
})
const as = (i, action, payload = {}, options = {}) => {
  demo.switchUser(i)
  return request(action, payload, options)
}
const sample = 'sample-0'
const secret = '举报人私有说明'
const file = async (id = sample, i = 3, reason = secret) => {
  const { reportId } = await as(i, 'notice.report', { id, reason })
  assert.ok(reportId)
  return reportId
}
const detail = (reportId, i = 1) => as(i, 'report.detail', { reportId })
const messages = async (i) => (await as(i, 'inbox.list')).items
const verdict = (reportId, decision, version = 1) => ({
  reportId, decision, version, reason: '已核对发布内容',
})
const join = (id, i) =>
  as(i, 'notice.join', { id, version: notice(id).version, role: notice(id).roles[0]?.name || '' })
const event = (id, i, op) => as(i, 'event.' + op, { id, version: notice(id).version })

test('A2 举报不改变报名和履约，非管理员、跨圈和冒用处理身份均被拒绝', async () => {
  const id = await file()
  assert.equal(notice(sample).version, 1)
  assert.equal(notice(sample).state, 'open')
  assert.equal(state().fulfillments, undefined)
  assert.equal((await as(1, 'report.list')).items[0].reportId, id)
  assert.equal((await as(1, 'report.list', {}, { orgId: 'org02' })).items.length, 0)
  await assert.rejects(as(3, 'report.list'), { code: 'DENIED' })
  await assert.rejects(detail(id, 3), { code: 'DENIED' })
  await assert.rejects(as(4, 'report.list'), { code: 'ORG_REQUIRED' })
  await assert.rejects(as(1, 'report.detail', { reportId: id }, { orgId: 'org02' }), { code: 'NOT_FOUND' })
  const data = verdict(id, 'hide')
  await assert.rejects(as(1, 'report.decide', data, { orgId: 'org02' }), { code: 'NOT_FOUND' })
  await assert.rejects(as(3, 'report.decide', data), { code: 'DENIED' })
  for (const bad of [{ reason: '  ' }, { reason: '字'.repeat(201) }, { decision: 'delete' }, { userId: 'u01' }])
    await assert.rejects(as(1, 'report.decide', { ...data, ...bad }), { code: 'INVALID' })
  assert.equal((await detail(id)).status, 'pending')
  assert.equal((await as(2, 'report.mine')).items.length, 0)
  await assert.rejects(as(3, 'notice.report', { id: sample, reason: '重复' }), { code: 'INVALID' })
})

test('A2 保留原状有记录，重复请求与并发处理仅反馈一次', async () => {
  const id = await file()
  const data = verdict(id, 'keep')
  const options = { requestId: 'test-report-dedup-2026' }
  const [ok, duplicate, other] = await Promise.allSettled([
    as(1, 'report.decide', data, options),
    as(1, 'report.decide', data, options),
    as(5, 'report.decide', verdict(id, 'cancel')),
  ])
  assert.equal(ok.status, 'fulfilled')
  assert.deepEqual(duplicate, ok)
  assert.equal(other.reason.code, 'STALE')
  assert.equal(notice(sample).version, 1)
  assert.equal(notice(sample).state, 'open')
  const done = await detail(id)
  assert.equal(done.status, 'resolved')
  assert.equal(done.reviewerId, 'u01')
  assert.ok(done.decidedAt >= done.createdAt)
  assert.equal(done.decision, 'keep')
  assert.equal(done.feedback, data.reason)
  assert.equal((await messages(3)).filter((x) => x.targetId === 'result:' + id).length, 1)
  assert.equal((await as(3, 'report.mine')).items[0].feedback, data.reason)
  assert.equal((await messages(2)).length, 0)
})

test('A2 隐藏后广场和旧链接不可见，报名者仍能确认、退出，举报结果独立可查', async () => {
  const id = await file()
  await join(sample, 5)
  await assert.rejects(as(1, 'report.decide', verdict(id, 'hide')), { code: 'STALE' })
  const info = await detail(id)
  await as(1, 'report.decide', verdict(id, 'hide', info.version))
  assert.equal(notice(sample).state, 'hidden')
  assert.ok(!notice(sample).cancelledAt)
  assert.ok(!(await as(3, 'notice.list')).items.some((n) => n.id === sample))
  await assert.rejects(as(3, 'notice.detail', { id: sample }), { code: 'NOT_FOUND' })
  assert.equal((await as(3, 'report.mine')).items[0].decision, 'hide')
  await event(sample, 5, 'confirm')
  await event(sample, 5, 'leave')
  assert.equal(notice(sample).entries.length, 0)
  const receipt = await as(5, 'event.detail', { id: sample })
  assert.equal(receipt.entry, null)
  assert.equal(receipt.description, undefined)
  assert.ok(!(await as(5, 'event.list')).items.some((x) => x.id === sample))
  const owner = [await messages(2), await as(2, 'notice.detail', { id: sample })]
  assert.ok(!JSON.stringify(owner).includes(secret))
  assert.ok(!JSON.stringify(owner).includes('已核对发布内容'))
})

test('A2 取消活动使候补邀请失效，不生成违约记录，也不重复提醒同一个人', async () => {
  const id = await file()
  notice(sample).capacity = 1
  await join(sample, 5)
  await join(sample, 3)
  await event(sample, 5, 'leave')
  assert.ok(notice(sample).entries[0].inviteUntil)
  const before = (await messages(3)).length
  await as(1, 'report.decide', verdict(id, 'cancel', (await detail(id)).version))
  assert.equal((await messages(3)).length, before + 1)
  assert.equal(notice(sample).state, 'cancelled')
  assert.ok(notice(sample).cancelledAt)
  assert.ok(!notice(sample).entries[0].inviteUntil)
  await assert.rejects(event(sample, 3, 'accept'), /取消/)
  assert.equal(state().fulfillments, undefined)
})

test('A2 临时求助、已核验或结案场次不可按活动取消，转场锁定时不可强改', async () => {
  const help = await file('sample-3')
  await assert.rejects(as(1, 'report.decide', verdict(help, 'cancel')), { code: 'INVALID' })
  const id = await file()
  notice(sample).closedAt = Date.now()
  await assert.rejects(as(1, 'report.decide', verdict(id, 'cancel')), { code: 'INVALID' })
  delete notice(sample).closedAt
  notice(sample).entries = [{ userId: 'u04', attendance: 'present', waiting: false }]
  await assert.rejects(as(1, 'report.decide', verdict(id, 'cancel')), { code: 'INVALID' })
  notice(sample).mergeLock = 'locked'
  for (const action of ['cancel', 'hide'])
    await assert.rejects(as(1, 'report.decide', verdict(id, action)), { code: 'INVALID' })
  assert.equal((await detail(id)).status, 'pending')
})

test('A2 管理员本人或代发的内容不能自审，旧消息和案件不泄露举报材料', async () => {
  const id = await file('sample-2')
  assert.deepEqual((await as(1, 'report.list')).items, [])
  await assert.rejects(detail(id, 1), { code: 'DENIED' })
  await assert.rejects(as(1, 'report.decide', verdict(id, 'hide')), { code: 'DENIED' })
  assert.ok(!JSON.stringify(await messages(1)).includes(secret))
  assert.equal((await detail(id, 5)).reason, secret)
  notice(sample).authorId = 'u01'
  const via = await file()
  await assert.rejects(detail(via, 1), { code: 'DENIED' })
  await as(5, 'report.decide', verdict(via, 'hide'))
  assert.ok(!JSON.stringify(await messages(1)).includes(secret))
  const mine = await file('sample-1', 1)
  await assert.rejects(detail(mine, 1), { code: 'DENIED' })
  assert.equal((await detail(mine, 5)).reason, secret)
})

test('A2 历史举报可继续处理，权限变动后旧消息不显示私有理由', async () => {
  await as(2, 'notice.list')
  const s = state()
  s.noticeReports.push({ id: sample, userId: 'u04', orgId: 'org01', reason: secret, createdAt: 123 })
  s.messages.unshift({
    orgId: 'org01', recipientId: 'u01', kind: 'report', targetId: sample,
    title: '收到举报 · ' + secret, messageId: 'old', createdAt: 123,
  })
  const { items } = await as(1, 'report.list')
  assert.equal(items.length, 1)
  assert.equal(items[0].status, 'pending')
  const id = items[0].reportId
  assert.equal((await messages(1))[0].targetId, 'report:' + id)
  assert.equal((await detail(id)).reason, secret)
  state().members.find((m) => m.orgId === 'org01' && m.userId === 'u01').role = 'member'
  assert.ok(!JSON.stringify(await messages(1)).includes(secret))
  await assert.rejects(detail(id), { code: 'DENIED' })
  await as(5, 'report.decide', verdict(id, 'keep'))
  assert.equal((await as(3, 'report.mine')).items[0].reportId, id)
})

test('A2 处理前对照举报时内容，不突破 A1 集合点与图片权限', async () => {
  await as(3, 'notice.list')
  const place = '内院A901室'
  const photo = 'wxfile://usr/jl-notice-secret.jpg'
  Object.assign(notice(sample), { place, images: [photo], description: '请到' + place })
  const id = await file(sample, 3, '实际集合点' + place)
  const oldTitle = notice(sample).title
  notice(sample).title = '新标题'
  notice(sample).version++
  const info = await detail(id)
  assert.equal(info.title, oldTitle)
  assert.equal(info.current.title, '新标题')
  await as(1, 'report.decide', { ...verdict(id, 'keep', 2), reason: '核对过' + place })
  notice(sample).title = '结案后再次编辑'
  assert.equal((await detail(id)).reviewed.title, '新标题')
  const visible = [info, await messages(1), await detail(id), await as(3, 'report.mine'), await messages(3)]
  for (const text of [place, photo]) assert.ok(!JSON.stringify(visible).includes(text))
})

test('A2 同一内容的多条举报分别处理，保留现状不恢复已隐藏的内容', async () => {
  await as(0, 'org.apply', { method: 'invite', inviteCode: 'JL2026' })
  const first = await file()
  const next = await file(sample, 0, '另一条举报')
  assert.notEqual(first, next)
  assert.equal((await as(1, 'report.list')).items.length, 2)
  await as(1, 'report.decide', verdict(first, 'hide'))
  await assert.rejects(as(1, 'report.decide', verdict(next, 'hide')), { code: 'STALE' })
  const info = await detail(next)
  assert.equal(info.options.hide, false)
  await as(1, 'report.decide', verdict(next, 'keep', info.version))
  assert.equal(notice(sample).state, 'hidden')
  assert.deepEqual((await as(0, 'report.mine')).items.map((r) => r.reportId), [next])
  assert.ok(!JSON.stringify(await messages(0)).includes(secret))
})

test('A2 两名管理员都需回避时保留举报，其他独立管理员可接手', async () => {
  const id = await file('sample-2', 5)
  assert.equal((await as(5, 'report.mine')).items[0].needsReviewer, true)
  for (const i of [1, 5]) await assert.rejects(detail(id, i), { code: 'DENIED' })
  state().members.find((m) => m.userId === 'u02' && m.orgId === 'org01').role = 'admin'
  assert.equal((await as(5, 'report.mine')).items[0].needsReviewer, false)
  await as(2, 'report.decide', verdict(id, 'keep'))
  assert.equal((await as(5, 'report.mine')).items[0].status, 'resolved')
})

test('A2 管理员隐藏求助后已响应成员仍能取消响应', async () => {
  const id = 'sample-3'
  const reportId = await file(id)
  await join(id, 5)
  await as(1, 'report.decide', verdict(reportId, 'hide', 2))
  const p = await page(5, 'notice/detail', { id })
  assert.equal(p.data.canLeave, true)
  await p.act(tap({ op: 'leave' }))
  assert.equal(notice(id).entries.length, 0)
  assert.equal(p.data.item, null)
  assert.deepEqual(errors, [])
  p.onUnload()
})

const definitions = {}
for (const path of ['identity/index', 'identity/detail', 'notice/detail', 'report/index']) {
  global.Page = (page) => { definitions[path] = page }
  require('../miniprogram/pages/' + path)
}
async function page(user, path, query = {}) {
  demo.switchUser(user)
  const def = definitions[path]
  current = {
    ...def,
    data: structuredClone(def.data),
    setData(patch) { Object.assign(this.data, patch) },
  }
  if (current.onLoad) current.onLoad(query)
  await current.onShow()
  return current
}
const tap = (dataset) => ({ currentTarget: { dataset } })
const queryOf = (link) => Object.fromEntries(new URLSearchParams(link.split('?')[1]))

test('A2 圈子待办、消息直达、确认前撤回、重复点击和我的举报页面', async () => {
  const id = await file()
  const circle = await page(1, 'identity/detail')
  assert.equal(circle.data.pendingReports, 1)
  const list = await page(1, 'report/index')
  assert.equal(list.data.rows[0].reportId, id)
  const home = await page(1, 'identity/index')
  const message = home.data.messages[0]
  await home.openReport(tap({ id: message.messageId }))
  assert.equal(queryOf(url).reportId, id)
  assert.ok((await messages(1))[0].readAt)
  const p = await page(1, 'report/index', queryOf(url))
  assert.equal(p.data.item.reason, secret)
  p.choose(tap({ key: 'hide' }))
  p.input({ detail: { value: '核实后隐藏' } })
  consent = false
  await p.submit()
  assert.ok(p.data.item.pending)
  consent = true
  await Promise.all([p.submit(), p.submit()])
  assert.equal(p.data.item.pending, false)
  assert.equal(p.data.item.result, '隐藏内容')
  assert.equal(p.data.reason, '')
  await list.onShow()
  assert.equal(list.data.pending, 0)
  list.switchTab(tap({ tab: 1 }))
  assert.equal(list.data.rows[0].reportId, id)
  const me = await page(3, 'identity/index')
  await me.openReport(tap({ id: me.data.messages[0].messageId }))
  const result = await page(3, 'report/index', queryOf(url))
  assert.equal(result.data.item.feedback, '核实后隐藏')
  assert.equal(result.data.item.reviewerId, undefined)
  assert.equal(result.data.mine, true)
  const mine = await page(3, 'report/index', { mine: '1' })
  assert.equal(queryOf(mine.data.rows[0].url).reportId, id)
  assert.deepEqual(errors, [])
})

test('A2 另一位管理员先处理后刷新详情；更换为被举报者后清空旧案和输入', async () => {
  const reportId = await file()
  const p = await page(1, 'report/index', { reportId })
  p.choose(tap({ key: 'cancel' }))
  p.input({ detail: { value: '核实中' } })
  await as(5, 'report.decide', verdict(reportId, 'keep'))
  demo.switchUser(1)
  await p.submit()
  assert.match(errors.shift(), /更新/)
  assert.equal(p.data.item.decision, 'keep')
  assert.equal(p.data.reason, '')
  demo.switchUser(2)
  await p.onShow()
  assert.ok(errors.shift())
  assert.equal(p.data.item, null)
  assert.ok(!JSON.stringify(p.data).includes(secret))
})

if (process.env.WECHAT_WCC)
  test('A2 微信模板渲染，管理员待办、消息入口、处置表单和举报人反馈', async () => {
    const vm = require('node:vm')
    const { execFileSync } = require('node:child_process')
    const { resolve } = require('node:path')
    const paths = Object.keys(definitions).map((k) => 'pages/' + k + '.wxml')
    const code = execFileSync(process.env.WECHAT_WCC, paths, {
      cwd: resolve(__dirname, '../miniprogram'), encoding: 'utf8', maxBuffer: 12 * 1024 * 1024,
    })
    const context = { window: {}, console }
    vm.runInNewContext(code, context, { timeout: 3000 })
    function render(path, p) {
      const links = []
      function scan(node) {
        if (typeof node === 'string') return node
        const attrs = node.attr || {}
        if (attrs['data-url']) links.push(attrs['data-url'])
        for (const k of ['catchtap', 'bindtap', 'bindinput', 'bindchange'])
          if (attrs[k]) assert.equal(typeof p[attrs[k]], 'function', path + ' ' + attrs[k])
        return (node.children || []).map(scan).join('')
      }
      const root = context.$gwx('pages/' + path + '.wxml')(p.data)
      return { text: scan(root), links }
    }
    const reportId = await file()
    const source = await page(3, 'notice/detail', { id: sample })
    const link = render('notice/detail', source).links.find((x) => x.includes('report/index'))
    source.onUnload()
    assert.equal(queryOf(link).reportId, reportId)
    const circle = await page(1, 'identity/detail')
    assert.match(render('identity/detail', circle).text, /举报处理1 条待处理/)
    const home = await page(1, 'identity/index')
    home.setData({ mode: 1 })
    assert.match(render('identity/index', home).text, /查看举报/)
    const queue = await page(1, 'report/index')
    const detailLink = render('report/index', queue).links[0]
    const panel = await page(1, 'report/index', queryOf(detailLink))
    assert.match(render('report/index', panel).text, /保留现状.*隐藏内容.*取消活动/)
    await as(1, 'report.decide', verdict(reportId, 'keep'))
    const mine = await page(3, 'report/index', queryOf(link))
    const output = render('report/index', mine).text
    assert.match(output, /已核对发布内容/)
    assert.doesNotMatch(output, /确认处理并反馈/)
    assert.deepEqual(errors, [])
  })
