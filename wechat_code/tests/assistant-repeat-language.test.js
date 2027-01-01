// 周五下午，核对本次查询、周期表单和任务预览是否使用同一组明确条件。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./assistant-helper')
const { limits } = require('../miniprogram/services/assistant/preferences')
const dates = require('../miniprogram/services/assistant/repeatDates')
const now = Date.parse('2031-01-31T16:00:00+08:00')
function fixture(t) {
  t.mock.method(Date, 'now', () => now)
  const env = setup()
  const box = () => env.store.get(env.key + '.assistant.v1.u02.org01').box
  async function ask(text, fresh = true) {
    const { revision } = await env.call('conversation')
    await env.act('ask', { revision, zone: 'Asia/Shanghai', fresh, text })
    const { session } = await env.call('conversation')
    assert.equal(session.intent, 'repeat')
    const data = await env.call('repeat')
    return { ...data, session, rules: limits(box()) }
  }
  const save = async (key, value) => env.act('prefSave',
    { key, value, enabled: true, revision: (await env.call('preferences')).revision, confirmed: true })
  const preview = (r, extra) => env.act('repeatPreview', { revision: r.revision, form: { ...r.defaults, ...extra } })
  return { ...env, ask, preview, save }
}

test('S5 分开解析每周检查日、检查时刻与目标活动时段，支持中文时刻、跨月和倒序表达', async t => {
  const e = fixture(t)
  for (const [text, check, from, to] of [
    ['每周五18点检查周六上午九点到十点的篮球活动', '18:00', '09:00', '10:00'],
    ['每周五18点检查周六下午的篮球活动', '18:00', '12:00', '18:00'],
    ['每星期五下午五点半查询星期六15:00至17:00的篮球活动', '17:30', '15:00', '17:00'],
    ['每周六上午九点到十一点的篮球活动，每周五下午六点检查', '18:00', '09:00', '11:00'],
  ]) {
    const { defaults: f, session } = await e.ask(text)
    assert.deepEqual(session.questions, [])
    assert.deepEqual([f.frequency, f.checkDay, f.checkTime, f.targetDay, f.from, f.to],
      ['weekly', 5, check, 6, from, to])
    assert.equal(f.writeFrom, '2031-02-01')
    assert.ok(session.conditions.some(c => c.includes('2月1日')))
    assert.equal(dates.ymd(dates.round(f, dates.after(f, now)).target), '2031-02-01')
  }
  const changed = await e.ask('检查时间改为晚上七点', false)
  assert.equal(changed.defaults.checkTime, '19:00')
  assert.equal(changed.defaults.from, '09:00')
  assert.equal(changed.defaults.to, '11:00')
})

test('S5 每天与每周的目标窗口独立，错过当日检查时展示下一轮，不把检查时刻当成一分钟的目标', async t => {
  const e = fixture(t)
  const { defaults: f, session } = await e.ask('每天早上八点半检查当天下午两点到五点的篮球活动')
  assert.deepEqual(session.questions, [])
  assert.deepEqual([f.frequency, f.checkTime, f.from, f.to], ['daily', '08:30', '14:00', '17:00'])
  assert.equal(dates.after(f, now), Date.parse('2031-02-01T08:30:00+08:00'))
  assert.equal(f.writeFrom, '2031-02-01')
  const daily = await e.ask('每日18:30查询晚上七点到九点的读书会')
  assert.equal(daily.defaults.writeFrom, '2031-01-31')
  assert.equal(daily.defaults.from, '19:00')
  assert.equal(daily.defaults.to, '21:00')
  const spoken = await e.ask('每天上午10点帮我留意下午两点到四点的摄影活动')
  assert.equal(spoken.defaults.checkTime, '10:00')
  assert.equal(spoken.defaults.from, '14:00')
  assert.equal(spoken.defaults.to, '16:00')
  const fuzzy = await e.ask('每天中午检查晚上的篮球活动')
  assert.match(fuzzy.session.questions.join(''), /检查时刻/)
  assert.equal(fuzzy.defaults.from, '18:00')
  const invalid = await e.ask('每周五25:90检查周六下午的篮球活动')
  assert.match(invalid.session.questions.join(''), /检查时间/)
})

test('S5 周期排除与仅看限制保留，预填正向要求，不能覆盖为已排除的偏好', async t => {
  const e = fixture(t)
  await e.save('keyword', '羽毛球')
  await e.save('area', '东区')
  await e.save('notify', 'task')
  await e.save('time', { from: '14:00', to: '18:00' })
  await e.save('size', { min: 1, max: 5 })
  const chosen = await e.ask('每周六上午不要羽毛球，排除东区，仅看西区篮球，规模6到10人，不要提醒我')
  const f = chosen.defaults
  assert.deepEqual([f.keyword, f.area, f.min, f.max, f.notify], ['篮球', '西区', 6, 10, 'silent'])
  assert.deepEqual(chosen.rules.excluded.map(r => r.term), ['羽毛球', '东区'])
  assert.ok(chosen.rules.silent)
  assert.match(chosen.restricted, /只读/)
  assert.deepEqual(chosen.preferences, [])
  for (const key of ['keyword', 'area', 'time', 'size', 'notify']) {
    await assert.rejects(e.preview(chosen, { bind: [key] }), { code: 'INVALID' })
  }
  await assert.rejects(e.preview(chosen, { notify: 'task' }), { code: 'INVALID' })
  await assert.rejects(e.preview(chosen, { op: 'star' }), { code: 'INVALID' })
  await e.preview(chosen)
  const view = await e.call('repeat')
  assert.match(view.preview.lines.join(''), /仅记录.*篮球.*西区.*排除.*羽毛球.*东区/)
})

test('S5 本轮忽略偏好不删除记忆，未指明目标时段的排除指令不会默认填成被排除的下午', async t => {
  const e = fixture(t)
  await e.save('area', '西区')
  await e.save('notify', 'task')
  const noMemory = await e.ask('每周六找篮球，不要下午，不要使用我的偏好')
  assert.deepEqual(noMemory.preferences, [])
  assert.deepEqual(noMemory.rules.excluded, [{ type: 'time', term: '下午', range: [720, 1080] }])
  assert.deepEqual([noMemory.defaults.from, noMemory.defaults.to], ['00:00', '23:59'])
  const fresh = await e.ask('每周六找篮球，只记录')
  assert.equal(fresh.defaults.notify, 'silent')
  assert.deepEqual(fresh.preferences.map(p => p.key), ['area'])
  assert.equal((await e.call('preferences')).rows.filter(row => row.saved).length, 2)
})
