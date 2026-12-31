const test = require('node:test')
const assert = require('node:assert/strict')

test('模拟微信缓存与页面生命周期，申请人提交、管理员批准、申请人回查', async () => {
  const local = new Map()
  const app = { globalData: { orgId: 'org01' } }
  global.getApp = () => app
  global.wx = {
    getStorageSync: (key) => local.get(key),
    setStorageSync: (key, value) => local.set(key, structuredClone(value)),
    removeStorageSync: (key) => local.delete(key),
    stopPullDownRefresh() {},
    hideKeyboard() {},
    showToast() {},
    showModal(options) {
      if (options.success) options.success({ confirm: true })
      else assert.fail(options.content)
    },
  }
  function open(file) {
    let page
    global.Page = (definition) => {
      page = definition
    }
    require('../miniprogram/pages/identity/' + file)
    page.setData = (update) => Object.assign(page.data, update)
    return page
  }
  const home = open('index'),
    detail = open('detail'),
    admin = open('admin')
  const { demo } = require('../miniprogram/services/api')
  const done = async (page) => {
    for (let i = 0; i < 30 && page.data.busy; i++)
      await new Promise((resolve) => setImmediate(resolve))
    assert.ok(!page.data.busy)
  }
  await home.onShow()
  assert.equal(home.data.visible.length, 3)
  assert.equal(home.data.org.active, false)
  await detail.load()
  detail.setData({ method: 'review', statement: '志愿活动' })
  detail.apply()
  await done(detail)
  assert.equal(detail.data.m.status, 'pending')
  demo.switchUser(1)
  await home.onShow()
  assert.equal(home.data.org.admin, true)
  await admin.load()
  assert.equal(admin.data.names[admin.data.tab], '全部')
  assert.equal(admin.data.items.length, 5) // 含独立复核用的备用管理员
  admin.search({ detail: { value: 'U0' } })
  await admin.confirmSearch()
  assert.deepEqual(new Set(admin.data.items.map((m) => m.statusLabel)), new Set(['待审核', '已加入']))
  admin.search({ detail: { value: '统豪' } })
  await admin.confirmSearch()
  assert.equal(admin.data.items[0].membership.userId, 'u03')
  admin.decide({ currentTarget: { dataset: { memberId: admin.data.items[0].key, op: 'approve' } } })
  await done(admin)
  assert.equal(admin.data.items[0].statusLabel, '已加入')
  await admin.filter({ currentTarget: { dataset: { i: 1 } } })
  assert.equal(admin.data.items.length, 0)
  await admin.filter({ currentTarget: { dataset: { i: 2 } } })
  assert.equal(admin.data.keyword, '统豪')
  assert.equal(admin.data.items[0].membership.userId, 'u03')
  admin.search({ detail: { value: 'U02' } })
  await admin.confirmSearch()
  assert.deepEqual(admin.data.items.map((m) => m.displayName), ['林小满'])
  await admin.clearSearch()
  assert.equal(admin.data.items.length, 5)
  demo.switchUser(0)
  await home.onShow()
  assert.equal(home.data.org.active, true)
  assert.equal(home.data.unread, 2)
  demo.reset()
  await home.onShow()
  assert.equal(home.data.org.active, false)
})
