// 在独立内存中使用实际 Page、演示服务和业务逻辑，避免改动开发者工具中的成员。
const test = require('node:test')
const assert = require('node:assert/strict')
const { demo, request } = require('../miniprogram/services/api')
const { openService } = require('../miniprogram/pages/identity/navigation')
const tap = (dataset) => ({ currentTarget: { dataset } })
const input = (value) => ({ detail: { value } })
const settle = async (page) => {
  for (let i = 0; i < 50 && (page.data.busy || page.data.loading); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.ok(!page.data.busy && !page.data.loading, '操作超时')
}

function setup(t) {
  const storage = new Map()
  const app = { globalData: { orgId: 'org01' } }
  const ui = { dialogs: [], images: [], refreshes: 0, routes: [] }
  global.getApp = () => app
  global.wx = {
    getStorageSync: (k) => structuredClone(storage.get(k)),
    setStorageSync: (k, value) => storage.set(k, structuredClone(value)),
    hideKeyboard() {},
    stopPullDownRefresh() { ui.refreshes++ },
    showModal(options) { ui.dialogs.push(options) },
    showToast() {},
    previewImage({ urls }) { ui.images.push(...urls) },
    navigateTo({ url, complete }) { ui.routes.push(url); complete() },
  }
  let page
  global.Page = (options) => { page = options }
  const file = require.resolve('../miniprogram/pages/identity/admin')
  delete require.cache[file]
  require(file)
  page.setData = (changes) => Object.assign(page.data, changes)
  demo.switchUser(1)
  global.getCurrentPages = () => [page]
  const choose = (i) => page.filter(tap({ i }))
  const search = (value) => {
    page.search(input(value))
    return page.confirmSearch()
  }
  async function respond(confirm, content) {
    const dialog = ui.dialogs.shift()
    assert.ok(dialog?.success)
    dialog.success({ confirm, content })
    dialog.complete()
    await settle(page)
  }
  t.after(() => { page.onUnload(); t.mock.restoreAll() })
  return { page, ui, choose, search, respond }
}

test('输入后切换五个分类，清空、快速输入、下拉刷新及清空未完成的搜索', async (t) => {
  const { page, ui, choose, search } = setup(t)
  await page.onShow()
  await search('  林小  ')
  for (const i of [1, 2, 3, 4, 0]) {
    await choose(i)
    assert.equal(page.data.tab, i)
    assert.equal(page.data.keyword.trim(), '林小')
    assert.deepEqual(page.data.items.map((row) => row.membership.userId), [0, 2].includes(i) ? ['u02'] : [])
  }
  page.search(input('U0'))
  page.search(input('U04'))
  await settle(page)
  assert.equal(page.data.items[0].displayName, '周舟')
  await page.onPullDownRefresh()
  assert.equal(ui.refreshes, 1)
  assert.equal(page.data.items.length, 1)
  page.search(input('查无此人'))
  await page.clearSearch()
  assert.equal(page.data.keyword, '')
  assert.equal(page.data.searching, false)
  assert.equal(page.data.items.length, 4) // 含独立复核用的备用管理员
  assert.equal(ui.dialogs.length, 0)
})

test('搜索后暂停与恢复，取消、空原因、重复点击、过期按钮和管理员本人保护', async (t) => {
  const { page, ui, search, respond, choose } = setup(t)
  await page.onShow()
  const admin = page.data.items.find((x) => x.membership.role === 'admin')
  page.decide(tap({ memberId: admin.key, op: 'block' }))
  await search('U02')
  page.decide(tap({ memberId: 'stale', op: 'block' }))
  assert.equal(ui.dialogs.length, 0)
  const memberId = page.data.items[0].key
  const block = tap({ memberId, op: 'block' })
  page.decide(block)
  page.decide(block)
  assert.equal(ui.dialogs.length, 1)
  assert.match(ui.dialogs[0].title, /暂停权限.*林小满/)
  await respond(false)
  page.decide(block)
  await respond(true, '  ')
  assert.match(ui.dialogs.shift().content, /处理原因/)
  assert.equal(page.data.items[0].statusLabel, '已加入')
  page.decide(block)
  await respond(true, '测试暂停')
  assert.equal(page.data.items[0].statusLabel, '已暂停')
  await choose(2)
  assert.equal(page.data.items.length, 0)
  await choose(4)
  assert.equal(page.data.items[0].membership.reason, '测试暂停')
  page.decide(tap({ memberId, op: 'restore' }))
  await respond(true, '复核通过')
  assert.equal(page.data.items.length, 0)
  await choose(2)
  assert.equal(page.data.items[0].key, memberId)
  assert.deepEqual(ui.routes, [])
})

test('待审材料预览、退回、重新申请、同意加入及申请人消息', async (t) => {
  const { page, ui, choose, respond } = setup(t)
  demo.switchUser(0)
  const { fileId } = await request('file.prepare', { purpose: 'org', mime: 'image/png', bytes: 120 })
  await request('file.complete', { fileId, storageId: 'local-test.png' })
  const apply = { method: 'review', statement: '测试申请' }
  const { membership } = await request('org.apply', { ...apply, fileIds: [fileId] })
  const { memberId } = membership
  demo.switchUser(1)
  await choose(1)
  assert.equal(page.data.items[0].statement, apply.statement)
  page.preview(tap({ id: fileId }))
  await settle(page)
  assert.deepEqual(ui.images, ['local-test.png'])
  page.decide(tap({ memberId, op: 'reject' }))
  await respond(true, '须补充材料')
  assert.equal(page.data.items.length, 0)
  await choose(3)
  assert.equal(page.data.items[0].membership.reason, '须补充材料')
  assert.equal(page.data.items[0].fileIds, undefined)
  demo.switchUser(0)
  await request('org.apply', apply)
  demo.switchUser(1)
  await choose(1)
  page.decide(tap({ memberId, op: 'approve' }))
  await respond(true)
  assert.equal(page.data.items.length, 0)
  demo.switchUser(0)
  const mail = await request('inbox.list')
  assert.match(mail.items[0].title, /通过/)
  assert.ok(mail.items.some((x) => x.title.includes('须补充材料')))
})

test('加载更多、请求失败重试、旧请求晚返回、退出时取消尚未完成的搜索', async (t) => {
  const { page, ui, search } = setup(t)
  let release
  const late = new Promise((resolve) => { release = resolve })
  const rows = (id, cursor = null) => ({
    code: 'OK', data: {
      items: [{ membership: { memberId: id, status: 'active' }, displayName: id }],
      nextCursor: cursor,
    },
  })
  let failed = false
  t.mock.method(demo, 'call', async ({ payload }) => {
    if (payload.keyword === '先') return late
    if (!failed) { failed = true; throw Error('模拟失败') }
    if (payload.cursor) {
      assert.equal(payload.keyword, '后')
      return rows('m2')
    }
    return rows('m1', '1')
  })
  const slow = search('先')
  await search('后')
  assert.equal(page.data.failed, true)
  assert.equal(ui.dialogs.length, 1)
  await page.confirmSearch()
  assert.equal(page.data.failed, false)
  await page.more()
  release(rows('旧数据'))
  await slow
  assert.deepEqual(page.data.items.map((x) => x.key), ['m1', 'm2'])
  page.search(input('退出'))
  page.onHide()
  await new Promise((resolve) => setTimeout(resolve, 240))
  assert.equal(demo.call.mock.callCount(), 4)
})

test('圈子详情在后台时不能接收活动与互助入口的点击，返回后可正常打开', (t) => {
  const { page, ui } = setup(t)
  const detail = { openService }
  const notice = tap({ url: '../notice/index' })
  global.getCurrentPages = () => [detail, page]
  detail.openService(notice)
  assert.deepEqual(ui.routes, [])
  global.getCurrentPages = () => [detail]
  detail.openService(notice)
  assert.deepEqual(ui.routes, ['../notice/index'])
})
