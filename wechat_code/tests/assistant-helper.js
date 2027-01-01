// 每个用例独占存储、页面和当前圈子。真实走 demo 请求队列。
const { execFileSync } = require('node:child_process')
const path = require('node:path')
const vm = require('node:vm')
const { demo, request } = require('../miniprogram/services/api')
const key = 'circle.identity.demo.v1'
function setup() {
  const store = new Map(), links = [], modals = [], app = { globalData: { orgId: 'org01' } }
  global.getApp = () => app
  global.wx = {
    getStorageSync: (k) => structuredClone(store.get(k)),
    getStorageInfoSync: () => ({ keys: [...store.keys()] }),
    setStorageSync: (k, v) => store.set(k, structuredClone(v)),
    removeStorageSync: (k) => store.delete(k),
    showToast() {}, stopPullDownRefresh() {}, pageScrollTo() {},
    showModal(options) {
      modals.push(options)
      const res = { confirm: true, cancel: false }
      options.success?.(res)
      return Promise.resolve(res)
    },
    navigateTo({ url, complete }) { links.push(url); complete?.() },
  }
  const switchTo = (user) => demo.switchUser(demo.users.findIndex((u) => u.userId === user))
  switchTo('u02')
  function call(op, payload = {}, options = {}) {
    return request('assistant.' + op, { ...payload, actor: demo.who() }, { orgId: app.globalData.orgId, ...options })
  }
  return {
    store, key, links, modals, switchTo, call, org: (orgId) => { app.globalData.orgId = orgId },
    read: () => call('snapshot'),
    async act(op, payload, options) { return (await call(op, payload, options)).id },
  }
}
const definitions = {}
async function mount(name, query = {}) {
  if (!definitions[name]) {
    global.Page = (d) => { definitions[name] = d }
    require('../miniprogram/pages/assistant/' + name)
  }
  const def = definitions[name]
  const p = { ...def, data: structuredClone(def.data),
    setData(update, done) { Object.assign(this.data, structuredClone(update)); done?.() } }
  global.getCurrentPages = () => [p]
  p.onLoad(query)
  await p.onShow()
  return p
}
const tap = (dataset = {}) => ({ currentTarget: { dataset } })
const templates = {}
function render(name, data) {
  if (!templates[name]) {
    const file = 'pages/assistant/' + name + '.wxml'
    const code = execFileSync(process.env.WECHAT_WCC, [file, 'pages/assistant/header.wxml'], {
      cwd: path.resolve(__dirname, '../miniprogram'), encoding: 'utf8',
    })
    const ctx = { window: {}, console }
    vm.runInNewContext(code, ctx, { timeout: 3000 })
    templates[name] = ctx.$gwx(file)
  }
  const tree = templates[name](data)
  const scan = (node) => typeof node === 'string' ? node : (node.children || []).map(scan).join('')
  return { tree, text: scan(tree) }
}
module.exports = { setup, tap, mount, render }
