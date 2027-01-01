const test = require('node:test')
const assert = require('node:assert/strict')
const { setup, mount } = require('./assistant-helper')
const { request, demo } = require('../miniprogram/services/api')
const goal = '周六篮球活动'
const sample = { goal, intent: 'publish' }
const denied = (code) => ({ code })
const day = 86400000

test('S1 未提交的后台卡片和卸载后的延迟点击不能授权', async () => {
  const env = setup()
  const id = await env.act('create', sample)
  const p = await mount('detail', { id })
  const click = () => p.act('confirm', { id, version: 1 })
  global.getCurrentPages = () => [p, {}]
  await click()
  assert.equal((await env.read()).grants.length, 0)
  global.getCurrentPages = () => [p]
  p.onUnload()
  await click()
  assert.equal((await env.read()).grants.length, 0)
})

test('S1 写入成功后丢失回执，页面按请求号找回刚刚保存的任务和授权', async () => {
  const env = setup()
  const p = await mount('index')
  const set = wx.setStorageSync
  wx.setStorageSync = (k, v) => { set(k, v); throw Error('模拟写后中断') }
  p.inputGoal({ detail: { value: '只想看看球赛' } })
  await p.saveGoal()
  await p.saveGoal()
  assert.equal(p.data.draft, '')
  assert.equal(p.data.thread.status, 'missing')
  const id = p.data.thread.id
  await p.act('choose', { id, version: 1, intent: 'find' })
  await p.act('confirm', { id, version: 2 })
  assert.equal(p.data.thread.status, 'ready')
  assert.equal(p.data.grants.length, 1)
  assert.equal(p.data.tasks.length, 1)
  assert.equal(env.modals.length, 0)
})

test('S1 在内存中确认重置演示时同步移除演示助手授权，不清理其他存储', async () => {
  const env = setup()
  await request('session.open')
  const id = await env.act('create', sample)
  await env.act('confirm', { id, version: 1 })
  env.store.set('another.app', '保留')
  demo.reset()
  env.switchTo('u02')
  assert.deepEqual((await env.read()).tasks, [])
  await assert.rejects(env.act('step', { id, version: 2 }), denied('NOT_FOUND'))
  assert.equal(env.store.get('another.app'), '保留')
})

test('S1 日常请求缓存过期后重放原创建请求不会建两份任务', async () => {
  const env = setup(), real = Date.now
  const options = { requestId: 'recover-create-attempt-001' }
  const id = await env.act('create', sample, options)
  try {
    Date.now = () => real() + 2 * day
    assert.equal(await env.act('create', sample, options), id)
    assert.equal((await env.read()).tasks.length, 1)
    await assert.rejects(env.act('create', { ...sample, intent: 'find' }, options), denied('KEY_REUSED'))
  } finally { Date.now = real }
})

test('S1 记录与同一任务详情往返复用页面，避免反复跳转耗尽页面栈', async () => {
  const env = setup()
  const id = await env.act('create', sample)
  const detail = await mount('detail', { id })
  detail.route = 'pages/assistant/detail'
  const logs = await mount('logs', { id })
  global.getCurrentPages = () => [detail, logs]
  let delta
  wx.navigateBack = (o) => { delta = o.delta; o.complete() }
  logs.open('detail', id)
  assert.equal(delta, 1)
  assert.deepEqual(env.links, [])
})

test('S1 助手走独立存储，旧档即使有已到期的业务也不推进、发信或引入新业务字段', async () => {
  const env = setup()
  await request('notice.list')
  const old = structuredClone(env.store.get(env.key))
  assert.ok(old.notices.length)
  const real = Date.now
  try {
    const later = real() + 100 * day
    Date.now = () => later
    const id = await env.act('create', sample)
    for (const [i, op] of ['confirm', 'step', 'step'].entries()) await env.act(op, { id, version: 1 + i })
    const r = await env.read()
    assert.equal(r.tasks[0].status, 'done')
    assert.equal(r.logs.filter(l => l.action === 'step').length, 2)
    assert.deepEqual(env.store.get(env.key), old)
  } finally { Date.now = real }
})

test('S1 重新加载服务后恢复任务、授权及步骤，用户代发授权不能用于助手', async () => {
  const env = setup()
  await request('session.open')
  const state = env.store.get(env.key)
  state.grants.push({ ownerId: 'u01', agentId: 'u02', orgId: 'org01', status: 'active' })
  const id = await env.act('create', sample)
  await assert.rejects(env.act('step', { id, version: 1 }), denied('DENIED'))
  await env.act('confirm', { id, version: 1 })
  await env.act('step', { id, version: 2 })
  const reload = (path) => { delete require.cache[require.resolve(path)]; return require(path) }
  reload('../miniprogram/services/demo')
  const api = reload('../miniprogram/services/api')
  const snap = await api.request('assistant.snapshot', { actor: 'u02' })
  assert.equal(snap.tasks[0].id, id)
  assert.equal(snap.tasks[0].completed, 1)
  assert.equal(snap.grants[0].remaining, 1)
  assert.equal(snap.logs[0].source, '助手受托操作')
})

test('S1 换人换圈、伪造请求和过期卡片均不能读写原目标', async () => {
  const env = setup()
  env.switchTo('u01')
  const id = await env.act('create', sample)
  env.org('org02')
  assert.deepEqual((await env.read()).tasks, [])
  await assert.rejects(env.act('confirm', { id, version: 1 }, { orgId: 'org01' }), denied('STALE'))
  await assert.rejects(env.act('confirm', { id, version: 1 }), denied('NOT_FOUND'))
  env.org('org01')
  env.switchTo('u04')
  assert.deepEqual((await env.read()).tasks, [])
  await assert.rejects(request('assistant.snapshot', { actor: 'u01' }), denied('STALE'))
  await assert.rejects(env.act('confirm', { id, version: 1 }), denied('NOT_FOUND'))
  env.switchTo('u01')
  await env.act('choose', { id, version: 1, intent: 'find', goal: '只看活动' })
  await assert.rejects(env.act('confirm', { id, version: 1 }), denied('STALE'))
  assert.equal((await env.read()).grants.length, 0)
})

test('S1 去重请求用原回执，改参拒绝，并发操作仅推进一次', async () => {
  const env = setup()
  const options = { requestId: 'a-stable-request-id-01' }
  const id = await env.act('create', sample, options)
  assert.equal(await env.act('create', sample, options), id)
  await assert.rejects(env.act('create', { ...sample, goal: '改期' }, options), denied('KEY_REUSED'))
  await env.act('confirm', { id, version: 1 })
  const steps = await Promise.allSettled([1, 2].map(() => env.act('step', { id, version: 2 })))
  assert.equal(steps.filter(x => x.status === 'fulfilled').length, 1)
  const snap = await env.read()
  assert.equal(snap.tasks.length, 1)
  assert.equal(snap.grants[0].remaining, 1)
})

test('S1 排队撤权先于推进，恢复须重新确认且只授权剩余步骤', async () => {
  const env = setup()
  const id = await env.act('create', sample)
  await env.act('confirm', { id, version: 1 })
  await env.act('step', { id, version: 2 })
  const grant = (await env.read()).grants[0]
  const revoke = env.act('revoke', { grantId: grant.id, version: grant.version })
  const step = env.act('step', { id, version: 3 })
  await revoke
  await assert.rejects(step, denied('STALE'))
  const r = await env.read()
  assert.equal(r.tasks[0].status, 'paused')
  assert.match(r.tasks[0].result, /撤销/)
  await env.act('resume', { id, version: 4 })
  await assert.rejects(env.act('step', { id, version: 5 }), denied('DENIED'))
  await env.act('confirm', { id, version: 5 })
  assert.equal((await env.read()).grants[0].limit, 1)
  await env.act('step', { id, version: 6 })
  assert.equal((await env.read()).tasks[0].status, 'done')
})

test('S1 任务到期时旧卡片不可提交，到期只记一次，无补做', async () => {
  const env = setup()
  const real = Date.now
  try {
    const id = await env.act('create', sample)
    await env.act('confirm', { id, version: 1 })
    Date.now = () => real() + 8 * day
    await assert.rejects(env.act('step', { id, version: 2 }), denied('STALE'))
    const r = await env.read()
    assert.equal(r.tasks[0].status, 'expired')
    assert.equal(r.grants[0].status, 'expired')
    assert.equal((await env.read()).logs.length, r.logs.length)
    assert.equal(r.tasks[0].completed, 0)
  } finally { Date.now = real }
})

test('S1 存档中授权对象异常时停止并说明失败步骤，保留已经完成的进度', async () => {
  const env = setup()
  const id = await env.act('create', sample)
  await env.act('confirm', { id, version: 1 })
  await env.act('step', { id, version: 2 })
  const saved = env.store.get(env.key + '.assistant.v1.u02.org01')
  saved.box.grants[0].goal = '与本人确认不符'
  await assert.rejects(env.act('step', { id, version: 3 }))
  const detail = await mount('detail', { id })
  const { task, history } = detail.data
  assert.equal(task.status, 'paused')
  assert.equal(task.completed, 1)
  assert.equal(task.failedStep, 2)
  assert.match(history.at(-1).result, /第 2 步.*失败/)
  assert.equal(detail.data.grants[0].status, 'revoked')
  await env.act('resume', { id, version: 4 })
  assert.equal((await env.read()).tasks[0].status, 'confirm')
  await env.act('confirm', { id, version: 5 })
  await env.act('step', { id, version: 6 })
  assert.equal((await env.read()).tasks[0].status, 'done')
})

test('S1 访客、暂停成员不能操作或读取私有任务，恢复成员资格后必须重新确认', async () => {
  const env = setup()
  env.switchTo('u05')
  assert.equal((await env.read()).scope.active, false)
  await assert.rejects(env.act('create', sample))
  env.switchTo('u02')
  await request('session.open')
  const id = await env.act('create', sample)
  await env.act('confirm', { id, version: 1 })
  const member = env.store.get(env.key).members.find(x => x.userId === 'u02')
  member.status = 'blocked'
  member.version++
  assert.deepEqual((await env.read()).tasks, [])
  await assert.rejects(env.act('step', { id, version: 2 }))
  member.status = 'active'
  member.version++
  await assert.rejects(env.act('step', { id, version: 2 }))
  const r = await env.read()
  assert.equal(r.tasks[0].status, 'paused')
  assert.equal(r.grants[0].status, 'revoked')
})

test('S1 授权后暂停、取消及全局停止均在写入时强制生效', async () => {
  const env = setup()
  const id = await env.act('create', sample)
  await env.act('confirm', { id, version: 1 })
  await env.act('halt', { revision: 2 })
  await assert.rejects(env.act('resume', { id, version: 3 }))
  await assert.rejects(env.act('step', { id, version: 3 }))
  await env.act('cancel', { id, version: 3 })
  await assert.rejects(env.act('resume', { id, version: 4 }))
  const snap = await env.read()
  assert.equal(snap.grants[0].status, 'revoked')
  assert.equal(snap.tasks[0].status, 'cancelled')
})

test('S1 入队后换人拒绝提交，异步结果不能回填旧界面', async () => {
  const env = setup()
  const page = await mount('index')
  const create = page.act('create', sample)
  env.switchTo('u04')
  await page.onShow()
  await create
  assert.equal(page.data.scope.userId, 'u04')
  assert.doesNotMatch(JSON.stringify(page.data), /周六篮球活动/)
  env.switchTo('u02')
  assert.equal((await env.read()).tasks.length, 0)
})

test('S1 限制输入内容与意图，不允许通过助手传业务动作或注入授权次数', async () => {
  const env = setup()
  for (const payload of [{ goal: ' ' }, { goal: '长'.repeat(161) }, { goal, intent: 'notice.create' }, { goal, limit: 999 }])
    await assert.rejects(env.act('create', payload), denied('INVALID'))
  assert.deepEqual((await env.read()).tasks, [])
})
