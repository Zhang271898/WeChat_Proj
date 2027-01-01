// 真实 demo 队列，隔离的 wx 存储。北京时间 2031-01-31 09:00，跨月检查两轮。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./assistant-helper')
const { request } = require('../miniprogram/services/api')
const base = Date.UTC(2031, 0, 31, 1), hour = 3600000, day = 24 * hour
const first = base + hour, second = first + day
async function fixture(t, merge = false) {
  let now = base
  t.mock.method(Date, 'now', () => now)
  const env = setup()
  await request('notice.list')
  const state = () => env.store.get(env.key)
  const open = () => env.call('repeat')
  const task = async () => (await open()).repeats[0]
  const created = () => state().notices.filter(x => !x.sample && x.ownerId === 'u02')
  const receipts = () => state().requests.filter(x => x.action === 'notice.create' && x.userId === 'u02')
  const activate = async allowMerge => {
    env.switchTo('u01')
    const { activeVersion: version, rule } = await request('rule.get')
    const { previewId } = await request('rule.preview', { version, draft: { ...rule, allowMerge } })
    await request('rule.activate', { version, previewId })
    env.switchTo('u02')
  }
  if (merge) await activate(true)
  const fields = { kind: 'event', area: '东区', category: '体育运动', title: '周末篮球约球',
    description: '欢迎同学一起参加', venue: '东区体育馆', place: '体育馆北门B317',
    start: base + 5 * hour, end: base + 7 * hour, deadline: base + 4 * hour,
    minimum: 2, capacity: 6, waitlist: true, roles: [], reward: '', images: [], merge, publicSummary: false }
  const edit = async extra => {
    const { draft } = await env.call('conversation')
    return env.act('editDraft', { id: draft.id, version: draft.version, fields: { ...fields, ...extra } })
  }
  await env.act('ask', { text: '发布篮球活动', intent: 'publish', zone: 'Asia/Shanghai', fresh: true,
    revision: (await env.call('conversation')).revision })
  await edit()
  assert.equal((await env.call('conversation')).session.preview.valid, true)
  const preview = async extra => {
    const { defaults, revision, template } = await open()
    assert.equal(template.title, fields.title)
    const form = { ...defaults, op: 'publish', frequency: 'daily', checkTime: '10:00',
      category: template.category, area: template.area, from: template.from, to: template.to, allowMerge: merge,
      writeFrom: '2031-01-31', writeTo: '2031-02-01', until: '2031-02-01', limit: 2, ...extra }
    return env.act('repeatPreview', { form, revision })
  }
  const confirm = (id, confirmed = true) => env.act('repeatCreate', { id, confirmed })
  const authorize = async () => confirm(await preview())
  const tick = () => env.call('hostTick')
  return { ...env, open, task, state, created, receipts, fields, edit, activate, preview, confirm, authorize, tick,
    setNow: value => { now = value } }
}

test('S5 已审核的固定模板跨月逐轮平移三个时间字段，同轮并发只发布一次', async t => {
  const e = await fixture(t)
  const id = await e.preview()
  const { preview } = await e.open()
  assert.equal(preview.id, id)
  assert.match(preview.lines.join(''), /体育馆北门B317/)
  assert.match(preview.lines.join(''), /开始、结束、报名截止随目标日期平移/)
  await assert.rejects(e.confirm(id, false), { code: 'INVALID' })
  const taskId = await e.confirm(id)
  // 新草稿不能改变已经审核完成的固定模板。
  await e.edit({ title: '新标题', place: '另一个地点', description: '变更后的说明' })
  assert.equal(e.created().length, 0)
  for (const [i, at] of [first, second].entries()) {
    e.setNow(at)
    await Promise.all([e.tick(), e.open(), e.tick()])
    const task = await e.task()
    assert.equal(task.id, taskId)
    assert.equal(e.created().length, i + 1)
    // 原业务回执只保存 24 小时，跨天累计次数以任务日志和真实发布记录为准。
    assert.equal(e.receipts().length, 1)
    assert.equal(task.logs.filter(l => l.sent && l.action === 'notice.create').length, i + 1)
    const n = e.created()[0]
    for (const key of ['start', 'end', 'deadline']) assert.equal(n[key], e.fields[key] + day * i)
    for (const key of ['title','place','description','venue','minimum','capacity','merge','waitlist','roles'])
      assert.deepEqual(n[key], e.fields[key])
    assert.equal(n.authorId, 'u02')
    assert.equal((await e.open()).todayUsed, 1)
    assert.doesNotMatch(JSON.stringify(task.logs), /B317|欢迎同学一起参加|变更后的说明/)
    assert.ok(task.logs.some(l => l.requestId === e.receipts().find(r => r.data.id === n.id).requestId))
  }
  e.setNow(second + day)
  await e.tick()
  assert.equal(e.created().length, 2)
  assert.equal((await e.task()).status, 'done')
})

test('S5 发布预览后编辑草稿使旧卡失效，涉及费用或未知承诺不能建立自动发布授权', async t => {
  const e = await fixture(t)
  const id = await e.preview()
  await e.edit({ capacity: 8 })
  await assert.rejects(e.confirm(id), { code: 'STALE' })
  for (const description of ['场地费每人10元', '到场后需另签协议']) {
    await e.edit({ description })
    await assert.rejects(e.preview(), { code: 'INVALID' })
  }
  assert.deepEqual((await e.open()).repeats, [])
  assert.equal(e.created().length, 0)
})

test('S5 正式执行前已手动发布，任务复查原业务，不创建第二份活动', async t => {
  const e = await fixture(t)
  await e.authorize()
  const { id } = await request('notice.create', { draft: e.fields })
  e.setNow(first)
  await Promise.all([e.tick(), e.open()])
  assert.deepEqual(e.created().map(x => x.id), [id])
  assert.equal(e.receipts().length, 1)
  assert.equal((await e.open()).todayUsed, 0)
})

test('S5 两项任务同时使用同一份模板，第二项基于第一项已发布的结果停止重复写入', async t => {
  const e = await fixture(t)
  await e.authorize()
  await e.authorize()
  e.setNow(first)
  const view = await e.open()
  assert.equal(view.repeats.length, 2)
  assert.equal(e.created().length, 1)
  assert.equal(e.receipts().length, 1)
  assert.equal(view.todayUsed, 1)
  assert.equal(view.repeats.flatMap(x => x.logs).filter(l => l.sent).length, 1)
})

test('S5 开启程序时已错过发布窗口，跳过过期轮次，仅在下一轮有效时点发布', async t => {
  const e = await fixture(t)
  await e.authorize()
  e.setNow(first + 10 * 60000)
  const missed = await e.task()
  assert.match(missed.summary, /错过|略过/)
  assert.equal(e.created().length, 0)
  e.setNow(second)
  await e.tick()
  assert.deepEqual(e.created().map(n => n.start), [e.fields.start + day])
  assert.equal((await e.open()).todayUsed, 1)
})

test('S5 核准前规则更新须重新审核，核准后再次更新也不能按旧规则发布', async t => {
  const e = await fixture(t)
  const id = await e.preview()
  await e.activate(true)
  await assert.rejects(e.confirm(id), { code: 'STALE' })
  await e.authorize()
  await e.activate(false)
  e.setNow(first)
  const task = await e.task()
  assert.match(task.summary, /规则|授权|条件/)
  assert.equal(e.receipts().length, 0)
  assert.equal((await e.open()).todayUsed, 0)
})

test('S5 固定模板撤权只停止未来发布，已经发布的活动保留', async t => {
  const e = await fixture(t)
  await e.authorize()
  e.setNow(first)
  const task = await e.task()
  const before = structuredClone(e.created())
  assert.equal(before.length, 1)
  await e.call('repeatControl', { id: task.id, version: task.version, command: 'revoke' })
  e.setNow(second)
  await e.tick()
  assert.deepEqual(e.created(), before)
  assert.equal(e.receipts().length, 1)
  assert.equal((await e.task()).authorized, false)
})

test('S5 模板发布允许合办需独立授权，同轮只生成同一份系统建议和双方各一封通知', async t => {
  const e = await fixture(t, true)
  e.switchTo('u04')
  await request('notice.create', { draft: { ...e.fields, title: '篮球友谊赛' } })
  e.switchTo('u02')
  await assert.rejects(e.preview({ allowMerge: false }), { code: 'INVALID' })
  const id = await e.preview()
  assert.match((await e.open()).preview.lines.join(''), /站内信/)
  await e.confirm(id)
  assert.equal(e.state().merges.length, 0)
  e.setNow(first)
  await Promise.all([e.tick(), e.open(), e.tick()])
  assert.equal(e.receipts().length, 1)
  assert.equal(e.state().merges.length, 1)
  const m = e.state().merges[0]
  assert.deepEqual(m.consents, { u02: 'pending', u04: 'pending' })
  const invited = e.state().messages.filter(x => x.eventKey === 'recommend:' + m.id)
  assert.deepEqual(invited.map(x => x.recipientId).sort(), ['u02', 'u04'])
})

test('S5 周期发布业务已保存但助手记录中断，重开按原编号恢复，避免重复活动', async t => {
  const e = await fixture(t)
  await e.authorize()
  const setter = wx.setStorageSync
  let once = true
  wx.setStorageSync = (key, data) => {
    setter(key, data)
    if (once && key === e.key && data.requests.some(r => r.action === 'notice.create')) {
      once = false
      throw Error('模拟保存发布结果后中断')
    }
  }
  e.setNow(first)
  await assert.rejects(e.tick())
  assert.equal(e.created().length, 1)
  const receipt = e.receipts()[0]
  await Promise.all([e.tick(), e.open()])
  const task = await e.task()
  assert.equal(task.logs.filter(l => l.requestId === receipt.requestId).length, 1)
  assert.equal(e.receipts().length, 1)
  assert.deepEqual(e.created().map(n => n.id), [receipt.data.id])
  assert.equal((await e.open()).todayUsed, 1)
})
