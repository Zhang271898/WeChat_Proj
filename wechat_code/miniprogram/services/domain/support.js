// 跨类别只约定资源、时段和公开场馆，既不合并场次，也不改动任何报名。
const { fail, internal } = require('./identity')
const { member, terms, open, check } = require('./mergeMatch')
const { DAY, rule } = require('./mergeLifecycle')
const { publicText } = require('./location')
const { blocked, record } = require('./feedback')

const active = (m) => m.state === 'pending' || m.state === 'agreed'
const source = (s, orgId, id) => (s.notices || []).find(n => n.orgId === orgId && n.id === id)
const clean = (rows, text) => rows.reduce((out, n) => publicText(n, out), text)
const words = (text) => (text || '').split('、').filter(Boolean)

function ready(s, n, version) {
  return n && n.kind === 'event' && n.state === 'open' && n.merge && !n.cancelledAt && !n.closedAt &&
    member(s, n.orgId, n.ownerId) && n.flex && n.flex.enabled && n.flex.support &&
    n.flex.ruleVersion === version && n.flex.terms === terms(n)
}
function valid(s, m) {
  const current = rule(s, m.orgId)
  return current && current.allowMerge && current.ruleVersion === m.ruleVersion &&
    m.sources.every(x => {
      const n = source(s, m.orgId, x.noticeId)
      return ready(s, n, m.ruleVersion) && n.ownerId === x.ownerId && n.flex.version === x.version
    })
}
function notify(services, m, recipientId, title) {
  services.notify({
    recipientId, kind: 'merge', title, targetId: 'support:' + m.id,
    eventKey: 'support:' + m.id + ':' + m.version,
  })
}

// 仅由 flex.propose 传入事务内重新计算的候选。忽略报名造成的活动版本递增。
function propose(ctx, option) {
  const { state: s, userId, orgId, now, services } = ctx
  const { base, peer, area, venue, start, end, resources } = option
  const current = rule(s, orgId)
  const pair = [base, peer]
  if (base.ownerId !== userId) fail('DENIED')
  check(option.kind === 'support' && current && current.allowMerge &&
    pair.every(n => n === source(s, orgId, n.id) && open(s, n, now) && ready(s, n, current.ruleVersion)) &&
    peer.ownerId !== userId && base.category !== peer.category, '请重新核对两场协作偏好')
  check(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start > now && start < end &&
    area && venue && clean(pair, area) === area && clean(pair, venue) === venue,
    '请刷新并选择有效的时段和公开场馆')
  check(!blocked(s, pair), '双方已结束此次协商，请选择其他活动')
  check(!(s.supports || []).some(m => m.orgId === orgId && active(m) &&
    pair.every(n => m.sources.some(x => x.noticeId === n.id))), '双方已有资源协作，请查看现有记录')

  const sources = pair.map((n, i) => {
    const needs = words(pair[1 - i].requires)
    return {
      noticeId: n.id, ownerId: n.ownerId, version: n.flex.version, category: n.category,
      title: clean(pair, n.title),
      give: words(n.provides).filter(r => resources.includes(r) && needs.includes(r) && clean(pair, r) === r),
    }
  })
  check(sources.some(x => x.give.length), '没有可公开对接的资源')
  const m = {
    id: 'sp-' + ctx.id(), orgId, state: 'pending', version: 1, sources,
    ruleVersion: current.ruleVersion, createdAt: now, start, end, area, venue,
    expiresAt: Math.min(now + DAY, start, base.deadline, peer.deadline),
  }
  if (!s.supports) s.supports = []
  s.supports.unshift(m)
  notify(services, m, peer.ownerId, '收到跨类别资源协作邀请，请核对资源、场馆和时段。')
  return { id: m.id, kind: 'support' }
}

function advance(s, clock) {
  let changed = false
  for (const m of s.supports || []) {
    if (!active(m)) continue
    const pending = m.state === 'pending'
    const expired = clock.now >= (pending ? m.expiresAt : m.end)
    if (!expired && valid(s, m)) continue
    m.state = !expired ? 'invalid' : pending ? 'expired' : 'completed'
    m.endedAt = clock.now
    m.version++
    changed = true
    if (m.state === 'completed') continue
    const title = expired ? '资源协作邀请已超时，原活动不变。' : '场次、协作偏好、权限或规则有变，资源协作已失效。'
    for (const x of m.sources)
      if (member(s, m.orgId, x.ownerId)) notify(internal(s, clock, m.orgId), m, x.ownerId, title)
  }
  return changed
}

function view(s, m, uid) {
  const own = m.sources.find(x => x.ownerId === uid)
  const other = m.sources.find(x => x !== own)
  const originals = m.sources.map(x => source(s, m.orgId, x.noticeId))
  const show = (text) => clean(originals, text)
  const sender = own === m.sources[0]
  const mutual = m.state === 'agreed' || m.state === 'completed'
  const profile = mutual && member(s, m.orgId, other.ownerId) &&
    !(s.hidden || []).some(h => h.orgId === m.orgId && h.userId === other.ownerId) &&
    (s.profiles || []).find(p => p.userId === other.ownerId)
  return {
    id: m.id, version: m.version, state: m.state, start: m.start, end: m.end,
    expiresAt: m.expiresAt, area: show(m.area), venue: show(m.venue),
    title: show(own.title), category: own.category, partnerCategory: other.category,
    partner: profile ? show(profile.name) : '对方负责人',
    partnerTitle: mutual ? show(other.title) : '',
    give: own.give.map(show), receive: other.give.map(show),
    myReason: m.feedback && m.feedback.userId === uid ? m.feedback.code : '',
    canReply: m.state === 'pending' && !sender, canWithdraw: m.state === 'pending' && sender,
    canCancel: m.state === 'agreed',
  }
}
function list({ state: s, orgId, userId, payload: p }) {
  const items = (s.supports || [])
    .filter(m => m.orgId === orgId && (p.id === undefined || m.id === p.id) &&
      m.sources.some(x => x.ownerId === userId))
    .map(m => view(s, m, userId))
  if (p.id !== undefined && !items.length) fail('NOT_FOUND')
  return { items }
}
function change(ctx, cancel) {
  const { state: s, orgId, userId, payload: p, now, services } = ctx
  const m = (s.supports || []).find(x => x.orgId === orgId && x.id === p.id)
  if (!m || !m.sources.some(x => x.ownerId === userId)) fail('NOT_FOUND')
  const sender = m.sources[0].ownerId === userId
  const pending = m.state === 'pending'
  if (p.version !== m.version || !active(m) || !valid(s, m) ||
    now >= (pending ? m.expiresAt : m.end)) fail('STALE')
  let title
  if (cancel) {
    if (pending && !sender) fail('DENIED')
    m.state = pending ? 'withdrawn' : 'cancelled'
    title = pending ? '对方已撤回资源协作邀请。' : '对方已取消资源协作，原活动各自保留。'
  } else {
    if (sender || !pending) fail('DENIED')
    check(['agree', 'reject'].includes(p.decision), '请选择同意或拒绝')
    if (p.decision === 'reject') {
      record(ctx, m, p.reason)
      m.state = 'rejected'
      title = '对方已拒绝资源协作，原活动不变。'
    } else {
      check(p.reason == null || p.reason === '', '同意时请勿提交拒绝原因')
      m.state = 'agreed'
      m.agreedAt = now
      title = '对方已同意资源协作，两场活动仍独立管理。'
    }
  }
  if (!active(m)) m.endedAt = now
  m.version++
  notify(services, m, m.sources[sender ? 1 : 0].ownerId, title)
  return { id: m.id, state: m.state }
}

const extensions = {
  'support.list': { fields: 'id', member: true, handle: list },
  'support.reply': { fields: 'id version decision reason', member: true, write: true, handle: ctx => change(ctx, false) },
  'support.cancel': { fields: 'id version', member: true, write: true, handle: ctx => change(ctx, true) },
}
module.exports = { extensions, advance, propose }
