// 仅在前台或本人检查时计算。每轮先推进下次时间；同一轮后续变化只更新监测结果。
const { fail } = require('../domain/identity')
const { inspect } = require('./repeatPlan')
const { day, date, period, round } = require('./repeatDates')
const { when } = require('./draft')
const { reader } = require('./reader')
const { readback } = require('./actions')
const { used, quiet } = require('./hosting')
const tasks = require('./repeat')
const WINDOW = 10 * 60000
const names = { join: 'notice.join', star: 'notice.star', publish: 'notice.create' }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const inside = (f, r) => r.target >= date(f.writeFrom) && r.target <= date(f.writeTo)
function due(box, now) {
  // 只读查找使用独立快照，不为监测推进业务消息。
  return !box.halted && tasks.rows(box).some(t => t.status === 'active' && tasks.authorized(t) &&
    now >= t.nextAt && now - t.nextAt < WINDOW && inside(t.form, round(t.form, t.nextAt)))
}
function prior(s, clock, ref) {
  return (s.requests || []).find(r => r.orgId === clock.orgId && r.userId === clock.userId &&
    r.action === ref.action && r.requestId === ref.requestId)
}
async function settle(env, t, ref, receipt) {
  const { clock, business } = env
  let status = '已有业务回执，请到原页核对最新状态。'
  try {
    const info = await readback(reader(business, clock), t.form.op, receipt, ref.targetId)
    status = info.summary
  } catch (e) {
    // 业务已受理。场次后续不可见也不能再发起第二笔。
    if (!e.apiCode && !e.code) throw e
  }
  if (t.pending && t.logs[0].requestId === ref.requestId) t.logs.shift()
  // 本人占位造成的状态变化属于这笔回执，下一次刷新不把它当成另一条匹配提醒。
  if (t.current && t.current.at === ref.roundAt && t.form.op === 'join') {
    const f = { ...t.form, op: 'watch' }
    const updated = await inspect(business, clock, f, round(f, ref.roundAt))
    const own = updated.items.find(i => i.id === ref.targetId)
    if (own) remember(t.current, own)
  }
  delete t.pending
  t.status = 'active'
  t.used++
  t.summary = status
  if (t.attention) t.attention = when(clock.now) + ' · ' + status
  tasks.log(t, clock, '核对业务回执', status, { ...ref, sent: true, receiptId: receipt.id || ref.targetId })
  if (t.used >= t.form.limit) {
    if (t.form.op === 'publish') return tasks.finish(t, clock, status + '。发布次数已用完。')
    tasks.revoke(t, clock.now)
    t.summary = status + '。授权次数已用完，仅保留监测。'
  }
}
function blocked(box, t, f, now) {
  if (box.halted || t.status !== 'active' || t.memberKey !== box.memberKey || !tasks.authorized(t))
    return '授权已变化'
  if (quiet(f, now)) return '处于静默时段'
  if (used(box, now) >= 5) return '本圈今日自动操作已达 5 次'
  if (box.review && box.review.status === 'pending' || (box.hosts || []).some(x => x.pending) ||
    tasks.rows(box).some(x => x.pending)) return '另有操作结果待核对'
  return ''
}
function record(t, clock, reason, message, extra) {
  t.summary = message
  tasks.log(t, clock, reason, message, extra)
}
async function write(env, t, f, r, plan, ref) {
  const { box, clock, validate, save } = env
  const input = plan.command
  if (input.action !== names[f.op] || input.payload.grantId ||
      f.op === 'star' && input.payload.enabled !== true) fail('INVALID')
  ref.targetId = input.targetId
  ref.noticeVersion = plan.items.length ? plan.items[0].version : t.template.version
  const cmd = { action: input.action, apiVersion: 'v1', orgId: clock.orgId, payload: input.payload, requestId: ref.requestId }
  let result
  try {
    result = await env.transact(cmd, {
      async recheck(latest) {
        validate()
        const member = latest.members.find(m => m.orgId === clock.orgId && m.userId === clock.userId)
        if (!member || member.status !== 'active' || member.memberId + '/' + member.version !== t.memberKey ||
          t.ruleVersion !== tasks.ruleVersion(latest, clock) || t.grantVersion !== ref.grantVersion ||
          blocked(box, t, f, clock.now) || !inside(f, r) || !same(tasks.resolve(box, t), f)) fail('STALE')
        const next = await inspect(latest, clock, f, r, t.template)
        if (!same(next.command, input) || !same(tasks.baseline(next), tasks.baseline(plan))) fail('STALE')
      },
      beforeSave() {
        validate()
        t.pending = ref
        t.status = 'pending'
        record(t, clock, '提交前登记', '待核对业务回执，核对前不会重试。', ref)
        save()
      },
    })
  } catch (e) {
    if (t.pending || !e.apiCode) throw e
  }
  if (!result || result.code !== 'OK')
    return record(t, clock, '已拦截', '业务条件改变或申请未受理，请本人到原页核对。', ref)
  env.business = env.readBusiness()
  await settle(env, t, ref, result.data)
  save()
}
function remember(current, item) {
  const key = JSON.stringify([item.id, item.signature])
  const modes = current.modes || (current.modes = {})
  modes[item.id] = item.mode
  if (current.seen.includes(key)) return false
  current.seen.push(key)
  return true
}
function observe(t, f, clock, plan, first, skipped) {
  let count = 0, opened = 0
  for (const item of plan.items) {
    const priorMode = t.current.modes && t.current.modes[item.id]
    if (remember(t.current, item)) {
      count++
      if (priorMode === 'waiting' && item.mode === 'formal') opened++
    }
  }
  if (!first && !count) {
    if (!plan.items.length) delete t.attention
    return
  }
  const notified = count > 0 && f.notify === 'task' && !quiet(f, clock.now)
  const prefix = skipped ? '已略过 ' + skipped + ' 轮，仅汇总本轮。' : ''
  const result = prefix + (count ? '本轮有 ' + count + ' 项新匹配或名额、安排变化。' : '本轮暂未找到合适的活动。') +
    (opened ? '其中 ' + opened + ' 场从候补变为有正式名额。' : '')
  if (notified) {
    t.attentionAt = clock.now
    t.attention = when(clock.now) + ' · ' + result
  }
  record(t, clock, first ? '到点检查' : '活动变化', result, { roundAt: t.current.at, notified })
}
async function check(env, t, memberKey) {
  const { box, clock, business } = env
  const { now } = clock
  if (t.pending) {
    const receipt = prior(business, clock, t.pending)
    if (!receipt) return
    await settle(env, t, t.pending, receipt.data)
  }
  if (!['active','paused'].includes(t.status) || t.invalid || now < t.createdAt || now < t.logs[0].at) return
  const f = tasks.resolve(box, t)
  if (!f || t.memberKey !== memberKey || t.ruleVersion !== tasks.ruleVersion(business, clock)) {
    tasks.revoke(t, now)
    t.invalid = true
    return tasks.pause(t, clock, '成员、规则或偏好已变，已撤权。请停止后按新条件创建。')
  }
  if (f.until && day(now) > date(f.until)) return tasks.finish(t, clock, '已到监测期限，不再执行。')
  if (tasks.authorized(t) && day(now) > date(f.writeTo)) {
    tasks.revoke(t, now)
    record(t, clock, '授权到期', '已关闭自动操作，仅保留监测。')
  }
  if (box.halted) return tasks.pauseAll(box, clock)
  if (t.status === 'paused') {
    if (t.resumeAt && now >= t.resumeAt) tasks.resume(t, clock, f)
    return
  }
  const first = now >= t.nextAt
  const span = period(f)
  const skipped = first ? Math.floor((now - t.nextAt) / span) : 0
  if (first) {
    const r = round(f, t.nextAt + skipped * span)
    t.nextAt = r.at + span
    delete t.attention
    t.current = { at: r.at, end: r.end, seen: [] }
  }
  if (!t.current || now < t.current.at) return
  const r = round(f, t.current.at)
  if (now >= r.end) {
    delete t.current
    delete t.attention
    if (first) record(t, clock, '错过检查', '已略过 ' + (skipped + 1) + ' 轮过期目标，不补做。')
    return
  }
  const attempt = first && tasks.authorized(t) && inside(f, r)
  if (f.op === 'publish' && !attempt) {
    if (first) record(t, clock, '未发布', '目标日期不在授权范围内。')
    return
  }
  // 同一任务、同一轮生成相同的业务请求号。旧客户端副本命中回执时直接核对。
  const ref = { action: names[f.op], taskId: t.id, roundAt: r.at, at: now, grantVersion: t.grantVersion,
    requestId: 'repeat-' + t.id.slice(6) + '-' + r.at.toString(36) }
  if (attempt) {
    if (t.logs.some(l => l.sent && l.requestId === ref.requestId)) return
    const receipt = prior(business, clock, ref)
    if (receipt) return settle(env, t, { ...ref, targetId: receipt.data.id }, receipt.data)
  }
  const plan = await inspect(business, clock, attempt ? f : { ...f, op: 'watch' }, r, t.template)
  if (f.op !== 'publish') observe(t, f, clock, plan, first, skipped)
  if (!attempt) return
  let reason = skipped || now - r.at >= WINDOW ? '已错过检查时间，仅汇总，不补做。' : blocked(box, t, f, now)
  if (!reason && t.approvedRound === r.at && t.baseline.length && !same(t.baseline, tasks.baseline(plan)))
    reason = '核准时的候选或条件发生变化，请本人核对。'
  if (!reason && !plan.command) reason = plan.block || '暂无可自动办理的活动。'
  if (reason) return record(t, clock, '本轮未自动执行', reason, { roundAt: r.at })
  await write(env, t, f, r, plan, ref)
}
async function tick(env, memberKey) {
  for (const t of tasks.rows(env.box)) {
    if (!['active','pending','paused'].includes(t.status)) continue
    env.validate()
    const previous = JSON.stringify(t)
    await check(env, t, memberKey)
    if (previous !== JSON.stringify(t)) env.save()
  }
}
module.exports = { due, tick }
