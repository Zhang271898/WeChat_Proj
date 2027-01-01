const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./assistant-helper')
const { request } = require('../miniprogram/services/api')
const { snapshot, track, build } = require('../miniprogram/services/assistant/hostingReport')

const hour = 3600000
test('S4 报告沿用原业务记录，提醒和候补不重复，结案后复核与申诉改判才更新版本', async t => {
  let now = Date.UTC(2031, 0, 1, 1)
  t.mock.method(Date, 'now', () => now)
  const env = setup()
  const draft = {
    kind: 'event', area: '东区', category: '体育运动', title: '讲师见面会', place: '东区B317',
    description: '分享经验', capacity: 1, minimum: 1, roles: [], reward: '', images: [],
    start: now + 5 * hour, end: now + 7 * hour, deadline: now + 4 * hour, waitlist: true,
  }
  const { id } = await request('notice.create', { draft })
  const state = () => env.store.get(env.key)
  const event = () => state().notices.find(n => n.id === id)
  const counts = () => state().hostingStats.find(r => r.id === id)
  const run = (op, extra = {}) => request(op, { id, version: event().version, ...extra })
  const report = previous => build(state(), event(), now, previous)
  for (const user of ['u04', 'u06']) {
    env.switchTo(user)
    await run('notice.join', { role: '' })
  }
  env.switchTo('u02')
  await run('event.remind')
  const sent = state().messages.length
  await assert.rejects(run('event.remind'), /刚刚已提醒/)
  await request('event.detail', { id })
  await request('event.detail', { id })
  assert.equal(state().messages.length, sent)
  assert.equal(counts().reminded, 1)
  assert.equal(counts().peak, 1)
  env.switchTo('u04')
  await run('event.leave')
  assert.ok(event().entries[0].inviteUntil > now)
  assert.equal(counts().promoted, 0)
  env.switchTo('u06')
  await run('event.accept')
  assert.equal(counts().promoted, 1)
  env.switchTo('u02')
  now = draft.end
  const waiting = report(null)
  assert.equal(waiting.version, 0)
  assert.equal(waiting.title, '等待核验')
  assert.doesNotMatch(waiting.lines.join(''), /到场率/)
  assert.equal(waiting.metrics.rate, undefined)
  await run('event.check', { userId: 'u06', attendance: 'absent' })
  assert.equal(report(waiting).metrics.verified, 1)
  await run('event.finish', { outcome: '私密结案备注' })
  const closed = report(waiting)
  assert.equal(closed.version, 1)
  assert.equal(closed.generatedAt, now)
  assert.equal(closed.metrics.absent, 1)
  assert.equal(closed.metrics.rate, 0)
  assert.equal(closed.metrics.promoted, 1)
  assert.equal(closed.metrics.reminded, 1)
  assert.match(closed.lines.join(''), /未达标.*最低人数.*下次建议/)
  now += 1000
  assert.deepEqual(report(closed), closed)
  env.switchTo('u06')
  const { id: appeal } = await request('appeal.create', { eventId: id, reason: '私密申诉原因' })
  const pending = report(closed)
  assert.equal(pending.version, 2)
  assert.equal(pending.metrics.pending, 1)
  assert.equal(pending.metrics.effective, 0)
  assert.equal(pending.metrics.rate, null)
  assert.match(pending.lines.join(''), /暂无有效数据.*待复核/)
  assert.doesNotMatch(pending.lines.join(''), /未达标|0%/)
  now += 1000
  env.switchTo('u01')
  await request('appeal.decide', { id: appeal, decision: 'correct', reason: '私密复核原因' })
  env.switchTo('u02')
  const final = report(pending)
  assert.equal(final.version, 3)
  assert.equal(final.generatedAt, now)
  assert.equal(final.metrics.corrected, 1)
  assert.equal(final.metrics.pending, 0)
  assert.equal(final.metrics.present, 1)
  assert.equal(final.metrics.absent, 0)
  assert.equal(final.metrics.rate, 100)
  assert.equal(report(closed).version, 2)
  const generated = now
  now = draft.end - hour
  assert.deepEqual(report(final), final)
  now = generated
  now += hour
  assert.deepEqual(report(final), final)
  assert.doesNotMatch(JSON.stringify([final, pending, counts()]), /私密|\bu0[46]\b|B317|陈雨|周舟|userId|entryId/)
})

const entry = userId => ({ userId, role: '学员', confirmedAt: 10, entryId: 'entry-' + userId })
const scene = (id, entries = []) => ({
  orgId: 'A', id, kind: 'event', entries, category: '课程', ownerId: '主办', minimum: 1,
  roles: [], end: 40, state: 'open',
})
const result = (userId, result) => ({
  orgId: 'A', eventId: 'a', closedAt: 50, category: '课程', role: 'member', userId, result,
})

test('S4 旧存档没有峰值、提醒或转出证据，空白数据不补零，分母排除候补、待复核及冲突记录', () => {
  const n = scene('a', [
    entry('p'), entry('q'), entry('r'), entry('s'), entry('t'), entry('u'), entry('v'),
    { ...entry('w'), waiting: true }, { ...entry('x'), reconfirm: true }, entry('主办'),
  ])
  n.closedAt = 50
  const state = {
    notices: [n], appeals: [{ ...result('v'), status: 'pending' }, { ...result('p'), orgId: 'B', status: 'pending' }],
    fulfillments: [
      result('p', 'present'), result('p', 'present'), result('q', 'absent'), result('r', 'present'),
      result('s', 'absent'), result('s', 'present'), { ...result('t', 'absent'), category: '其他' },
      { ...result('u', 'present'), closedAt: 49 }, { ...result('u', 'absent'), orgId: 'B' },
      result('v', 'absent'), result('w', 'present'), result('x', 'absent'), result('主办', 'absent'),
    ],
  }
  const before = structuredClone(state)
  assert.equal(track(state, 55, before), false)
  const report = build(state, n, 55)
  const m = report.metrics
  assert.equal(m.confirmed, 7)
  assert.deepEqual([m.present, m.absent, m.pending, m.missing, m.effective, m.rate], [2, 1, 1, 3, 3, 66.7])
  assert.deepEqual([m.peak, m.reminded, m.promoted, m.moved], [null, null, null, null])
  assert.match(report.lines.join(''), /峰值 未记录.*转正 未记录.*触达 未记录.*转出 未记录/)
  assert.deepEqual(state, before)
})

test('S4 旧活动首次报名再退出，保留本阶段观察到的峰值，历史峰值仍为未记录', () => {
  const n = scene('a')
  const state = { notices: [n] }
  assert.equal(track(state, 10, snapshot(state)), false)
  assert.equal(state.hostingStats, undefined)
  const before = snapshot(state)
  n.entries.push(entry('p'))
  n.version = 5
  assert.equal(track(state, 11, before), true)
  const joined = snapshot(state)
  n.entries.pop()
  n.version++
  track(state, 12, joined)
  n.closedAt = 50
  const report = build(state, n, 55)
  assert.equal(report.metrics.peak, null)
  assert.equal(state.hostingStats[0].peak, 1)
  assert.match(report.lines.join(''), /峰值 未记录（开始记录后观察到 1 人）/)
})

test('S4 结案总人数达到最低人数，必要岗位不足时仍列原因和建议', () => {
  const n = scene('a', [entry('p'), { ...entry('q'), role: '讲师' }])
  n.roles = [{ name: '讲师', minimum: 1 }]
  n.closedAt = 50
  const state = { fulfillments: [result('p', 'present'), result('q', 'absent')] }
  const report = build(state, n, 55)
  assert.equal(report.metrics.gap, 0)
  assert.deepEqual(report.metrics.gaps, [{ name: '讲师', gap: 1 }])
  assert.match(report.lines.join(''), /未达标.*讲师缺 1 人.*定向补招/)
  n.cancelledAt = 60
  assert.equal(build(state, n, 60, report).version, 0)
})

test('S4 合办仅在成行时按实际来源归因，失败恢复不重复计数，不存转场名单', () => {
  for (const success of [false, true]) {
    const a = scene('a', [entry('保留'), entry('转入')]), b = scene('b', [entry('转入')])
    const state = { notices: [a, b], merges: [] }
    const count = n => state.hostingStats.find(s => s.id === n.id)
    assert.equal(track(state, 10, {}), true)
    const before = snapshot(state)
    const c = scene('c', [{ ...entry('转入'), source: ['a', 'b'] }])
    c.provisional = true
    c.mergedFrom = ['a', 'b']
    state.notices.push(c)
    const merge = { orgId: 'A', newId: 'c', sources: [{ noticeId: 'a' }, { noticeId: 'b' }], state: 'confirming' }
    state.merges.push(merge)
    a.entries.pop()
    b.entries.pop()
    track(state, 12, before)
    assert.equal(count(c).peak, 0)
    assert.equal(count(a).moved, 0)
    const pending = snapshot(state)
    delete c.provisional
    if (success) {
      merge.state = 'activated'
      merge.confirmed = 1
    } else {
      merge.state = 'failed'
      c.state = 'cancelled'
      c.entries = []
      a.entries.push(entry('转入'))
      b.entries.push(entry('转入'))
    }
    track(state, 15, pending)
    assert.equal(track(state, 20, snapshot(state)), false)
    assert.equal(count(a).peak, 2)
    assert.equal(count(a).moved, success ? 1 : 0)
    assert.equal(count(b).moved, success ? 1 : 0)
    assert.equal(count(c).peak, success ? 1 : 0)
    assert.doesNotMatch(JSON.stringify(state.hostingStats), /转入|保留|entryId/)
    if (success) {
      c.closedAt = 50
      const report = build(state, c, 55)
      assert.equal(report.metrics.sources, 2)
      assert.equal(report.metrics.incoming, 1)
      assert.match(report.lines.join(''), /合办来源 2 场，正式转入 1 人/)
    } else {
      assert.deepEqual(a.entries, [entry('保留'), entry('转入')])
      assert.deepEqual(b.entries, [entry('转入')])
    }
  }
})
