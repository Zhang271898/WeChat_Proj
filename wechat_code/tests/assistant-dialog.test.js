const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setup, mount, render, tap } = require('./assistant-helper')

function action(p, op, extra) {
  const { id, version } = p.data.thread
  return tap({ id, version, op, ...extra })
}
const type = (p, value) => p.inputGoal({ detail: { value } })

test('S1 对话先保存自定义目标，选择意图前不猜测，任务与输入按身份隔离', async () => {
  const env = setup()
  const p = await mount('index')
  type(p, '   ')
  await p.saveGoal()
  assert.equal(p.data.tasks.length, 0)
  type(p, '  只想看看羽球活动，别报名  ')
  await Promise.all([p.saveGoal(), p.saveGoal()])
  assert.equal(p.data.tasks.length, 1)
  assert.equal(p.data.thread.goal, '只想看看羽球活动，别报名')
  assert.equal(p.data.thread.status, 'missing')
  assert.equal(p.data.draft, '')
  const stale = action(p, 'choose', { intent: 'publish' })
  await p.command(action(p, 'choose', { intent: 'find' }))
  assert.equal(p.data.thread.intent, 'find')
  assert.equal(p.data.thread.status, 'confirm')
  await p.command(stale)
  assert.equal(p.data.thread.intent, 'find')
  const { id } = p.data.thread
  p.home()
  type(p, '未发送的草稿')
  env.switchTo('u04')
  await p.onShow()
  assert.doesNotMatch(JSON.stringify(p.data), /羽球|未发送的草稿/)
  assert.equal(p.data.thread, null)
  assert.deepEqual(p.data.recent, [])
  env.switchTo('u02')
  const restored = await mount('index', { id })
  assert.equal(restored.data.thread.intent, 'find')
  assert.equal(restored.data.thread.status, 'confirm')
})

test('S1 首页四个快捷入口先展示开放阶段，只有明确选择样例才创建任务', async () => {
  const env = setup()
  const p = await mount('index')
  assert.deepEqual(p.data.intents.map(x => x.id).sort(), ['find', 'host', 'publish', 'report'])
  for (const { id } of p.data.intents) {
    p.pickQuick(tap({ intent: id }))
    assert.equal(p.data.quick.id, id)
    assert.equal(p.data.tasks.length, 0)
  }
  await p.sample()
  assert.equal(p.data.thread.intent, 'report')
  assert.match(p.data.thread.goal, /周六.*篮球/)
  assert.equal(p.data.thread.status, 'confirm')
  p.home()
  assert.equal(p.data.recent.length, 1)
  assert.equal(p.data.quick, null)
  const { id, version } = p.data.recent[0]
  await env.act('pause', { id, version })
  await p.continueTask(tap({ id }))
  assert.equal(p.data.thread.intent, 'report')
  assert.equal(p.data.thread.status, 'paused')
})

test('S1 篮球演示从计划到确认、手动推进与回执，旧按钮不能重复授权或扣次数', async () => {
  setup()
  const p = await mount('index')
  await p.sample()
  assert.equal(p.data.thread.status, 'confirm')
  const confirm = action(p, 'confirm')
  await p.command(confirm)
  await p.command(confirm)
  assert.equal(p.data.grants.length, 1)
  assert.equal(p.data.thread.status, 'ready')
  const first = action(p, 'step')
  await p.command(first)
  await p.command(first)
  assert.equal(p.data.thread.completed, 1)
  await p.command(action(p, 'pause'))
  assert.equal(p.data.thread.status, 'paused')
  await p.command(action(p, 'resume'))
  await p.command(action(p, 'step'))
  assert.equal(p.data.thread.status, 'done')
  assert.equal(p.data.thread.completed, 2)
})

test('S1 对话取消需二次确认，撤回操作和切换身份均不得代替原用户取消', async () => {
  const env = setup()
  const p = await mount('index')
  await p.sample()
  const cancel = action(p, 'cancel')
  const modal = wx.showModal
  wx.showModal = (o) => o.success({ confirm: false })
  await p.command(cancel)
  assert.equal(p.data.thread.status, 'confirm')
  wx.showModal = (o) => {
    env.switchTo('u04')
    wx.showModal = modal
    o.success({ confirm: true })
  }
  await p.command(cancel)
  await p.onShow()
  assert.equal(p.data.thread, null)
  env.switchTo('u02')
  const restored = await mount('index', { id: cancel.currentTarget.dataset.id })
  assert.equal(restored.data.thread.status, 'confirm')
  await restored.command(cancel)
  assert.equal(restored.data.thread.status, 'cancelled')
})

test('S1 微信模板只向圈内成员展示目标输入、快捷入口、条件、确认与回执', {
  skip: !process.env.WECHAT_WCC,
}, async () => {
  const env = setup()
  const p = await mount('index')
  const show = () => {
    const { text, tree } = render('index', p.data)
    function check(node) {
      if (typeof node === 'string') return
      for (const [name, handler] of Object.entries(node.attr || {})) {
        if (/^(bind|catch)(tap|input|confirm)$/.test(name)) assert.equal(typeof p[handler], 'function', handler)
      }
      for (const child of node.children || []) check(child)
    }
    check(tree)
    return text
  }
  const start = show()
  for (const label of ['找活动', '帮我发布', '托管活动', '查看复盘', '最近任务', '任务中心', '授权管理', '执行记录']) {
    assert.ok(start.includes(label), label)
  }
  type(p, '帮我组一场球赛')
  await p.saveGoal()
  assert.match(show(), /帮我组一场球赛.*选择/)
  await p.command(action(p, 'choose', { intent: 'publish' }))
  assert.match(show(), /模拟条件.*确认模拟/)
  await p.command(action(p, 'confirm'))
  assert.match(show(), /演示，未执行真实业务.*推进一步/)
  await p.command(action(p, 'step'))
  await p.command(action(p, 'step'))
  assert.match(show(), /模拟回执/)
  assert.doesNotMatch(show(), /推进一步|确认模拟/)
  env.switchTo('u05')
  await p.onShow()
  assert.doesNotMatch(show(), /帮我组一场球赛|周六篮球|任务中心|保存目标/)
  assert.match(show(), /申请/)
})
