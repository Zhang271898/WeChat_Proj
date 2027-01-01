const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setup, mount, render, tap } = require('./assistant-helper')
const { list } = require('../miniprogram/services/assistant/preferences')
const { request } = require('../miniprogram/services/api')

const now = Date.UTC(2031, 0, 1, 4)
const hour = 3600000
const afternoon = { from: '14:00', to: '18:00' }
const small = { min: 1, max: 5 }

async function fixture(t) {
  t.mock.method(Date, 'now', () => now)
  const e = setup()
  await request('notice.list')
  const state = e.store.get(e.key)
  const base = state.notices[2]
  state.notices = []
  function add(id, title, at, area = '东区', capacity = 2, extra = {}) {
    state.notices.push({ ...base, id, title, area, capacity, sample: false, place: '私密门牌',
      start: now + at * hour, end: now + (at + 1) * hour, deadline: now + hour / 2, ...extra })
  }
  const read = () => e.call('preferences')
  const archive = () => e.store.get(e.key + '.assistant.v1.u02.org01')
  const save = async (key, value, enabled = true, extra = {}) => e.act('prefSave',
    { key, value, enabled, revision: (await read()).revision, confirmed: true, ...extra })
  const remove = async key => e.act('prefDelete', { key, revision: (await read()).revision, confirmed: true })
  const chat = () => e.call('conversation')
  async function ask(text, fresh = true) {
    await e.act('ask', { text, zone: 'Asia/Shanghai', fresh, revision: (await chat()).revision })
    return (await chat()).session
  }
  return { ...e, save, remove, state, ask, archive, read, add, chat }
}
const ids = s => s.items.map(it => it.id)
const selected = page => page.data.rows.find(r => r.key === 'keyword')

test('S5 一次搜索不记忆，只接受本人逐项确认的公开选项，拒绝私密信息与过期确认', async t => {
  const e = await fixture(t)
  await e.ask('找篮球活动')
  const { rows, revision } = await e.read()
  assert.equal(rows.length, 5)
  assert.ok(rows.every(r => !r.saved))
  for (const [key, value, extra] of [
    ['area', '东区', { confirmed: false }], ['area', '私密门牌'], ['area', '村委会'],
    ['keyword', '健康情况和申诉凭证'], ['keyword', '篮球'.repeat(1000)], ['notes', '他人日程'],
    ['time', { ...afternoon, schedule: '群聊' }], ['time', { from: '18:00', to: '09:00' }],
    ['size', { min: 3, max: 1 }], ['notify', 'all'], ['keyword', '篮球', { source: '他人' }],
  ]) await assert.rejects(e.save(key, value, true, extra), { code: 'INVALID' })
  assert.equal((await e.read()).revision, revision)
  await e.save('area', '东区')
  await assert.rejects(e.save('keyword', '篮球', true, { revision }), { code: 'STALE' })
  const row = (await e.read()).rows.find(r => r.saved)
  assert.equal(row.key, 'area')
  assert.equal(row.source, '本人手动设置')
  assert.equal(row.orgName, (await e.read()).scope.orgName)
  assert.match(row.modified, /2031年1月1日/)
  assert.doesNotMatch(JSON.stringify(e.archive()), /健康情况|群聊|申诉凭证|他人日程|私密门牌/)
})

test('S5 同等可参与性按兴趣、区域、北京时间和容量排序，明确条件及排除优先，提醒不发信', async t => {
  const e = await fixture(t)
  e.add('A', '羽毛球单打', 1, '西区')
  e.add('B', '足球比赛', 2, '西区', 20)
  e.add('C', '英语交流', 3, '东区', 10)
  e.add('D', '篮球训练', 4)
  e.add('隐藏', '篮球隐藏', 5, '东区', 2, { state: 'hidden' })
  e.add('过期', '篮球过期', 5, '东区', 2, { deadline: now })
  e.add('跨圈', '篮球跨圈', 5, '东区', 2, { orgId: 'org02' })
  const before = structuredClone(e.state)
  assert.deepEqual(ids(await e.ask('找活动')), ['A', 'B', 'C'])
  for (const [key, value] of Object.entries({ area: '东区', keyword: '篮球', time: afternoon, size: small, notify: 'task' }))
    await e.save(key, value)
  assert.equal(list(e.archive().box).length, 5)
  const search = await e.ask('找活动')
  assert.deepEqual(ids(search), ['D', 'C', 'A'])
  assert.match(search.items[0].reason, /符合偏好（兴趣、区域、时段、规模）/)
  assert.deepEqual(search.fields, {})
  assert.equal(search.keyword, '')
  assert.deepEqual(search.conditions, [])
  assert.equal(ids(await e.ask('找活动，优先西区'))[0], 'A')
  assert.deepEqual(ids(await e.ask('找羽毛球活动')), ['A'])
  assert.deepEqual(ids(await e.ask('平时喜欢篮球，这次只看羽毛球活动')), ['A'])
  assert.deepEqual(ids(await e.ask('找活动，排除东区和篮球')), ['A', 'B'])
  assert.deepEqual(ids(await e.ask('也不要足球', false)), ['A'])
  assert.deepEqual(ids(await e.ask('改为只看足球', false)), ['B'])
  assert.deepEqual(ids(await e.ask('找活动，不要篮球，排除西区')), ['C'])
  assert.deepEqual(ids(await e.ask('找活动，不要下午')), [])
  assert.deepEqual(ids(await e.ask('找活动，人数上限11到20人')), ['B'])
  assert.deepEqual(ids(await e.ask('找人数上限至少11人的活动')), ['B'])
  assert.deepEqual(ids(await e.ask('找活动，忽略个人偏好')), ['A', 'B', 'C'])
  const only = await e.ask('仅查看西区活动')
  assert.deepEqual(ids(only), ['A', 'B'])
  assert.ok(only.items.every(it => !it.operations.length))
  await assert.rejects(e.act('prepare', { op: 'join', targetId: 'A', revision: (await e.chat()).revision }))
  assert.deepEqual(e.store.get(e.key), before)
})

test('S5 偏好修改、停用与删除立即改变原查询排序，会话和去重缓存中不保留偏好值', async t => {
  const e = await fixture(t)
  e.add('A', '羽毛球', 1)
  e.add('B', '篮球', 2)
  e.add('C', '英语', 3)
  await e.save('keyword', '篮球')
  await e.ask('找活动')
  const first = async () => ids((await e.chat()).session)[0]
  assert.equal(await first(), 'B')
  const { box, requests } = e.archive()
  assert.doesNotMatch(JSON.stringify([box.topic, requests]), /篮球/)
  await e.save('keyword', '英语')
  assert.equal(await first(), 'C')
  assert.doesNotMatch(JSON.stringify(e.archive()), /篮球/)
  await e.save('keyword', '英语', false)
  assert.equal(await first(), 'A')
  assert.deepEqual(list(e.archive().box), [])
  await e.save('keyword', '英语')
  assert.equal(await first(), 'C')
  await e.remove('keyword')
  assert.equal(await first(), 'A')
  assert.doesNotMatch(JSON.stringify(e.archive()), /篮球|英语/)
  assert.deepEqual((await e.chat()).session.notes, [])
})

test('S5 删除偏好清空旧预览，暂停引用该偏好的监测，保留独立确认条件的任务', async t => {
  const e = await fixture(t)
  await e.save('keyword', '篮球')
  await e.save('notify', 'silent')
  async function preview(settings) {
    const { defaults, revision } = await e.call('repeat')
    return e.act('repeatPreview', { revision, form: { ...defaults, ...settings } })
  }
  const dependent = { bind: ['keyword', 'notify'] }
  const id = await preview(dependent)
  assert.match((await e.call('repeat')).preview.lines.join(''), /仅记录.*篮球/)
  const bound = await e.act('repeatCreate', { id, confirmed: true })
  const own = await e.act('repeatCreate', { id: await preview({ keyword: '羽毛球' }), confirmed: true })
  const stale = await preview(dependent)
  await e.remove('keyword')
  const check = await e.call('repeat')
  assert.equal(check.preview, null)
  const halted = check.repeats.find(r => r.id === bound)
  assert.equal(halted.status, 'paused')
  assert.ok(!halted.actions.includes('resume'))
  assert.equal(check.repeats.find(r => r.id === own).status, 'active')
  await assert.rejects(e.act('repeatCreate', { id: stale, confirmed: true }), { code: 'STALE' })
  assert.doesNotMatch(JSON.stringify([e.archive(), check.repeats]), /篮球/)
  await e.save('keyword', '篮球')
  assert.equal((await e.call('repeat')).repeats.find(r => r.id === bound).status, 'paused')
})

test('S5 删除执行过的监测所用偏好，清除轮次与提醒中的旧值，仅保留不带内容的记录', async t => {
  const e = await fixture(t)
  await e.save('keyword', '骑行')
  const { defaults, revision } = await e.call('repeat')
  const form = { ...defaults, bind: ['keyword'] }
  const id = await e.act('repeatPreview', { form, revision })
  await e.act('repeatCreate', { id, confirmed: true })
  const at = e.archive().box.repeats[0].nextAt
  const { target } = require('../miniprogram/services/assistant/repeatDates').round(form, at)
  e.add('target', '骑行体验', (target + 15 * hour - now) / hour, '东区', 5, { deadline: at + hour })
  Date.now.mock.mockImplementation(() => at)
  const active = (await e.call('repeat')).repeats[0]
  assert.equal(active.items[0].title, '骑行体验')
  await e.remove('keyword')
  const after = await e.call('repeat')
  assert.equal(after.repeats[0].status, 'paused')
  assert.deepEqual(after.repeats[0].items, [])
  assert.ok(after.repeats[0].logs.length)
  assert.doesNotMatch(JSON.stringify([e.archive(), after]), /骑行/)
  assert.ok(e.store.get(e.key).notices.some(n => n.title === '骑行体验'))
})

test('S5 偏好按身份和圈子隔离，被暂停时不可查看或修改', async t => {
  const e = await fixture(t)
  await e.save('keyword', '篮球')
  e.switchTo('u01')
  assert.ok((await e.read()).rows.every(r => !r.saved))
  await e.save('keyword', '摄影')
  e.org('org02')
  assert.ok((await e.read()).rows.every(r => !r.saved))
  e.org('org01')
  e.switchTo('u02')
  const { revision } = await e.read()
  assert.equal((await e.read()).rows.find(r => r.saved).label, '兴趣 · 篮球')
  e.state.members.find(m => m.orgId === 'org01' && m.userId === 'u02').status = 'blocked'
  assert.deepEqual((await e.read()).rows, [])
  await assert.rejects(e.act('prefDelete', { revision, confirmed: true, key: 'keyword' }))
  assert.equal(list(e.archive().box)[0].value, '篮球')
})

test('S5 重放旧删除回执不影响同键的新偏好、监测任务或新预览', async t => {
  const e = await fixture(t)
  await e.save('keyword', '骑行')
  const deletion = { revision: (await e.read()).revision, key: 'keyword', confirmed: true }
  const retry = () => e.act('prefDelete', deletion, { requestId: 'pref-delete-replay-0001' })
  await retry()
  await e.save('keyword', '摄影')
  const preview = async () => {
    const { defaults, revision } = await e.call('repeat')
    return e.act('repeatPreview', { revision, form: { ...defaults, bind: ['keyword'] } })
  }
  await e.act('repeatCreate', { id: await preview(), confirmed: true })
  await preview()
  const before = structuredClone(e.archive())
  assert.doesNotMatch(JSON.stringify(before), /骑行/)
  assert.equal(await retry(), 'keyword')
  assert.deepEqual(e.archive(), before)
})

test('S5 偏好页逐项确认，取消无写入，支持停用、恢复和删除，确认中换身份阻断写入', async t => {
  const e = await fixture(t)
  const page = await mount('preferences')
  const click = (command, index) => tap({ key: 'keyword', command, index, revision: page.data.revision })
  const choose = () => page.change(click('choose', 0))
  const rendered = pattern => {
    if (process.env.WECHAT_WCC) assert.match(render('preferences', page.data).text, pattern)
  }
  rendered(/我的偏好.*兴趣.*常用公开区域.*可用时段.*活动规模.*提醒偏好/s)
  page.edit(click())
  rendered(/篮球.*羽毛球/s)
  const modal = wx.showModal
  wx.showModal = o => o.success({ confirm: false })
  await choose()
  assert.ok(!selected(page).saved)
  wx.showModal = modal
  await choose()
  assert.match(e.modals[0].content, /兴趣 · 篮球.*长期保存在本机/s)
  rendered(/篮球.*本人手动设置.*适用圈子.*2031年.*删除/s)
  assert.equal(page.data.activeCount, 1)
  await page.change(click('toggle'))
  rendered(/已停用.*启用/s)
  assert.equal(page.data.activeCount, 0)
  await page.change(click('toggle'))
  assert.equal(page.data.activeCount, 1)
  await page.change(click('delete'))
  assert.ok(!selected(page).saved)
  assert.equal(page.data.activeCount, 0)
  page.edit(click())
  wx.showModal = o => { e.switchTo('u04'); o.success({ confirm: true }) }
  await choose()
  await page.onShow()
  assert.equal(page.data.scope.userId, 'u04')
  assert.equal(page.data.activeCount, 0)
  assert.deepEqual(list(e.archive().box), [])
})
