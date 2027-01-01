// 只使用本测试进程内的微信存储和时钟。
const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { demo, request } = require('../miniprogram/services/api')
const local = new Map()
const state = () => local.get('circle.identity.demo.v1')
const notice = (id) => state().notices.find((n) => n.id === id)
const orgId = 'org01'
const hour = 3600000
const sample = 'sample-1'
let errors, time, permit
global.getApp = () => ({ globalData: { orgId } })
global.wx = {
  getStorageSync: (key) => structuredClone(local.get(key)),
  setStorageSync: (key, value) => local.set(key, structuredClone(value)),
  showModal(options) {
    if (options.success) options.success({ confirm: permit })
    else errors.push(options.content)
  },
  stopPullDownRefresh() {},
  showToast() {},
}
beforeEach((t) => {
  local.clear()
  errors = []
  permit = true
  time = +new Date(2026, 11, 31, 9)
  t.mock.method(Date, 'now', () => time)
})
afterEach(() => assert.deepEqual(errors, []))
function as(index, action, payload = {}, options = {}) {
  demo.switchUser(index)
  return request(action, payload, options)
}
const open = (index = 3, noticeId = sample) => as(index, 'group.open', { noticeId })
const detail = (index, groupId) => as(index, 'group.detail', { groupId })
const list = async (index) => (await as(index, 'group.list')).items
const mail = async (index, groupId) => (await as(index, 'inbox.list')).items
  .filter((m) => m.targetId === 'group:' + groupId)
const act = (index, action, id = sample, extra = {}) =>
  as(index, action, { id, version: notice(id).version, ...extra })
const join = (index, id) => act(index, 'notice.join', id)
const send = (index, groupId, text, announcement = false) =>
  as(index, 'group.send', { groupId, text, announcement })
const deny = (promise) => assert.rejects(promise, { code: 'DENIED' })
async function existing() {
  const { groupId } = await open()
  await join(2)
  await join(5)
  return groupId
}
const draftOf = async (groupId) =>
  (await as(3, 'group.draft', { groupId, noticeId: sample })).draft
async function next(groupId) {
  return {
    groupId,
    noticeId: sample,
    draft: {
      ...await draftOf(groupId), title: '周末加练', place: '新楼 311',
      start: time + 49 * hour, deadline: time + 48 * hour, end: time + 50 * hour,
    },
  }
}
test('A3 旧存档按需建群，发起人和正式成员只开一个群，管理员、代发人及跨圈用户无权读取', async () => {
  await as(3, 'notice.list')
  notice(sample).authorId = 'u01'
  await join(2)
  const [owner, participant] = await Promise.all([open(3), open(2)])
  assert.deepEqual(owner, participant)
  const { groupId } = owner
  assert.ok(groupId && groupId !== sample)
  assert.equal((await list(2)).length, 1)
  assert.equal((await detail(3, groupId)).members.length, 2)
  assert.deepEqual(await list(1), [])
  await deny(open(1))
  await deny(detail(1, groupId))
  await assert.rejects(detail(4, groupId), { code: 'ORG_REQUIRED' })
  await assert.rejects(as(1, 'group.detail', { groupId }, { orgId: 'org02' }), { code: 'NOT_FOUND' })
  await assert.rejects(open(2, 'sample-3'))
})
test('A3 候补和获邀者没有群权限，接受后可进，退出报名和移除即时失权', async () => {
  const { groupId } = await open()
  notice(sample).capacity = 1
  notice(sample).minimum = 1
  await join(2)
  await join(5)
  await deny(open(5))
  await deny(detail(5, groupId))
  await act(2, 'event.leave')
  assert.ok(notice(sample).entries[0].inviteUntil)
  await deny(detail(5, groupId))
  await deny(detail(2, groupId))
  await act(5, 'event.accept')
  assert.equal((await open(5)).groupId, groupId)
  assert.equal((await detail(5, groupId)).members.length, 2)
  await act(3, 'event.remove', sample, { userId: 'u06', reason: '时间有变' })
  await deny(detail(5, groupId))
})
test('A3 仅群主能发群通知，群聊未读独立且已读游标不回退，站内信不含群正文或旧集合点', async () => {
  const groupId = await existing()
  notice(sample).place = 'B317'
  notice(sample).priorPlaces = ['北门']
  notice(sample).title = '北门 B317'
  await deny(send(2, groupId, '伪造通知', true))
  for (const bad of ['', '  ', '多'.repeat(301), 1])
    await assert.rejects(send(2, groupId, bad), { code: 'INVALID' })
  await send(2, groupId, '讨论 B 317')
  await send(3, groupId, '北门集合', true)
  const { messages, unread } = await detail(5, groupId)
  assert.equal(unread, 2)
  assert.equal(messages.length, 2)
  assert.equal((await list(2))[0].unread, 1)
  assert.equal((await mail(5, groupId)).length, 1)
  assert.doesNotMatch(JSON.stringify(await mail(5, groupId)), /北门|317|讨论|集合/)
  assert.doesNotMatch(JSON.stringify(await detail(5, groupId)), /北门|317/)
  const read = (i) => as(5, 'group.read', { groupId, messageId: messages[i].id })
  await read(0)
  assert.equal((await list(5))[0].unread, 1)
  await read(1)
  await read(0)
  assert.equal((await list(5))[0].unread, 0)
  assert.equal((await list(2))[0].unread, 1)
  await assert.rejects(as(5, 'group.read', { groupId, messageId: 'bad' }))
})
test('A3 退群不退活动，旧链接和重复打开不可读取；暂停用户也不能收新群通知', async () => {
  const groupId = await existing()
  await as(2, 'group.leave', { groupId })
  await deny(detail(2, groupId))
  await deny(open(2))
  await deny(send(2, groupId, '重发'))
  assert.deepEqual(await list(2), [])
  assert.ok((await as(2, 'notice.detail', { id: sample })).entry)
  state().members.find((m) => m.orgId === orgId && m.userId === 'u06').status = 'blocked'
  await deny(detail(5, groupId))
  await send(3, groupId, '请查看', true)
  assert.deepEqual(await mail(2, groupId), [])
  assert.deepEqual(await mail(5, groupId), [])
  assert.equal((await detail(3, groupId)).members.length, 1)
})
test('A3 历史群通知按现有权限显示，暂停失去资格后重新报名恢复入口，主动退群仍不可进', async () => {
  const groupId = await existing()
  await send(3, groupId, '群内模拟通知', true)
  const messageFor = async (index, id) =>
    (await as(index, 'inbox.list')).items.find((m) => m.messageId === id)
  const [left] = await mail(2, groupId)
  const [suspended] = await mail(5, groupId)
  await as(2, 'group.leave', { groupId })
  const hidden = await messageFor(2, left.messageId)
  assert.equal(hidden.targetId, '')
  assert.match(hidden.title, /无法进入/)
  assert.doesNotMatch(hidden.title, /群内模拟通知/)
  await as(2, 'inbox.read', { messageId: left.messageId })
  assert.ok((await messageFor(2, left.messageId)).readAt)
  assert.equal(state().messages.find((m) => m.messageId === left.messageId).targetId, left.targetId)
  const member = () => state().members.find((m) => m.orgId === orgId && m.userId === 'u06')
  member().status = 'blocked'
  assert.equal((await messageFor(5, suspended.messageId)).targetId, '')
  member().status = 'active'
  // 开场前暂停会一并释放原名额，恢复成员身份不能直接取回群权限。
  assert.equal((await messageFor(5, suspended.messageId)).targetId, '')
  await join(5)
  assert.deepEqual(await messageFor(5, suspended.messageId), suspended)
  assert.equal((await messageFor(2, left.messageId)).targetId, '')
})
test('A3 复办只复制可编辑公开字段，重新校验规则、时间冲突和名额，无旧签到或代发授权', async () => {
  const groupId = await existing()
  Object.assign(notice(sample), {
    place: '旧楼 112', venue: '图书馆', description: '旧楼112 练习',
    images: ['/demo/jl-notice-abc.jpg'], authorId: 'u01', publicSummary: true,
  })
  notice(sample).entries[0].attendance = 'present'
  const draft = await draftOf(groupId)
  assert.equal(draft.place, '')
  assert.deepEqual(draft.images, [])
  assert.doesNotMatch(JSON.stringify(draft), /旧楼|112|entryId|attendance|jl-notice|authorId|confirmedAt/)
  const data = await next(groupId)
  const repeat = (patch) => as(3, 'group.repeat', { ...data, draft: { ...data.draft, ...patch } })
  await deny(as(2, 'group.repeat', data))
  await deny(as(2, 'group.draft', { groupId, noticeId: sample }))
  await assert.rejects(repeat({ place: '' }), { code: 'INVALID' })
  await assert.rejects(repeat({ capacity: 0 }), { code: 'INVALID' })
  const { start, end, deadline } = notice(sample)
  await assert.rejects(repeat({ start, end, deadline }), /时间/)
  assert.equal((await detail(3, groupId)).events.length, 1)
  state().rules.push({ ...state().rules[0], ruleVersion: 2, allowMerge: true })
  const { id } = await repeat({
    merge: true, publicSummary: true, grantId: '伪造', entries: notice(sample).entries,
    images: notice(sample).images, authorId: 'u01', ownerId: 'u01',
  })
  const n = notice(id)
  assert.equal(n.groupId, groupId)
  assert.equal(n.ruleVersion, 2)
  assert.equal(n.authorId, n.ownerId)
  assert.equal(n.ownerId, 'u04')
  assert.equal(n.title, '周末加练')
  assert.equal(n.merge, false)
  assert.equal(n.publicSummary, false)
  assert.deepEqual(n.entries, [])
  assert.deepEqual(n.images, [])
  assert.equal((await detail(2, groupId)).events.length, 2)
  assert.doesNotMatch(JSON.stringify(await detail(2, groupId)), /旧楼|新楼|311|112/)
  assert.equal((await as(2, 'notice.detail', { id })).place, '')
  await join(2, id)
  assert.equal((await as(2, 'notice.detail', { id })).place, '新楼 311')
  assert.ok(notice(id).entries[0].entryId)
  assert.notEqual(notice(id).entries[0].entryId, notice(sample).entries[0].entryId)
  assert.equal(notice(id).entries[0].attendance, undefined)
  assert.equal((await open(2, id)).groupId, groupId)
})
test('A3 定向补招仅通知指定群成员，不能替他报名，满员、无关场次和非发起人被拒绝', async () => {
  const groupId = await existing()
  const data = await next(groupId)
  Object.assign(data.draft, { capacity: 1, minimum: 1 })
  const { id } = await as(3, 'group.repeat', data)
  const recruit = (i, userId, noticeId = id) => as(i, 'group.recruit', { groupId, noticeId, userId })
  const prior = (await mail(2, groupId)).length
  await deny(recruit(2, 'u06'))
  await assert.rejects(recruit(3, 'u01'))
  await assert.rejects(recruit(3, 'u02', 'sample-0'))
  await recruit(3, 'u02')
  assert.equal((await mail(2, groupId)).length, prior + 1)
  assert.match((await mail(2, groupId))[0].title, /补招/)
  assert.ok(!(await mail(5, groupId)).some((m) => m.title.includes('补招')))
  assert.doesNotMatch(JSON.stringify(await detail(5, groupId)), /定向补招/)
  assert.deepEqual(notice(id).entries, [])
  await join(2, id)
  await assert.rejects(recruit(3, 'u06'))
})
test('A3 合办待确认不建新群，转场和恢复不共享原群，取消不保留群权限', async () => {
  const groupId = await existing()
  await send(2, groupId, '原群讨论')
  const mergedId = 'fresh-merge'
  const n = notice(sample)
  const [member] = n.entries.splice(0, 1)
  state().notices.push({ ...n, id: mergedId, mergedFrom: [sample], entries: [member], provisional: true })
  await deny(detail(2, groupId))
  await deny(open(2, mergedId))
  notice(mergedId).provisional = false
  const merged = await open(2, mergedId)
  assert.notEqual(merged.groupId, groupId)
  assert.doesNotMatch(JSON.stringify(await detail(2, merged.groupId)), /原群讨论/)
  notice(mergedId).state = 'cancelled'
  notice(sample).entries.push(member)
  await deny(detail(2, merged.groupId))
  assert.match(JSON.stringify(await detail(2, groupId)), /原群讨论/)
})

let pageDefinition
async function page(user, query = {}) {
  demo.switchUser(user)
  global.Page = (definition) => { pageDefinition = definition }
  require('../miniprogram/pages/group/index')
  const p = {
    ...pageDefinition, data: structuredClone(pageDefinition.data),
    setData(data) { Object.assign(this.data, data) },
  }
  p.onLoad({ orgId, ...query })
  await p.onShow()
  return p
}
const tap = (dataset, value) => ({ currentTarget: { dataset }, detail: { value } })
test('A3 页面从活动详情和群列表进入，刷新已读，退群需确认，身份变更清理消息', async () => {
  const groupId = await existing()
  const p = await page(3, { noticeId: sample })
  p.input(tap({ key: 'text' }, '仅群内可见'))
  p.input(tap({ key: 'announcement' }, true))
  await Promise.all([p.send(), p.send()])
  const groups = await page(2)
  assert.equal(groups.data.rows[0].unread, 1)
  const member = await page(2, { groupId })
  assert.equal(member.data.item.messages.length, 1)
  assert.equal((await list(2))[0].unread, 0)
  permit = false
  await member.leave()
  assert.equal(member.data.item.groupId, groupId)
  permit = true
  await member.leave()
  assert.equal(member.data.item, null)
  await deny(detail(2, groupId))
  demo.switchUser(1)
  await p.onShow()
  assert.ok(errors.shift())
  assert.doesNotMatch(JSON.stringify(p.data), /仅群内可见/)
})
test('A3 从我的活动群打开再退群复用上层列表，从场次直接进群则留在群列表', async (t) => {
  const groupId = await existing()
  const listPage = await page(2)
  listPage.route = 'pages/group/index'
  const child = await page(2, { groupId })
  let stack = [listPage, child]
  let back = 0
  global.getCurrentPages = () => stack
  wx.navigateBack = (options) => {
    back++
    if (options && options.complete) options.complete()
  }
  t.after(() => { delete global.getCurrentPages; delete wx.navigateBack })
  await child.leave()
  assert.equal(back, 1)
  assert.equal(child.data.item, null)
  await listPage.onShow()
  assert.deepEqual(listPage.data.rows, [])
  const direct = await page(5, { noticeId: sample })
  stack = [{ route: 'pages/notice/detail', orgId }, direct]
  await direct.leave()
  assert.equal(back, 1)
  assert.deepEqual(direct.data.rows, [])
})
test('A3 页面可编辑复办安排并选择补招对象，重复点击只建一个新场', async () => {
  const groupId = await existing()
  const p = await page(3, { groupId })
  await p.edit(tap({ id: sample }))
  assert.equal(p.data.draft.place, '')
  p.field(tap({ key: 'title' }, '复办口语练习'))
  p.field(tap({ key: 'place' }, '新地点'))
  for (const i of [0, 1, 2])
    p.field(tap({ key: 'times', i, field: 'date' }, '2027-01-04'))
  await Promise.all([p.publish(), p.publish()])
  assert.equal(p.data.item.events.length, 2)
  const n = p.data.item.events[0]
  assert.equal(notice(n.id).place, '新地点')
  assert.equal(notice(n.id).title, '复办口语练习')
  await p.recruit(tap({ id: n.id }, 0))
  assert.ok((await mail(2, groupId)).some((m) => m.title.includes('补招')))
})

test('A3 复办场隐藏后不再提示通过旧复办或补招消息报名，普通消息保留', async () => {
  const groupId = await existing()
  const { id } = await as(3, 'group.repeat', await next(groupId))
  await as(3, 'group.recruit', { groupId, noticeId: id, userId: 'u02' })
  await send(3, groupId, '普通讨论内容')
  const p = await page(2, { groupId })
  const invites = () => p.data.item.messages.filter((m) => ['repeat', 'recruit'].includes(m.kind))
  assert.equal(invites().length, 2)
  assert.ok(invites().every((m) => m.url && m.text.includes('报名')))
  notice(id).state = 'hidden'
  await p.onShow()
  assert.equal(invites().length, 2)
  assert.ok(invites().every((m) => !m.url && m.text.includes('已不可用')))
  assert.ok(p.data.item.messages.some((m) => m.text === '普通讨论内容'))
  assert.deepEqual(p.data.item.events.map((n) => n.id), [sample])
})

test('A3 未按期确认的成员在截止时自动刷新页面并失去群权限，正常结案保留原群', async (t) => {
  const groupId = await existing()
  await act(5, 'event.confirm')
  await send(5, groupId, '讨论区文本')
  let refresh, delay, refreshed
  t.mock.method(global, 'setTimeout', (callback, ms) => {
    refresh = callback
    delay = ms
    return {}
  })
  const p = await page(2, { groupId })
  const reload = p.reload.bind(p)
  p.reload = () => { refreshed = reload() }
  time += delay
  assert.ok(time >= notice(sample).deadline && time < notice(sample).start)
  refresh()
  await refreshed
  assert.ok(errors.shift())
  assert.equal(p.data.item, null)
  assert.doesNotMatch(JSON.stringify(p.data), /讨论区文本/)
  p.onUnload()
  time = notice(sample).start
  await act(3, 'event.check', sample, { userId: 'u06', attendance: 'present' })
  time = notice(sample).end
  await act(3, 'event.finish', sample, { outcome: '顺利完成' })
  const result = await detail(5, groupId)
  assert.equal(result.events[0].closed, true)
  assert.ok(result.messages[0].text.includes('讨论区文本'))
  assert.ok((await detail(3, groupId)).events[0].canRepeat)
})

if (process.env.WECHAT_WCC)
  test('A3 微信模板渲染，群列表、通知、场次入口、成员和复办表单按钮均有处理函数', async () => {
    const { execFileSync } = require('node:child_process')
    const path = 'pages/group/index.wxml'
    const code = execFileSync(process.env.WECHAT_WCC, [path], {
      cwd: require('node:path').resolve(__dirname, '../miniprogram'), encoding: 'utf8',
      maxBuffer: 12 * 1024 * 1024,
    })
    const context = { window: {}, console }
    require('node:vm').runInNewContext(code, context, { timeout: 3000 })
    const draw = context.$gwx(path)
    const links = []
    function render(p) {
      function scan(node) {
        if (typeof node === 'string') return node
        const attrs = node.attr || {}
        for (const key of ['bindtap', 'catchtap', 'bindinput', 'bindchange'])
          if (attrs[key]) assert.equal(typeof p[attrs[key]], 'function', attrs[key])
        if (attrs['data-url']) links.push(attrs['data-url'])
        return (node.children || []).map(scan).join('')
      }
      return scan(draw(p.data))
    }
    const groupId = await existing()
    await send(3, groupId, '周末练习', true)
    assert.match(render(await page(2)), /未读/)
    const p = await page(3, { groupId })
    assert.match(render(p), /周末练习/)
    p.tab(tap({ i: 2 }))
    assert.match(render(p), /退出活动群/)
    p.tab(tap({ i: 1 }))
    assert.match(render(p), /复办/)
    assert.ok(links.some((url) => url.includes('notice/detail') && url.includes('id=' + sample)))
    await p.edit(tap({ id: sample }))
    assert.match(render(p), /具体集合点/)
    p.cancel()
    assert.ok(!p.data.draft)
    const member = await page(2, { groupId })
    member.tab(tap({ i: 1 }))
    assert.doesNotMatch(render(member), /复办|定向补招/)
  })
