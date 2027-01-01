// 所有测试均在独立的内存存储和可控的北京时间下运行，走原业务串行队列。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setup, mount, render } = require('./assistant-helper')
const { request, demo } = require('../miniprogram/services/api')
const hour = 3600000, day = 24 * hour, week = 7 * day
const at = Date.parse('2031-01-31T18:00:00+08:00') // 周五
const base = at - 2 * hour
async function fixture(t) {
  const e = setup()
  e.now = base
  t.mock.method(Date, 'now', () => e.now)
  await request('notice.list')
  const key = e.key + '.assistant.v1.u02.org01'
  const state = () => e.store.get(e.key)
  const box = () => e.store.get(key).box
  const item = id => state().notices.find(n => n.id === id)
  const entry = id => item(id).entries.find(v => v.userId === 'u02')
  const open = () => e.call('repeat')
  const check = () => e.call('hostTick')
  const task = async id => (await open()).repeats.find(x => x.id === id)
  const plan = async extra => {
    const { defaults, revision } = await open()
    const form = { ...defaults, keyword: '篮球', category: '体育运动', area: '东区', ...extra }
    return e.act('repeatPreview', { form, revision })
  }
  const create = async extra => e.act('repeatCreate', { id: await plan(extra), confirmed: true })
  const control = (id, command, until = '') => e.act('repeatControl', { id, command, until,
    version: box().repeats.find(t => t.id === id).version })
  const add = async (offset = 0, extra = {}, owner = 'u04') => {
    e.switchTo(owner)
    const { id } = await request('notice.create', { draft: {
      kind: 'event', category: '体育运动', area: '东区', title: '东区周末篮球交流', description: '本活动免费，无额外承诺。',
      start: at + 20 * hour + offset, end: at + 22 * hour + offset, deadline: at + 19 * hour + offset,
      place: '校内球馆B317', capacity: 2, minimum: 1, roles: [], waitlist: true, images: [], reward: '', ...extra,
    } })
    e.switchTo('u02')
    return id
  }
  const enroll = async (id, uid, leave = false) => {
    e.switchTo(uid)
    const input = { id, version: item(id).version }
    await (leave ? request('notice.leave', input) : request('notice.join', { ...input, role: '' }))
    e.switchTo('u02')
  }
  const ask = async text => e.act('ask', { text, fresh: true, zone: 'Asia/Shanghai', revision: (await e.read()).revision })
  return Object.assign(e, { slot: key, state, box, item, entry, open, check, task, plan, create, control, add, enroll, ask })
}
const sent = task => task.logs.filter(l => l.sent)
const alerts = task => task.logs.filter(l => l.notified)

test('S5 周五检查次月周六，纯文字变化不重发，满员转空位只新增一次任务内提示', async t => {
  const e = await fixture(t)
  const n = await e.add()
  await e.enroll(n, 'u01')
  await e.enroll(n, 'u06')
  const id = await e.create({ expected: 'either' })
  const before = structuredClone(e.state())
  e.now = at
  await demo.foreground(true)
  demo.foreground(false)
  assert.deepEqual(e.state(), before)
  let row = await e.task(id)
  assert.match(row.next, /2月7日 周五 18:00/)
  assert.match(row.target, /2月8日 周六 14:00–18:00/)
  assert.equal(alerts(row).length, 1)
  assert.equal(row.items[0].id, n)
  e.item(n).description += '欢迎报名。'
  e.item(n).version++
  await Promise.all([e.open(), e.check(), e.open()])
  assert.equal(alerts(await e.task(id)).length, 1)
  await e.enroll(n, 'u06', true)
  await Promise.all([e.check(), e.check(), e.open()])
  row = await e.task(id)
  assert.equal(alerts(row).length, 2)
  assert.match(row.attention, /从候补变为有正式名额/)
  assert.equal(e.entry(n), undefined)
  assert.doesNotMatch(JSON.stringify(row.logs), /B317|欢迎报名/)
  e.now += day
  assert.equal((await e.task(id)).attention, '')
})

test('S5 三周未打开仅显示最新一轮，错过的自动操作不补做，时钟回拨不重跑', async t => {
  const e = await fixture(t)
  const id = await e.create({ op: 'join', writeFrom: '2031-02-22', writeTo: '2031-02-24' })
  e.now = at + 3 * week - hour
  const n = await e.add(3 * week)
  e.now += hour
  const row = await e.task(id)
  assert.equal(alerts(row).length, 1)
  assert.match(row.attention, /略过 3 轮/)
  assert.equal(row.items[0].id, n)
  assert.match(row.summary, /不补做/)
  assert.equal(e.entry(n), undefined)
  const later = e.now
  for (e.now of [base - day, at, later, later + 60000]) await e.check()
  assert.deepEqual((await e.task(id)).logs, row.logs)
  assert.equal(e.entry(n), undefined)
})

test('S5 同一任务并发与模拟另一客户端的旧副本共用回执，只占一个正式名额和一次额度', async t => {
  const e = await fixture(t)
  const n = await e.add()
  const id = await e.create({ op: 'join', limit: 2 })
  const client2 = structuredClone(e.store.get(e.slot))
  e.now = at
  await Promise.all([e.open(), e.check(), e.open(), e.check()])
  const row = await e.task(id)
  assert.match(row.summary, /已报名，待本人确认/)
  assert.equal(sent(row).length, 1)
  assert.equal(e.entry(n).waiting, false)
  assert.ok(!e.entry(n).confirmedAt)
  const previous = structuredClone(e.state())
  e.store.set(e.slot, client2)
  await e.check()
  assert.deepEqual(e.state(), previous)
  const other = await e.task(id)
  assert.equal(sent(other).length, 1)
  assert.equal(sent(other)[0].requestId, sent(row)[0].requestId)
  assert.equal((await e.open()).todayUsed, 1)
  assert.equal(e.item(n).entries.length, 1)
  await e.control(id, 'cancel')
  assert.equal((await e.task(id)).status, 'cancelled')
  assert.equal(e.item(n).entries.length, 1)
})

test('S5 满员场只登记候补，不替本人接受补位；预览后条件变化不能再转正式', async t => {
  const e = await fixture(t)
  const n = await e.add()
  await e.enroll(n, 'u01')
  await e.enroll(n, 'u06')
  const preview = await e.plan({ op: 'join', expected: 'waiting' })
  await e.enroll(n, 'u06', true)
  await assert.rejects(e.act('repeatCreate', { id: preview, confirmed: true }), { code: 'STALE' })
  await e.enroll(n, 'u06')
  const id = await e.create({ op: 'join', expected: 'waiting' })
  e.now = at
  await e.check()
  assert.equal(e.entry(n).waiting, true)
  assert.match((await e.task(id)).summary, /已登记候补/)
  await e.enroll(n, 'u06', true)
  await e.check()
  assert.equal(e.entry(n).waiting, true)
  assert.equal(sent(await e.task(id)).length, 1)
})

test('S5 收藏与报名两项任务同轮检查，已收藏不会反转或重复占用额度', async t => {
  const e = await fixture(t)
  const n = await e.add()
  await request('notice.star', { id: n, enabled: true })
  const star = await e.create({ op: 'star' })
  const join = await e.create({ op: 'join' })
  e.now = at
  await e.check()
  assert.ok((await request('notice.detail', { id: n })).starred)
  assert.equal(sent(await e.task(star)).length, 0)
  assert.equal(sent(await e.task(join)).length, 1)
  assert.equal((await e.open()).todayUsed, 1)
})

test('S5 到点前已收藏时略过，报名条件变更后转本人核对', async t => {
  const e = await fixture(t)
  const n = await e.add()
  await request('notice.star', { id: n, enabled: true })
  const id = await e.create({ op: 'star' })
  e.now = at
  await e.check()
  assert.match((await e.task(id)).summary, /已收藏/)
  assert.equal((await e.open()).todayUsed, 0)
  const next = await e.add(week)
  const join = await e.create({ op: 'join' })
  e.item(next).version++
  e.item(next).description = '需要自带器材，场地费另收。'
  e.now += week
  assert.match((await e.task(join)).summary, /变化|核对/)
  assert.equal(e.entry(next), undefined)
})

test('S5 明确到期失效、单独允许的监测保留，过期后调回时钟也不能恢复写权限', async t => {
  const e = await fixture(t)
  const n = await e.add()
  const watch = await e.create({ op: 'join', writeTo: '2031-02-01' })
  const stop = await e.create({ op: 'join', writeTo: '2031-02-01', until: '2031-02-01' })
  e.now = at + 10 * 60000
  await e.check()
  assert.equal(e.entry(n), undefined)
  assert.equal((await e.task(stop)).next, '')
  e.now += 2 * day
  await e.check()
  assert.equal((await e.task(stop)).status, 'done')
  assert.equal((await e.task(watch)).status, 'active')
  assert.equal((await e.task(watch)).authorized, false)
  e.now = at
  await e.check()
  assert.equal(e.entry(n), undefined)
  assert.equal((await e.task(watch)).authorized, false)
})

test('S5 跳过、限期暂停、全局停用与手动恢复都按未来时点重排，撤销后无写入', async t => {
  const e = await fixture(t)
  const n = await e.add()
  const skip = await e.create({ op: 'join' })
  const timed = await e.create({ op: 'star' })
  const revoke = await e.create({ op: 'join' })
  await e.control(skip, 'skip')
  await e.control(timed, 'pause', '2031-02-01')
  await e.control(revoke, 'revoke')
  e.now = at
  await e.check()
  assert.equal(e.entry(n), undefined)
  assert.equal((await e.task(timed)).status, 'paused')
  assert.equal((await e.task(skip)).items.length, 0)
  assert.equal((await e.task(revoke)).authorized, false)
  e.now += 7 * hour
  assert.match((await e.task(timed)).next, /2月7日/)
  const next = await e.add(week)
  const id = await e.create({ op: 'join' })
  await e.act('halt', { revision: (await e.read()).revision })
  e.now = at + week
  await e.check()
  await e.act('unhalt', { revision: (await e.read()).revision })
  assert.equal((await e.task(id)).status, 'paused')
  await e.control(id, 'resume')
  assert.match((await e.task(id)).next, /2月14日/)
  assert.equal(e.entry(next), undefined)
  assert.ok(!(await request('notice.detail', { id: n })).starred)
})

test('S5 静默时段与仅记录不提示，静默结束后不补做；更换成员版本立即暂停并收回授权', async t => {
  const e = await fixture(t)
  const n = await e.add()
  const silent = await e.create({ notify: 'silent' })
  const quiet = await e.create({ op: 'join', quietStart: '17:00', quietEnd: '18:01' })
  e.now = at
  await e.check()
  e.now += 2 * 60000
  await e.check()
  assert.equal(alerts(await e.task(silent)).length, 0)
  assert.match((await e.task(quiet)).summary, /静默/)
  assert.equal(e.entry(n), undefined)
  const other = await e.create({ op: 'star' })
  e.state().members.find(m => m.userId === 'u02' && m.orgId === 'org01').version++
  const stopped = await e.task(other)
  assert.equal(stopped.status, 'paused')
  assert.equal(stopped.authorized, false)
  assert.ok(!stopped.actions.includes('resume'))
})

test('S5 对话按本人要求预填，后台拒绝越权与无效期限，助手各页共用周期入口', async t => {
  const e = await fixture(t)
  await e.ask('以后每周六下午帮我留意东区篮球活动，只查找别报名')
  const { session } = await e.call('conversation')
  assert.ok(session.links.some(x => x.url === './repeat?id=new'))
  const { defaults } = await e.open()
  assert.equal(defaults.op, 'watch')
  assert.equal(defaults.area, '东区')
  assert.equal(defaults.keyword, '篮球')
  assert.equal(defaults.checkDay, 5)
  assert.equal(defaults.targetDay, 6)
  await assert.rejects(e.plan({ op: 'join' }), { code: 'INVALID' })
  await e.ask('以后每周六下午帮我留意东区篮球活动')
  for (const extra of [{ op: 'join', area: '' }, { op: 'join', category: '' }, { op: 'join', conflict: 'show' },
    { op: 'star', writeTo: '2031-02-08' }, { op: 'star', limit: 6 }, { until: '2031-02-29' },
    { op: 'star', bind: ['keyword'] }, { op: 'leave' }, { autoConfirm: true }])
    await assert.rejects(e.plan(extra), { code: 'INVALID' })
  const id = await e.create({ op: 'join' })
  await e.ask('停止周期任务')
  assert.ok((await e.call('conversation')).session.links.some(x => x.url === './repeat'))
  for (const name of ['index', 'grants', 'tasks', 'logs']) {
    const p = await mount(name)
    assert.equal(p.data.repeats[0].id, id)
    if (name === 'grants') assert.equal(p.data.activeCount, 1)
    if (process.env.WECHAT_WCC) assert.match(render(name, p.data).text, /周期/)
  }
})

test('S5 业务回执到期后先回拨时钟再暂停、恢复，不重做旧轮次或覆盖本人取消的收藏', async t => {
  const e = await fixture(t)
  const first = await e.add()
  // 预置日程周日 15:00 开始，此场 14:00–15:00 与预置日程相邻。
  const second = await e.add(day, { end: at + day + 21 * hour })
  const id = await e.create({ frequency: 'daily', checkTime: '10:00', op: 'star', limit: 5,
    writeFrom: '2031-02-01', writeTo: '2031-02-05' })
  const trigger = at + 16 * hour
  for (const date of [trigger, trigger + day]) {
    e.now = date
    await e.check()
  }
  assert.equal(sent(await e.task(id)).length, 2)
  await request('notice.star', { id: first, enabled: false })
  e.now = trigger - 60000
  await e.control(id, 'pause')
  await e.control(id, 'resume')
  e.now = trigger
  await e.check()
  const row = await e.task(id)
  assert.match(row.next, /2月3日/)
  assert.equal(sent(row).length, 2)
  assert.equal((await request('notice.detail', { id: first })).starred, false)
  assert.equal((await request('notice.detail', { id: second })).starred, true)
})

test('S5 前一轮结束后仍需核对本人新一轮日程，冲突场次不占位', async t => {
  const e = await fixture(t)
  const end = at + day + 21 * hour
  const second = await e.add(day, { end })
  const id = await e.create({ frequency: 'daily', checkTime: '10:00', op: 'join', limit: 2,
    writeFrom: '2031-02-01', writeTo: '2031-02-02' })
  e.now = at + 16 * hour
  await e.check()
  // 第一次检查后本人新报了同一时段的另一场活动。不依赖原始演示场次的设备本地时刻。
  assert.equal((await request('notice.detail', { id: second })).session.conflict, false)
  const occupied = await e.add(day, { end, title: '周日乒乓球活动' }, 'u01')
  await e.enroll(occupied, 'u02')
  e.now += day
  await e.check()
  assert.equal((await request('notice.detail', { id: second })).session.conflict, true)
  assert.equal(e.entry(second), undefined)
  assert.equal(sent(await e.task(id)).length, 0)
})

test('S5 自动操作额度与单场托管按人、圈、北京时间自然日合计，达到五次时保留只读结果', async t => {
  const e = await fixture(t)
  const n = await e.add()
  const id = await e.create({ op: 'join' })
  // 使用托管的已结束存档，不触发新的外发。
  e.box().hosts = [{ status: 'cancelled', logs: Array.from({ length: 5 }, () =>
    ({ sent: true, at: at - 60000, action: 'event.remind' })) }]
  e.now = at
  const row = await e.task(id)
  assert.equal(row.items[0].id, n)
  assert.match(row.summary, /已达 5 次/)
  assert.equal((await e.open()).todayUsed, 5)
  e.now += 6 * hour
  assert.equal((await e.open()).todayUsed, 0)
  assert.equal(e.entry(n), undefined)
})

test('S5 本人明确排除的区域和提醒不被长期偏好覆盖，下一话题不改变任务中的排除项', async t => {
  const e = await fixture(t)
  await e.add()
  for (const [key, value] of [['keyword','羽毛球'], ['area','东区'], ['notify','task']])
    await e.act('prefSave', { key, value, revision: (await e.read()).revision, enabled: true, confirmed: true })
  await e.ask('每周六下午只看西区篮球，不要提醒我')
  const data = await e.open()
  assert.equal(data.preferences.length, 0)
  assert.equal(data.defaults.notify, 'silent')
  for (const bind of [['keyword'],['area'],['notify']])
    await assert.rejects(e.act('repeatPreview', { form: { ...data.defaults, bind }, revision: data.revision }), { code: 'INVALID' })
  await assert.rejects(e.plan({ notify: 'task' }), { code: 'INVALID' })
  await e.ask('每周六下午帮我找篮球，排除东区，不要提醒我')
  const id = await e.create({ area: '' })
  await e.ask('周六下午找东区篮球')
  e.now = at
  const row = await e.task(id)
  assert.match(row.settings.join(''), /排除.*东区/)
  assert.equal(row.items.length, 0)
  assert.equal(row.attention, '')
})

test('S5 写入前中断，无业务回执时保留待核对且禁止重试，人工结束不占位', async t => {
  const e = await fixture(t)
  const n = await e.add()
  const id = await e.create({ op: 'join' })
  const set = wx.setStorageSync
  wx.setStorageSync = (k, v) => {
    if (k === e.key && v.requests.some(r => r.action === 'notice.join' && r.userId === 'u02'))
      throw Error('中断业务写入')
    set(k, v)
  }
  e.now = at
  await assert.rejects(e.check())
  wx.setStorageSync = set
  const row = await e.task(id)
  assert.equal(row.status, 'pending')
  assert.deepEqual(row.actions, ['checked'])
  await Promise.all([e.open(), e.check()])
  assert.equal(e.entry(n), undefined)
  assert.equal((await e.open()).todayUsed, 0)
  await e.control(id, 'checked')
  assert.equal((await e.task(id)).status, 'done')
  assert.equal(e.entry(n), undefined)
})

test('S5 核对卡超过十分钟或更换账号、圈子后不能建立授权，非成员读取无隐私数据', async t => {
  const e = await fixture(t)
  await e.add()
  const id = await e.plan({ op: 'join' })
  const confirm = () => e.act('repeatCreate', { id, confirmed: true })
  e.switchTo('u04')
  await assert.rejects(confirm(), { code: 'STALE' })
  assert.equal((await e.open()).preview, null)
  e.switchTo('u02')
  e.org('org02')
  await assert.rejects(confirm())
  const other = await e.open()
  assert.equal(other.preview, null)
  assert.deepEqual(other.repeats, [])
  e.org('org01')
  e.now += 600000
  await assert.rejects(confirm(), { code: 'STALE' })
  assert.equal((await e.open()).preview, null)
  assert.deepEqual((await e.open()).repeats, [])
})
