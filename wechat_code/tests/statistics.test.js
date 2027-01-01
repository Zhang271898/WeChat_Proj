// C1 样例与页面测试仅使用本进程的存储和时钟。
const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { request, demo } = require('../miniprogram/services/api')
const orgId = 'org01'
const category = '体育运动'
const day = 86400000
const now = new Date(2026, 11, 31, 12).getTime()
const from = now - day * 3
const to = now - day
const filters = { category, from, to }
const row = (id, data) => ({ id, orgId, category, ...data })
const merge = (id, state, more) => row(id, {
  createdAt: from, state, newId: 'n-' + id,
  sources: [{ ownerId: 'host1' }, { ownerId: 'host2' }],
  consents: { host1: 'agree', host2: 'agree' },
  place: '私密集合点', ...more,
})
const event = (id, more) => row('n-' + id, { kind: 'event', closedAt: now, ...more })
const record = (id, uid, result = 'present', more) => ({
  eventId: 'n-' + id, orgId, category, closedAt: now, userId: uid,
  role: 'member', result, title: '私密名称', ...more,
})
function calculate(data, payload = filters) {
  const { extensions } = require('../miniprogram/services/domain/statistics')
  return extensions['statistics.summary'].handle({
    state: { orgs: [{ orgId, name: '青禾校园' }], ...data }, orgId, now, payload,
    services: { access: () => ({ role: 'admin' }) },
  })
}

test('C1 手算 8 条建议中 5 条全体同意、2 条启用，跨期结案 1 场到场 2 人', () => {
  const pending = { consents: { host1: 'agree', host2: 'pending' } }
  const run = merge('run', 'activated', { activatedAt: to + 1 })
  const data = {
    merges: [
      run, { ...run }, merge('open', 'activated'),
      merge('regroup', 'invalid', { ...pending, invalidReason: 'regrouped' }),
      merge('reject', 'rejected', { consents: { host1: 'agree', host2: 'reject' } }),
      merge('rule', 'invalid', pending), merge('timeout', 'expired'),
      merge('failure', 'failed'), merge('withdraw', 'cancelled'),
      merge('elsewhere', 'activated', { orgId: 'org02' }),
      merge('learning', 'activated', { category: '学习组队' }),
      merge('later', 'activated', { createdAt: to }),
      merge('earlier', 'activated', { createdAt: from - 1, activatedAt: from }),
    ],
    notices: [event('run'), event('open', { closedAt: 0 }), event('failure')],
    fulfillments: [
      record('run', 'member1'), record('run', 'member2'), record('run', 'member1'),
      record('run', 'absent', 'absent'), record('run', 'host1', 'closed', { role: 'host' }),
      record('run', 'outsider', 'present', { orgId: 'org02' }), record('failure', 'failed'),
      record('open', 'active'), record('earlier', 'other'),
    ],
    noticeReports: [{ reason: '举报说明' }],
  }
  const before = structuredClone(data)
  const s = calculate(data)
  assert.deepEqual([s.suggestions, s.agreed, s.activated, s.held, s.present], [8, 5, 2, 1, 2])
  assert.deepEqual(s.failures, {
    regrouped: 1, rejected: 1, invalid: 1, expired: 1, failed: 1, cancelled: 1,
  })
  assert.equal(s.demo, true)
  assert.doesNotMatch(JSON.stringify(s), /私密|举报说明|member1|host1|n-run|userId|place|orgId/)
  assert.deepEqual(data, before)
})

test('C1 取消、未到场和预留均不算开展，结案后以更正结果为准，在不同场次分别计人次', () => {
  const data = {
    merges: [
      merge('cancel', 'activated'), merge('absent', 'activated'),
      merge('reserve', 'confirming'), merge('held', 'activated'),
    ],
    notices: [
      event('cancel', { cancelledAt: now }), event('absent'),
      event('reserve', { provisional: true }), event('held'),
    ],
    fulfillments: [
      record('absent', 'same', 'absent'), record('cancel', 'same'),
      record('reserve', 'same'), record('held', 'same'),
    ],
  }
  assert.equal(calculate(data).held, 1)
  data.fulfillments[0].result = 'present'
  assert.equal(calculate(data).held, 2)
  assert.equal(calculate(data).present, 2)
})

test('C1 已启用但缺少新场编号或本圈新场，区别于明确未结案的零开展', () => {
  const old = merge('old', 'activated')
  for (const data of [
    { merges: [{ ...old, newId: undefined }], notices: [event('old')] },
    { merges: [{ ...old, newId: '' }] },
    { merges: [old], notices: [] },
    { merges: [old], notices: [event('old', { orgId: 'org02' })] },
    { merges: [old], notices: [event('old', { kind: 'help' })] },
  ]) {
    const s = calculate({ ...data, fulfillments: [record('old', 'member')] })
    assert.deepEqual([s.activated, s.held, s.present], [1, null, null])
  }
  const open = calculate({ merges: [old], notices: [event('old', { closedAt: 0 })] })
  assert.deepEqual([open.activated, open.held, open.present], [1, 0, 0])
})

test('C1 同批去重只算一次，有另一条缺场时汇总未知，同一建议有完整副本时可核验', () => {
  const run = merge('run', 'activated')
  const lost = merge('lost', 'activated')
  const data = { notices: [event('run')], fulfillments: [record('run', 'member')] }
  const s = calculate({ ...data, merges: [run, { ...run }, lost, { ...lost }] })
  assert.deepEqual([s.suggestions, s.activated, s.held, s.present], [2, 2, null, null])
  const partial = { ...run, newId: '' }
  for (const merges of [[partial, run], [run, partial]]) {
    const result = calculate({ ...data, merges })
    assert.deepEqual([result.suggestions, result.activated, result.held, result.present], [1, 1, 1, 1])
  }
  assert.equal(partial.newId, '')
})

test('C1 旧版重组与后续审核拒绝分别计数，全部表态同意后被拒仍计入同意数', () => {
  const s = calculate({ merges: [
    merge('review', 'rejected', { rejectedBy: 'host2' }),
    merge('old', 'invalid', {
      result: '系统已重新评估组合，此建议已关闭，原场不变。',
      consents: { host1: 'pending', host2: 'pending' },
    }),
  ] })
  assert.equal(s.failures.regrouped, 1)
  assert.equal(s.failures.rejected, 1)
  assert.equal(s.agreed, 1)
})

test('C1 手算 3 个空缺只补 2 个，成功率 66.7%，重复邀请和跨圈数据不计入', () => {
  const vacancy = (id, filledAt, more) => row(id, {
    openedAt: from, noticeId: 'notice', filledAt, ...more,
  })
  const s = calculate({
    vacancies: [
      vacancy('a', now), vacancy('a', now), vacancy('b', from + 10), vacancy('c', 0),
      vacancy('d', now, { orgId: 'org02' }), vacancy('e', now, { category: '学习组队' }),
      vacancy('f', now, { openedAt: to }),
    ],
    messages: [{ kind: 'invite' }, { kind: 'invite' }, { kind: 'invite' }],
  })
  assert.deepEqual([s.vacancies, s.filled, s.fillRate], [3, 2, 66.7])
  assert.equal(calculate({ vacancies: [vacancy('open', 0)] }).fillRate, 0)
})

test('C1 手算试点仅汇总实际记录的时间，旧存档无依据时不从停留、协商或邀请记录推算', () => {
  const old = calculate({ merges: [merge('old', 'expired', { endedAt: now })], messages: [{}] })
  assert.equal(old.fillRate, null)
  assert.equal(old.averageMinutes, null)
  assert.equal(old.totalMinutes, null)
  const sample = (id, minutes, more) => row(id, { observedAt: from, minutes, ...more })
  const s = calculate({ pilotRecords: [
    sample('a', 10), sample('b', 15), sample('c', 1, { category: '生活互助' }),
    sample('d', 1, { orgId: 'org02' }), sample('e', 1, { observedAt: to }),
  ] })
  assert.deepEqual([s.observations, s.totalMinutes, s.averageMinutes], [2, 25, 12.5])
})

const cache = new Map()
const state = () => cache.get('circle.identity.demo.v1')
let errors
global.getApp = () => ({ globalData: { orgId } })
global.wx = {
  getStorageSync: (key) => structuredClone(cache.get(key)),
  setStorageSync: (key, value) => cache.set(key, structuredClone(value)),
  stopPullDownRefresh() {},
  showToast() {},
  showModal: ({ content, success }) => success ? success({ confirm: true }) : errors.push(content),
}
beforeEach((t) => {
  t.mock.method(Date, 'now', () => now)
  cache.clear()
  demo.switchUser(1)
  errors = []
})
const read = (payload = {}, options) => request('statistics.summary', payload, options)
const save = (payload, options) => request('statistics.record', payload, options)
const trial = { category, observedAt: from, minutes: 17 }

test('C1 只有本圈有效管理员可写入和查看，越权请求、冒名字段及错误时间受阻', async () => {
  for (const i of [0, 2, 4]) {
    demo.switchUser(i)
    await assert.rejects(read(), { code: i === 2 ? 'DENIED' : 'ORG_REQUIRED' })
    await assert.rejects(save(trial), { code: i === 2 ? 'DENIED' : 'ORG_REQUIRED' })
  }
  demo.switchUser(1)
  for (const patch of [
    { minutes: 0 }, { minutes: -1 }, { minutes: '2' }, { minutes: 1.5 }, { minutes: 1441 },
    { observedAt: now + 1 }, { observedAt: null }, { category: '随意填的类别' }, { userId: 'u01' },
  ]) await assert.rejects(save({ ...trial, ...patch }), { code: 'INVALID' })
  for (const params of [{ from, to: from }, { from: -1 }, { category: '其他' }, { to: '今天' }])
    await assert.rejects(read(params), { code: 'INVALID' })
  assert.equal((await read()).observations, 0)
  state().members.find((x) => x.orgId === orgId && x.userId === 'u01').status = 'blocked'
  await assert.rejects(read(), { code: 'DENIED' })
  await assert.rejects(save(trial), { code: 'DENIED' })
})

test('C1 本地请求串行去重，记录按观察日期归档，界面不返回个人明细', async () => {
  const options = { requestId: 'statistics-duplicate-001' }
  await Promise.all([save(trial, options), save(trial, options)])
  assert.equal(state().pilotRecords.length, 1)
  assert.equal((await read(filters)).averageMinutes, 17)
  assert.equal((await read({ from: to })).observations, 0)
  assert.equal((await read({}, { orgId: 'org02' })).observations, 0)
  demo.switchUser(5)
  await save({ ...trial, minutes: 13 })
  const s = await read()
  assert.equal(s.orgName, '青禾校园')
  assert.equal(s.averageMinutes, 15)
  assert.doesNotMatch(JSON.stringify(s), /u01|u06|observedAt|pilotRecords|userId/)
})

let definition
async function page() {
  global.Page = (p) => { definition = p }
  require('../miniprogram/pages/statistics/index')
  const p = {
    ...definition, data: structuredClone(definition.data),
    setData(patch) { Object.assign(this.data, patch) },
  }
  p.onLoad({ orgId })
  await p.onShow()
  return p
}
const change = (key, value) => ({ currentTarget: { dataset: { key } }, detail: { value } })

test('C1 页面筛选包含首尾两天，重复保存只记一次，身份变化清空汇总和输入', async () => {
  await save(trial)
  await save({ ...trial, category: '生活互助', minutes: 8 })
  await save({ ...trial, observedAt: now, minutes: 26 })
  const p = await page()
  assert.equal(p.data.stats.observations, 3)
  await p.filter(change('category', '3'))
  await p.filter(change('start', '2026-12-28'))
  await p.filter(change('end', '2026-12-28'))
  assert.equal(p.data.stats.observations, 1)
  assert.equal(p.data.stats.totalMinutes, 17)
  p.edit(change('sampleCategory', '3'))
  p.edit(change('observed', '2026-12-28'))
  p.edit(change('minutes', '9'))
  await Promise.all([p.submit(), p.submit()])
  assert.equal(p.data.minutes, '')
  assert.equal(p.data.stats.observations, 2)
  assert.equal(p.data.stats.averageMinutes, 13)
  await p.resetFilters()
  assert.equal(p.data.stats.totalMinutes, 60)
  assert.deepEqual(errors, [])
  p.edit(change('minutes', '15'))
  demo.switchUser(2)
  await p.onShow()
  assert.equal(p.data.stats, null)
  assert.equal(p.data.minutes, '')
  assert.equal(errors.length, 1)
})

test('C1 试点类别需明确选择，范围外的观察切到对应日期，同一页面换管理员不可代记', async () => {
  const p = await page()
  p.edit(change('minutes', '22'))
  await p.submit()
  assert.match(errors.shift(), /观察类别/)
  await p.filter(change('end', '2026-12-28'))
  p.edit(change('sampleCategory', '1'))
  await p.submit()
  assert.equal(p.data.category, 1)
  assert.equal(p.data.start, '2026-12-31')
  assert.equal(p.data.end, p.data.start)
  assert.equal(p.data.stats.totalMinutes, 22)
  assert.equal(state().pilotRecords[0].category, '活动招募')
  p.edit(change('minutes', '46'))
  demo.switchUser(5)
  await p.submit()
  assert.match(errors.shift(), /切换/)
  assert.equal(p.data.minutes, '')
  assert.equal(state().pilotRecords.length, 1)
})

test('C1 已结案却缺少成员结果或仍在复核，不当作真实零到场', () => {
  const data = {
    merges: [merge('old', 'activated', { consents: undefined })],
    notices: [event('old')],
  }
  const old = calculate(data)
  assert.equal(old.agreed, null)
  assert.equal(old.held, null)
  assert.equal(old.present, null)
  data.fulfillments = [record('old', 'applicant')]
  data.appeals = [{ orgId, eventId: 'n-old', userId: 'applicant', status: 'pending' }]
  assert.equal(calculate(data).present, null)
  data.appeals[0].status = 'uphold'
  assert.equal(calculate(data).present, 1)
})

if (process.env.WECHAT_WCC)
  test('C1 微信模板渲染演示标记、无数据、百分比、试点汇总与可用控件', async () => {
    const { execFileSync } = require('node:child_process')
    const path = 'pages/statistics/index.wxml'
    const code = execFileSync(process.env.WECHAT_WCC, [path], {
      cwd: require('node:path').resolve(__dirname, '../miniprogram'), encoding: 'utf8',
    })
    const context = { window: {}, console }
    require('node:vm').runInNewContext(code, context, { timeout: 3000 })
    const p = await page()
    function scan(node) {
      if (typeof node === 'string') return node
      for (const [key, name] of Object.entries(node.attr || {})) {
        if (/^(bind|catch)(tap|change|input)$/.test(key)) assert.equal(typeof p[name], 'function')
      }
      return (node.children || []).map(scan).join('')
    }
    const render = () => scan(context.$gwx(path)(p.data))
    assert.match(render(), /演示数据/)
    assert.match(render(), /暂无数据/)
    assert.doesNotMatch(render(), /NaN|undefined|null|0%/)
    await save(trial)
    state().vacancies = [
      row('1', { openedAt: from, filledAt: now }), row('2', { openedAt: from, filledAt: 0 }),
    ]
    state().merges = [merge('decline', 'rejected', { consents: { host1: 'agree', host2: 'reject' } })]
    await p.onPullDownRefresh()
    const text = render()
    assert.match(text, /50%/)
    assert.match(text, /17 分钟/)
    assert.match(text, /用户拒绝/)
    assert.doesNotMatch(text, /私密|decline|host1|NaN|undefined|null/)
    state().merges.push(merge('lost', 'activated'))
    await p.onPullDownRefresh()
    assert.match(render(), /实际开展暂无数据/)
    assert.match(render(), /最终到场暂无数据/)
    assert.deepEqual(errors, [])
  })

