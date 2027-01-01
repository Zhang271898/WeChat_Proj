// 每个用例独立的微信存储和时钟。所有写入经本地演示队列，包含重试和并发场景。
const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { request, demo } = require('../miniprogram/services/api')
const cache = new Map()
const state = () => cache.get('circle.identity.demo.v1')
const notice = (id) => state().notices.find((n) => n.id === id)
const source = 'sample-3'
const secret = '东门 B317'
const HOUR = 3600000
let now, draft, url, errors
global.getApp = () => ({ globalData: { orgId: 'org01' } })
global.wx = {
  getStorageSync: (key) => structuredClone(cache.get(key)),
  setStorageSync: (key, value) => cache.set(key, structuredClone(value)),
  stopPullDownRefresh() {},
  showToast() {},
  showModal(o) {
    if (o.success) o.success({ confirm: true })
    else errors.push(o.content)
  },
  navigateTo(o) {
    url = o.url
    if (o.complete) o.complete()
  },
}
function as(i, action, payload = {}, options = {}) {
  demo.switchUser(i)
  return request(action, payload, options)
}
const detail = (i) => as(i, 'help.detail', { id: source })
const convert = (data = draft, version = notice(source).version, i = 2) =>
  as(i, 'help.convert', { id: source, version, draft: data })
const event = () => notice(notice(source).convertedEventId)
const reply = (i, decision = 'accept', version = event().version) =>
  as(i, 'help.reply', { id: source, decision, version })
const join = (i, id = source) => as(i, 'notice.join', { id, version: notice(id).version })
const leave = (i, id = source) => as(i, 'notice.leave', { id, version: notice(id).version })
const messages = async (i) =>
  (await as(i, 'inbox.list')).items.filter((x) => x.targetId === 'help:' + source)
const block = (i) => {
  state().members.find((m) => m.orgId === 'org01' && m.userId === demo.users[i].userId).status = 'blocked'
}
beforeEach(async (t) => {
  cache.clear()
  now = +new Date(2027, 5, 1, 8)
  t.mock.method(Date, 'now', () => now)
  url = ''
  errors = []
  draft = {
    area: '东区', venue: '文体中心', place: secret, deadline: now + HOUR,
    start: now + 2 * HOUR, end: now + 3 * HOUR, minimum: 1, capacity: 2, waitlist: true,
  }
  await as(2, 'notice.list')
})

test('B1 通知区分响应求助、取消响应与正式活动报名', async () => {
  const noticesToOwner = async (id) =>
    (await as(2, 'inbox.list')).items.filter((m) => m.targetId === id).map((m) => m.title)
  await join(3)
  assert.match((await noticesToOwner(source))[0], /周舟 已响应求助《/)
  await leave(3)
  assert.match((await noticesToOwner(source))[0], /周舟 已取消响应《/)
  await join(3)
  await convert()
  await reply(3)
  assert.ok((await noticesToOwner(event().id)).some((title) => title.includes('周舟 已报名《')))
})

test('B1 仅有效的原发起人能转场，代发人、管理员、外圈、跨圈和非求助均不可越权', async () => {
  notice(source).authorId = 'u04'
  for (const i of [1, 3]) {
    await assert.rejects(detail(i), { code: 'DENIED' })
    await assert.rejects(convert(draft, 1, i), { code: 'DENIED' })
  }
  await assert.rejects(convert(draft, 1, 4), { code: 'ORG_REQUIRED' })
  await assert.rejects(as(1, 'help.convert', { id: source, version: 1, draft }, { orgId: 'org02' }), { code: 'NOT_FOUND' })
  await assert.rejects(as(2, 'help.convert', { id: 'sample-0', version: 1, draft }), { code: 'NOT_FOUND' })
  assert.equal((await detail(2)).canConvert, true)
  block(2)
  await assert.rejects(convert(), { code: 'DENIED' })
  assert.equal(notice(source).convertedEventId, undefined)
})

test('B1 校验原求助版本、时间地点、名额及发起人日程，失败不留半份场次和邀请', async () => {
  await join(3)
  await assert.rejects(convert(draft, 1), { code: 'STALE' })
  const other = notice('sample-0')
  for (const change of [
    { area: '虚构区域' }, { venue: secret }, { place: ' ' }, { deadline: now },
    { end: draft.start }, { capacity: 0 }, { minimum: 3 }, { start: other.start, end: other.end },
  ]) await assert.rejects(convert({ ...draft, ...change }), { code: 'INVALID' })
  assert.equal(state().notices.length, 6)
  assert.equal((await messages(3)).length, 0)
})

test('B1 同请求重试、并发点击和刷新后重试只生成一场，只向有效响应者发一次安全邀请', async () => {
  notice(source).place = '原点 A909'
  notice(source).title += ' 原点A909'
  notice(source).description += ' 原点A909'
  notice(source).images = ['/jl-notice-private.jpg']
  notice(source).authorId = 'u01'
  for (const i of [1, 3, 5]) await join(i)
  block(5)
  const payload = { id: source, version: notice(source).version, draft: {
    ...draft, merge: true, publicSummary: true, ownerId: 'u01', images: ['/jl-notice-copy.jpg'],
  } }
  const options = { requestId: 'test-help-dedup-2027' }
  const [a, b, c] = await Promise.all([
    as(2, 'help.convert', payload, options),
    as(2, 'help.convert', payload, options),
    as(2, 'help.convert', payload),
  ])
  assert.deepEqual([a, b, c, await convert()], Array(4).fill({ eventId: event().id }))
  assert.equal(state().notices.filter((n) => n.helpId === source).length, 1)
  assert.equal(event().ownerId, 'u02')
  assert.equal(event().authorId, 'u02')
  assert.equal(event().category, notice(source).category)
  assert.equal(event().merge, false)
  assert.equal(event().publicSummary, false)
  assert.deepEqual(event().entries, [])
  assert.deepEqual(event().images, [])
  assert.ok(!JSON.stringify(event()).includes('A909'))
  assert.equal((await messages(1)).length, 1)
  assert.equal((await messages(3)).length, 1)
  assert.equal((await messages(5)).length, 0)
  assert.equal((await detail(2)).invited, 2)
  assert.equal((await detail(3)).event.venue, draft.venue)
  assert.ok(!JSON.stringify([a, await detail(3), await messages(3)]).includes('B317'))
  await assert.rejects(join(2, event().id), { code: 'DENIED' })
})

test('B1 本人接受后按正式报名处理，重复接受不多占，退出后旧邀请不复活', async () => {
  await join(3)
  const { eventId } = await convert()
  const view = () => as(3, 'notice.detail', { id: eventId })
  assert.equal((await view()).place, '')
  assert.equal((await detail(3)).canReply, true)
  const [first, second] = await Promise.all([reply(3), reply(3)])
  assert.deepEqual(first, second)
  assert.equal(event().entries.length, 1)
  assert.equal(event().entries[0].waiting, false)
  assert.equal((await view()).place, secret)
  assert.equal((await detail(2)).accepted, 1)
  await assert.rejects(reply(3, 'decline'), { code: 'INVALID' })
  await leave(3, eventId)
  assert.equal((await view()).place, '')
  assert.equal((await detail(3)).canReply, false)
  await reply(3)
  assert.deepEqual(event().entries, [])
})

test('B1 非受邀者、伪造身份及非法决定被拒，拒绝后不占位、不再接受', async () => {
  await join(3)
  await convert()
  await assert.rejects(detail(1), { code: 'DENIED' })
  await assert.rejects(reply(1), { code: 'DENIED' })
  await assert.rejects(reply(3, 'maybe'), { code: 'INVALID' })
  await assert.rejects(as(3, 'help.reply', { id: source, decision: 'accept', userId: 'u01' }), { code: 'INVALID' })
  await reply(3, 'decline')
  await reply(3, 'decline')
  await assert.rejects(reply(3), { code: 'INVALID' })
  assert.equal((await detail(2)).declined, 1)
  assert.equal((await messages(2)).length, 1)
  assert.deepEqual(event().entries, [])
  assert.ok(!JSON.stringify(await detail(3)).includes('B317'))
})

test('B1 响应人有日程冲突时不能接受，退出冲突场次后仍可在期限内报名', async () => {
  const { id } = await as(1, 'notice.create', {
    draft: { ...draft, kind: 'event', category: '生活互助', title: '另一个场次', description: '冲突', reward: '', roles: [], images: [] },
  })
  await join(3, id)
  await join(3)
  await convert()
  await assert.rejects(reply(3), /其他活动|冲突/)
  assert.deepEqual(event().entries, [])
  await leave(3, id)
  await reply(3)
  assert.equal(event().entries.length, 1)
})

test('B1 满员、候补和已预留的补位不能借求助邀请额外取得名额', async () => {
  await join(3)
  await join(5)
  const { eventId } = await convert({ ...draft, capacity: 1 })
  await join(1, eventId)
  await assert.rejects(reply(3), { code: 'INVALID' })
  assert.equal(event().entries.length, 1)
  await join(3, eventId)
  await assert.rejects(reply(3), { code: 'INVALID' })
  await leave(1, eventId)
  assert.ok(event().entries[0].inviteUntil)
  await assert.rejects(reply(5), { code: 'INVALID' })
  assert.equal((await as(3, 'notice.detail', { id: eventId })).place, '')
})

test('B1 原响应撤销即失去邀请，求助不再接受新响应、修改或解决', async () => {
  await join(3)
  await convert()
  await assert.rejects(join(1))
  await assert.rejects(as(2, 'notice.update', { id: source, version: notice(source).version, draft: notice(source) }))
  await assert.rejects(as(2, 'notice.state', { id: source, version: notice(source).version, state: 'solved' }))
  await leave(3)
  await assert.rejects(reply(3), { code: 'DENIED' })
  await assert.rejects(detail(3), { code: 'DENIED' })
  assert.deepEqual(event().entries, [])
})

test('B1 被暂停成员不能使用旧邀请，发起人失去权限时不再接受邀请', async () => {
  await join(3)
  await join(5)
  await convert()
  block(3)
  await assert.rejects(reply(3), { code: 'DENIED' })
  await assert.rejects(detail(3), { code: 'DENIED' })
  block(2)
  await assert.rejects(reply(5), { code: 'INVALID' })
  assert.equal((await detail(5)).canReply, false)
  assert.deepEqual(event().entries, [])
})

for (const limit of ['原求助', '新活动']) {
  test('B1 ' + limit + '截止时邀请失效，没有正式报名就不产生履约', async () => {
    if (limit === '原求助') notice(source).deadline = now + 60000
    await join(3)
    await convert()
    now = Math.min(notice(source).deadline, draft.deadline)
    await assert.rejects(reply(3), { code: 'INVALID' })
    assert.equal((await detail(3)).canReply, false)
    assert.deepEqual(event().entries, [])
    assert.equal(state().fulfillments, undefined)
  })
}

test('B1 新场调整需重新阅读安排，下架后邀请页不能绕过原有可见性', async () => {
  await join(3)
  const { eventId } = await convert()
  const version = event().version
  await as(2, 'notice.update', { id: eventId, version, draft: { ...event(), place: '新集合点' } })
  await assert.rejects(reply(3, 'accept', version), { code: 'STALE' })
  await as(2, 'notice.state', { id: eventId, version: event().version, state: 'hidden' })
  await assert.rejects(reply(3))
  await assert.rejects(detail(3), { code: 'NOT_FOUND' })
  assert.deepEqual(event().entries, [])
})

test('B1 过期求助不能转场', async () => {
  await join(3)
  now = notice(source).deadline
  await assert.rejects(convert({ ...draft, deadline: now + HOUR, start: now + HOUR, end: now + 2 * HOUR }), { code: 'INVALID' })
})

test('B1 未到期的求助可直接解决，不生成场次或履约', async () => {
  await join(3)
  await as(2, 'notice.state', { id: source, state: 'solved', version: notice(source).version })
  await assert.rejects(convert(), { code: 'INVALID' })
  assert.equal(state().notices.length, 6)
  assert.equal(state().fulfillments, undefined)
})

test('B1 旧响应补齐凭证，用户相同但凭证已更换时旧邀请失效', async () => {
  await join(3)
  delete notice(source).entries[0].entryId
  await convert()
  assert.ok(notice(source).entries[0].entryId)
  assert.equal((await detail(3)).canReply, true)
  notice(source).entries[0].entryId = 'different-response'
  await assert.rejects(reply(3), { code: 'DENIED' })
  assert.equal(event().entries.length, 0)
})

test('B1 两人同时接受最后一个名额只能成功一人，名额释放后另一人可以重试', async () => {
  await join(3)
  await join(5)
  const { eventId } = await convert({ ...draft, capacity: 1 })
  const [winner, other] = await Promise.allSettled([reply(3), reply(5)])
  assert.equal(winner.status, 'fulfilled')
  assert.equal(other.reason.code, 'STALE')
  await assert.rejects(reply(5), { code: 'INVALID' })
  assert.equal(event().entries.length, 1)
  await leave(3, eventId)
  await reply(5)
  assert.deepEqual(event().entries.map((e) => e.userId), ['u06'])
})

test('B1 关联场次取消后，已报名和未回复的响应者均看到取消结果', async () => {
  await join(3)
  await join(5)
  const { eventId } = await convert()
  await reply(3)
  await as(2, 'notice.state', { id: eventId, version: event().version, state: 'cancelled' })
  for (const i of [2, 3, 5]) {
    const info = await detail(i)
    assert.equal(info.canReply, false)
    assert.equal(info.status, '活动已取消')
    assert.ok(!JSON.stringify(info).includes('B317'))
  }
  await assert.rejects(reply(5), { code: 'INVALID' })
})

let definition, current
global.getCurrentPages = () => [current]
global.Page = (definitionForPage) => { definition = definitionForPage }
async function page(i) {
  require('../miniprogram/pages/help/index')
  demo.switchUser(i)
  current = {
    ...definition,
    data: structuredClone(definition.data),
    setData(values) { Object.assign(this.data, values) },
  }
  current.onLoad({ orgId: 'org01', noticeId: source })
  await current.onShow()
  return current
}
const tap = (dataset, value) => ({ currentTarget: { dataset }, detail: { value } })

test('B1 页面双击只发布一次，接受后从结果查看活动，换号清空上次安排', async () => {
  await join(3)
  const form = await page(2)
  form.input(tap({ key: 'place' }, secret))
  form.input(tap({ key: 'venue' }, draft.venue))
  await Promise.all([form.submit(), form.submit()])
  assert.equal(form.data.item.invited, 1)
  assert.equal(form.data.place, '')
  assert.ok(!JSON.stringify(form.data).includes('B317'))
  const invite = await page(3)
  assert.equal(invite.data.item.canReply, true)
  assert.ok(!JSON.stringify(invite.data).includes('B317'))
  await invite.reply(tap({ decision: 'accept' }))
  assert.equal(invite.data.item.status, '已报名')
  invite.openService(tap({ url: invite.data.eventUrl }))
  assert.deepEqual(Object.fromEntries(new URLSearchParams(url.split('?')[1])), { id: event().id, orgId: 'org01' })
  assert.deepEqual(errors, [])
  demo.switchUser(1)
  await invite.onShow()
  assert.equal(invite.data.item, null)
  assert.equal(invite.data.eventUrl, '')
  assert.equal(errors.length, 1)
  form.onUnload()
  invite.onUnload()
})

if (process.env.WECHAT_WCC)
  test('B1 微信模板渲染发起表单、邀请操作、拒绝回执及发起人进度', async () => {
    const vm = require('node:vm')
    const { execFileSync } = require('node:child_process')
    const { resolve } = require('node:path')
    const path = 'pages/help/index.wxml'
    const context = { window: {}, console }
    vm.runInNewContext(execFileSync(process.env.WECHAT_WCC, [path], {
      cwd: resolve(__dirname, '../miniprogram'), encoding: 'utf8',
    }), context, { timeout: 3000 })
    const render = (p) => {
      function read(node) {
        if (typeof node === 'string') return node
        const attrs = node.attr || {}
        for (const key of ['bindtap', 'bindinput', 'bindchange'])
          if (attrs[key]) assert.equal(typeof p[attrs[key]], 'function', attrs[key])
        return (node.children || []).map(read).join('')
      }
      return read(context.$gwx(path)(p.data))
    }
    await join(3)
    const form = await page(2)
    assert.match(render(form), /具体集合点/)
    form.onUnload()
    await convert()
    const p = await page(3)
    assert.match(render(p), /接受并报名/)
    assert.doesNotMatch(render(p), /B317/)
    await p.reply(tap({ decision: 'decline' }))
    assert.match(render(p), /已拒绝/)
    assert.doesNotMatch(render(p), /接受并报名/)
    p.onUnload()
    const owner = await page(2)
    assert.match(render(owner), /已拒绝\s*1/)
    owner.onUnload()
    assert.deepEqual(errors, [])
  })
