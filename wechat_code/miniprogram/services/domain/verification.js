// 本机补签和移除复核。复核材料独立保存，不写进报名、履约或站内信。
const { fail, internal } = require('./identity')
const { publicText } = require('./location')
const check = (ok, hint) => {
  if (!ok) fail('INVALID', null, { hint })
}
const reason = (text) => {
  check(typeof text === 'string' && text.trim() && text.length <= 300, '请填写说明，最多 300 字')
  return text.trim()
}
const entries = (s) => s.verificationCases || []
const rule = (s, n) => s.rules.find((r) =>
  r.orgId === n.orgId && r.ruleVersion === n.ruleVersion) || {}
const member = (s, n, uid) => s.members.find((m) =>
  m.orgId === n.orgId && m.userId === uid && m.status === 'active')
const event = (s, orgId, id) => (s.notices || []).find((n) =>
  n.orgId === orgId && n.kind === 'event' && n.id === id)
const signup = (n, uid) => n.entries.find((e) => e.userId === uid)
const formal = (e) => !!(e && e.confirmedAt && !e.waiting && !e.inviteUntil && !e.reconfirm)
const activeSession = (n) => !n.provisional && !n.mergeLock && require('./events').live(n)
const started = (n, now) => now >= n.start && activeSession(n)
const same = (a, n) => a.orgId === n.orgId && a.noticeId === n.id
function hasPending(s, n, uid) {
  return entries(s).some((a) => same(a, n) && a.kind === 'makeup' && a.status === 'pending' &&
    (!uid || a.userId === uid))
}
function reviewer(s, n, uid, checkedBy) {
  const admins = s.members.filter((m) =>
    m.orgId === n.orgId && m.status === 'active' && m.role === 'admin' &&
    ![uid, n.ownerId, n.authorId, checkedBy].includes(m.userId))
  const preferred = rule(s, n).reviewerIds || []
  return preferred.find((id) => admins.some((m) => m.userId === id)) ||
    (admins[0] && admins[0].userId) || ''
}
function notify(services, recipientId, a, title) {
  services.notify({ recipientId, title, kind: 'event', targetId: 'verification:' + a.id })
}
function assign(s, n, a, services) {
  const uid = reviewer(s, n, a.userId, a.checkedBy)
  if (uid === a.reviewerId) return false
  a.reviewerId = uid
  if (uid) notify(services, uid, a, a.kind === 'makeup' ? '有补签申请待复核' : '有成员移除争议待复核')
  else notify(services, a.userId, a, '当前没有可独立复核的管理员，可等待重新分配或撤回申请')
  return true
}
// 每次本地事务前后复查未决任务，已办结的记录保留原处理人。
function advance(s, clock) {
  let changed = false
  for (const a of entries(s)) {
    if (a.status !== 'pending') continue
    const n = event(s, a.orgId, a.noticeId)
    if (!n) continue
    const services = internal(s, clock, a.orgId)
    // 失去圈子资格后不能再补签，也不能让无法审批或撤回的任务一直阻塞结案。
    if (a.kind === 'makeup' && !member(s, n, a.userId)) {
      a.status = 'invalid'
      a.feedback = '申请资格已变化，补签已停止。恢复权限后如仍未结案可重新申请。'
      a.decidedAt = clock.now
      n.version++
      notify(services, a.userId, a, '补签申请已停止，请在恢复权限后查看详情')
      changed = true
    } else if (assign(s, n, a, services)) changed = true
  }
  return changed
}
function name(s, n, uid) {
  const p = s.profiles.find((x) => x.userId === uid)
  return p && !s.hidden.some((x) => x.orgId === n.orgId && x.userId === uid)
    ? publicText(n, p.name) : '同圈成员'
}
const removed = (h, n, uid) => h.orgId === n.orgId && h.id === n.id && h.userId === uid &&
  h.removed && h.removalId && h.entry && h.entry.userId === uid
function eligible(s, n, uid, now) {
  const previous = entries(s).filter((a) => same(a, n) && a.userId === uid)
  const options = []
  const e = signup(n, uid)
  if (started(n, now) && formal(e) && e.attendance !== 'present' &&
      !previous.some((a) => a.kind === 'makeup' && a.status !== 'invalid')) {
    options.push({ kind: 'makeup', original: e.attendance || '', role: publicText(n, e.role) })
  }
  for (const h of s.eventHistory || []) {
    if (!removed(h, n, uid) || previous.some((a) => a.removalId === h.removalId)) continue
    options.push({
      kind: 'removal', removalId: h.removalId, removedAt: h.at, waiting: !!h.entry.waiting,
      removalReason: publicText(n, h.reason), role: publicText(n, h.role),
    })
  }
  return options
}
function assignedVerifier(ctx, n) {
  return (rule(ctx.state, n).verifierIds || []).includes(ctx.userId) &&
    require('./events').visible(ctx, n)
}
function canVerify(ctx, n) {
  return started(n, ctx.now) && assignedVerifier(ctx, n)
}
function verifyTarget(s, n, uid, e) {
  return formal(e) && uid !== e.userId && !e.makeupApproved && !hasPending(s, n, e.userId)
}
function row(n) {
  return {
    noticeId: n.id, version: n.version, ruleVersion: n.ruleVersion,
    title: n.state === 'hidden' ? '已下架的活动' : publicText(n, n.title),
    start: n.start, end: n.end,
  }
}
function showCase(s, n, a) {
  const out = {
    ...row(n), caseId: a.id, kind: a.kind, at: a.at, status: a.status,
    reason: publicText(n, a.reason), feedback: publicText(n, a.feedback || ''),
    reviewer: a.reviewerId ? name(s, n, a.reviewerId) : '等待重新分配',
    decidedAt: a.decidedAt || 0, original: a.original || '',
  }
  if (a.kind === 'removal') {
    const h = removalRecord(s, n, a)
    if (h) Object.assign(out, {
      removalReason: publicText(n, h.reason), removedAt: h.at,
      waiting: !!h.entry.waiting, role: publicText(n, h.role),
    })
  } else if (a.kind === 'makeup') {
    // 旧申请没有岗位快照，只能从同一份报名凭证补取，避免串到后续报名。
    const e = signup(n, a.userId)
    const sameEntry = e && a.entryId != null && a.entryId === (e.entryId || e.at)
    const role = a.role != null ? a.role : sameEntry ? e.role : '岗位未记录'
    out.role = publicText(n, role || '')
  }
  return out
}
function list(ctx) {
  const { state: s, payload: p, orgId, userId, now } = ctx
  const data = { eligible: [], items: [], reviews: [], checks: [] }
  for (const n of s.notices || []) {
    if (n.orgId !== orgId || n.kind !== 'event' || (p.noticeId && p.noticeId !== n.id)) continue
    if (!p.caseId) {
      // 仅提醒本人的已确认场次或本人有权核验的场次。开场前不返回名单。
      if (n.start > now && (!data.refreshAt || n.start < data.refreshAt) &&
          activeSession(n) && (formal(signup(n, userId)) || assignedVerifier(ctx, n))) {
        data.refreshAt = n.start
      }
      for (const option of eligible(s, n, userId, now)) {
        const checker = option.kind === 'makeup' && signup(n, userId).checkedBy
        data.eligible.push({
          ...row(n), ...option, canApply: !!reviewer(s, n, userId, checker),
        })
      }
      if (canVerify(ctx, n)) {
        for (const e of n.entries.filter((x) => verifyTarget(s, n, userId, x))) {
          data.checks.push({
            ...row(n), userId: e.userId, participant: name(s, n, e.userId),
            role: publicText(n, e.role), attendance: e.attendance || '',
          })
        }
      }
    }
    for (const a of entries(s)) {
      if (!same(a, n) || (p.caseId && p.caseId !== a.id)) continue
      if (a.userId === userId) data.items.push(showCase(s, n, a))
      else if (a.reviewerId === userId && member(s, n, userId).role === 'admin' &&
          ![n.ownerId, n.authorId, a.checkedBy].includes(userId))
        data.reviews.push({ ...showCase(s, n, a), applicant: name(s, n, a.userId) })
    }
  }
  if (p.caseId && !data.items.length && !data.reviews.length) fail('NOT_FOUND')
  return data
}
function apply(ctx, n) {
  const { state: s, userId, payload: p, services, now } = ctx
  const option = eligible(s, n, userId, now).find((r) => r.removalId === p.removalId)
  if (!option) fail('DENIED', null, { hint: '没有可申请的记录，或该项已有申请' })
  const a = {
    id: ctx.id(), orgId: n.orgId, noticeId: n.id, userId, kind: option.kind,
    status: 'pending', reason: reason(p.reason), at: now, reviewerId: '',
  }
  if (a.kind === 'removal') a.removalId = p.removalId
  else {
    const e = signup(n, userId)
    a.entryId = e.entryId || e.at
    a.role = option.role || ''
    a.original = e.attendance || ''
    a.checkedBy = e.checkedBy || ''
  }
  if (!assign(s, n, a, services)) fail('DENIED', null, { hint: '暂无可独立复核的管理员' })
  if (!s.verificationCases) s.verificationCases = []
  s.verificationCases.unshift(a)
  n.version++
  return { caseId: a.id }
}
function removalRecord(s, n, a) {
  return (s.eventHistory || []).find((h) => removed(h, n, a.userId) && h.removalId === a.removalId)
}
function restore(ctx, n, a) {
  const { state: s, now } = ctx
  const events = require('./events')
  const uid = a.userId
  const h = removalRecord(s, n, a)
  if (!h || !member(s, n, uid) || !events.visible({ ...ctx, userId: uid }, n)) fail('DENIED')
  check(events.live(n) && n.state === 'open' && !n.mergeLock && !n.provisional && now < n.start,
    '当前场次无法恢复报名，可反馈复核结论')
  check(!signup(n, uid), '该成员已有报名或候补')
  const history = (s.eventHistory || []).filter((x) => x.id === n.id &&
    x.orgId === n.orgId && x.userId === uid)
  check(history[history.length - 1] === h, '原报名之后已有其他退出记录')
  const old = h.entry
  check(n.roles.length ? n.roles.some((r) => r.name === old.role) : !old.role, '原岗位已变化')
  const changed = (n.lastChange && n.lastChange.at >= h.at) ||
    (n.editedArrangementVersion || 0) > (h.removedVersion || 0) ||
    (h.removedStart && (h.removedStart !== n.start || h.removedEnd !== n.end)) ||
    (n.roleChange && n.roleChange.at >= h.at)
  const e = { userId: uid, role: old.role, at: now, entryId: ctx.id(), waiting: !!old.waiting }
  events.checkSlot(s, n, uid)
  require('./positions').assertEligible(s, n, uid, e.role)
  if (e.waiting) check(n.waitlist && now < n.deadline, '当前不能恢复候补')
  else {
    check(n.entries.filter(events.reserved).length < n.capacity, '名额已占用，可反馈复核结论')
    check(events.roleFits(n, e.role), '剩余名额须保留给其他必要岗位')
    if (old.confirmedAt && !changed) e.confirmedAt = old.confirmedAt
    else {
      check(!rule(s, n).confirmRelease || now < n.deadline, '原确认已失效且已过确认期限')
      e.reconfirm = true
    }
    events.fillVacancy(s, n, now)
  }
  n.entries.push(e)
  ctx.services.notify({
    recipientId: n.ownerId, kind: 'event', targetId: 'event:' + n.id,
    title: '移除复核已恢复成员报名，请核对活动名单',
  })
}
function decide(ctx, n, a) {
  const { state: s, userId, now, payload: p, services } = ctx
  if (a.reviewerId !== userId || reviewer(s, n, a.userId, a.checkedBy) !== userId) fail('DENIED')
  const acknowledge = p.decision === 'acknowledge' && a.kind === 'removal'
  check(acknowledge || ['approve', 'reject'].includes(p.decision), '请选择复核结论')
  a.feedback = reason(p.reason)
  if (p.decision === 'approve') {
    if (a.kind === 'removal') restore(ctx, n, a)
    else {
      const e = signup(n, a.userId)
      if (!started(n, now) || !formal(e) || !member(s, n, a.userId) ||
          a.entryId !== (e.entryId || e.at) || (e.attendance || '') !== a.original) fail('STALE')
      Object.assign(e, { attendance: 'present', checkedAt: now, checkedBy: userId, makeupApproved: true })
      services.notify({
        recipientId: n.ownerId, kind: 'event', targetId: 'event:' + n.id,
        title: '有成员补签通过，已更新到场状态',
      })
    }
  }
  a.status = p.decision
  a.decidedAt = now
  n.version++
  notify(services, a.userId, a, '你的申请已处理，请查看复核结果')
  return { caseId: a.id, status: a.status }
}
function handle(ctx, action) {
  if (action === 'list') return list(ctx)
  const { state: s, orgId, userId, payload: p, services, now } = ctx
  const reviewing = action === 'decide' || action === 'withdraw'
  const a = reviewing && entries(s).find((x) => x.orgId === orgId && x.id === p.caseId)
  if (reviewing && !a) fail('NOT_FOUND')
  const n = event(s, orgId, reviewing ? a.noticeId : p.noticeId)
  if (!n) fail('NOT_FOUND')
  if (reviewing && a.status !== 'pending') fail('STALE')
  if (action === 'withdraw') {
    if (a.userId !== userId) fail('DENIED')
    a.status = 'withdrawn'
    a.decidedAt = now
    n.version++
    if (a.reviewerId) notify(services, a.reviewerId, a, '申请人已撤回申请')
    return { caseId: a.id }
  }
  if (p.version !== n.version) fail('STALE')
  if (action === 'apply') return apply(ctx, n)
  if (action === 'decide') return decide(ctx, n, a)
  const e = signup(n, p.userId)
  if (!canVerify(ctx, n) || !verifyTarget(s, n, userId, e)) fail('DENIED')
  check(['present', 'absent'].includes(p.attendance), '请选择到场情况')
  if (e.attendance !== p.attendance) {
    Object.assign(e, { attendance: p.attendance, checkedAt: now, checkedBy: userId })
    n.version++
    services.notify({
      recipientId: e.userId, kind: 'event', targetId: 'event:' + n.id,
      title: p.attendance === 'present' ? '已核验到场' : '已记录未到场，如有误可在结案前申请补签',
    })
  }
  return { id: n.id }
}
const extensions = {}
for (const [action, fields] of Object.entries({
  list: 'noticeId caseId', apply: 'noticeId version removalId reason',
  decide: 'caseId version decision reason', withdraw: 'caseId',
  check: 'noticeId version userId attendance',
})) {
  extensions['verification.' + action] = {
    fields, member: true, write: action !== 'list', handle: (ctx) => handle(ctx, action),
  }
}
module.exports = { extensions, advance, hasPending }
