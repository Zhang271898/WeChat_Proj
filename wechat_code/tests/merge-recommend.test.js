// 用隔离的存储运行真正的发布、站内信、页面和合办接口，不改用户微信存档。
const assert = require('node:assert/strict')
const { test, beforeEach, afterEach } = require('node:test')
const { demo, request } = require('../miniprogram/services/api')
assert.ok(demo)
const cache = new Map()
const key = 'circle.identity.demo.v1'
const state = () => cache.get(key)
const find = (id) => state().notices.find((n) => n.id === id)
const matches = () => (state().merges || []).filter((m) => m.recommendation)
const invitations = () => state().messages.filter((x) => x.kind === 'merge' && x.expiresAt)
const uid = (i) => demo.users[i].userId
const app = { globalData: { orgId: 'org01' } }
const clock = Date.now
const start = +new Date(2029, 1, 10, 9)
const t = (min) => start + min * 60000
let now, current, url
global.getApp = () => app
global.getCurrentPages = () => [current]
global.wx = {
  getStorageSync: (k) => structuredClone(cache.get(k)),
  setStorageSync: (k, v) => cache.set(k, structuredClone(v)),
  stopPullDownRefresh() {},
  hideKeyboard() {},
  hideShareMenu() {},
  showToast() {},
  showModal(o) {
    if (!o.success) assert.fail(o.content)
    o.success({ confirm: true })
  },
  navigateTo(o) {
    url = o.url
    if (o.complete) o.complete()
  },
  redirectTo(o) {
    url = o.url
  },
}
const pages = {}
for (const path of [
  'identity/index',
  'merge/index',
  'merge/detail',
  'notice/detail',
  'notice/edit',
]) {
  global.Page = (d) => (pages[path] = d)
  require('../miniprogram/pages/' + path)
}
async function page(i, path, q = {}) {
  demo.switchUser(i)
  const d = pages[path]
  current = {
    ...d,
    data: structuredClone(d.data),
    setData(x) {
      Object.assign(this.data, x)
    },
  }
  if (current.onLoad) await current.onLoad(q)
  if (current.onShow) await current.onShow()
  return current
}
const tap = (dataset) => ({ currentTarget: { dataset } })
const call = (i, action, payload = {}, options = {}) => {
  demo.switchUser(i)
  return request(action, payload, options)
}
async function rule(allowMerge, orgId = 'org01') {
  const { rule, activeVersion: version } = await call(1, 'rule.get', {}, { orgId })
  const { previewId } = await call(
    1,
    'rule.preview',
    { draft: { ...rule, allowMerge }, version },
    { orgId }
  )
  await call(1, 'rule.activate', { previewId, version }, { orgId })
}
const draft = (title, extra = {}) => ({
  kind: 'event',
  category: '体育运动',
  title,
  description: '欢迎同学一起参加',
  area: '东区',
  place: '体育馆',
  start: t(300),
  end: t(420),
  deadline: t(240),
  capacity: 6,
  minimum: 2,
  roles: [],
  images: [],
  reward: '',
  waitlist: true,
  merge: true,
  minMinutes: 30,
  ...extra,
})
const publish = async (i, title, extra = {}, options = {}) =>
  (await call(i, 'notice.create', { draft: draft(title, extra) }, options)).id
const edit = (i, id, extra = {}) =>
  call(i, 'notice.update', { id, version: find(id).version, draft: { ...find(id), ...extra } })
const pair = async () => [
  await publish(2, '周六下午篮球组队'),
  await publish(3, '周末篮球约球', { start: t(330), end: t(450) }),
]
const reply = (i, id, decision = 'agree') => call(i, 'merge.reply', { id, decision })
const detail = (i, id) => call(i, 'merge.detail', { id })
const inbox = async (i) => (await call(i, 'inbox.list', { kind: 'merge' })).items
beforeEach(async () => {
  now = start
  Date.now = () => now
  cache.clear()
  url = ''
  await rule(true)
})
afterEach(() => {
  Date.now = clock
  if (current && current.onUnload) current.onUnload()
})

test('第一条发布不提醒，第二条发布立即生成一条建议并分别通知两个负责人', async () => {
  const a = await publish(2, '周六下午篮球组队')
  assert.equal(invitations().length, 0)
  const b = await publish(3, '周末篮球约球', { start: t(330), end: t(450) })
  assert.equal(matches().length, 1)
  const m = matches()[0]
  assert.equal(m.state, 'pending')
  assert.deepEqual(m.consents, { u02: 'pending', u04: 'pending' })
  assert.equal(m.createdBy, uid(2))
  assert.equal(m.recommendation.minutes, 90)
  assert.equal(m.recommendation.topic, '篮球')
  assert.equal(
    m.recommendation.score,
    Object.values(m.recommendation.parts).reduce((a, b) => a + b)
  )
  assert.ok(m.recommendation.score >= 75 && m.recommendation.score <= 100)
  for (const [i, id, other] of [
    [2, a, b],
    [3, b, a],
  ]) {
    const mail = await inbox(i)
    assert.equal(mail.length, 1)
    assert.equal(mail[0].targetId, 'merge:' + m.id)
    assert.ok(!mail[0].readAt && mail[0].title.includes(find(id).title))
    assert.match(mail[0].title, /90 分钟.*是否愿意合办/)
    const d = await detail(i, m.id)
    assert.ok(d.canReply && !d.canConfirm && !d.canCancel)
    assert.ok(!JSON.stringify([d, mail]).includes(find(other).title))
    assert.ok(!JSON.stringify(d).includes(find(other).ownerId))
  }
  assert.equal((await inbox(1)).length, 0)
  assert.equal(find(a).version, 1)
  assert.equal(find(b).version, 1)
})
test('羽球简称匹配后双方各收到一条建议，重复保存不重发', async () => {
  await publish(2, '羽球双打')
  const b = await publish(3, '羽毛球约球')
  await edit(3, b)
  assert.equal(matches().length, 1)
  const m = matches()[0]
  assert.equal(m.recommendation.topic, '羽毛球')
  for (const i of [2, 3]) {
    const mail = await inbox(i)
    assert.equal(mail.length, 1)
    assert.equal(mail[0].targetId, 'merge:' + m.id)
    assert.ok((await detail(i, m.id)).canReply)
  }
})
test('裁判培训与比赛不发信，改为比赛后双方可回复，改回培训旧建议失效', async () => {
  const a = await publish(2, '篮球裁判培训')
  const b = await publish(3, '篮球友谊赛')
  assert.equal(matches().length, 0)
  assert.equal(invitations().length, 0)
  await edit(2, a, { title: '篮球交流赛' })
  assert.equal(invitations().length, 2)
  const { id } = matches()[0]
  await reply(2, id)
  await edit(2, a, { title: '篮球裁判培训' })
  assert.equal((await detail(3, id)).state, 'invalid')
  await assert.rejects(reply(3, id))
  assert.equal(invitations().length, 2)
  assert.equal((await call(3, 'notice.detail', { id: b })).recommendations.length, 0)
})
test('真实页面交互：发布、匹配入口、站内消息已读、跳转、双方回复和起草方案', async () => {
  const { split } = require('../miniprogram/pages/event/common')
  for (const [i, title] of [
    [2, '周六下午篮球组队'],
    [3, '周末篮球约球'],
  ]) {
    const p = await page(i, 'notice/edit')
    assert.ok(p.data.allowMerge)
    p.setData({
      title,
      place: '体育馆',
      category: p.data.categories.indexOf('体育运动'),
      description: '校园内篮球友谊赛',
      times: [240, 300, 420].map((min) => split(t(min))),
    })
    p.input({ ...tap({ key: 'merge' }), detail: { value: true } })
    await p.submit()
    assert.ok(p.saved)
    const n = await page(i, 'notice/detail', { id: url.split('=')[1] })
    assert.equal(n.data.item.recommendations.length, i === 3 ? 1 : 0)
    if (i === 3) assert.ok(n.data.item.recommendations[0].link.includes(matches()[0].id))
    n.onUnload()
  }
  const { id } = matches()[0]
  const list = await page(2, 'merge/index')
  assert.equal(list.data.pending[0].id, id)
  list.onUnload()
  for (const i of [2, 3]) {
    const p = await page(i, 'identity/index')
    const msg = p.data.messages.find((x) => x.mergeId === id)
    assert.equal(msg.recommendation, '待我回复')
    await p.openMerge(tap({ id: msg.messageId }))
    assert.equal(url, '../merge/detail?id=' + id + '&orgId=org01')
    assert.ok((await inbox(i)).find((x) => x.messageId === msg.messageId).readAt)
    const m = await page(i, 'merge/detail', { id })
    assert.ok(m.data.m.matchedWhen.includes('14:00'))
    await m.reply(tap({ decision: 'agree' }))
    assert.equal(m.data.m.state, i === 2 ? 'pending' : 'agreed')
    m.onUnload()
  }
  const p = await page(2, 'merge/detail', { id })
  assert.ok(p.data.m.canConfirm)
  assert.ok(!p.data.m.canActivate)
  assert.ok(!(await detail(3, id)).canConfirm)
  p.onUnload()
})
test('不经手工建议直接走完共同审核、成员再确认和启用，发布本身不会移动任何名额', async () => {
  const [a, b] = await pair()
  const { id } = matches()[0]
  for (const [i, n] of [
    [1, a],
    [5, b],
  ])
    await call(i, 'notice.join', { id: n, version: find(n).version, role: '' })
  await assert.rejects(detail(1, id), { code: 'DENIED' })
  await assert.rejects(reply(1, id))
  await reply(3, id)
  const fields = {
    id,
    title: '共同球赛',
    hostId: uid(3),
    minimum: 2,
    capacity: 4,
    venueLimit: 8,
    start: t(330),
    end: t(420),
  }
  await assert.rejects(call(2, 'merge.confirm', fields))
  await reply(2, id)
  await assert.rejects(call(3, 'merge.confirm', fields))
  const { planId } = await call(2, 'merge.confirm', fields)
  await assert.rejects(call(1, 'merge.transfer', { id, decision: true }))
  await call(3, 'merge.review', { id, planId, decision: 'agree' })
  for (const i of [1, 5]) await call(i, 'merge.transfer', { id, decision: true })
  assert.equal(find(a).entries.length, 1)
  assert.equal(find(b).entries.length, 1)
  const { id: n } = await call(3, 'merge.activate', { id })
  assert.equal((await detail(2, id)).state, 'confirming')
  for (const i of [1, 5]) await call(i, 'event.confirm', { id: n, version: find(n).version })
  assert.equal((await detail(2, id)).state, 'activated')
  assert.deepEqual(
    find(n).entries.map((e) => e.source),
    [[a], [b]]
  )
  assert.equal(matches().length, 1)
})
test('一方拒绝、另一方再点旧消息，原报名和场次不变，保存或刷新不重发', async () => {
  const [a, b] = await pair()
  const { id } = matches()[0]
  await call(1, 'notice.join', { id: a, version: 1, role: '' })
  const original = structuredClone(state().notices)
  await reply(3, id, 'reject')
  await assert.rejects(reply(2, id))
  assert.equal((await detail(2, id)).state, 'rejected')
  assert.deepEqual(state().notices, original)
  await edit(3, b, { description: '仍有场地，请带水' })
  await call(3, 'merge.list')
  assert.equal(invitations().length, 2)
  assert.equal(
    (await page(2, 'identity/index')).data.messages.find((x) => x.expiresAt).recommendation,
    '已拒绝'
  )
})
test('发布重试、同时请求、重复保存和手动发起相同组合不会重复建建议和发信', async () => {
  const options = { requestId: 'auto-merge-test-000001' }
  const [a, b, again] = await Promise.all([
    publish(2, '植树招募'),
    publish(3, '周末植树', {}, options),
    publish(3, '周末植树', {}, options),
  ])
  assert.equal(b, again)
  await edit(3, b)
  const { id } = matches()[0]
  for (const [i, base, other] of [
    [2, a, b],
    [3, b, a],
  ]) {
    const manual = await call(i, 'merge.suggest', { noticeId: base, noticeIds: [other] })
    assert.deepEqual(manual, { id, already: true })
  }
  assert.equal(matches().length, 1)
  assert.equal(invitations().length, 2)
  assert.equal(state().notices.filter((x) => !x.sample).length, 2)
})
test('代发只通知委托人及另一方，代理没有代为回复或查看推荐的权限', async () => {
  await publish(2, '社区旧书整理')
  const { grantId } = await call(1, 'grant.change', {
    decision: 'grant',
    agentId: uid(3),
    expiresAt: t(30),
  })
  const { id: b } = await call(3, 'notice.create', { grantId, draft: draft('周末整理图书') })
  assert.deepEqual(
    invitations()
      .map((x) => x.recipientId)
      .sort(),
    [uid(1), uid(2)]
  )
  const { id } = matches()[0]
  assert.equal((await call(3, 'notice.detail', { id: b })).recommendations.length, 0)
  await assert.rejects(detail(3, id), { code: 'DENIED' })
  await assert.rejects(reply(3, id))
  assert.ok((await detail(1, id)).canReply)
})
test('相同时间地点仍排除主题冲突、通用模板、本人、跨圈、关闭合办、求助、错时及场地不符', async () => {
  await publish(2, '篮球双打比赛')
  await publish(2, '篮球比赛')
  for (const [title, extra] of [
    ['羽毛球双打比赛', {}],
    ['足球比赛', {}],
    ['通知', {}],
    ['篮球赛', { merge: false }],
    ['篮球赛', { category: '学习组队' }],
    ['篮球赛', { kind: 'help', days: 1 }],
    ['篮球赛', { place: '操场' }],
    ['篮球赛', { area: '西区' }],
    ['篮球赛', { start: t(410), end: t(520) }],
    ['篮球赛', { start: t(420), end: t(520) }],
    ['篮球赛', { requires: '裁判哨' }],
  ])
    await publish(3, title, extra)
  await rule(true, 'org02')
  await publish(1, '篮球比赛', { area: '邻里中心' }, { orgId: 'org02' })
  assert.equal(matches().length, 0)
  assert.equal(invitations().length, 0)
})
test('关闭圈子合办规则、已截止、已下架或负责人被暂停时不推荐', async () => {
  await rule(false)
  await publish(2, '篮球训练')
  await publish(3, '篮球训练')
  await rule(true)
  await publish(2, '篮球训练', { deadline: t(1) })
  const b = await publish(2, '篮球训练')
  await call(2, 'notice.state', { id: b, version: 1, state: 'hidden' })
  now = t(2)
  await publish(3, '篮球训练')
  assert.equal(matches().length, 0)
  await call(1, 'org.decide', { memberId: 'mu04', version: 1, decision: 'block', reason: '暂停' })
  await publish(2, '篮球训练')
  assert.equal(matches().length, 0)
})
test('发布时刻没有同类，修改地点后重新匹配，关掉合办立即失效', async () => {
  await publish(2, '篮球训练')
  const b = await publish(3, '篮球训练', { place: '西馆' })
  assert.equal(matches().length, 0)
  await call(3, 'event.change', {
    id: b,
    version: 1,
    start: t(300),
    end: t(420),
    deadline: t(240),
    place: '体育馆',
  })
  const { id } = matches()[0]
  await reply(2, id)
  await edit(3, b, { merge: false })
  assert.equal((await detail(2, id)).state, 'invalid')
  await assert.rejects(reply(3, id))
  assert.equal((await call(2, 'merge.list')).rows.filter((x) => x.active).length, 0)
})
test('资源互补加分，岗位要求或场地上限无法满足时禁止建议', async () => {
  const role = (name, skill = '') => [{ name, minimum: 4, skill }]
  await publish(2, '英语角', { requires: '话筒', venueLimit: 6, roles: role('讲师', '英语') })
  await publish(3, '英语角', { provides: '话筒', roles: role('讲师', '日语') })
  await publish(3, '英语角', { provides: '话筒', roles: role('助教') })
  assert.equal(matches().length, 0)
  await publish(3, '英语角', { provides: '话筒' })
  assert.equal(matches().length, 1)
  assert.equal(matches()[0].recommendation.parts.complement, 10)
})
test('未知主题可通过标题匹配，同一建议按最早截止时间关闭', async () => {
  await publish(2, '周末星空观测', { deadline: t(10) })
  await publish(3, '星空观测招募')
  const m = matches()[0]
  assert.equal(m.expiresAt, t(10))
  now = t(10)
  await assert.rejects(reply(3, m.id))
  assert.equal((await detail(2, m.id)).state, 'expired')
  assert.equal(
    (await call(2, 'notice.detail', { id: m.sources[0].noticeId })).recommendations.length,
    0
  )
})
test('手动多方协商仍然可用，自动推荐不替任何人同意', async () => {
  const [a, b] = await pair()
  const c = await publish(1, '打篮球')
  assert.equal(matches().length, 3)
  assert.equal(invitations().length, 6)
  const { id } = await call(2, 'merge.suggest', { noticeId: a, noticeIds: [b, c] })
  const d = await detail(2, id)
  assert.equal(d.sourceCount, 3)
  assert.ok(d.consents.every((x) => x.decision === 'pending'))
  await assert.rejects(call(2, 'merge.suggest', { noticeId: a, noticeIds: [b, c] }))
})
test('地点不是主题，同在篮球场集合的不同活动不互推', async () => {
  const extra = { place: '东区篮球场', description: '请准时到场，记得带好水杯' }
  await publish(2, '篮球场旁跳绳', extra)
  await publish(3, '篮球场旁打羽毛球', extra)
  await publish(3, '篮球场旁轮滑', extra)
  await publish(3, '篮球场旁捡垃圾', extra)
  assert.equal(matches().length, 0)
})
test('通用说明、不同学习目标不触发自动匹配', async () => {
  const extra = { description: '请准时到场，记得带好水杯', category: '学习组队' }
  await publish(2, '素描兴趣班', extra)
  await publish(3, '写作小组', extra)
  await publish(2, '英语角', extra)
  await publish(3, '英语四六级备考', extra)
  assert.equal(matches().length, 0)
})
test('同义词及说明可补充标题识别主题，评分对称且结果可解释', async () => {
  const a = await publish(2, '志愿者招募', { description: '周末整理图书', category: '社区服务' })
  const b = await publish(3, '社区志愿者', { description: '旧书整理', category: '社区服务' })
  const { evaluate } = require('../miniprogram/services/domain/mergeSimilarity')
  const { match } = require('../miniprogram/services/domain/mergeMatch')
  const plan = match([find(a), find(b)])
  assert.deepEqual(evaluate(find(a), find(b), plan), evaluate(find(b), find(a), plan))
  assert.equal(matches()[0].recommendation.topic, '旧书整理')
})
test('重合比例低且无其他互补时不主动推送，仍然可以从手动入口发起', async () => {
  const a = await publish(2, '周末篮球约球')
  const b = await publish(3, '篮球组队', { start: t(390), end: t(510) })
  assert.equal(matches().length, 0)
  assert.equal(invitations().length, 0)
  const { id } = await call(2, 'merge.suggest', { noticeId: a, noticeIds: [b] })
  assert.equal((await detail(2, id)).recommendation, null)
  assert.equal((await inbox(2)).length, 0)
  assert.equal((await inbox(3)).length, 1)
})
test('过期链接和旧同意不能沿用，新的时间安排必须重新询问双方', async () => {
  const [a, b] = await pair()
  const { id } = matches()[0]
  await reply(3, id)
  await edit(2, a, { start: t(330), end: t(450) })
  const fresh = matches()[0]
  assert.notEqual(fresh.id, id)
  assert.equal(fresh.createdBy, uid(2))
  assert.equal((await detail(3, id)).state, 'invalid')
  assert.equal((await detail(3, fresh.id)).canReply, true)
  await assert.rejects(reply(2, id))
  assert.equal(matches().filter((x) => x.state === 'pending').length, 1)
  assert.equal((await call(3, 'notice.detail', { id: b })).recommendations.length, 1)
})
test('从合办页直接回复后，双方消息和未读状态各自独立', async () => {
  await pair()
  const { id } = matches()[0]
  await reply(3, id)
  assert.ok((await inbox(3))[0].readAt)
  assert.ok(!(await inbox(2))[0].readAt)
  const original = await page(3, 'merge/index')
  assert.equal(original.data.pending.length, 0)
  assert.equal(original.data.rows[0].myConsent, 'agree')
  original.onUnload()
  const other = await page(2, 'merge/detail', { id })
  await other.reply(tap({ decision: 'reject' }))
  assert.equal(other.data.m.state, 'rejected')
  assert.equal(other.data.m.canReply, false)
  assert.equal((await detail(3, id)).canConfirm, false)
  other.onUnload()
})
test('发布校验失败或来源取消不会留下可操作的推荐', async () => {
  const a = await publish(2, '跑步')
  await assert.rejects(publish(3, '周末晨跑', { capacity: 0 }))
  assert.equal(matches().length, 0)
  assert.equal(invitations().length, 0)
  await publish(3, '周末晨跑')
  const { id } = matches()[0]
  await call(2, 'event.cancel', { id: a, version: find(a).version })
  await assert.rejects(reply(3, id))
  assert.equal((await detail(3, id)).state, 'invalid')
})
// 传入本机微信开发者工具的 WECHAT_WCC 路径还可核对编译后的界面和实际绑定。
if (process.env.WECHAT_WCC)
  test('微信模板渲染：发布提示、双方入口、操作绑定、回复后隐藏按钮', async () => {
    const vm = require('node:vm')
    const { execFileSync } = require('node:child_process')
    const { resolve } = require('node:path')
    const files = Object.keys(pages).map((k) => 'pages/' + k + '.wxml')
    const code = execFileSync(process.env.WECHAT_WCC, files, {
      cwd: resolve(__dirname, '../miniprogram'),
      encoding: 'utf8',
      maxBuffer: 12 * 1024 * 1024,
    })
    const errors = []
    const record = (...args) => errors.push(args.join(' '))
    const context = { window: {}, console: { log: record, warn: record, error: record } }
    vm.runInNewContext(code, context, { timeout: 3000 })
    function render(path, p) {
      const root = context.$gwx('pages/' + path + '.wxml')(p.data)
      assert.deepEqual(errors, [])
      const nodes = []
      function scan(n) {
        if (typeof n === 'string') return n
        nodes.push(n)
        return (n.children || []).map(scan).join('')
      }
      const text = scan(root)
      for (const { attr } of nodes)
        for (const key of ['catchtap', 'bindtap', 'bindchange', 'bindinput']) {
          if (attr && attr[key])
            assert.equal(typeof p[attr[key]], 'function', path + ' ' + attr[key])
        }
      return {
        text,
        actions: (handler) =>
          nodes.filter((n) => n.attr && n.attr.catchtap === handler).map((n) => n.attr),
      }
    }
    const form = await page(2, 'notice/edit')
    form.setData({ merge: true })
    const formText = render('notice/edit', form).text
    assert.match(formText, /发布后自动匹配/)
    assert.match(formText, /圈内场地.*具体集合点/)
    form.setData({ kind: 1 })
    assert.doesNotMatch(render('notice/edit', form).text, /允许合办建议/)
    const point = '东馆B17入口'
    const activity = await publish(2, '读书分享会', { merge: false, venue: '文体中心', place: point })
    const visitor = await page(3, 'notice/detail', { id: activity })
    const before = render('notice/detail', visitor).text
    assert.match(before, /文体中心.*正式报名后/)
    assert.ok(!before.includes(point))
    await visitor.act(tap({ op: 'join' }))
    assert.ok(render('notice/detail', visitor).text.includes(point))
    await visitor.act(tap({ op: 'leave' }))
    assert.ok(!render('notice/detail', visitor).text.includes(point))
    visitor.onUnload()
    const owner = await page(2, 'notice/detail', { id: activity })
    owner.toggle()
    assert.match(render('notice/detail', owner).text, /圈内场地（选填）/)
    owner.onUnload()
    const [a, b] = await pair()
    const { id } = matches()[0]
    for (const [i, n] of [
      [2, a],
      [3, b],
    ]) {
      const info = await page(i, 'notice/detail', { id: n })
      const detailView = render('notice/detail', info)
      assert.match(detailView.text, /发现相似活动已通知双方/)
      assert.ok(
        detailView
          .actions('openService')
          .some((x) => x['data-url'] === '../merge/detail?id=' + id + '&orgId=org01')
      )
      info.onUnload()
      const list = await page(i, 'merge/index')
      const listView = render('merge/index', list)
      assert.match(listView.text, /待我回复/)
      assert.equal(listView.actions('openDetail')[0]['data-id'], id)
      list.onUnload()
      const p = await page(i, 'identity/index')
      p.setData({ mode: 1 })
      const inboxView = render('identity/index', p)
      assert.match(inboxView.text, /合办推荐 · 待我回复/)
      const msgId = inboxView.actions('openMerge')[0]['data-id']
      await p.openMerge(tap({ id: msgId }))
      assert.equal(url, '../merge/detail?id=' + id + '&orgId=org01')
      const m = await page(i, 'merge/detail', { id })
      const v = render('merge/detail', m)
      assert.match(v.text, /匹配度 [0-9]+%/)
      assert.match(v.text, /2 场合办预估/)
      assert.match(v.text, /原场报名去重后/)
      assert.doesNotMatch(v.text, /去重意向/)
      assert.match(v.text, /到场风险提示/)
      assert.match(v.text, /样本不足|至少需要 3 场/)
      assert.deepEqual(
        v.actions('reply').map((x) => x['data-decision']),
        ['agree', 'reject']
      )
      await m.reply(tap({ decision: v.actions('reply')[0]['data-decision'] }))
      assert.equal(render('merge/detail', m).actions('reply').length, 0)
      assert.equal(render('merge/detail', m).actions('withdraw').length, 1)
      m.onUnload()
    }
    const author = await page(2, 'merge/detail', { id })
    assert.equal(render('merge/detail', author).actions('confirm').length, 1)
    author.onUnload()
    const progress = await page(2, 'merge/index')
    const text = render('merge/index', progress).text
    assert.match(text, /原场报名.*同意转场/)
    assert.doesNotMatch(text, /去重意向/)
    progress.onUnload()
  })
