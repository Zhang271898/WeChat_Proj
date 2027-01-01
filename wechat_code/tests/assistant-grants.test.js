const assert = require('node:assert/strict')
const test = require('node:test')
const { setup, mount, render, tap } = require('./assistant-helper')

async function authorize(env, goal) {
  const id = await env.act('create', { goal, intent: 'publish' })
  await env.act('confirm', { id, version: 1 })
  return id
}

test('授权管理：撤销前说明受影响的单项任务，取消不生效，确认时不影响另一项', async () => {
  const env = setup()
  const id = await authorize(env, '周六篮球活动')
  const other = await authorize(env, '周日篮球活动')
  const p = await mount('grants', { id })
  assert.equal(p.data.activeCount, 2)
  const grant = p.data.grants.find((g) => g.taskId === id)
  const event = tap({ id: grant.id, version: grant.version })
  const modal = wx.showModal
  try {
    wx.showModal = (o) => o.success({ confirm: false })
    await p.revoke(event)
    assert.equal((await env.read()).grants.find((g) => g.id === grant.id).status, 'active')
  } finally {
    wx.showModal = modal
  }
  await p.revoke(event)
  assert.match(env.modals.at(-1).content, /周六篮球活动/)
  assert.doesNotMatch(env.modals.at(-1).content, /周日篮球活动/)
  assert.equal(p.data.activeCount, 1)
  assert.equal(p.data.grants.find((g) => g.taskId === id).status, 'revoked')
  assert.equal(p.data.grants.find((g) => g.taskId === other).status, 'active')
})

test('授权管理：全局暂停和解除仅对本人本圈有效，解除后仍需逐项恢复', async () => {
  const env = setup()
  const id = await authorize(env, '周六篮球活动')
  const p = await mount('grants')
  await p.toggleHalt()
  assert.ok(p.data.halted)
  assert.equal(p.data.tasks.find((t) => t.id === id).group, 2)
  env.switchTo('u04')
  assert.equal((await env.read()).halted, false)
  env.switchTo('u02')
  await p.onShow()
  await p.toggleHalt()
  assert.equal(p.data.halted, false)
  assert.equal(p.data.tasks.find((t) => t.id === id).group, 2)
})

test('授权管理：刷新后拒绝旧版本，展示剩余次数和使用时间，用尽后不可再次撤销', async () => {
  const env = setup()
  const id = await authorize(env, '周六篮球活动')
  const p = await mount('grants')
  const initial = p.data.grants[0]
  assert.equal(initial.remaining, 2)
  await env.act('step', { id, version: 2 })
  await p.onPullDownRefresh()
  const current = p.data.grants[0]
  assert.equal(current.remaining, 1)
  assert.ok(current.lastUsedText)
  await p.revoke(tap({ id: initial.id, version: current.version - 1 }))
  assert.equal(env.modals.length, 0)
  await env.act('step', { id, version: 3 })
  await p.onShow()
  assert.equal(p.data.activeCount, 0)
  assert.equal(p.data.grants[0].status, 'used')
  await p.revoke(tap({ id: initial.id, version: p.data.grants[0].version }))
  assert.equal(env.modals.length, 0)
})

test('授权管理：确认框打开期间切换身份，即使两个版本相同也不能沿用原确认', async () => {
  const env = setup()
  const p = await mount('grants')
  const modal = wx.showModal
  let respond
  try {
    wx.showModal = (o) => { respond = o.success }
    const pending = p.toggleHalt()
    env.switchTo('u04')
    await p.onShow()
    respond({ confirm: true })
    await pending
    assert.equal((await env.read()).halted, false)
    env.switchTo('u02')
    assert.equal((await env.read()).halted, false)
  } finally {
    wx.showModal = modal
  }
})

test('执行记录：指定任务、切换筛选和刷新均按任务编号匹配，同名任务不混淆', async () => {
  const env = setup()
  const id = await authorize(env, '周六篮球活动')
  const other = await authorize(env, '周六篮球活动')
  const p = await mount('logs', { id })
  assert.equal(p.data.filterId, id)
  assert.equal(p.data.visibleCount, p.data.logs.filter((l) => l.taskId === id).length)
  const index = p.data.choices.findIndex((c) => c.id === other)
  p.selectTask({ detail: { value: String(index) } })
  await p.onPullDownRefresh()
  assert.equal(p.data.filterId, other)
  p.selectTask({ detail: { value: '0' } })
  assert.equal(p.data.visibleCount, p.data.logs.length)
  env.switchTo('u04')
  await p.onShow()
  assert.doesNotMatch(JSON.stringify(p.data), /周六篮球活动/)
})

test('微信模板：授权范围和剩余次数可见，日志只渲染选中任务且来源清晰', {
  skip: !process.env.WECHAT_WCC,
}, async () => {
  const env = setup()
  const id = await authorize(env, '周六篮球活动')
  await env.act('step', { id, version: 2 })
  await authorize(env, '周日篮球活动')
  const p = await mount('grants')
  const { text } = render('grants', p.data)
  for (const word of ['周六篮球活动', '演示，未执行真实业务', '剩余', '到期', '最近使用', '立即撤销', '暂停全部自动执行']) {
    assert.ok(text.includes(word), word)
  }
  const logs = await mount('logs', { id })
  const result = render('logs', logs.data).text
  for (const word of ['周六篮球活动', '本人操作', '助手受托操作', '依据']) {
    assert.ok(result.includes(word), word)
  }
  assert.doesNotMatch(result, /周日篮球活动/)
})
