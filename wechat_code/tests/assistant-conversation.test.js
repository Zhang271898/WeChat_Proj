const test = require('node:test')
const assert = require('node:assert/strict')
const { setup, mount, render, tap } = require('./assistant-helper')
const { request } = require('../miniprogram/services/api')
const { validate } = require('../miniprogram/services/domain/notices')
const now = Date.UTC(2030, 11, 30, 2)
const day = 86400000, hour = 3600000
const zone = 'Asia/Shanghai'
const complete = {
  kind: 'event', category: '体育运动', title: '球场见 B317', description: '到 B317 集合', place: 'B317',
  venue: '球场', area: '东区', start: now + day, end: now + day + hour,
  deadline: now + day - hour, capacity: 12, minimum: 6, roles: [], reward: '', images: [],
}
function session(t) {
  t.mock.method(Date, 'now', () => now)
  const env = setup()
  const read = () => env.call('conversation')
  const ask = async (text, extra = {}) => env.act('ask', { text, revision: (await read()).revision, zone, ...extra })
  const edit = (id, version, fields) => env.act('editDraft', { id, version, fields })
  const form = (id, version) => env.call('form', { id, version })
  return { ...env, ask, read, edit, form }
}

test('S2 多轮补问、手工纠正和原表单共享同一个草稿版本，旧卡不可再次提交', async t => {
  const env = session(t)
  const id = await env.ask('帮我组织周六下午的篮球活动，至少10人，最多14人')
  const a = (await env.read()).session
  assert.equal(a.intent, 'publish')
  assert.equal(a.preview.valid, false)
  assert.ok(a.questions.length)
  assert.equal(a.fields.capacity, 14)
  assert.equal(a.id, id)
  const form = await env.form(id, 1)
  assert.equal(form.fields.minimum, 10)
  assert.ok(!form.fields.publicSummary && !form.fields.merge)
  await env.ask('改成周日下午三点，别发了')
  const b = (await env.read()).session
  assert.equal(b.id, id)
  assert.equal(b.version, 2)
  assert.equal(b.fields.start, Date.UTC(2031, 0, 5, 7))
  assert.ok(b.restrictions.length)
  await assert.rejects(env.edit(id, 1, complete), { code: 'STALE' })
  await assert.rejects(env.form(id, 1), { code: 'STALE' })
  await env.edit(id, 2, complete)
  const c = (await env.read()).session
  assert.equal(c.preview.valid, true)
  assert.equal(c.version, 3)
  assert.equal(c.fields.capacity, 12)
  assert.match(c.rows.find(r => r.key === 'start').value, /2030.*12.*31.*二/)
  assert.doesNotMatch(JSON.stringify(c.preview.member), /B317/)
  assert.match(JSON.stringify(c.preview.member), /球场/)
  assert.doesNotMatch(JSON.stringify(c.preview.outside), /B317|球场/)
  assert.equal(c.preview.publicSummary, false)
  assert.equal(env.store.has(env.key), false)
})

test('S2 使用原发布接口校验器，展示相同的非法标题、时刻、人数、岗位和求助期限提示', async t => {
  const env = session(t)
  let id = await env.ask('帮我发布篮球活动', { intent: 'publish' })
  for (const patch of [
    { title: '长'.repeat(41) }, { description: '长'.repeat(601) }, { deadline: now - 1 },
    { deadline: now + day + 1 }, { end: complete.start }, { minimum: 13 }, { capacity: 1000 },
    { roles: Array(6).fill({ name: 'a', minimum: 1, skill: '' }) },
    { roles: Array(2).fill({ name: '裁判', minimum: 1, skill: '' }) },
    { roles: [{ name: '裁判', minimum: 13, skill: '' }] },
  ]) {
    const fields = { ...complete, ...patch }
    let hint
    try { validate(fields, ['东区'], { allowMerge: false }, now) } catch (e) { hint = e.detail.hint }
    assert.ok(hint)
    await env.edit(id, (await env.read()).session.version, fields)
    assert.equal((await env.read()).session.preview.error, hint)
  }
  id = await env.ask('借一辆推车，展示两天', { intent: 'help', fresh: true })
  const help = { kind: 'help', title: '借推车', area: '东区', category: '生活互助', description: '借车搬书', days: 16 }
  await env.edit(id, 1, help)
  assert.match((await env.read()).session.preview.error, /1 至 15/)
  await env.edit(id, 2, { ...help, days: 2 })
  const s = (await env.read()).session
  assert.ok(s.preview.valid)
  assert.equal(s.fields.days, 2)
  assert.ok(!s.fields.start && !s.fields.merge)
})

test('S2 自由输入、活动查询、日程、规则、取消歧义均不产生真实写入，查询结果不长期复制', async t => {
  const env = session(t)
  await request('notice.list')
  const before = structuredClone(env.store.get(env.key))
  await env.ask('找羽球活动，只想看看，别报名')
  const r = (await env.read()).session
  assert.equal(r.intent, 'find')
  assert.ok(r.items.some(i => i.title.includes('羽毛球')))
  assert.doesNotMatch(JSON.stringify(env.store.get(env.key + '.assistant.v1.u02.org01')), /羽毛球双打还差两人/)
  await env.ask('我的日程', { fresh: true })
  assert.equal((await env.read()).session.intent, 'schedule')
  await env.ask('候补规则是什么', { fresh: true })
  const rule = (await env.read()).session
  assert.ok(rule.basis && rule.answer)
  await env.ask('取消刚才的')
  assert.equal((await env.read()).session.intent, 'cancel')
  assert.deepEqual(env.store.get(env.key), before)
  const snap = await env.call('snapshot')
  assert.equal(snap.grants.length + snap.tasks.length, 0)
})

test('S2 改圈、换人和成员暂停后拒绝读取和保存旧草稿，只能读取当前圈子允许的区域', async t => {
  const env = session(t)
  await request('session.open')
  env.switchTo('u01')
  const id = await env.ask('帮我借辆推车，两天内都行')
  assert.equal((await env.form(id, 1)).fields.days, 2)
  env.org('org02')
  assert.equal((await env.read()).session, null)
  await assert.rejects(env.form(id, 1))
  await assert.rejects(env.edit(id, 1, { kind: 'help', title: '不允许' }))
  const b = await env.ask('帮我借推车', { intent: 'help' })
  assert.ok(!(await env.form(b, 1)).areas.includes('东区'))
  env.org('org01')
  env.switchTo('u04')
  assert.equal((await env.read()).session, null)
  await assert.rejects(env.form(id, 1))
  env.switchTo('u01')
  const me = env.store.get(env.key).members.find(m => m.userId === 'u01' && m.orgId === 'org01')
  me.status = 'blocked'
  me.version++
  assert.equal((await env.read()).session, null)
  await assert.rejects(env.form(id, 1))
  await assert.rejects(env.ask('替我报名'))
})

test('S2 缺少时区确认、过期修订号、伪造代发与业务操作都不接受', async t => {
  const env = session(t)
  await assert.rejects(env.act('ask', { text: '明天', revision: 0 }))
  const id = await env.ask('发布篮球活动', { intent: 'publish' })
  await assert.rejects(env.act('ask', { text: '改成明天', revision: 0, zone }), { code: 'STALE' })
  await assert.rejects(env.edit(id, 1, { ...complete, grantId: 'other' }))
  await assert.rejects(env.edit(id, 1, { ...complete, images: ['temp.jpg'] }))
  await assert.rejects(env.edit(id, 1, { ...complete, action: 'notice.create' }))
  assert.equal((await env.read()).session.version, 1)
})

test('S2 放弃草稿只处理指定版本，不取消已有报名或模拟任务', async t => {
  const env = session(t)
  await request('notice.list')
  const before = structuredClone(env.store.get(env.key))
  const task = await env.act('create', { goal: '阶段一样例', intent: 'host' })
  const id = await env.ask('帮我发布羽毛球活动', { intent: 'publish' })
  await env.ask('取消刚才的')
  const r = await env.read()
  assert.equal(r.session.intent, 'cancel')
  assert.equal(r.draft.id, id)
  await assert.rejects(env.act('discard', { id, version: 99 }))
  await env.act('discard', { id, version: r.draft.version })
  assert.equal((await env.read()).draft, null)
  assert.equal((await env.call('snapshot')).tasks[0].id, task)
  assert.deepEqual(env.store.get(env.key), before)
})

test('S2 同一草稿改时间后重算冲突、相关活动与相对截止，跨圈只提示是否占用', async t => {
  const env = session(t)
  await request('notice.list')
  const store = env.store.get(env.key)
  const base = { ...store.notices[2], title: '羽毛球双打', area: '东区', category: '体育运动',
    start: now + day + 4 * hour, end: now + day + 6 * hour, deadline: now + day, entries: [] }
  store.notices = [
    { ...base, id: 'related', ownerId: 'u01' },
    { ...base, id: 'private', orgId: 'org02', ownerId: 'u02', title: '外圈私密活动' },
  ]
  store.rules.filter(r => r.orgId === 'org01').forEach(r => { r.allowMerge = true })
  const before = structuredClone(store)
  const id = await env.ask('组织羽球活动，东区，明天下午两点到四点，报名提前一小时截止，开启合办建议')
  const a = (await env.read()).session
  assert.match(a.notes.join(''), /时段已占用/)
  assert.match(a.notes.join(''), /1 场相关活动/)
  assert.doesNotMatch(JSON.stringify(a), /外圈私密活动|private/)
  await env.ask('改成后天下午两点到四点')
  const b = (await env.read()).session
  assert.equal(b.id, id)
  assert.equal(b.fields.deadline, a.fields.deadline + day)
  assert.match(b.notes.join(''), /暂未发现日程冲突/)
  assert.match(b.notes.join(''), /0 场相关活动/)
  assert.deepEqual(env.store.get(env.key), before)
})

test('S2 从阶段一存档升级后不改任务、授权和记录，对话去重信息不积存旧草稿', async t => {
  const env = session(t)
  const id = await env.act('create', { goal: '模拟活动', intent: 'find' })
  await env.act('confirm', { id, version: 1 })
  const before = await env.call('snapshot')
  assert.equal(before.grants.length, 1)
  await env.ask('帮我借推车，说明：甲的临时说明')
  await env.ask('帮我组织排球活动', { fresh: true })
  const after = await env.call('snapshot')
  for (const k of ['tasks', 'grants', 'logs']) assert.deepEqual(after[k], before[k])
  assert.equal(after.session.label, '定时活动草稿')
  const saved = env.store.get(env.key + '.assistant.v1.u02.org01')
  assert.doesNotMatch(JSON.stringify(saved), /甲的临时说明/)
  assert.equal(saved.requests.filter(r => r.action === 'assistant.ask').length, 1)
})
