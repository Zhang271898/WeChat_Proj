const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setup, tap } = require('./assistant-helper')
const { demo } = require('../miniprogram/services/api')
const { categories } = require('../miniprogram/services/domain/notices')

let definition
global.Page = (p) => { definition = p }
require('../miniprogram/pages/notice/edit')
const launch = { assistant: '1', orgId: 'org01', draftId: 'basket', version: '3' }
const day = Date.parse('2031-03-15T00:00:00+08:00')
const event = (key, value, extra = {}) => ({ ...tap({ key, ...extra }), detail: { value } })
function init() {
  const env = setup()
  wx.setNavigationBarTitle = () => {}
  wx.hideKeyboard = () => {}
  wx.navigateBack = () => { env.links.push('back') }
  const p = { ...definition, data: structuredClone(definition.data),
    setData(patch) { Object.assign(this.data, structuredClone(patch)) } }
  global.getCurrentPages = () => [p]
  return { env, p }
}
// 固定表单响应后检查原发布页与助手服务之间的入参，不允许访问任何业务动作。
async function form(t, fields, dates = [], query = launch) {
  const { env, p } = init()
  const calls = []
  const original = demo.call
  t.after(() => { demo.call = original })
  demo.call = async req => {
    calls.push(req)
    const data = req.action === 'assistant.form'
      ? { fields, areas: ['东区', '西区'], orgName: '青禾校园', allowMerge: true, dates }
      : { id: launch.draftId }
    return { code: 'OK', data }
  }
  await p.onLoad(query)
  return { env, p, calls }
}

test('S2 编辑不完整活动时不补造人数、时间、类别、区域或额外授权，禁用图片和代发', async t => {
  const { p, env, calls } = await form(t, { kind: 'event', title: '篮球活动' }, [day])
  assert.equal(p.data.ready, true)
  assert.equal(p.data.times[1].date, '2031-03-15')
  assert.equal(p.data.times[1].time, '')
  assert.equal(p.data.minimum, '')
  assert.equal(p.data.capacity, '')
  assert.equal(p.data.area, -1)
  assert.equal(p.data.category, -1)
  assert.equal(p.data.waitlist || p.data.merge || p.data.publicSummary, false)
  await p.addImage()
  p.pick(event('grant', 1))
  p.kind(tap({ i: 1 }))
  assert.equal(p.data.grant, 0)
  assert.equal(p.data.kind, 0)
  await Promise.all([p.submit(), p.submit()])
  assert.deepEqual(calls.map(x => x.action), ['assistant.form', 'assistant.editDraft'])
  assert.deepEqual(env.links, ['back'])
  const { fields, ...identity } = calls[1].payload
  assert.deepEqual(identity, { actor: 'u02', id: 'basket', version: 3 })
  assert.equal(fields.title, '篮球活动')
  for (const key of ['start', 'end', 'deadline', 'category', 'area', 'capacity', 'minimum', 'days', 'images', 'grant'])
    assert.equal(fields[key], undefined, key)
  assert.deepEqual(env.modals, [])
})

test('S2 北京时间独立于设备时区，编辑时间、区域、岗位、候补和合办信息后只保存草稿', async t => {
  const { p, calls } = await form(t, {
    kind: 'event', title: '篮球', category: '体育运动', area: '东区', description: '周六组队',
    start: day + 15 * 3600000, end: day + 17 * 3600000, deadline: day + 14 * 3600000,
    minimum: 10, capacity: 14, waitlist: true, merge: true, venueLimit: 16, minMinutes: 60,
    requires: '记分牌', provides: '篮球', roles: [{ name: '裁判', skill: '有经验', minimum: 1 }],
  })
  assert.equal(p.data.category, categories.indexOf('体育运动'))
  assert.equal(p.data.times[1].time, '15:00')
  p.input(event('times', '15:30', { i: 1, field: 'time' }))
  p.pick(event('area', '1'))
  p.input(event('roles', '2', { i: 0, field: 'minimum' }))
  p.input(event('waitlist', false))
  p.input(event('venue', '体育中心'))
  p.input(event('place', '北门'))
  await p.submit()
  const { fields } = calls.at(-1).payload
  assert.equal(fields.start, Date.parse('2031-03-15T15:30:00+08:00'))
  assert.equal(fields.deadline, day + 14 * 3600000)
  assert.equal(fields.end, day + 17 * 3600000)
  assert.equal(fields.area, '西区')
  assert.equal(fields.waitlist, false)
  assert.deepEqual(fields.roles, [{ name: '裁判', skill: '有经验', minimum: 2 }])
  assert.equal(fields.venue, '体育中心')
  assert.equal(fields.place, '北门')
  assert.equal(fields.venueLimit, 16)
  assert.equal(fields.minMinutes, 60)
  assert.equal(fields.requires, '记分牌')
  assert.equal(fields.provides, '篮球')
})

test('S2 临时求助允许保留待选天数，不会引入定时场次或合办参数', async t => {
  const { p, calls } = await form(t, { kind: 'help', title: '借推车' })
  assert.equal(p.data.duration, -1)
  p.pick(event('duration', '1'))
  await p.submit()
  const { fields } = calls.at(-1).payload
  assert.equal(fields.kind, 'help')
  assert.equal(fields.days, 2)
  for (const key of ['start', 'end', 'deadline', 'minimum', 'capacity', 'roles', 'merge', 'waitlist'])
    assert.equal(fields[key], undefined, key)
})

test('S2 草稿表单缺少版本时拒绝加载，不得回退为发布或编辑已有需求', async t => {
  const { p, calls } = await form(t, {}, [], { ...launch, version: '', id: 'sample-1' })
  await p.submit()
  assert.equal(p.data.ready, false)
  assert.deepEqual(calls, [])
})

test('S2 编辑时切换身份或圈子后清除输入，延迟的保存不能写入', async t => {
  const { env, p, calls } = await form(t, { kind: 'event', title: '仅本人可见', place: 'B317' })
  env.switchTo('u04')
  await p.onShow()
  await p.submit()
  assert.equal(p.data.ready, false)
  assert.doesNotMatch(JSON.stringify(p.data), /仅本人可见|B317/)
  env.switchTo('u02')
  await p.reload()
  env.org('org02')
  await p.submit()
  assert.equal(p.data.ready, false)
  assert.deepEqual(calls.map(x => x.action), ['assistant.form', 'assistant.form'])
})

test('S2 助手编辑真实接口保留校验错误，不重复写入，不创建业务存档', async t => {
  t.mock.method(Date, 'now', () => Date.UTC(2031, 2, 10, 8))
  const { env, p } = init()
  const conversation = () => env.call('conversation')
  const draftId = await env.act('ask', {
    text: '帮我组织周六下午的篮球活动', intent: 'publish', revision: 0, zone: 'Asia/Shanghai',
  })
  await p.onLoad({ ...launch, draftId, version: '1' })
  assert.equal(p.data.ready, true)
  p.pick(event('category', String(categories.indexOf('体育运动'))))
  p.pick(event('area', String(p.data.areas.indexOf('东区'))))
  p.input(event('title', '篮球约球'))
  p.input(event('description', '自带饮水'))
  p.input(event('place', '东区北门'))
  p.input(event('minimum', '12'))
  p.input(event('capacity', '10'))
  for (const [i, time] of ['13:00', '14:00', '16:00'].entries()) {
    p.input(event('times', '2031-03-15', { i, field: 'date' }))
    p.input(event('times', time, { i, field: 'time' }))
  }
  await Promise.all([p.submit(), p.submit()])
  const { session } = await conversation()
  assert.equal(session.version, 2)
  assert.equal(session.fields.start, day + 14 * 3600000)
  assert.match(session.preview.error, /最低人数不能超过名额上限/)
  assert.deepEqual(env.links, ['back'])
  assert.equal(env.store.has(env.key), false)
})

test('S2 在对话中更正后原编辑表单不可覆盖新版本', async () => {
  const { env, p } = init()
  const zone = 'Asia/Shanghai'
  const draftId = await env.act('ask', { text: '帮忙借推车', intent: 'help', revision: 0, zone })
  await p.onLoad({ ...launch, draftId, version: '1' })
  const { revision } = await env.call('conversation')
  await env.act('ask', { text: '展示两天', revision, zone })
  p.input(event('title', '不能写入'))
  await p.submit()
  assert.equal(p.data.ready, false)
  assert.match(p.data.draftError, /变更/)
  assert.doesNotMatch(JSON.stringify((await env.call('conversation')).session), /不能写入/)
  assert.equal(env.store.has(env.key), false)
})

test('S2 仅在核对同一请求的保存回执后才返回预览，不重复写入', async t => {
  const { env, p } = init()
  const draftId = await env.act('ask', {
    text: '帮我借推车，展示两天', intent: 'help', revision: 0, zone: 'Asia/Shanghai',
  })
  await p.onLoad({ ...launch, draftId, version: '1' })
  p.input(event('description', '搬运教材'))
  const write = wx.setStorageSync
  let writes = 0
  t.mock.method(wx, 'setStorageSync', (key, value) => {
    write(key, value)
    writes++
    throw Error('模拟写入成功但未收到回执')
  })
  await p.submit()
  assert.equal(writes, 1)
  assert.deepEqual(env.links, ['back'])
  assert.deepEqual(env.modals, [])
  const { session } = await env.call('conversation')
  assert.equal(session.version, 2)
  assert.equal(session.fields.description, '搬运教材')
  assert.equal(env.store.has(env.key), false)
})

test('S2 微信表单区分助手保存和原发布，显示北京时间星期、待选项与禁止发布提示',
  { skip: !process.env.WECHAT_WCC }, async t => {
    const file = 'pages/notice/edit.wxml'
    const code = require('node:child_process').execFileSync(process.env.WECHAT_WCC, [file], {
      cwd: require('node:path').resolve(__dirname, '../miniprogram'), encoding: 'utf8',
    })
    const ctx = { window: {}, console }
    require('node:vm').runInNewContext(code, ctx, { timeout: 3000 })
    const { p } = await form(t, { kind: 'event' }, [day])
    function scan(node) {
      if (typeof node === 'string') return node
      assert.notEqual(node.attr?.bindtap, 'addImage')
      return (node.children || []).map(scan).join('')
    }
    const text = scan(ctx.$gwx(file)(p.data))
    assert.match(text, /不会发布/)
    assert.match(text, /北京时间/)
    assert.match(text, /2031-03-15 周六/)
    assert.match(text, /选择时间/)
    assert.match(text, /保存草稿并返回预览/)
    assert.doesNotMatch(text, /确认发布|确认代发|本人发布|保存修改|undefined|NaN/)
  })
