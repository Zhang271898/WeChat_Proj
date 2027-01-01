// 履约只读取已结案活动的原记录。申诉单单独存放，报名名单不携带申诉材料。
const { fail, internal } = require('./identity')
const { locationFor, publicText } = require('./location')
const results = { present: '已到场', absent: '未到场', closed: '已结案' }
function reason(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 300)
    fail('INVALID', 'reason', { hint: '请填写说明，最多 300 字' })
  return value.trim()
}
function reviewer(s, n, applicant) {
  const rule = s.rules.find((r) => r.orgId === n.orgId && r.ruleVersion === n.ruleVersion)
  const e = n.entries.find((row) => row.userId === applicant)
  const admins = s.members.filter(
    (m) =>
      m.orgId === n.orgId &&
      m.role === 'admin' &&
      m.status === 'active' &&
      ![applicant, n.ownerId, n.authorId, e && e.checkedBy].includes(m.userId)
  )
  // 优先使用该场活动的规则快照。当指定人需要回避时，交给本圈其他管理员。
  const priority = (rule && rule.reviewerIds) || []
  return priority.map((id) => admins.find((m) => m.userId === id)).find(Boolean) || admins[0]
}
// 交接后，待处理申诉不能继续留在已卸任的账号名下。已结案的处理人保持不变。
function advance(s, clock) {
  let changed = false
  for (const a of s.appeals || []) {
    if (a.status !== 'pending') continue
    const n = (s.notices || []).find((x) => x.orgId === a.orgId && x.id === a.eventId)
    if (!n) continue
    const next = reviewer(s, n, a.userId)
    const uid = next ? next.userId : ''
    if (uid === a.reviewerId) continue
    a.reviewerId = uid
    internal(s, clock, a.orgId).notify({
      kind: 'appeal', recipientId: uid || a.userId,
      targetId: uid ? 'review:' + a.id : 'record:' + n.id,
      title: uid ? '有一项到场申诉已转交给你复核' : '暂无独立管理员，申诉保留并等待重新分配',
    })
    changed = true
  }
  return changed
}
function list(ctx) {
  const { state: s, orgId, userId, services } = ctx
  const admin = services.access('record.list').role === 'admin'
  const local = (x) => x.orgId === orgId
  const events = new Map((s.notices || []).filter(local).map((n) => [n.id, n]))
  const appeals = (s.appeals || []).filter(local)
  const records = (s.fulfillments || []).filter(local)
  const items = [],
    reviews = []
  const byEvent = new Map()
  for (const a of appeals) {
    if (!byEvent.has(a.eventId)) byEvent.set(a.eventId, new Map())
    byEvent.get(a.eventId).set(a.userId, a)
  }
  for (const r of records) {
    const mine = r.userId === userId
    const a = byEvent.has(r.eventId) && byEvent.get(r.eventId).get(r.userId)
    const n = events.get(r.eventId)
    if (
      !mine &&
      !(admin && a && a.reviewerId === userId && n && ![n.ownerId, n.authorId].includes(userId))
    )
      continue
    const entry = n && n.entries.find((e) => e.userId === r.userId)
    const location = n && locationFor(ctx, n)
    const show = (text) => publicText(n, text)
    const assigned = a && s.profiles.find((u) => u.userId === a.reviewerId)
    const file =
      a &&
      a.fileId &&
      s.files.find(
        (f) =>
          local(f) &&
          f.fileId === a.fileId &&
          f.userId === r.userId &&
          f.bound &&
          f.purpose === 'appeal'
      )
    const row = {
      id: r.eventId,
      category: r.category,
      title: show(r.title),
      role: r.role,
      result: r.result,
      label: results[r.result],
      closedAt: r.closedAt,
      start: n && n.start,
      checkedAt: entry && entry.checkedAt,
      place: location && (location.place || location.venue || n.area),
      outcome: n && show(n.outcome),
      canViewEvent:
        !!n && (mine || n.state !== 'hidden' || n.entries.some((e) => e.userId === userId)),
      canAppeal: !!(
        mine &&
        !a &&
        r.role === 'member' &&
        entry &&
        n.closedAt &&
        reviewer(s, n, userId)
      ),
      appeal: a
        ? {
            id: a.id,
            reviewer:
              assigned && !s.hidden.some((x) => local(x) && x.userId === assigned.userId)
                ? assigned.name
                : a.reviewerId ? '管理员' : '等待重新分配',
            status: a.status,
            original: results[a.original],
            reason: show(a.reason),
            at: a.at,
            feedback: show(a.feedback || ''),
            decidedAt: a.decidedAt || 0,
            proof: file ? file.storageId : '',
          }
        : null,
    }
    if (mine) items.push(row)
    else {
      const profile = s.profiles.find((x) => x.userId === r.userId)
      const hidden = s.hidden.some((x) => local(x) && x.userId === r.userId)
      reviews.push({
        ...row,
        applicant: profile && !hidden ? profile.name : '同圈成员',
        userId: r.userId,
      })
    }
  }
  return {
    admin,
    orgName: s.orgs.find(local).name,
    items: items.sort((a, b) => b.closedAt - a.closedAt),
    reviews: reviews.sort((a, b) => b.appeal.at - a.appeal.at),
  }
}
function apply({ state: s, orgId, userId, payload: p, services, now, id }) {
  const r = (s.fulfillments || []).find(
    (x) =>
      x.orgId === orgId && x.userId === userId && x.eventId === p.eventId && x.role === 'member'
  )
  const n = (s.notices || []).find((x) => x.orgId === orgId && x.id === p.eventId && x.closedAt)
  if (!r || !n || !n.entries.some((e) => e.userId === userId && e.attendance === r.result))
    fail('NOT_FOUND')
  if (!s.appeals) s.appeals = []
  if (s.appeals.some((a) => a.orgId === orgId && a.userId === userId && a.eventId === n.id))
    fail('STALE', null, { hint: '这条记录已有申诉，请查看处理进度' })
  const assigned = reviewer(s, n, userId)
  if (!assigned) fail('DENIED', null, { hint: '暂无可独立复核的管理员' })
  const a = {
    id: id(),
    orgId,
    userId,
    eventId: n.id,
    reviewerId: assigned.userId,
    original: r.result,
    status: 'pending',
    reason: reason(p.reason),
    at: now,
  }
  if (p.fileId !== undefined) {
    const f = s.files.find(
      (x) =>
        x.orgId === orgId &&
        x.userId === userId &&
        x.fileId === p.fileId &&
        x.purpose === 'appeal' &&
        !x.bound &&
        x.storageId &&
        x.expiresAt > now
    )
    if (!f) fail('INVALID', 'fileId', { hint: '凭证不可用，请重新选择' })
    f.bound = true
    a.fileId = f.fileId
  }
  s.appeals.push(a)
  services.notify({
    kind: 'appeal',
    recipientId: a.reviewerId,
    targetId: 'review:' + a.id,
    title: '《' + r.title + '》有一项到场申诉待复核',
  })
  return { id: a.id }
}
function decide({ state: s, orgId, userId, payload: p, services, now }) {
  services.access('appeal.decide')
  const a = (s.appeals || []).find((x) => x.orgId === orgId && x.id === p.id)
  if (!a || a.reviewerId !== userId || a.userId === userId) fail('DENIED')
  if (a.status !== 'pending') fail('STALE')
  if (!['uphold', 'correct'].includes(p.decision)) fail('INVALID', 'decision')
  const r = (s.fulfillments || []).find(
    (x) =>
      x.orgId === orgId && x.eventId === a.eventId && x.userId === a.userId && x.role === 'member'
  )
  const n = (s.notices || []).find((x) => x.orgId === orgId && x.id === a.eventId && x.closedAt)
  if (!n || [n.ownerId, n.authorId].includes(userId)) fail('DENIED')
  const entry = n.entries.find((e) => e.userId === a.userId)
  if (entry && entry.checkedBy === userId) fail('DENIED')
  if (!r || !entry || r.result !== a.original || entry.attendance !== a.original) fail('STALE')
  a.feedback = reason(p.reason)
  a.status = p.decision
  a.decidedAt = now
  if (p.decision === 'correct') {
    r.result = a.original === 'absent' ? 'present' : 'absent'
    entry.attendance = r.result
    n.version++
  }
  services.notify({
    kind: 'appeal',
    recipientId: a.userId,
    targetId: 'record:' + r.eventId,
    title:
      '《' +
      r.title +
      '》申诉已复核，' +
      (a.status === 'correct' ? '更正为' : '维持') +
      results[r.result],
  })
  return { id: a.id, result: r.result }
}
const extensions = {
  'record.list': { member: true, handle: list },
  'appeal.create': { member: true, write: true, fields: 'eventId reason fileId', handle: apply },
  'appeal.decide': { admin: true, write: true, fields: 'id decision reason', handle: decide },
}
module.exports = { extensions, advance }
