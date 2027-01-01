const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./assistant-helper')
const { request, demo } = require('../miniprogram/services/api')
const hour = 3600000, start = Date.UTC(2032, 5, 1, 1)
async function fixture(t, extra = {}, users = ['u04', 'u06']) {
  let now = start
  t.mock.method(Date, 'now', () => now)
  const e = setup()
  const draft = {
    kind: 'event', title: '周末交流活动', category: '活动招募', area: '东区', place: '东区B317',
    description: '交流心得', minimum: 2, capacity: 3, waitlist: true, roles: [], images: [], reward: '',
    deadline: now + 4 * hour, start: now + 5 * hour, end: now + 7 * hour, ...extra,
  }
  const { id } = await request('notice.create', { draft })
  const state = () => e.store.get(e.key)
  const n = () => state().notices.find(x => x.id === id)
  const act = (action, p = {}) => request(action, { id, version: n().version, ...p })
  for (const u of users) { e.switchTo(u); await act('notice.join', { role: '' }) }
  e.switchTo('u02')
  const open = () => e.call('hosting')
  const createInput = async () => {
    const a = (await open()).activities.find(x => x.id === id)
    return { approval: a.approval, noticeId: id, version: a.version,
      options: { remind: true, self: false, search: false, suggest: false },
      points: ['two'], stop: 'end', partnerId: '', partnerVersion: 0, quietStart: '22:00', quietEnd: '08:00', limit: 2 }
  }
  const create = async (patch = {}) => {
    const tid = (await e.call('hostCreate', { ...await createInput(), ...patch })).id
    const first = (await open()).hosts[0]
    assert.equal(first.id, tid)
    return first
  }
  const tick = () => e.call('hostTick')
  const h = async () => (await open()).hosts[0]
  const messages = () => state().messages.length
  const control = (task, command) => e.call('hostControl', { id: task.id, version: task.version, command })
  const key = e.key + '.assistant.v1.u02.org01'
  return { ...e, state, n, act, open, tick, h, create, createInput, messages, control,
    keyHost: key, saved: () => e.store.get(key).box.hosts[0], time: v => { now = start + v * hour } }
}
const remindLog = h => h.logs.filter(l => l.action === 'event.remind' && l.sent)

test('S4 时点合并最新名单，反复刷新与重新打开只发一次，记录实际人数和业务回执', async t => {
  const f = await fixture(t)
  await f.create()
  f.switchTo('u04')
  await f.act('event.confirm')
  f.switchTo('u02')
  const before = f.messages()
  f.time(2)
  await Promise.all([f.tick(), f.tick(), f.open()])
  f.time(2.1)
  const h = await f.h()
  assert.equal(h.status, 'active')
  assert.equal(f.messages(), before + 1)
  assert.equal(remindLog(h).length, 1)
  const sent = remindLog(h)[0]
  assert.equal(sent.count, 1)
  assert.equal(sent.noticeVersion, 4)
  assert.equal(sent.taskId, h.id)
  assert.match(sent.reason, /截止前两小时/)
  assert.equal(f.state().requests.filter(r => r.requestId === sent.requestId).length, 1)
  assert.equal((await f.open()).todayUsed, 1)
  assert.deepEqual(await f.h(), h)
  assert.equal(f.state().messages[0].recipientId, 'u06')
  // 随机业务单号可能恰好含 u04 子串，按完整账号、姓名和受限字段检查。
  assert.doesNotMatch(JSON.stringify(h), /\bu0[46]\b|陈雨|周舟|userId|entryId|B317|交流心得/)
})

test('S4 前台重新打开时检查，切换账号或圈子不能执行原任务，关闭后不继续运行', async t => {
  const f = await fixture(t)
  await f.create()
  const before = f.messages()
  f.time(2)
  f.switchTo('u04')
  assert.deepEqual((await f.open()).hosts, [])
  await assert.rejects(request('assistant.hostTick', { actor: 'u02' }), { code: 'STALE' })
  f.switchTo('u02')
  f.org('org02')
  assert.deepEqual((await f.open()).hosts, [])
  f.org('org01')
  assert.equal(f.messages(), before)
  try { await demo.foreground(true) } finally { demo.foreground(false) }
  assert.equal(f.messages(), before + 2)
  try { await demo.foreground(true) } finally { demo.foreground(false) }
  assert.equal(f.messages(), before + 2)
})

test('S4 静默、错过时点、只提醒自己与未授权四种情况都不发站内信', async t => {
  for (const mode of ['quiet','late','self','none']) {
    const f = await fixture(t)
    const ext = mode === 'quiet' || mode === 'late'
    await f.create({ quietStart: mode === 'quiet' ? '10:00' : '22:00', quietEnd: mode === 'quiet' ? '11:01' : '08:00',
      options: { remind: ext, self: mode === 'self', suggest: false, search: false } })
    const before = f.messages()
    f.time(mode === 'late' ? 2.2 : 2)
    await f.tick()
    f.time(2.3)
    const h = await f.h()
    assert.equal(f.messages(), before)
    assert.equal(remindLog(h).length, 0)
    if (mode === 'self') assert.match((await f.read()).hosts[0].attention, /未确认/)
    if (mode === 'quiet') assert.match(h.logs.map(l => l.result).join(''), /静默/)
    if (mode === 'late') assert.match(h.logs.map(l => l.reason).join(''), /错过/)
  }
})

test('S4 暂停、撤权、取消及全局停止先于排队的检查，恢复不补发，不影响报名', async t => {
  for (const cmd of ['pause','revoke','cancel','halt']) {
    const f = await fixture(t)
    let h = await f.create()
    const saved = structuredClone(f.state())
    f.time(2)
    const rev = (await f.read()).revision
    const op = cmd === 'halt' ? f.call('halt', { revision: rev }) : f.control(h, cmd)
    await Promise.all([op, f.tick()])
    h = await f.h()
    if (cmd === 'halt') {
      assert.equal(h.status, 'paused')
      await f.call('unhalt', { revision: (await f.read()).revision })
      h = await f.h()
    }
    if (cmd === 'pause' || cmd === 'halt') await f.control(h, 'resume')
    if (cmd === 'revoke') assert(!h.actions.includes('revoke'))
    if (cmd === 'cancel') assert.equal(h.status, 'cancelled')
    await f.open()
    await f.tick()
    assert.deepEqual(f.state(), saved)
  }
})

test('S4 创建绑定本人、活动版本、检查点、静默范围和外发权限，重复请求只建立一项', async t => {
  const f = await fixture(t)
  const a = await f.createInput()
  for (const patch of [{ options: { ...a.options, self: true } }, { options: { ...a.options, sendAll: true } },
    { points: ['two','two'] }, { points: ['hour'] }, { points: ['day'] }, { approval: '' }, { limit: 6 },
    { quietEnd: '22:00' }, { quietEnd: 'xx:00' }, { partnerId: 'fake' }, { noticeId: 'sample-1' }]) {
    await assert.rejects(f.call('hostCreate', { ...a, ...patch }))
  }
  const opts = { requestId: 'assistant-hosting-one-00001' }
  const ids = await Promise.all([f.call('hostCreate', a, opts), f.call('hostCreate', a, opts)])
  assert.deepEqual(ids[0], ids[1])
  await assert.rejects(f.call('hostCreate', a))
  assert.equal((await f.open()).hosts.length, 1)
  const h = await f.h()
  await f.control(h, 'pause')
  await assert.rejects(f.control(h, 'resume'))
})

test('S4 活动改期或成员资格更新立即失效，不能从旧任务恢复对外权限', async t => {
  for (const mode of ['change','member']) {
    const f = await fixture(t)
    await f.create()
    if (mode === 'change') await f.act('event.change', { start: start + 6 * hour, end: start + 8 * hour,
      deadline: start + 5 * hour, place: '新集合点' })
    else f.state().members.find(m => m.orgId === 'org01' && m.userId === 'u02').version++
    const before = f.messages()
    f.time(2)
    const h = await f.h()
    assert.equal(h.status, 'paused')
    assert(!h.actions.includes('resume'))
    await assert.rejects(f.control(h, 'resume'))
    assert.equal(f.messages(), before)
  }
})

test('S4 业务落盘后中断通过原编号恢复，结果未知只允许人工核对，均不重试', async t => {
  for (const saved of [true, false]) {
    const f = await fixture(t)
    await f.create()
    const before = f.messages()
    const setter = wx.setStorageSync
    let once = true
    wx.setStorageSync = (key, value) => {
      if (once && key === f.key && value.requests.some(r => r.action === 'event.remind')) {
        once = false
        if (saved) setter(key, value)
        throw Error('模拟存储中断')
      }
      setter(key, value)
    }
    f.time(2)
    await assert.rejects(f.tick())
    assert.equal(f.saved().status, 'pending')
    const h = await f.h()
    assert.equal(h.status, saved ? 'active' : 'pending')
    assert.equal(remindLog(h).length, saved ? 1 : 0)
    if (!saved) {
      assert.deepEqual(h.actions, ['checked'])
      await f.control(h, 'checked')
      assert.equal((await f.h()).status, 'expired')
    }
    f.time(2.1)
    await f.tick()
    assert.equal(f.messages(), before + (saved ? 2 : 0))
    assert.equal((await f.open()).todayUsed, saved ? 1 : 0)
  }
})

test('S4 已有补位邀请时保留候补，尚未到期不提醒、不越级，接受后按真实名单检查', async t => {
  const f = await fixture(t, { capacity: 2 }, ['u04','u06','u01'])
  await f.create()
  f.switchTo('u04')
  await f.act('event.leave')
  f.switchTo('u02')
  const before = f.messages()
  const expiry = f.n().entries.find(e => e.userId === 'u01').inviteUntil
  assert(expiry > start)
  const h = await f.h()
  assert.match(h.lines.join(''), /预留 1 个名额.*到期/)
  assert.equal(f.messages(), before)
  assert.match(h.logs[0].result, /等待候补/)
  f.switchTo('u01')
  await f.act('event.accept')
  f.switchTo('u02')
  assert.match((await f.h()).lines.join(''), /已确认 1 人/)
  assert.equal(f.state().hostingStats.find(r => r.id === f.n().id).promoted, 1)
})

test('S4 已达停止时间、原活动取消和手动提醒冷却均阻止新的外发', async t => {
  for (const mode of ['deadline', 'cancel', 'cooling']) {
    const f = await fixture(t)
    await f.create({ stop: 'deadline' })
    if (mode === 'cancel') await f.act('event.cancel')
    if (mode === 'cooling') { f.time(1.99); await f.act('event.remind') }
    const before = f.messages()
    f.time(mode === 'deadline' ? 4 : 2)
    const h = await f.h()
    assert.equal(h.status, mode === 'deadline' ? 'done' : mode === 'cancel' ? 'expired' : 'active')
    // 原场截止时会释放两名未确认成员的名额，并分别通知本人。这两条不属于助手提醒。
    assert.equal(f.messages(), before + (mode === 'deadline' ? 2 : 0))
    if (mode === 'deadline') for (const message of f.state().messages.slice(0, 2))
      assert.match(message.title, /未按时确认，名额已释放/)
    f.time(mode === 'deadline' ? 5 : 2.1)
    assert.equal(remindLog(await f.h()).length, 0)
  }
})

test('S4 任务结案前不生成到场率，结案后复盘随复核、改判修订，普通成员没有主办报告', async t => {
  const f = await fixture(t)
  await f.create()
  for (const user of ['u04','u06']) { f.switchTo(user); await f.act('event.confirm') }
  f.switchTo('u02')
  f.time(7)
  assert.equal((await f.h()).report.title, '等待核验')
  for (const userId of ['u04','u06']) await f.act('event.check', { userId, attendance: userId === 'u04' ? 'absent' : 'present' })
  await f.act('event.finish', { outcome: '结案备注' })
  const h = await f.h()
  assert.equal(h.status, 'done')
  assert.equal(h.report.version, 1)
  assert.equal(h.report.metrics.rate, 50)
  f.time(7.1)
  f.switchTo('u04')
  assert.deepEqual((await f.open()).hosts, [])
  const { id } = await request('appeal.create', { eventId: f.n().id, reason: '私密信息' })
  f.switchTo('u02')
  assert.equal((await f.h()).report.version, 2)
  f.switchTo('u01')
  f.time(7.2)
  await request('appeal.decide', { id, decision: 'correct', reason: '核对申诉' })
  f.switchTo('u02')
  const next = await f.h()
  assert.equal(next.report.version, 3)
  assert.equal(next.report.metrics.rate, 100)
  assert.doesNotMatch(JSON.stringify(next), /私密信息|核对申诉|结案备注/)
  assert.deepEqual(await f.h(), next)
  f.time(1)
  await f.tick()
  assert.deepEqual(await f.h(), next)
  f.time(8)
  try { await demo.foreground(true) } finally { demo.foreground(false) }
  assert.deepEqual(await f.h(), next)
})

test('S4 六场同日到点共享五次外发预算，限额按动作而非收件人数计算', async t => {
  const f = await fixture(t)
  const input = await f.createInput()
  await f.create()
  for (let i = 1; i <= 5; i++) {
    const draft = { kind: 'event', area: '东区', category: '活动招募', title: '活动第' + i + '场',
      place: '东区会议室', description: '欢迎参加', capacity: 2, minimum: 2, roles: [], reward: '', images: [],
      deadline: start + 4 * hour, start: start + (6 + i * 2) * hour, end: start + (7 + i * 2) * hour, waitlist: true }
    const { id } = await request('notice.create', { draft })
    for (const user of ['u04', 'u06']) {
      f.switchTo(user)
      const n = f.state().notices.find(x => x.id === id)
      await request('notice.join', { id, version: n.version, role: '' })
    }
    f.switchTo('u02')
    const a = (await f.open()).activities.find(x => x.id === id)
    await f.call('hostCreate', { ...input, noticeId: a.id, version: a.version, approval: a.approval })
  }
  const before = f.messages()
  f.time(2)
  await f.tick()
  const result = await f.open()
  assert.equal(result.todayUsed, 5)
  assert.equal(f.messages(), before + 10)
  assert.equal(result.hosts.flatMap(remindLog).length, 5)
  assert.equal(result.hosts.flatMap(h => h.logs).filter(l => l.result.includes('今日外发已达')).length, 1)
  await f.tick()
  assert.equal(f.messages(), before + 10)
})

test('S4 时点跨日重算每日使用量，任务总次数不重置', async t => {
  const f = await fixture(t, { deadline: start + 26 * hour, start: start + 28 * hour, end: start + 29 * hour })
  await f.create({ points: ['day', 'two'], limit: 1 })
  f.time(2)
  const a = await f.open()
  assert.equal(a.todayUsed, 1)
  const count = f.messages()
  f.time(24)
  const b = await f.open()
  assert.equal(b.todayUsed, 0)
  assert.equal(f.messages(), count)
  assert.match(b.hosts[0].logs[0].result, /次数已用完/)
})

test('S4 选择开场停止不自动复盘，本人可在结案后重新选择原场只读生成报告', async t => {
  const f = await fixture(t)
  const first = await f.create({ stop: 'start' })
  for (const user of ['u04','u06']) { f.switchTo(user); await f.act('event.confirm') }
  f.switchTo('u02')
  f.time(5)
  const closed = await f.h()
  assert.equal(closed.status, 'done')
  assert.equal(closed.report, null)
  f.time(7)
  for (const userId of ['u04','u06']) await f.act('event.check', { userId, attendance: 'present' })
  await f.act('event.finish', { outcome: '如期举办' })
  const prior = f.messages()
  const review = await f.create({ points: [], options: { self: false, search: false, remind: false, suggest: false } })
  assert.notEqual(review.id, first.id)
  assert.equal(review.report.metrics.rate, 100)
  assert.equal((await f.open()).hosts[1].report, null)
  assert.equal(f.messages(), prior)
})
