// 求助保留自己的响应，关联场次使用正常的报名、确认和履约流程。
const { fail } = require('./identity')
const { createEvent, joinEvent } = require('./notices')
const { conflict, live, reserved } = require('./events')
const { publicText, readVenue } = require('./location')

function check(ok, hint) {
  if (!ok) fail('INVALID', null, { hint })
}
const active = ({ state, orgId }, uid) => state.members.some(
  (m) => m.orgId === orgId && m.userId === uid && m.status === 'active'
)
const response = (n, row) => n.entries.some(
  (e) => e.userId === row.userId && e.entryId === row.entryId && !e.waiting && !e.inviteUntil
)
const send = (ctx, n, recipientId, title, expiresAt) =>
  ctx.services.notify({ recipientId, title, kind: 'event', targetId: 'help:' + n.id, expiresAt })

function convert(ctx, n) {
  const { userId, payload: p, now } = ctx
  if (n.ownerId !== userId) fail('DENIED')
  // 同一个求助仅允许一个关联场次。双击即使使用不同请求号也返回原结果。
  if (n.convertedEventId) return { eventId: n.convertedEventId }
  if (p.version !== n.version) fail('STALE')
  check(n.state === 'open' && now < n.deadline, '该求助已结束，不能转为活动')
  const d = p.draft
  check(d && typeof d === 'object' && !Array.isArray(d), '请填写场次安排')
  const event = createEvent(ctx, {
    kind: 'event',
    category: n.category,
    title: publicText(n, n.title).slice(0, 40),
    description: publicText(n, n.description).slice(0, 600),
    images: [],
    reward: '',
    roles: [],
    area: d.area,
    venue: readVenue(d.venue === undefined ? '' : d.venue, '', n),
    place: d.place,
    deadline: d.deadline,
    start: d.start,
    end: d.end,
    minimum: d.minimum,
    capacity: d.capacity,
    waitlist: d.waitlist === true,
  }, { helpId: n.id })
  const expiresAt = Math.min(n.deadline, event.deadline)
  n.convertedEventId = event.id
  n.helpInvites = []
  n.version++
  for (const e of n.entries) {
    if (e.waiting || e.inviteUntil || e.userId === userId || !active(ctx, e.userId)) continue
    // 兼容没有报名凭证的旧响应。撤销后不能用旧消息替另一条响应报名。
    if (!e.entryId) e.entryId = ctx.id()
    n.helpInvites.push({ userId: e.userId, entryId: e.entryId, expiresAt })
    send(ctx, n, e.userId, '你响应的求助已约定活动时间，请查看安排并选择是否报名', expiresAt)
  }
  return { eventId: event.id }
}

function invitation(ctx, n, event, row) {
  const expiresAt = Math.min(row.expiresAt, event.deadline, n.deadline)
  const entry = event.entries.find((e) => e.userId === ctx.userId)
  let status = ''
  if (entry) status = entry.waiting ? '已登记候补' : '已报名'
  else if (row.decision) status = row.decision === 'decline' ? '已拒绝' : '已接受，当前无报名'
  else if (n.state !== 'open' || event.state !== 'open' || !live(event) || !active(ctx, n.ownerId))
    status = '邀请已失效'
  else if (ctx.now >= expiresAt) status = '邀请已过期'
  else if (event.mergeLock) status = '合办期间暂不可回复'
  return { expiresAt, status: status || '待回复', canReply: !status }
}

function reply(ctx, n, event, row) {
  const { decision, role, version } = ctx.payload
  check(decision === 'accept' || decision === 'decline', '请选择接受或拒绝')
  const result = { eventId: event.id, decision }
  if (row.decision === decision) return result
  const info = invitation(ctx, n, event, row)
  check(info.canReply, info.status)
  if (decision === 'accept') {
    // 对照本人看到的新场版本。满员时不把接受邀请自动降为候补。
    if (version !== event.version) fail('STALE')
    joinEvent(ctx, event, role)
  } else {
    send(ctx, n, n.ownerId, '一名求助响应者拒绝了活动邀请，可查看邀请进度')
  }
  row.decision = decision
  row.repliedAt = ctx.now
  return result
}

function handle(ctx, action) {
  const { state, orgId, userId, now, payload: p } = ctx
  const n = state.notices.find((x) => x.orgId === orgId && x.id === p.id && x.kind === 'help')
  if (!n) fail('NOT_FOUND')
  if (action === 'convert') return convert(ctx, n)
  const mine = n.ownerId === userId
  const invites = n.helpInvites || []
  const row = invites.find((i) => i.userId === userId && response(n, i))
  if (!row && (!mine || action === 'reply')) fail('DENIED')
  const base = {
    mine, version: n.version, area: n.area, category: n.category, deadline: n.deadline,
    title: publicText(n, n.title), canConvert: false, canReply: false,
  }
  if (!n.convertedEventId) {
    const canConvert = n.state === 'open' && now < n.deadline
    const count = n.entries.filter((e) => !e.waiting && !e.inviteUntil && active(ctx, e.userId)).length
    return { ...base, canConvert, count, status: canConvert ? '约定活动' : '求助已结束' }
  }
  const event = state.notices.find((x) =>
    x.orgId === orgId && x.id === n.convertedEventId && x.kind === 'event' &&
    x.helpId === n.id && x.ownerId === n.ownerId
  )
  if (!event || (!mine && (n.state === 'hidden' || event.state === 'hidden'))) fail('NOT_FOUND')
  if (action === 'reply') return reply(ctx, n, event, row)
  // 不把完整需求、报名表、图片或集合点放进邀请。正式成员前往活动详情查看。
  const info = mine ? {
    status: '已转为活动',
    invited: invites.length,
    accepted: invites.filter((i) => i.decision === 'accept').length,
    declined: invites.filter((i) => i.decision === 'decline').length,
    withdrawn: invites.filter((i) => !i.decision && !response(n, i)).length,
  } : invitation(ctx, n, event, row)
  // 取消和结案会保留报名记录，结果页按当前场次状态展示。
  if (!live(event)) info.status = event.closedAt ? '活动已结案' : '活动已取消'
  return {
    ...base, ...info, eventId: event.id,
    title: publicText(event, base.title),
    event: {
      version: event.version,
      title: publicText(event, event.title),
      start: event.start, end: event.end, deadline: event.deadline,
      area: event.area, venue: publicText(event, event.venue || ''),
      capacity: event.capacity,
      remaining: Math.max(0, event.capacity - event.entries.filter(reserved).length),
      recruiting: live(event) && event.state === 'open' && now < event.deadline,
      conflict: !mine && conflict(state, event, userId),
      roles: event.roles.map((r) => publicText(event, r.name)),
    },
  }
}

const extensions = {}
for (const [action, fields] of Object.entries({
  detail: 'id',
  convert: 'id version draft',
  reply: 'id version decision role',
})) {
  extensions['help.' + action] = {
    fields, member: true, write: action !== 'detail', handle: (ctx) => handle(ctx, action),
  }
}
module.exports = { extensions }
