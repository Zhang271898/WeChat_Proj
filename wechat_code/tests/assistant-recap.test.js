const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./assistant-helper')
const { request } = require('../miniprogram/services/api')
const { reader } = require('../miniprogram/services/assistant/reader')
const { recap } = require('../miniprogram/services/assistant/recap')

test('S3 复盘仅回读本人结案与可见汇总，管理端申诉和名单不进入对话，改判后更新', async t => {
  let now = Date.UTC(2030, 11, 30, 2)
  t.mock.method(Date, 'now', () => now)
  const e = setup()
  const id = 'sample-0'
  const detail = () => request('event.detail', { id })
  const act = async (action, extra = {}) => request(action, { id, version: (await detail()).version, ...extra })
  const chat = async () => {
    const before = structuredClone(e.store.get(e.key))
    const revision = (await e.call('conversation')).revision
    await e.act('ask', { text: '查看复盘', zone: 'Asia/Shanghai', fresh: true, revision })
    const { session } = await e.call('conversation')
    assert.equal(session.intent, 'report')
    assert.deepEqual(e.store.get(e.key), before)
    assert.doesNotMatch(JSON.stringify(session), /申诉理由|内部意见|私密结案说明|周舟|林小满|B317|entryId|roster|proof|reviews/)
    return session
  }
  e.switchTo('u04')
  await act('notice.join', { role: '讲师' })
  await act('event.confirm')
  now = (await detail()).end
  const early = await chat()
  assert.equal(early.items.length, 0)
  assert.match(early.answer, /未结案/)
  e.switchTo('u02')
  await act('event.check', { userId: 'u04', attendance: 'absent' })
  await act('event.finish', { outcome: '私密结案说明' })
  const item = e.store.get(e.key).notices.find(n => n.id === id)
  item.place = 'B317'
  const own = await chat()
  assert.match(own.items[0].detail, /我发起.*结案[\s\S]*核验 1 人.*到场 0 人/)
  assert.ok(own.links.some(l => l.url.includes('record=sample-0')))
  e.switchTo('u04')
  const pending = await request('appeal.create', { eventId: id, reason: '申诉理由' })
  assert.match((await chat()).items[0].detail, /我未到场/)
  e.switchTo('u01')
  assert.equal((await request('record.list')).reviews.length, 1)
  const admin = await reader(e.store.get(e.key), { now, orgId: 'org01', userId: 'u01' }).read('record.list')
  assert.deepEqual(admin, { items: [] })
  assert.equal((await chat()).items.length, 0)
  await request('appeal.decide', { id: pending.id, decision: 'correct', reason: '内部意见' })
  e.switchTo('u04')
  const revised = await chat()
  assert.match(revised.items[0].detail, /我已到场[\s\S]*记录到场 1 人/)
  assert.match(revised.items[0].url, /notice\/detail\?id=sample-0&orgId=org01/)
})

test('S3 合办复盘只关联当前成员可见且已启用的结案新场，详情无权时不展示入口或负责人风险', async () => {
  const row = { id: 'event1', title: '羽毛球双打', closedAt: Date.UTC(2030, 11, 30), canViewEvent: true, result: 'present' }
  const ctx = {
    orgId: 'org01',
    async read(action, input) {
      if (action === 'record.list') return { items: [row] }
      if (action === 'event.detail') return {
        id: input.id, mine: true, orgId: 'org01', closedAt: row.closedAt, confirmed: 4, verified: 4, present: 3,
        roster: [{ name: '其他报名者' }], place: 'B317', outcome: '隐私',
      }
      if (action === 'merge.list') return { rows: [
        { id: 'unrelated', newId: 'event2', state: 'activated' },
        { id: 'pending', newId: 'event1', state: 'confirming' },
        { id: 'related', newId: 'event1', state: 'activated' },
      ] }
      assert.equal(action, 'merge.detail')
      assert.equal(input.id, 'related')
      return { orgId: 'org01', newId: 'event1', participant: true, state: 'activated', sourceCount: 3,
        risk: { hint: '负责人风险' }, sources: [{ title: '原场私密标题' }] }
    },
  }
  const plan = { keyword: '羽球' }
  const r = await recap(plan, ctx)
  assert.match(r.items[0].detail, /3 场活动合办/)
  assert.ok(r.links.some(l => l.url.includes('merge/detail?id=related')))
  assert.doesNotMatch(JSON.stringify(r), /负责人风险|原场私密标题|其他报名者|B317|隐私/)
  const blocked = await recap(plan, { ...ctx, read(action, input) {
    if (action === 'merge.detail') throw Object.assign(Error(), { code: 'DENIED' })
    return ctx.read(action, input)
  } })
  assert.doesNotMatch(JSON.stringify(blocked), /merge\/detail|3 场活动合办/)
  const absent = await recap({ keyword: '篮球' }, ctx)
  assert.equal(absent.items.length, 0)
})

test('S3 无权取得本人记录时只提示核对；旧记录无法查看场次时不补造核验人数', async () => {
  const ctx = { orgId: 'org01', read() { throw Object.assign(Error(), { code: 'DENIED' }) } }
  const empty = await recap({}, ctx)
  assert.match(empty.answer, /未取得/)
  assert.ok(empty.links.some(l => l.url.includes('record/index')))
  assert.equal(empty.items.length, 0)
  const old = await recap({}, { ...ctx, read(action) {
    assert.equal(action, 'record.list')
    return { items: [{ id: 'old', title: '旧场隐私', result: 'present', canViewEvent: false, closedAt: Date.UTC(2030, 0, 1) }] }
  } })
  assert.equal(old.items[0].url, '')
  assert.doesNotMatch(JSON.stringify(old), /旧场隐私|全场确认|undefined/)
  assert.match(old.items[0].detail, /我已到场/)
})
