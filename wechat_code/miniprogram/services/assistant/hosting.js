// 单场托管只绑定当前账号和当前圈子。创建与暂停操作沿用助手的串行队列和请求去重。
const { fail } = require('../domain/identity')
const { when } = require('./draft')
const { inspect } = require('./hostingPlan')
const reports = require('./hostingReport')
const HOUR = 3600000, DAY = 24 * HOUR
const statuses = { active: '监测中', paused: '已暂停', pending: '待核对', cancelled: '已取消', done: '已完成', expired: '已停止' }
const stops = [
  { id: 'end', label: '跟踪至结案，更新复盘' },
  { id: 'start', label: '活动开场时停止' },
  { id: 'deadline', label: '报名截止时停止' },
]
const options = ['self', 'remind', 'search', 'suggest']
const rows = box => box.hosts || []
const live = t => ['active', 'paused', 'pending'].includes(t.status)
const occupies = (t, n) => t.noticeId === n.id && (live(t) ||
  t.status === 'done' && (t.stop === 'end' || !n.closedAt))
const authorized = t => !t.revoked && (t.options.remind || t.options.suggest)
const valid = (ok, hint, code = 'INVALID') => { if (!ok) fail(code, 'hosting', { hint }) }
const stale = (ok, hint = '托管条件已更新，请刷新后重新核对。') => valid(ok, hint, 'STALE')
const day = at => Math.floor((at + 8 * HOUR) / DAY)
const used = (box, now) => rows(box).concat(box.repeats || []).reduce((sum, t) =>
  sum + t.logs.filter(l => l.sent && day(l.at) === day(now)).length, 0)
const quiet = (t, now) => {
  const hm = when(now).slice(-5)
  const { quietStart: a, quietEnd: b } = t
  return a < b ? hm >= a && hm < b : hm >= a || hm < b
}
const allowed = (scope, n) => n && n.orgId === scope.orgId && n.ownerId === scope.userId && n.kind === 'event'
const blocked = n => n.state === 'hidden' || n.state === 'cancelled' || n.cancelledAt || n.provisional
const find = (s, scope, id) => (s.notices || []).find(n => n.id === id && allowed(scope, n))
const rule = (s, n) => s.rules.filter(r => r.orgId === n.orgId).slice(-1)[0]
// 不复制地点、正文或岗位技能。编辑安排的业务操作会推进 hostTermsVersion，报名变化不推进它。
const terms = (s, n) => JSON.stringify([n.start, n.end, n.deadline, n.capacity, n.minimum,
  n.ruleVersion, rule(s, n).ruleVersion, n.hostTermsVersion || 0, n.editedArrangementVersion || 0,
  !!n.merge, !!n.waitlist, (n.roles || []).map(r => [r.name, r.minimum])])
function schedule(n, now) {
  return [
    ['day', '报名截止前一天', n.deadline - DAY],
    ['two', '报名截止前两小时', n.deadline - 2 * HOUR],
    ['hour', '开场前一小时', n.start - HOUR],
  ].map(([id, label, at]) => ({ id, label, at, when: when(at), available: at > now,
    remindable: at > now && at < Math.min(n.deadline, now + 7 * DAY) }))
}
const end = (n, stop) => stop === 'start' ? n.start : stop === 'deadline' ? n.deadline : 0
const opts = t => ({ ...t.options, partnerId: t.partnerId, partnerVersion: t.partnerVersion })
const check = (s, n, clock, t) => inspect(s, n, clock, opts(t))
function log(t, clock, reason, result, extra = {}) {
  t.version++
  t.logs.unshift({ id: clock.id(), at: clock.now, reason, result, basis: '本人设置 · 授权 V' + t.grantVersion,
    requestId: '', ...extra })
}
function revoke(t, now) {
  if (!t.revoked) { t.grantVersion++; t.revoked = now }
  t.options.remind = t.options.suggest = false
}
function stop(t, clock, reason, status = 'expired') {
  t.status = status
  revoke(t, clock.now)
  t.summary = reason
  log(t, clock, statuses[status], reason)
}
function bind(t, plan, n) {
  t.summary = plan.summary
  t.fingerprint = plan.fingerprint
  t.lines = plan.lines
  t.links = plan.links
  t.noticeVersion = n.version
}
function report(t, s, n, clock) {
  const previous = t.report
  const current = reports.build(s, n, clock.now, previous || null)
  if (current.closed && (!previous || previous.version !== current.version))
    log(t, clock, previous && previous.closed ? '复盘修订' : '结案复盘', '已生成报告 V' + current.version)
  t.report = current
  if (current.closed && t.status === 'active') stop(t, clock, '活动已结案，后续更正将更新复盘。', 'done')
}
function actions(t, halted) {
  if (t.status === 'pending') return ['checked']
  if (!live(t)) return []
  const result = t.status === 'active' ? ['pause'] : halted || t.invalid ? [] : ['resume']
  if (authorized(t)) result.push('revoke')
  return result.concat('cancel')
}
function summary(box) {
  return rows(box).map(t => ({
    id: t.id, noticeId: t.noticeId, title: t.title, status: t.status, statusLabel: statuses[t.status],
    summary: t.summary, authorized: live(t) && authorized(t), version: t.version,
    last: t.logs[0].result, attention: t.attention || '',
  }))
}
function view(t, halted, now) {
  const labels = { self: '只提醒我', search: '查找合办伙伴', suggest: '仅向指定伙伴发送一次意向', remind: '提醒未确认正式成员' }
  const selected = options.filter(k => t.options[k]).map(k => labels[k])
  const stopLabel = stops.find(x => x.id === t.stop).label
  const settings = [
    '任务 ' + t.id + ' · 授权 V' + t.grantVersion,
    selected.join('、') || '仅监测，不发消息',
    ...(t.partnerTitle ? ['指定伙伴 · ' + t.partnerTitle] : []),
    '停止条件 · ' + stopLabel, '静默时段 ' + t.quietStart + ' 至 ' + t.quietEnd + '（北京时间）',
    '外发已用 ' + t.used + ' / ' + t.limit + ' 次 · 本圈每日上限 5 次',
    authorized(t) ? '自动外发最迟至 ' + when(t.until) : t.revoked ? '已关闭自动外发' : '未授权自动外发',
    ...t.points.map(p => p.label + ' · ' + p.when + (p.handled ? ' · 已检查' : '')),
  ]
  const nextPoint = t.points.filter(p => p.at > now && !p.handled && (!t.stopAt || p.at < t.stopAt)).sort((a,b) => a.at - b.at)[0]
  const next = t.status === 'active' ? nextPoint ? '下次检查 · ' + nextPoint.when : '有变化时检查 · ' + stopLabel :
    t.status === 'pending' ? '请先到原页面核对，不会自动重发。' : t.summary
  return {
    id: t.id, noticeId: t.noticeId, title: t.title, version: t.version, status: t.status, statusLabel: statuses[t.status],
    summary: t.summary, lines: t.lines, links: t.links, settings, next, actions: actions(t, halted),
    report: t.report ? { ...t.report, generated: t.report.generatedAt ? when(t.report.generatedAt) : '' } : null,
    logs: t.logs.map(l => ({ ...l, at: when(l.at) })),
  }
}
async function activity(s, scope, box, clock, n) {
  const plan = await inspect(s, n, clock, { search: true })
  const points = schedule(n, clock.now)
  const stopChoices = stops.filter(x => !end(n, x.id) || end(n, x.id) > clock.now)
  return { id: n.id, version: n.version, title: n.title, when: when(n.start), summary: plan.summary,
    lines: plan.lines, links: plan.links, candidates: plan.candidates, points, stopChoices,
    canRemind: !n.closedAt && points.some(p => p.remindable),
    canSuggest: !!plan.maySuggest && clock.now < n.deadline,
    approval: JSON.stringify([scope.orgId, scope.userId, box.memberKey, terms(s, n), n.version, n.id,
      plan.candidates.map(c => [c.id, c.version])]) }
}
async function list(state, s, clock) {
  const { scope, box } = state
  const activities = [], hosts = []
  if (scope.active) {
    for (const t of rows(box)) {
      if (find(s, scope, t.noticeId)) hosts.push(view(t, box.halted, clock.now))
    }
    for (const n of (s.notices || [])) {
      if (!allowed(scope, n) || blocked(n) || rows(box).some(t => occupies(t, n))) continue
      activities.push(await activity(s, scope, box, clock, n))
    }
  }
  return { scope, halted: box.halted, revision: box.revision, activities, hosts, now: clock.now,
    todayUsed: used(box, clock.now), lastTurn: box.lastHostTurn || null }
}
async function create(state, s, clock, p) {
  const { box, scope } = state
  stale(!box.halted, '本圈已暂停，请先在授权管理解除暂停。')
  const n = find(s, scope, p.noticeId)
  stale(n && !blocked(n) && n.version === p.version)
  stale(!rows(box).some(t => occupies(t, n) || t.pending),
    '已有相同场次的任务或仍有结果待核对。')
  const a = await activity(s, scope, box, clock, n)
  stale(p.approval === a.approval)
  const o = p.options
  valid(o && Object.keys(o).length === 4 && options.every(k => typeof o[k] === 'boolean') &&
    !(o.self && (o.remind || o.suggest)), '请分别核对每项授权。只提醒自己时不能对外发信。')
  valid(Array.isArray(p.points) && p.points.length <= 3 && new Set(p.points).size === p.points.length &&
    a.stopChoices.some(c => c.id === p.stop), '请核对检查时点和停止条件。')
  const points = a.points.filter(q => q.available && p.points.includes(q.id)).sort((x,y) => x.at - y.at)
  stale(points.length === p.points.length, '有检查时点已过，请重新选择。')
  const until = Math.min(n.deadline, clock.now + 7 * DAY)
  valid(!o.remind || a.canRemind && points.some(q => q.at < until), '提醒需要在七天内、报名截止前有有效检查时点。')
  valid(Number.isInteger(p.limit) && p.limit > 0 && p.limit <= 5, '本次外发次数应在 1 至 5 之间。')
  valid([p.quietStart, p.quietEnd].every(x => typeof x === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(x)) &&
    p.quietStart !== p.quietEnd, '请核对静默时段。')
  const peer = a.candidates.find(c => c.id === p.partnerId && c.version === p.partnerVersion)
  stale(o.suggest ? a.canSuggest && peer : !p.partnerId && !p.partnerVersion, '请重新核对指定的合办对象。')
  const t = {
    id: 'host-' + clock.id(), noticeId: n.id, title: n.title, version: 0, logs: [], status: 'active',
    memberKey: box.memberKey, terms: terms(s, n), createdAt: clock.now, grantVersion: 1,
    until, stop: p.stop, stopAt: end(n, p.stop), points, options: { ...o }, limit: p.limit, used: 0,
    quietStart: p.quietStart, quietEnd: p.quietEnd, partnerId: peer ? peer.id : '', partnerVersion: peer ? peer.version : 0,
    partnerTitle: peer ? peer.title : '', first: true,
  }
  bind(t, await check(s, n, clock, t), n)
  log(t, clock, '本人创建', '托管已建立 · ' + stops.find(c => c.id === p.stop).label, { requestId: state.requestId })
  report(t, s, n, clock)
  box.hosts = [t, ...rows(box)]
  return t
}
function control(state, s, clock, p) {
  const { box, scope } = state
  const t = rows(box).find(x => x.id === p.id)
  stale(t && t.version === p.version && actions(t, box.halted).includes(p.command))
  const n = find(s, scope, t.noticeId)
  const cmd = p.command
  if (cmd === 'cancel') stop(t, clock, '仅结束助手托管，已发布的活动、报名和消息均保留。', 'cancelled')
  if (cmd === 'checked') {
    delete t.pending
    stop(t, clock, '已人工核对，未重试。请以原业务页面为准。')
  }
  if (cmd === 'revoke') {
    revoke(t, clock.now)
    log(t, clock, '本人撤权', '已永久关闭本任务的提醒与合办外发，保留只读监测。')
  }
  if (cmd === 'resume') {
    stale(n && !blocked(n) && t.terms === terms(s, n) && box.memberKey === t.memberKey &&
      (!t.stopAt || t.stopAt > clock.now), '活动条件、权限或期限已改变，请结束旧任务并重新设置。')
    t.status = 'active'
    t.first = true
    for (const point of t.points) if (point.at <= clock.now) point.handled = true
    log(t, clock, '本人恢复', '已核对当前活动，不补发暂停期间的提醒。')
  }
  if (cmd === 'pause') pause(t, clock)
  return t
}
function pause(t, clock) {
  t.status = 'paused'
  t.summary = '已暂停，恢复前不会自动执行。'
  log(t, clock, '暂停托管', t.summary)
}
function pauseAll(box, clock) {
  for (const t of rows(box)) if (t.status === 'active') pause(t, clock)
}
const extensions = {
  'assistant.hosting': { fields: 'actor' },
  'assistant.hostCreate': { member: true, write: true,
    fields: 'actor noticeId version approval options partnerId partnerVersion points stop limit quietStart quietEnd' },
  'assistant.hostControl': { member: true, write: true, fields: 'actor id version command' },
}
function route(action, s, clock) {
  return { ...extensions[action], async handle({ state, payload }) {
    if (action === 'assistant.hosting') return list(state, s, clock)
    const t = action === 'assistant.hostCreate' ? await create(state, s, clock, payload) : control(state, s, clock, payload)
    state.box.lastHostTurn = { requestId: state.requestId, action: action.slice(10), id: t.id }
    state.box.revision++
    return { id: t.id }
  } }
}
module.exports = { route, extensions, summary, pauseAll, rows, find, terms, blocked, authorized, used, quiet, log,
  bind, report, stop, check, revoke, live }
