// 前台检查复用原业务队列，不在队列中递归请求 demo.call。任何一个外发动作均先保存待核对记录。
const host = require('./hosting')
const { fail } = require('../domain/identity')
const { when } = require('./draft')
const WINDOW = 10 * 60000
function finish(t, receipt, clock) {
  const p = t.pending
  const sent = !receipt.already
  const result = p.action === 'event.remind' ? '已提醒 ' + p.count + ' 位未确认的正式成员。' :
    sent ? '已向指定伙伴发出一次合办意向，请到原页核对。' : '已沿用原合办建议，没有重复通知。'
  if (sent) t.used++
  if (t.logs[0] && t.logs[0].requestId === p.requestId) t.logs.shift()
  host.log(t, { ...clock, now: p.at }, p.reason, result, { ...p, sent, receiptId: receipt.id })
  delete t.pending
  t.status = 'active'
  t.summary = result
  t.refresh = true
}
function recover(t, s, clock) {
  const p = t.pending
  const prior = s.requests.find(r => r.orgId === clock.orgId && r.userId === clock.userId &&
    r.action === p.action && r.requestId === p.requestId)
  if (!prior) return false
  finish(t, prior.data, clock)
  return true
}
function wasHandled(box, t, point, n) {
  // 重新建任务或前台手动提醒不应给同一场次的同一时点发送第二次。
  return n.remindedAt >= point.at || host.rows(box).some(x =>
    x.noticeId === t.noticeId && x.logs.some(l => l.action === 'event.remind' && l.point === point.at))
}
async function send(env, t, n, plan, reason, point, kind) {
  const { box, clock, save, transact, validate } = env
  const input = plan[kind]
  const action = kind === 'remind' ? 'event.remind' : 'merge.suggest'
  const ref = { action, requestId: 'auto-' + clock.id(), reason, at: clock.now,
    point: point ? point.at : 0, count: input.count || 1, target: kind === 'remind' ? n.id : t.partnerId,
    noticeVersion: n.version, grantVersion: t.grantVersion, taskId: t.id,
    basis: '授权 V' + t.grantVersion + ' · 场次 V' + n.version + ' · ' +
      (kind === 'remind' ? '正式名单中未确认的成员' : '指定伙伴 ' + t.partnerTitle) }
  const command = { action, apiVersion: 'v1', orgId: clock.orgId, payload: input.payload, requestId: ref.requestId }
  let result
  try {
    result = await transact(command, {
      async recheck(latest) {
        validate()
        const current = host.find(latest, clock, n.id)
        if (!current || host.blocked(current) || host.terms(latest, current) !== t.terms ||
          current.version !== ref.noticeVersion || t.status !== 'active' || t.grantVersion !== ref.grantVersion ||
          t.revoked || !t.options[kind] || box.halted || box.memberKey !== t.memberKey ||
          host.quiet(t, clock.now) || clock.now >= t.until || t.used >= t.limit || host.used(box, clock.now) >= 5)
          fail('STALE')
        const again = await host.check(latest, current, clock, t)
        if (again.fingerprint !== plan.fingerprint || JSON.stringify(again[kind]) !== JSON.stringify(input)) fail('STALE')
      },
      beforeSave() {
        validate()
        t.pending = ref
        t.status = 'pending'
        t.summary = '待查结果 · ' + ref.requestId
        host.log(t, clock, reason, '已留存请求号，核对完成前不会重试。', { ...ref })
        save()
      },
    })
  } catch (e) {
    // 落盘前异常不假设成功。若已有待查记录，交给下一次读取按编号恢复。
    if (t.pending || !e.apiCode) throw e
  }
  if (!result || result.code !== 'OK') {
    host.log(t, clock, reason, '提交时条件变化或业务拒绝，本次未执行，请到活动详情核对。', ref)
    return
  }
  finish(t, result.data, clock)
  save()
  env.business = env.readBusiness()
  const current = host.find(env.business, clock, t.noticeId)
  if (current) host.bind(t, await host.check(env.business, current, clock, t), current)
  delete t.refresh
}
async function checkOne(env, t, memberKey) {
  const { box, clock, business: s } = env
  const { now } = clock
  if (t.pending && !recover(t, s, clock)) return
  if (now < t.createdAt || (t.logs[0] && t.logs[0].at > now)) return
  const n = host.find(s, clock, t.noticeId)
  if (!n || host.blocked(n)) {
    if (host.live(t)) host.stop(t, clock, '原场已取消、隐藏或主办权失效，托管已停止。')
    return
  }
  if (t.status === 'done') {
    if (t.stop === 'end' && n.closedAt) host.report(t, s, n, clock)
    return
  }
  if (!host.live(t)) return
  if (box.halted && t.status === 'active') host.pauseAll(box, clock)
  if (t.status !== 'active') return
  if (t.memberKey !== memberKey || t.terms !== host.terms(s, n)) {
    host.revoke(t, now)
    t.invalid = true
    t.status = 'paused'
    t.summary = '成员、规则或活动安排有变，已暂停并撤回外发权限。请取消旧任务后重新设置。'
    host.log(t, clock, '条件变化', t.summary)
    return
  }
  if (t.stopAt && now >= t.stopAt) {
    host.bind(t, await host.check(s, n, clock, t), n)
    t.report = null
    return host.stop(t, clock, '已到设定的停止时间，未追发提醒。', 'done')
  }
  if (host.authorized(t) && now >= t.until) {
    host.revoke(t, now)
    host.log(t, clock, '外发到期', '授权期限或报名截止已过，仅继续核对进度。')
  }
  if (n.closedAt) host.bind(t, await host.check(s, n, clock, t), n)
  host.report(t, s, n, clock)
  if (t.status !== 'active') return
  const plan = await host.check(s, n, clock, t)
  const due = t.points.filter(p => !p.handled && p.at <= now)
  for (const p of due) p.handled = true
  const recent = due.filter(p => now - p.at < WINDOW)
  const latest = recent[recent.length - 1]
  if (due.length > recent.length) host.log(t, clock, '错过检查', '已略过 ' + (due.length - recent.length) + ' 个过时时点，不补发。')
  const changed = plan.fingerprint !== t.fingerprint
  if (!changed && !latest && !t.first && !t.refresh) {
    // 冷却提示会随时间消失。更新文案不会再生成一次提醒机会。
    if (t.summary !== plan.summary) host.bind(t, plan, n)
    return
  }
  const reason = latest ? latest.label + ' · ' + latest.when.slice(-5) : t.first ? '启动检查' : '活动变化'
  const recovered = t.refresh
  delete t.first
  delete t.refresh
  host.bind(t, plan, n)
  const silent = host.quiet(t, now)
  const self = t.options.self && !silent
  if (self) t.attention = when(now) + ' · ' + plan.summary
  host.log(t, clock, reason, (self ? '仅提醒我 · ' : '') + plan.summary,
    { risk: plan.risk, noticeVersion: n.version, point: latest ? latest.at : 0 })
  if (recovered || !host.authorized(t) || now >= t.until || plan.transfer || plan.counts.invited) return
  const remind = latest && plan.remind && !wasHandled(box, t, latest, n)
  const suggest = plan.suggest && !t.suggestTried
  if (!remind && !suggest) return
  let why
  if (silent) why = '处于静默时段'
  else if (t.used >= t.limit) why = '本任务外发次数已用完'
  else if (host.used(box, now) >= 5) why = '本圈今日外发已达 5 次'
  else if (box.review && box.review.status === 'pending' || host.rows(box).some(x => x.pending) ||
    (box.repeats || []).some(x => x.pending))
    why = '另有操作结果待核对'
  if (why) return host.log(t, clock, reason, why + '，本次不发信。')
  if (suggest) t.suggestTried = true
  await send(env, t, n, plan, reason, latest, remind ? 'remind' : 'suggest')
}
async function tick(env, memberKey) {
  const { box, validate, save } = env
  for (const t of host.rows(box)) {
    if (!host.live(t) && t.status !== 'done') continue
    validate()
    const previous = JSON.stringify(t)
    await checkOne(env, t, memberKey)
    if (previous !== JSON.stringify(t)) save()
  }
}
module.exports = { tick }
