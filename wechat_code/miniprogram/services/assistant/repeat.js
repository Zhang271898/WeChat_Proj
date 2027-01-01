// 周期授权与一次确认、单场托管分开。只对本人核对过的版本建任务，绝不从搜索推断授权。
const { fail } = require('../domain/identity')
const { areasFor, categories } = require('../domain/notices')
const { when } = require('./draft')
const { list, limits } = require('./preferences')
const { used, quiet } = require('./hosting')
const dates = require('./repeatDates')
const planner = require('./repeatPlan')
const { day, date, ymd, DAY, minutes, dow, period, after, round, describe } = dates
const labels = { watch: '只查找', star: '自动收藏', join: '自动报名', publish: '固定模板发布' }
const expected = { formal: '只接受正式报名', waiting: '只登记候补', either: '正式或候补均可' }
const statuses = { active: '监测中', paused: '已暂停', pending: '待核对', cancelled: '已停止', done: '已结束' }
const keys = { keyword: ['keyword'], area: ['area'], time: ['from','to'], size: ['min','max'], notify: ['notify'] }
const rows = box => box.repeats || []
const valid = (v, hint, code = 'INVALID') => { if (!v) fail(code, 'repeat', { hint }) }
const stale = (v, hint = '设置或身份已变，请刷新后重新核对。') => valid(v, hint, 'STALE')
const authorized = t => t.form.op !== 'watch' && !t.revoked && t.used < t.form.limit
const live = t => ['active','paused','pending'].includes(t.status)
const text = (s, max) => typeof s === 'string' && s.trim() === s && s.length <= max && !/[\u0000-\u001f]/.test(s)
const restrictions = box => {
  const p = box.topic && box.topic.plan
  return p && p.intent === 'repeat' && (p.restrictions || []).some(r =>
    /仅查看|不报名|不参加|不发布|不收藏|不托管|不发送|不邀请|不合办/.test(r)) ?
    '本轮对话限制了操作，仅可建立只读监测。需要其他操作时请先开始新话题。' : ''
}
const ruleVersion = (s, clock) => s.rules.filter(r => r.orgId === clock.orgId).slice(-1)[0].ruleVersion
function log(t, clock, reason, result, extra = {}) {
  t.version++
  t.logs.unshift({ id: clock.id(), at: clock.now, reason, result, requestId: '', ...extra })
}
function revoke(t, now) {
  if (!t.revoked) { t.revoked = now; t.grantVersion++ }
  delete t.template
  delete t.baseline
}
function finish(t, clock, reason, status = 'done') {
  revoke(t, clock.now)
  t.status = status
  t.summary = reason
  t.resumeAt = 0
  delete t.current
  delete t.attention
  log(t, clock, statuses[status], reason)
}
function pause(t, clock, reason, until = 0) {
  t.status = 'paused'
  t.resumeAt = until
  t.summary = reason
  delete t.current
  delete t.attention
  log(t, clock, '暂停监测', reason)
}
function pauseAll(box, clock) {
  delete box.repeatPreview
  for (const t of rows(box)) if (t.status === 'active' || t.status === 'paused' && t.resumeAt)
    pause(t, clock, '本圈已统一暂停，需本人逐项恢复。')
}
function changedPreference(box, key, clock) {
  delete box.repeatPreview
  for (const t of rows(box)) {
    if (!t.form.bind.includes(key)) continue
    // 清除由偏好产生的轮次结果。日志只保留动作与数量，不记偏好值或候选正文。
    delete t.current
    delete t.attention
    if (live(t) && !t.invalid) {
      t.invalid = true
      pause(t, clock, '引用的偏好已变更或删除，请停止此任务并按新条件创建。')
    }
  }
}
function resolve(box, t) {
  const f = { ...t.form }
  if (t.excluded && t.excluded.length) f.exclude = t.excluded
  const prefs = list(box)
  for (const key of f.bind) {
    const item = prefs.find(p => p.key === key && p.version === t.dependencies[key])
    if (!item) return null
    for (const k of keys[key]) f[k] = typeof item.value === 'string' ? item.value : item.value[k]
  }
  return f
}
function input(state, p, clock) {
  const { box } = state
  const sample = dates.defaults(box, clock.now)
  valid(p && typeof p === 'object' && !Array.isArray(p) &&
    Object.keys(p).length === Object.keys(sample).length &&
    Object.keys(sample).every(k => Object.prototype.hasOwnProperty.call(p, k)), '请使用完整的周期设置。')
  const form = { ...p }
  const { blocked, silent, excluded } = limits(box)
  valid(Array.isArray(p.bind) && new Set(p.bind).size === p.bind.length && p.bind.length <= 5 &&
    (!p.bind.length || p.op === 'watch'), '自动操作必须独立设置条件。')
  valid(!p.bind.some(k => blocked.includes(k)), '本次已有明确要求，不能由长期偏好覆盖。')
  valid(!silent || p.notify === 'silent', '本次已要求不提醒，请保留仅记录。')
  valid(!excluded.length || p.op !== 'publish', '本次有排除条件，请先开始新话题再设置固定模板发布。')
  const dependencies = {}
  for (const key of p.bind) {
    const item = list(box).find(r => r.key === key)
    stale(item, '偏好已变化，请重新选择。')
    dependencies[key] = item.version
    for (const field of keys[key]) delete form[field]
  }
  const data = { form, dependencies, excluded }
  const f = resolve(box, data)
  valid(['weekly','daily'].includes(f.frequency) && [f.targetDay, f.checkDay].every(n =>
    Number.isInteger(n) && n >= 1 && n <= 7), '请选择检查频率和目标日期。')
  valid([f.checkTime, f.from, f.to, f.quietStart, f.quietEnd].every(v => Number.isFinite(minutes(v))) &&
    f.from < f.to && f.quietStart !== f.quietEnd, '请核对同一天内的时段和静默时间。')
  valid(['task','silent'].includes(f.notify) && ['exclude','show'].includes(f.conflict) &&
    Object.keys(expected).includes(f.expected) && Object.keys(labels).includes(f.op) &&
    typeof f.allowMerge === 'boolean', '请核对允许的操作、冲突处理和提醒方式。')
  valid(text(f.keyword, 40) && text(f.role, 24) && (f.category === '' || categories.includes(f.category)) &&
    (f.area === '' || areasFor(state.orgs[0]).includes(f.area)) && (f.keyword || f.category),
    '请填写明确的关键词或选择活动类别，区域需属于本圈。')
  valid([f.min, f.max].every(v => Number.isInteger(v) && v >= 0 && v <= 999) && (!f.max || f.max >= f.min),
    '活动规模须在 1 到 999 人之间，留空表示不限。')
  valid(f.op !== 'join' || f.category && f.area && f.conflict === 'exclude', '自动报名须限定类别、公开区域并排除冲突。')
  valid(f.op === 'publish' || !f.allowMerge, '只有固定模板发布可附带合办通知授权。')
  valid(Number.isInteger(f.limit) && f.limit >= 1 && f.limit <= 5, '自动操作上限为 1 至 5 次。')
  const first = round(f, after(f, clock.now))
  valid(first.at < first.end && (f.op !== 'publish' || first.at < first.start), '请把检查时间设在目标活动之前。')
  valid(f.until === '' || date(f.until) >= first.target, '监测到期日应覆盖首次目标日期。')
  if (f.op !== 'watch') {
    valid(!restrictions(box), restrictions(box))
    const a = date(f.writeFrom), b = date(f.writeTo)
    valid(a >= day(clock.now) && b >= a && b - a < 7 * DAY && (!f.until || date(f.until) >= b),
      '授权按目标日期计算，请选从今天起、连续不超过七天且在监测期内的日期范围。')
    const next = first.target + Math.max(0, Math.ceil((a - first.target) / period(f))) * period(f)
    valid(next <= b, '所选授权期内没有匹配的目标日期。')
    valid(f.op !== 'publish' || f.until === f.writeTo, '固定模板发布需设置与授权相同的结束日期。')
  }
  return data
}
function settings(f, t) {
  const weekly = f.frequency === 'weekly'
  const lines = [
    (weekly ? '每' + dow(f.checkDay) : '每天') + ' ' + f.checkTime + ' 检查 · 北京时间',
    '目标 · ' + (weekly ? dow(f.targetDay) : '当天') + ' ' + f.from + '–' + f.to,
    '监测至 ' + (f.until || '本人停止'), labels[f.op] + ' · ' + (f.notify === 'task' ? '任务内提示' : '仅记录'),
    '静默 ' + f.quietStart + '–' + f.quietEnd + '，静默期间不提示、不自动操作',
  ]
  if (f.op !== 'publish') lines.push(
    [f.category || '全部类别', f.keyword || '不限关键词', f.area || '本圈全部区域'].join(' · '),
    '容量 ' + (f.min || 1) + '–' + (f.max || 999) + ' 人 · ' + (f.role || (f.op === 'join' ? '仅无指定岗位的场次' : '岗位不限')),
    expected[f.expected] + ' · ' + (f.conflict === 'exclude' ? '排除日程冲突' : '显示冲突，转本人办理'))
  if (f.op !== 'watch') {
    lines.push('目标日期授权 ' + f.writeFrom + ' 至 ' + f.writeTo + ' · 最多 ' + f.limit + ' 次',
      '每轮只办理一项，到点后 10 分钟内有效。每人每圈每天与活动托管共享 5 次额度。')
    if (f.op === 'join') lines.push('只处理首个匹配场次。费用、承诺或技能要求不明确时请本人核对。正式报名后仍需本人确认。')
    if (f.op === 'star') lines.push('只收藏首个匹配场次，已收藏时不会反转。')
    if (f.op !== 'publish') lines.push(f.until === f.writeTo ? '到期停止。' : '授权用完或到期后仅监测，不自动续权。')
    if (t) {
      const latest = t.logs.find(l => l.sent)
      lines.push('已用 ' + t.used + ' 次 · ' + (authorized(t)
        ? '授权有效，剩余 ' + (t.form.limit - t.used) + ' 次' : '自动操作已关闭'))
      if (latest) lines.push('上次使用 · ' + when(latest.at) + ' · ' + latest.result)
      if (t.revoked) lines.push('自动操作关闭时间 · ' + when(t.revoked))
    }
  }
  if (f.exclude) lines.push('本次明确排除 · ' + f.exclude.map(item => item.term).join('、'))
  if (f.bind.length) lines.push('所选偏好如有变动，任务会暂停，需重新建立。')
  return lines
}
const titleOf = (f, template) => f.op === 'publish' ? template.title :
  (f.frequency === 'weekly' ? '每' + dow(f.targetDay) : '每天') + ' · ' + (f.keyword || f.category)
const approval = (box, s, clock) => JSON.stringify([clock.orgId, clock.userId, box.memberKey,
  ruleVersion(s, clock), box.draft && [box.draft.id, box.draft.version], box.topic && [box.topic.id, box.topic.version]])
const baseline = plan => plan.items.map(it => [it.id, it.stamp])
function cards(plan) {
  return plan.items.map(({ id, title, detail, block, url }) => ({ id, title, detail, block, url }))
}
async function preview(ctx, s, clock) {
  const { state, payload: p } = ctx
  const { box } = state
  stale(!box.halted && p.revision === box.revision)
  const data = input(state, p.form, clock)
  const f = resolve(box, data)
  const template = f.op === 'publish' ? planner.capture(s, clock, box.draft) : null
  if (f.op === 'publish') {
    valid(template && !f.keyword && !f.role && !f.min && !f.max &&
      ['from','to','area','category'].every(k => template[k] === f[k]),
      '请返回智能对话，完成定时活动草稿，并核对模板中的固定条件。')
    valid(f.allowMerge === template.merge, '模板允许合办时，必须单独授权系统合办通知。')
  }
  const at = after(f, clock.now)
  const plan = await planner.inspect(s, clock, f, round(f, at), template)
  const lines = [state.scope.orgName + ' · ' + state.scope.userName, ...settings(f)]
  if (quiet(f, at)) lines.push('首次检查在静默时段，届时仅记录结果。')
  if (template) lines.push(...template.lines)
  if (f.op === 'publish') valid(plan.command, plan.block || '模板需要本人核对。')
  lines.push(...(plan.lines || []))
  if (plan.block) lines.push('本次预览 · ' + plan.block)
  box.repeatPreview = {
    ...data, id: 'preview-' + clock.id(), createdAt: clock.now, expiresAt: clock.now + 600000,
    title: titleOf(f, template), at, stamp: approval(box, s, clock), baseline: baseline(plan),
    lines, items: cards(plan), template,
  }
  return box.repeatPreview
}
async function create(ctx, s, clock) {
  const { state, payload: p } = ctx
  const { box } = state, v = box.repeatPreview
  valid(p.confirmed === true, '请本人核对后确认。')
  stale(!box.halted && v && v.id === p.id && v.createdAt <= clock.now && v.expiresAt > clock.now &&
    v.at > clock.now && v.stamp === approval(box, s, clock), '核对卡已过期或条件已改变，请重新预览。')
  const f = resolve(box, v)
  stale(f)
  if (f.op !== 'watch') {
    stale(!rows(box).some(x => x.pending), '仍有自动操作待核对。')
    const plan = await planner.inspect(s, clock, f, round(f, v.at), v.template)
    stale(JSON.stringify(baseline(plan)) === JSON.stringify(v.baseline) && (f.op !== 'publish' || plan.command),
      '候选版本或活动安排变化，请重新核对。')
  }
  const t = { id: 'cycle-' + clock.id(), status: 'active', version: 0, logs: [], form: v.form,
    dependencies: v.dependencies, excluded: v.excluded, title: f.bind.length ? '使用偏好的周期查找' : v.title,
    createdAt: clock.now, memberKey: box.memberKey, ruleVersion: ruleVersion(s, clock),
    nextAt: v.at, grantVersion: 1, used: 0, summary: '已安排首次检查。' }
  if (f.op !== 'watch') { t.baseline = v.baseline; t.approvedRound = v.at }
  if (v.template) t.template = v.template
  box.repeats = [t, ...rows(box)]
  delete box.repeatPreview
  log(t, clock, '本人核准', labels[f.op] + ' · 下次检查 ' + when(t.nextAt), { requestId: state.requestId })
  return t
}
function actions(t, halted) {
  if (!live(t)) return []
  if (t.pending) return ['checked']
  const controls = t.status === 'paused' ? (t.invalid || halted ? [] : ['resume']) : ['skip','pause']
  if (authorized(t)) controls.push('revoke')
  return controls.concat('cancel')
}
function resume(t, clock, f) {
  // 暂停期间可能发生时钟回拨。即使业务回执已过保留期，旧轮次也不能重新开放。
  t.nextAt = Math.max(t.nextAt, after(f, clock.now))
  t.resumeAt = 0
  t.status = 'active'
  t.summary = '已按当前时间重新安排，不补做暂停期间的操作。'
  log(t, clock, '恢复监测', t.summary)
}
function control(ctx, clock) {
  const { state, payload: p } = ctx
  const { box } = state
  const t = rows(box).find(x => x.id === p.id)
  stale(t && t.version === p.version && actions(t, box.halted).includes(p.command))
  const f = resolve(box, t)
  if (p.command === 'checked') {
    delete t.pending
    finish(t, clock, '已人工核对并停止任务，未重发。')
  } else if (p.command === 'cancel') finish(t, clock, '本人永久停止，仅保留历史，已成功的业务不撤销。', 'cancelled')
  else if (p.command === 'revoke') {
    if (t.form.op === 'publish') finish(t, clock, '发布授权已撤销。')
    else {
      revoke(t, clock.now)
      t.summary = '以后只监测，不再自动写入。'
      log(t, clock, '撤销授权', t.summary)
    }
  } else if (p.command === 'pause') {
    const time = p.until ? date(p.until) : 0
    valid(!p.until || time > clock.now, '请选择未来的恢复日期。')
    pause(t, clock, time ? '暂停到 ' + when(time) + '，届时重算下一轮。' : '已暂停，等待本人恢复。', time)
  } else {
    stale(f && t.memberKey === box.memberKey && clock.now >= t.createdAt && clock.now >= t.logs[0].at)
    if (p.command === 'resume') resume(t, clock, f)
    else {
      const at = Math.max(t.nextAt, after(f, clock.now) - period(f))
      t.nextAt = at + period(f)
      delete t.current
      delete t.attention
      t.summary = '已跳过 ' + when(at) + ' 的检查。'
      log(t, clock, '跳过一轮', t.summary)
    }
  }
  return t
}
function summary(box) {
  return rows(box).map(t => ({
    id: t.id, title: t.title, version: t.version, status: t.status, statusLabel: statuses[t.status],
    op: t.form.op, summary: t.summary, attention: t.attention || '', authorized: authorized(t) && live(t),
    attentionAt: t.attention && t.attentionAt || 0,
    last: t.logs[0].result, next: t.status === 'active' && (!t.form.until ||
      round(t.form, t.nextAt).target <= date(t.form.until)) ? when(t.nextAt) : '',
  }))
}
async function read(state, s, clock) {
  const { scope, box } = state, now = clock.now
  const tasks = summary(box)
  for (let i = 0; i < tasks.length; i++) {
    const t = box.repeats[i], row = tasks[i], f = resolve(box, t)
    row.actions = actions(t, box.halted)
    row.items = []
    row.logs = t.logs.map(l => ({ ...l, at: when(l.at) }))
    row.settings = f ? settings(f, t) : ['有引用的偏好已失效，不能再按旧条件运行。']
    if (t.template) row.settings.push(...t.template.lines)
    row.target = ''
    if (f && t.status === 'active') {
      if (row.next) {
        row.target = describe(f, t.nextAt).target
        const target = round(f, t.nextAt).target
        const canWrite = authorized(t) && date(f.writeFrom) <= target && target <= date(f.writeTo)
        row.upcoming = quiet(f, t.nextAt) ? '静默时段，仅记录结果' :
          canWrite ? '核对条件后' + labels[f.op] : f.op === 'publish' ? '未到授权日期，不发布' : '只查找'
      }
      if (t.current && t.current.end > now && t.current.at <= now && f.op !== 'publish')
        row.items = cards(await planner.inspect(s, clock, { ...f, op: 'watch' }, round(f, t.current.at), null))
    }
  }
  let preview = null
  const v = box.repeatPreview
  if (v && v.expiresAt > now && v.at > now && v.createdAt <= now && approval(box, s, clock) === v.stamp) {
    const f = resolve(box, v)
    if (f) preview = { id: v.id, title: v.title, lines: v.lines, until: when(Math.min(v.at, v.expiresAt)),
      op: f.op, items: v.items, ...describe(f, v.at) }
  }
  const template = scope.active ? planner.capture(s, clock, box.draft) : null
  const { blocked, silent, excluded } = limits(box)
  return { scope, now, revision: box.revision, halted: box.halted, today: ymd(now), todayUsed: used(box, now),
    defaults: dates.defaults(box, now), preferences: list(box).filter(item => !blocked.includes(item.key)),
    restricted: restrictions(box), silent, excluded: excluded.map(i => i.term).join('、'),
    areas: scope.active ? [...new Set(areasFor(state.orgs[0]))] : [], categories,
    template: template && { title: template.title, lines: template.lines, from: template.from, to: template.to,
      area: template.area, category: template.category, merge: template.merge },
    repeats: tasks, preview, lastTurn: box.lastRepeatTurn || null }
}
const extensions = {
  'assistant.repeat': { fields: 'actor' },
  'assistant.repeatPreview': { member: true, write: true, fields: 'actor revision form' },
  'assistant.repeatCreate': { member: true, write: true, fields: 'actor id confirmed' },
  'assistant.repeatControl': { member: true, write: true, fields: 'actor id version command until' },
}
function route(action, s, clock) {
  return { ...extensions[action], async handle(ctx) {
    if (action === 'assistant.repeat') return read(ctx.state, s, clock)
    const t = action === 'assistant.repeatPreview' ? await preview(ctx, s, clock) :
      action === 'assistant.repeatCreate' ? await create(ctx, s, clock) : control(ctx, clock)
    ctx.state.box.revision++
    ctx.state.box.lastRepeatTurn = { action: action.slice(10), id: t.id, requestId: ctx.state.requestId }
    return { id: t.id }
  } }
}
module.exports = { extensions, route, rows, summary, changedPreference, pauseAll, resolve, ruleVersion,
  log, finish, pause, resume, revoke, authorized, baseline }
