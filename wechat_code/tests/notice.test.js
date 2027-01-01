const test = require('node:test')
const assert = require('node:assert/strict')
const { request, demo } = require('../miniprogram/services/api')
const { call, categories } = require('../miniprogram/pages/notice/common')
const pages = []
const cache = new Map()
const app = { globalData: { orgId: 'org01' } }
const dataKey = 'circle.identity.demo.v1'
const initial = () => cache.get(dataKey)
const files = new Set()
const errors = []
const notices = []
let routed, answer, preview, clip
global.getApp = () => app
global.wx = {
  getStorageSync: (k) => structuredClone(cache.get(k)),
  setStorageSync: (k, v) => cache.set(k, structuredClone(v)),
  removeStorageSync: (k) => cache.delete(k),
  env: { USER_DATA_PATH: 'wxfile://usr' },
  hideKeyboard() {},
  stopPullDownRefresh() {},
  setNavigationBarTitle() {},
  hideShareMenu() {},
  showShareMenu() {},
  showToast(o) {
    notices.push(o.title)
  },
  showModal(o) {
    if (!o.success) errors.push(o.content)
    else o.success(answer)
  },
  navigateBack() {
    routed = 'back'
  },
  redirectTo({ url }) {
    routed = url
  },
  setClipboardData(o) {
    clip = o.data
  },
  previewImage(o) {
    preview = o.current
  },
  async chooseMedia() {
    return { tempFiles: [{ tempFilePath: 'wxfile://temp/pic', size: 4567 }] }
  },
  async getImageInfo() {
    return { type: 'jpeg' }
  },
  getFileSystemManager() {
    return {
      copyFileSync(src, dest) {
        files.add(dest)
      },
      unlinkSync(path) {
        files.delete(path)
      },
    }
  },
}
const definitions = {}
for (const file of ['index', 'edit', 'detail']) {
  global.Page = (page) => {
    definitions[file] = page
  }
  require('../miniprogram/pages/notice/' + file)
}
async function open(file, query = {}) {
  const def = definitions[file]
  const p = {
    ...def,
    data: structuredClone(def.data),
    setData(update) {
      Object.assign(this.data, update)
    },
  }
  pages.push(p)
  await p.onLoad(query)
  if (p.onShow) await p.onShow()
  return p
}
const evt = (dataset, value) => ({ currentTarget: { dataset }, detail: { value } })
const op = (page, action) => page.act(evt({ op: action }))
const enter = (page, key, value) => page.input(evt({ key }, value))
const detail = (id) => call('detail', { id })
const draft = (changes = {}) => ({
  kind: 'event',
  category: categories[0],
  area: '东区',
  title: '周末手机课堂',
  description: '教授长者使用手机',
  images: [],
  place: '一号楼',
  reward: '',
  minimum: 1,
  capacity: 1,
  waitlist: true,
  merge: true,
  publicSummary: false,
  roles: [{ name: '讲师', minimum: 1, skill: '会用手机' }],
  deadline: Date.now() + 3600000,
  start: Date.now() + 7200000,
  end: Date.now() + 8000000,
  ...changes,
})
const create = async (changes) => (await call('create', { draft: draft(changes) })).id
const join = (id, version = 1) => call('join', { id, version, role: '讲师' })
const as = (i) => demo.switchUser(i)
test.beforeEach(() => {
  cache.clear()
  files.clear()
  errors.length = notices.length = 0
  app.globalData.orgId = 'org01'
  answer = { confirm: true }
  routed = preview = clip = ''
  as(2)
})
test.afterEach(() => {
  for (const page of pages.splice(0)) if (page.onUnload) page.onUnload()
  assert.deepEqual(errors, [])
})

test('旧版存档首次访问不丢失会员和授权，不重复播种，三圈隔离', async () => {
  const g = await request('grant.change', {
    agentId: 'u04',
    decision: 'grant',
    expiresAt: Date.now() + 60000,
  })
  assert.equal(initial().notices, undefined)
  assert.equal((await call('list')).items.length, 4)
  assert.equal((await call('list')).items.length, 4)
  assert.equal((await request('grant.list')).items[0].grantId, g.grantId)
  const id = await create()
  as(1)
  for (const orgId of ['org02', 'org03']) {
    assert.equal((await call('list', {}, orgId)).items.length, 1)
    await assert.rejects(call('detail', { id }, orgId), { code: 'NOT_FOUND' })
  }
  as(4)
  await assert.rejects(call('list'), { code: 'ORG_REQUIRED' })
  await assert.rejects(detail(id), { code: 'NOT_FOUND' })
  await assert.rejects(create(), { code: 'ORG_REQUIRED' })
})
test('圈外只读公开摘要，禁止报名、收藏、名单和私有信息', async () => {
  const id = await create({ publicSummary: true })
  as(4)
  const summary = await detail(id)
  assert.equal(summary.summary, true)
  for (const k of ['place', 'images', 'ownerId', 'entries', 'description', 'reward'])
    assert.ok(!(k in summary))
  await assert.rejects(join(id), { code: 'ORG_REQUIRED' })
  await assert.rejects(call('star', { id, enabled: true }), { code: 'ORG_REQUIRED' })
  as(2)
  await call('state', { id, version: 1, state: 'hidden' })
  as(4)
  await assert.rejects(detail(id), { code: 'NOT_FOUND' })
})
test('发布时检查标题、描述、日期、最低人数、名额、技能、岗位、区域、文件和有效期', async () => {
  for (const patch of [
    { title: '   ' },
    { title: '文'.repeat(41) },
    { description: '' },
    { place: '' },
    { start: 0 },
    { end: 1 },
    { deadline: Date.now() - 1 },
    { minimum: 2 },
    { capacity: 1.5 },
    { capacity: 1000 },
    { minimum: 0 },
    { roles: [{ name: '讲师', minimum: 2, skill: '' }] },
    { roles: [{ name: '', minimum: 1, skill: '' }] },
    {
      roles: [
        { name: 'A', minimum: 1, skill: '' },
        { name: 'A', minimum: 1, skill: '' },
      ],
      capacity: 2,
    },
    { area: '未知区域' },
    { category: '无效' },
    { images: ['tmp'] },
    { kind: 'help', days: 16 },
  ])
    await assert.rejects(create(patch), { code: 'INVALID' })
  assert.equal((await call('list')).items.length, 4)
})
test('代理只能代发，有效期、撤销和成员暂停立即生效，所有权归委托人', async () => {
  const { grantId } = await request('grant.change', {
    agentId: 'u04',
    decision: 'grant',
    expiresAt: Date.now() + 300000,
  })
  as(3)
  const form = await open('edit')
  assert.match(form.data.agents[1], /林小满/)
  form.pick(evt({ key: 'grant' }, '1'))
  form.setData({ title: '代发测试', description: '测试', place: '广场' })
  await form.submit()
  const id = routed.split('=')[1]
  const n = await detail(id)
  assert.equal(n.viaMe, true)
  assert.equal(n.mine, false)
  assert.ok(!JSON.stringify(n).includes('广场'))
  await assert.rejects(call('form', { id }), { code: 'DENIED' })
  await assert.rejects(call('state', { id, version: 1, state: 'hidden' }), { code: 'DENIED' })
  as(2)
  assert.equal((await detail(id)).mine, true)
  assert.equal((await detail(id)).place, '广场')
  await request('grant.change', { decision: 'revoke', agentId: 'u04', grantId })
  as(3)
  await assert.rejects(call('create', { grantId, draft: draft() }), { code: 'DENIED' })
  as(2)
  const grant = await request('grant.change', {
    decision: 'grant',
    agentId: 'u04',
    expiresAt: Date.now() + 300000,
  })
  initial().grants[0].expiresAt = Date.now() - 1
  as(3)
  await assert.rejects(call('create', { grantId: grant.grantId, draft: draft() }), {
    code: 'DENIED',
  })
  as(1)
  await request('org.decide', { memberId: 'mu04', version: 1, decision: 'block', reason: '暂停' })
  as(3)
  await assert.rejects(detail(id), { code: 'DENIED' })
  await assert.rejects(create(), { code: 'DENIED' })
})
test('提交重试幂等、重复报名、最后名额、过期版本、候补、退出、名单隔离', async () => {
  const payload = { draft: draft() }
  const options = { requestId: 'demo-duplicate-request-id' }
  const { id } = await request('notice.create', payload, options)
  assert.equal((await request('notice.create', payload, options)).id, id)
  assert.equal((await call('list')).items.length, 5)
  await assert.rejects(join(id), { code: 'DENIED' })
  as(3)
  await assert.rejects(call('join', { id, version: 1, role: '无效' }), { code: 'INVALID' })
  const a = join(id)
  as(1)
  const b = join(id)
  await a
  await assert.rejects(b, { code: 'STALE' })
  assert.equal((await detail(id)).status, '可候补')
  await join(id, 2)
  assert.equal((await detail(id)).entry.waiting, true)
  assert.deepEqual((await detail(id)).entries, [])
  await assert.rejects(join(id, 3), { code: 'INVALID' })
  as(2)
  const n = await detail(id)
  assert.deepEqual(
    n.entries.map((e) => e.name),
    ['周舟', '管理员']
  )
  assert.equal(n.roles[0].gap, 0)
  assert.equal(n.signed, 1)
  assert.equal(n.waiting, 1)
  await assert.rejects(
    call('update', { id, version: 3, draft: { ...payload.draft, capacity: 2 } }),
    /已有报名/
  )
  as(1)
  await call('leave', { id, version: 3 })
  as(3)
  await call('leave', { id, version: 4 })
  assert.equal((await detail(id)).signed, 0)
})
test('关闭候补时满员不可再报，截止后禁止编辑和报名，旧活动沿用规则快照', async () => {
  const id = await create({ waitlist: false })
  as(3)
  await join(id)
  as(1)
  assert.equal((await detail(id)).status, '已满员')
  await assert.rejects(join(id, 2), { code: 'INVALID' })
  const { rule } = await request('rule.get')
  const { previewId } = await request('rule.preview', {
    version: 1,
    draft: { ...rule, allowMerge: true },
  })
  await request('rule.activate', { version: 1, previewId })
  assert.equal((await call('form')).allowMerge, true)
  as(2)
  assert.equal((await call('form', { id })).allowMerge, false)
  assert.equal((await detail(await create())).merge, true)
  const row = initial().notices.find((x) => x.id === id)
  row.deadline = Date.now() - 1
  assert.equal((await detail(id)).status, '已截止')
  await assert.rejects(call('update', { id, version: 2, draft: draft() }), { code: 'INVALID' })
  as(1)
  await assert.rejects(join(id, 2), { code: 'INVALID' })
})
const point = '北侧楼梯口B317'
const photo = 'wxfile://usr/jl-notice-123.jpg'
function privateFree(value, ...secrets) {
  for (const secret of [point, photo, ...secrets])
    assert.ok(!JSON.stringify(value).includes(secret), '未授权返回了 ' + secret)
}
async function checkViews(id, ...secrets) {
  for (const action of ['notice.list', 'event.list', 'notice.detail', 'event.detail', 'inbox.list']) {
    const data = await request(action, action.endsWith('.detail') ? { id } : {})
    privateFree(data, ...secrets)
  }
}
test('A1 旧活动的具体地点、图片和正文引用不会进入搜索、摘要、分享或复制内容', async () => {
  const id = await create({ publicSummary: true, place: point, images: [photo] })
  const old = initial().notices.find((n) => n.id === id)
  delete old.venue
  old.title += point
  old.description += '，到北侧楼梯口 B317集合'
  old.reward = point
  old.roles[0].skill = '前往' + point
  const page = await open('detail', { id })
  assert.equal(page.data.item.place, point)
  page.copy()
  privateFree([clip, page.onShareAppMessage()])
  as(4)
  const summary = await detail(id)
  assert.equal(summary.area, '东区')
  privateFree(summary)
  as(3)
  await checkViews(id)
  await page.onShow()
  privateFree(page.data)
  assert.ok(!page.data.item.description.includes('B317'))
  const board = await open('index')
  board.search(evt({}, point))
  assert.equal(board.data.rows.length, 0)
  assert.equal(initial().notices.find((n) => n.id === id).place, point)
  await join(id)
  privateFree(initial().messages.filter((x) => x.targetId === 'event:' + id))
})
test('A1 发布人分享和访客打开链接时只展示区域，圈内场地不随标题公开', async () => {
  const venue = '艺术中心'
  const id = await create({ title: venue + '读书会', venue, place: point, publicSummary: true })
  const page = await open('detail', { id })
  page.copy()
  privateFree([clip, page.onShareAppMessage()], venue)
  as(4)
  privateFree(await detail(id), venue)
  as(3)
  assert.equal((await detail(id)).venue, venue)
})
test('A1 旧岗位名引用集合点时仍可选择岗位并正确报名', async () => {
  const id = await create({ place: point })
  const role = point + '引导员'
  initial().notices.find((n) => n.id === id).roles[0].name = role
  as(3)
  const page = await open('detail', { id })
  privateFree(page.data)
  await op(page, 'join')
  assert.equal(page.data.item.place, point)
  assert.equal(initial().notices.find((n) => n.id === id).entries[0].role, role)
})
test('A1 连续改期后，新报名者看不到曾用地点，取消后从旧链接重进也不再显示图片', async () => {
  const id = await create({ place: point, description: '在' + point + '报到', images: [photo] })
  const mid = '中庭C165'
  const last = '东门D824'
  for (const place of [mid, last]) {
    const { start, end, deadline, version } = await detail(id)
    await request('event.change', { id, version, deadline, start, end, place })
  }
  as(3)
  await join(id, 3)
  const before = await detail(id)
  assert.equal(before.place, last)
  assert.ok(!JSON.stringify(before).includes(point))
  assert.ok(!JSON.stringify(before).includes(mid))
  as(2)
  await request('event.cancel', { id, version: 4 })
  as(3)
  await checkViews(id, mid, last)
})
test('A1 正式报名可见，管理员、候补与获邀未接受者不可见，补位和退出即时生效', async () => {
  const id = await create({ place: point, images: [photo], venue: '实训中心' })
  as(1)
  await checkViews(id)
  assert.equal((await detail(id)).venue, '实训中心')
  as(3)
  await join(id)
  const n = await detail(id)
  assert.equal(n.place, point)
  assert.equal(n.session.place, point)
  assert.deepEqual(n.images, [photo])
  as(1)
  await join(id, 2)
  await checkViews(id)
  as(3)
  await request('event.leave', { id, version: 3 })
  await checkViews(id)
  as(1)
  const invite = await detail(id)
  assert.ok(invite.entry.inviteUntil)
  await checkViews(id)
  await request('event.accept', { id, version: invite.version })
  assert.equal((await detail(id)).place, point)
  as(2)
  await request('event.remove', { id, userId: 'u01', version: (await detail(id)).version, reason: point })
  as(1)
  await checkViews(id)
})
test('A1 改期前后地点、旧消息和暂停权限按当前身份过滤', async () => {
  const id = await create({ place: point, publicSummary: true, images: [photo] })
  as(3)
  await join(id)
  initial().messages.find((x) => x.targetId === 'event:' + id).title += point
  as(2)
  const { version, start, end, deadline } = await detail(id)
  const next = '楼下A739'
  await request('event.change', { id, version, start, end, deadline, place: next, venue: '实验楼' })
  as(1)
  await checkViews(id, next)
  as(3)
  const n = await detail(id)
  assert.equal(n.place, next)
  assert.equal(n.session.lastChange.place, point)
  assert.equal(n.venue, '实验楼')
  as(1)
  await request('org.decide', { memberId: 'mu04', version: 1, decision: 'block', reason: '暂停' })
  as(3)
  privateFree(await request('inbox.list'), next)
  for (const action of ['notice.detail', 'event.detail'])
    await assert.rejects(request(action, { id }), { code: 'DENIED' })
})
test('A1 圈内场地可编辑和检索，不能直接复制集合点，已有报名后由场次变更', async () => {
  const edit = await open('edit')
  edit.setData({ title: '读书会', description: '交流阅读', venue: '文体中心', place: point })
  await edit.submit()
  const id = routed.split('=')[1]
  assert.equal((await open('edit', { id })).data.venue, '文体中心')
  await assert.rejects(create({ venue: point, place: point }), { code: 'INVALID' })
  as(5) // 周舟在表单默认时段已发起示例活动
  const board = await open('index')
  board.search(evt({}, '文体中心'))
  assert.deepEqual(board.data.rows.map((n) => n.id), [id])
  await call('join', { id, version: 1 })
  as(2)
  const n = await detail(id)
  await assert.rejects(call('update', { id, version: n.version, draft: { ...n, venue: '其他场地' } }), /已有报名/)
})
test('A1 临时求助响应后可见，取消响应后收回', async () => {
  const id = await create({ kind: 'help', days: 1, place: point, images: [photo] })
  as(3)
  privateFree(await detail(id))
  await call('join', { id, version: 1 })
  assert.equal((await detail(id)).place, point)
  await call('leave', { id, version: 2 })
  privateFree(await detail(id))
})
test('广场搜索、组合筛选、清空、时间、排序、我的发布、收藏及下拉刷新', async () => {
  const p = await open('index')
  const pick = (key, i) => p.pick(evt({ key }, String(i)))
  const tab = (i) => p.switchTab(evt({ i }))
  const id = await create({ title: '新活动 ABC', place: '体育楼西门' })
  await p.onPullDownRefresh()
  assert.equal(p.data.rows[0].id, id)
  for (const word of [' abc ', '体育楼西门', '教授长者']) {
    p.search(evt({}, word))
    assert.equal(p.data.rows.length, 1)
  }
  pick('category', 2)
  assert.equal(p.data.rows.length, 0)
  p.clear()
  assert.equal(p.data.rows.length, 1)
  pick('area', p.areas.indexOf('图书馆'))
  pick('period', 2)
  pick('status', 1)
  assert.equal(p.data.rows[0].id, 'sample-1')
  pick('period', 1)
  assert.equal(p.data.rows.length, 0)
  p.reset()
  pick('period', 4)
  assert.equal(p.data.rows[0].kind, 'help')
  pick('period', 3)
  assert.equal(p.data.rows.length, 4)
  p.reset()
  pick('sort', 1)
  assert.equal(p.data.rows[0].id, id)
  tab(1)
  assert.ok(p.data.rows.every((n) => n.mine))
  tab(2)
  p.scope(evt({i:1}))
  assert.equal(p.data.rows.length, 0)
  tab(0)
  await p.star(evt({ id }))
  tab(3)
  assert.equal(p.data.rows[0].id, id)
  as(3)
  assert.equal((await detail(id)).starred, false)
  as(2)
  await p.star(evt({ id }))
  assert.equal(p.data.rows.length, 0)
})
test('表单、选图、预览、移除、失败回滚、持久化、编辑、分享及重置', async () => {
  const p = await open('edit')
  await p.addImage()
  p.preview(evt({ i: 0 }))
  assert.equal(preview, p.data.images[0])
  p.removeImage(evt({ i: 0 }))
  assert.deepEqual(p.data.images, [])
  await p.addImage()
  await p.submit()
  assert.match(errors.pop(), /标题/)
  assert.equal(files.size, 0)
  enter(p, 'title', '测试课堂')
  enter(p, 'description', '欢迎加入')
  enter(p, 'place', '教学楼')
  enter(p, 'publicSummary', true)
  p.addRole()
  p.addRole()
  p.removeRole(evt({ i: 1 }))
  p.input(evt({ key: 'roles', i: 0, field: 'name' }, '老师'))
  p.input(evt({ key: 'times', i: 0, field: 'time' }, '13:00'))
  await Promise.all([p.submit(), p.submit()])
  assert.equal(files.size, 1)
  assert.equal(initial().notices.length, 7)
  const id = routed.split('=')[1]
  const page = await open('detail', { id })
  page.onHide()
  assert.ok(files.has(page.data.item.images[0]))
  page.preview(evt({ i: 0 }))
  assert.equal(preview, page.data.item.images[0])
  assert.ok(page.onShareAppMessage().path.endsWith(id))
  page.copy()
  assert.match(clip, /测试课堂/)
  const edit = await open('edit', { id })
  enter(edit, 'title', '改名后')
  edit.removeImage(evt({ i: 0 }))
  await edit.submit()
  assert.equal(routed, 'back')
  assert.equal(files.size, 0)
  assert.equal((await detail(id)).title, '改名后')
  demo.reset()
  as(2)
  assert.equal((await call('list')).items.length, 4)
})
test('求助响应、取消弹窗、收藏、举报、消息、标记解决和下架保留记录', async () => {
  const edit = await open('edit')
  edit.kind(evt({ i: 1 }))
  assert.equal(edit.data.category, 3)
  edit.setData({ title: '借书', description: '需要一本教材' })
  await edit.submit()
  const id = routed.split('=')[1]
  as(3)
  const p = await open('detail', { id })
  try {
    assert.equal(p.data.item.status, '求助中')
    answer = { confirm: false }
    await op(p, 'join')
    assert.equal(p.data.item.signed, 0)
    answer = { confirm: true, content: '示例举报' }
    await op(p, 'star')
    assert.ok(p.data.item.starred)
    await op(p, 'report')
    assert.ok(p.data.item.reported)
    await assert.rejects(call('report', { id, reason: '重复' }), { code: 'INVALID' })
    await op(p, 'join')
    assert.equal(p.data.item.signed, 1)
    await op(p, 'leave')
    assert.equal(p.data.item.signed, 0)
    await op(p, 'join')
  } finally {
    p.onUnload()
  }
  as(1)
  assert.match((await request('inbox.list')).items[0].title, /示例举报/)
  as(2)
  const mine = await open('detail', { id })
  try {
    assert.equal(mine.data.item.entries[0].name, '周舟')
    await op(mine, 'solved')
    assert.equal(mine.data.item.status, '已解决')
    await op(mine, 'hidden')
    assert.equal(mine.data.item.status, '已下架')
  } finally {
    mine.onUnload()
  }
  as(3)
  const board = await open('index')
  assert.ok(!board.data.rows.some((n) => n.id === id))
  board.switchTab(evt({ i: 2 }))
  board.scope(evt({i:2}))
  assert.equal(board.data.rows[0].id, id)
  assert.equal((await request('inbox.list')).items[0].targetId, id)
  as(1)
  await assert.rejects(detail(id), { code: 'NOT_FOUND' })
})
test('本人取消招募，报名人获知，禁止后续报名', async () => {
  const id = await create()
  as(3)
  await join(id)
  as(2)
  await call('state', { id, version: 2, state: 'cancelled' })
  as(3)
  assert.match((await request('inbox.list')).items[0].title, /已取消/)
  as(1)
  await assert.rejects(join(id, 3), { code: 'INVALID' })
})

test('模拟停留至截止，广场和详情自动刷新，返回后恢复筛选条件', async () => {
  const id = await create()
  initial().notices.find((n) => n.id === id).deadline = Date.now() + 120
  const board = await open('index')
  board.search(evt({}, '周末手机课堂'))
  const page = await open('detail', { id })
  assert.equal(page.data.item.open, true)
  await new Promise((r) => setTimeout(r, 350))
  assert.equal(page.data.canEdit, false)
  assert.equal(board.data.rows.length, 1)
  assert.equal(board.data.rows[0].status, '已截止')
  board.onHide()
  await board.onShow()
  assert.equal(board.data.rows[0].id, id)
  await assert.rejects(call('form', { id }), /不可编辑/)
})

test('已有报名仍可修改描述，原时间和岗位保持不变，报名人收到消息', async () => {
  const id = 'sample-0'
  as(3)
  await join(id)
  as(2)
  const p = await open('edit', { id })
  assert.equal(p.data.locked, true)
  enter(p, 'description', '请带笔记本')
  await p.submit()
  assert.equal((await detail(id)).description, '请带笔记本')
  as(3)
  assert.match((await request('inbox.list')).items[0].title, /更新/)
})
test('切换应用身份后能查找本人新发布的需求，修改和收藏跨页面保存', async () => {
  as(0)
  await request('org.apply', { method: 'invite', inviteCode: 'JL2026' })
  const form = await open('edit')
  form.setData({ title: '羽毛球新手体验', description: '欢迎报名', place: '场地二' })
  await form.submit()
  const id = routed.split('=')[1]
  const mine = await open('index', { tab: 'mine' })
  assert.equal(mine.data.rows[0].id, id)
  mine.onHide()
  as(2)
  const p = await open('index')
  p.search(evt({}, '张统豪'))
  assert.deepEqual(
    p.data.rows.map((n) => n.id),
    [id]
  )
  const page = await open('detail', { id })
  await op(page, 'star')
  await op(page, 'join')
  page.onHide()
  await p.onShow()
  assert.equal(p.data.rows[0].starred, true)
  assert.equal(p.data.rows[0].signed, 1)
  as(0)
  const board = await open('index', { tab: 'mine' })
  assert.equal(board.data.rows[0].starred, false)
  assert.equal((await detail(id)).entries[0].name, '林小满')
})

test('图片写入或缓存失败后可重试，不留下半份需求', async () => {
  const p = await open('edit')
  p.setData({ title: '测试图片', description: '图文', place: '场地' })
  await p.addImage()
  const fs = wx.getFileSystemManager
  const save = wx.setStorageSync
  try {
    wx.getFileSystemManager = () => ({
      copyFileSync() {
        throw Error('full')
      },
    })
    await p.submit()
    assert.match(errors.pop(), /图片保存失败/)
    wx.getFileSystemManager = fs
    wx.setStorageSync = () => {
      throw Error('full')
    }
    await p.submit()
    assert.match(errors.pop(), /存储空间/)
    assert.equal(files.size, 0)
    assert.equal(initial().notices.length, 6)
  } finally {
    wx.setStorageSync = save
    wx.getFileSystemManager = fs
  }
  await p.submit()
  assert.equal(files.size, 1)
  demo.reset()
  assert.equal(files.size, 0)
})
test('三个页面的点击、表单、选择器事件均有对应处理函数', () => {
  const fs = require('node:fs')
  const path = require('node:path')
  for (const [file, page] of Object.entries(definitions)) {
    const xml = fs.readFileSync(
      path.join(__dirname, '../miniprogram/pages/notice/' + file + '.wxml'),
      'utf8'
    )
    for (const [, method] of xml.matchAll(/(?:bind|catch)[a-z]+="(\w+)"/g)) {
      assert.equal(typeof page[method], 'function', file + ' missing ' + method)
    }
  }
})
