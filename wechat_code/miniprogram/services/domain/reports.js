// 圈内举报。沿用旧记录的 id 表示需求编号，reportId 单独标识一次举报。
const { fail } = require('./identity')
const { publicText } = require('./location')
const events = require('./events')
const { hasPending } = require('./verification')
const { activeAuthor } = require('./delegation')

const labels = { keep: '保留现状', hide: '隐藏内容', cancel: '取消活动' }
const target = (s, r) => s.notices.find((n) => n.orgId === r.orgId && n.id === r.id)
const independent = (n, r, uid) =>
  !!n && ![n.ownerId, n.authorId, r.userId].includes(uid)
const canReview = (n, r, m) =>
  m.orgId === r.orgId && m.role === 'admin' && m.status === 'active' && independent(n, r, m.userId)

function snapshot(n, content = n) {
  return {
    title: publicText(n, content.title),
    description: publicText(n, content.description),
    category: content.category,
    kind: content.kind,
    version: content.version,
  }
}

// 旧版存档没有案件号。只补字段，不重发消息，也不把当前内容当成举报时的原文。
function migrate(s, id) {
  if (!s.notices) return false
  if (!s.noticeReports) {
    s.noticeReports = []
    return true
  }
  let changed = false
  for (const r of s.noticeReports) {
    if (r.reportId) continue
    r.reportId = id()
    r.status = 'pending'
    for (const msg of s.messages) {
      if (msg.orgId === r.orgId && msg.kind === 'report' &&
          msg.targetId === r.id && msg.createdAt === r.createdAt) {
        msg.targetId = 'report:' + r.reportId
        msg.title = '收到一条举报'
      }
    }
    changed = true
  }
  return changed
}

function submit(ctx, n, reason) {
  const { state: s, orgId, userId, services, now } = ctx
  if ([n.ownerId, n.authorId].includes(userId)) fail('DENIED')
  if (s.noticeReports.some((r) => r.orgId === orgId && r.id === n.id && r.userId === userId))
    fail('INVALID', null, { hint: '已经举报过该需求' })
  const reportId = ctx.id()
  const r = {
    reportId, id: n.id, orgId, userId, reason, createdAt: now,
    status: 'pending', original: snapshot(n),
  }
  s.noticeReports.push(r)
  for (const m of s.members) {
    if (!canReview(n, r, m)) continue
    services.notify({
      recipientId: m.userId,
      kind: 'report',
      targetId: 'report:' + reportId,
      title: '收到一条举报，请核实',
    })
  }
  return { reported: true, reportId }
}

// 旧消息也按读取时的圈子身份过滤。案件正文不写进消息存档，权限撤销后不再展示。
function protectInbox(s, orgId, uid, items) {
  const me = s.members.find((m) => m.orgId === orgId && m.userId === uid && m.status === 'active')
  for (const msg of items) {
    if (msg.kind !== 'report') continue
    const [type, id] = (msg.targetId || '').split(':')
    const r = (s.noticeReports || []).find((x) => x.orgId === orgId && x.reportId === id)
    const n = r && target(s, r)
    if (me && n && type === 'result' && r.userId === uid && r.status === 'resolved') {
      msg.title = '你对《' + publicText(n, n.title) + '》的举报已处理 · ' + labels[r.decision]
    } else if (me && me.role === 'admin' && type === 'report' && independent(n, r, uid)) {
      const prefix = r.status === 'pending' ? '收到举报' : '举报已处理'
      msg.title = prefix + '《' + publicText(n, n.title) + '》 · ' + publicText(n, r.reason)
    } else {
      msg.title = '举报记录暂不可查看'
      msg.targetId = ''
    }
  }
}

function stateLabel(n) {
  if (n.state === 'hidden') return n.cancelledAt ? '已隐藏并取消' : '已隐藏'
  if (n.closedAt) return '已结案'
  if (n.cancelledAt || n.state === 'cancelled') return '已取消'
  return n.state === 'solved' ? '已解决' : '已发布'
}

function options(s, n) {
  const hide = !n.mergeLock && n.state !== 'hidden'
  const cancel = !n.mergeLock && events.live(n) && !hasPending(s, n) && !n.entries.some((e) => e.attendance)
  return { keep: true, hide, cancel }
}

function summary(n, r) {
  return {
    reportId: r.reportId,
    noticeId: r.id,
    title: publicText(n, (r.original || n).title),
    category: (r.original || n).category,
    kind: (r.original || n).kind,
    status: r.status,
    createdAt: r.createdAt,
    decision: r.decision || '',
    result: labels[r.decision] || '',
    decidedAt: r.decidedAt || 0,
  }
}

function list(ctx, mine) {
  const { state: s, userId, orgId, services } = ctx
  // 只有 report.decide 在共用权限表中要求管理员，列表和详情也使用同一授权。
  if (!mine) services.access('report.decide')
  const items = []
  for (const r of s.noticeReports) {
    if (r.orgId !== orgId) continue
    const n = target(s, r)
    if (!n || (mine ? r.userId !== userId : !independent(n, r, userId))) continue
    const item = summary(n, r)
    if (mine) {
      item.reason = publicText(n, r.reason)
      item.feedback = publicText(n, r.feedback || '')
      item.needsReviewer = r.status === 'pending' && !s.members.some((m) => canReview(n, r, m))
    }
    items.push(item)
  }
  return {
    orgName: s.orgs.find((o) => o.orgId === orgId).name,
    items: items.sort((a, b) => (b.decidedAt || b.createdAt) - (a.decidedAt || a.createdAt)),
  }
}

function review(ctx) {
  const { state: s, services, orgId, userId, payload } = ctx
  services.access('report.decide')
  const r = s.noticeReports.find((x) => x.orgId === orgId && x.reportId === payload.reportId)
  const n = r && target(s, r)
  if (!n) fail('NOT_FOUND')
  if (!independent(n, r, userId)) fail('DENIED')
  return { r, n }
}

function detail(ctx) {
  const { r, n } = review(ctx)
  const reviewer = ctx.state.profiles.find((u) => u.userId === r.reviewerId)
  return {
    ...summary(n, r),
    version: n.version,
    current: snapshot(n),
    reviewed: r.reviewed ? snapshot(n, r.reviewed) : null,
    stateLabel: stateLabel(n),
    originalDescription: r.original ? publicText(n, r.original.description) : '',
    legacy: !r.original,
    reason: publicText(n, r.reason),
    feedback: publicText(n, r.feedback || ''),
    reviewerId: r.reviewerId || '',
    reviewer: reviewer ? reviewer.name : '',
    before: r.before || '',
    after: r.after || '',
    locked: !!n.mergeLock,
    options: r.status === 'pending' ? options(ctx.state, n) : {},
  }
}

function decide(ctx) {
  const { n, r } = review(ctx)
  const { userId, now, services, payload: p } = ctx
  if (r.status !== 'pending' || p.version !== n.version)
    fail('STALE', null, { hint: '案件或活动已更新，请重新核对' })
  if (!['keep', 'hide', 'cancel'].includes(p.decision) || !options(ctx.state, n)[p.decision])
    fail('INVALID', 'decision', { hint: '当前状态不支持该处理方式' })
  if (typeof p.reason !== 'string' || !p.reason.trim() || p.reason.length > 200)
    fail('INVALID', 'reason', { hint: '请填写处理理由，最多 200 字' })
  const before = stateLabel(n)
  const reviewed = snapshot(n)
  if (p.decision === 'hide') {
    services.hide({ targetType: 'notice', targetId: n.id, reportId: r.reportId }, () => {
      n.state = 'hidden'
    })
  } else if (p.decision === 'cancel') {
    events.cancel(n, now)
  }
  // 报名者和发布人只收到活动变化。举报人单独收到反馈，不额外发送同一条变化通知。
  if (p.decision !== 'keep') {
    n.version++
    const recipients = new Set([n.ownerId, ...n.entries.map((e) => e.userId)])
    if (activeAuthor(ctx.state, n, now)) recipients.add(n.authorId)
    recipients.delete(r.userId)
    const change = p.decision === 'hide'
      ? n.kind === 'help' ? '已由管理员隐藏，停止接收新响应' : '已由管理员隐藏，已有报名保留'
      : '已由管理员取消，无需到场'
    for (const recipientId of recipients) {
      services.notify({ recipientId, kind: 'event', targetId: n.id, title: '《' + n.title + '》' + change })
    }
  }
  Object.assign(r, {
    status: 'resolved',
    decision: p.decision,
    feedback: publicText(n, p.reason.trim()),
    reviewerId: userId,
    decidedAt: now,
    reviewed,
    before,
    after: stateLabel(n),
  })
  services.notify({
    recipientId: r.userId,
    targetId: 'result:' + r.reportId,
    kind: 'report',
    title: '你的举报已处理 · ' + labels[r.decision],
  })
  return { reportId: r.reportId, status: r.status, decision: r.decision }
}

const extensions = {
  'report.list': { admin: true, handle: (ctx) => list(ctx, false) },
  'report.mine': { member: true, handle: (ctx) => list(ctx, true) },
  'report.detail': { admin: true, fields: 'reportId', handle: detail },
  'report.decide': {
    admin: true, write: true, fields: 'reportId version decision reason', handle: decide,
  },
}
module.exports = { extensions, submit, migrate, protectInbox }
