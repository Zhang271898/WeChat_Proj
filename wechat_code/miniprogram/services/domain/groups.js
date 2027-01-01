// 活动群只保存群内数据。每次读写都从本圈仍有效的场次和报名凭证重新核实成员。
const { fail } = require('./identity')
const { publicText } = require('./location')

const check = (ok, hint) => {
  if (!ok) fail('INVALID', null, { hint })
}
const available = (n) =>
  n.kind === 'event' && n.state === 'open' && !n.cancelledAt && !n.provisional
const eligible = (n, uid) =>
  available(n) && (n.ownerId === uid ||
    n.entries.some((e) => e.userId === uid && !e.waiting && !e.inviteUntil))
const active = (s, orgId, uid) =>
  s.members.some((m) => m.orgId === orgId && m.userId === uid && m.status === 'active')
const groupFor = (s, orgId, groupId) =>
  (s.groups || []).find((g) => g.orgId === orgId && g.id === groupId)
const related = (g, n) =>
  n.orgId === g.orgId && (n.id === g.noticeId || n.groupId === g.id)
const groupOf = (s, n) => (s.groups || []).find((g) => related(g, n))

function canAccessGroup(s, orgId, uid, groupId) {
  const g = groupFor(s, orgId, groupId)
  return !!g && !g.departed.includes(uid) && active(s, orgId, uid) &&
    s.notices.some((n) => related(g, n) && eligible(n, uid))
}
// 仅处理本次返回的通知。原消息不变，临时失去权限的成员恢复后仍可使用原入口。
function protectInbox(s, orgId, uid, items) {
  for (const item of items) {
    if (!item.targetId || !item.targetId.startsWith('group:')) continue
    if (!canAccessGroup(s, orgId, uid, item.targetId.slice(6))) {
      item.targetId = ''
      item.title = '活动群通知 · 当前无法进入该群'
    }
  }
}
function canOpenGroup(s, orgId, uid, n) {
  if (!n || n.orgId !== orgId || !eligible(n, uid) || !active(s, orgId, uid)) return false
  const g = groupOf(s, n)
  return g ? !g.departed.includes(uid) : !n.groupId
}

function roster(s, g, events) {
  const users = new Set()
  for (const n of events) {
    users.add(n.ownerId)
    for (const e of n.entries) if (!e.waiting && !e.inviteUntil) users.add(e.userId)
  }
  return [...users].filter((uid) => !g.departed.includes(uid) && active(s, g.orgId, uid))
}
function name(s, g, uid) {
  const profile = s.profiles.find((u) => u.userId === uid)
  return profile && !s.hidden.some((h) => h.orgId === g.orgId && h.userId === uid)
    ? profile.name : '同圈成员'
}
// 补招提醒仅本人和发送者能见，不参与其他群成员的未读计数。
const visible = (m, uid) => !m.to || m.to === uid || m.from === uid
function preview(g, uid, title) {
  const cursor = g.reads.find((r) => r.userId === uid)
  let unread = 0
  for (let i = cursor ? cursor.next : 0; i < g.messages.length; i++) {
    const m = g.messages[i]
    if (m.from !== uid && visible(m, uid)) unread++
  }
  return { groupId: g.id, title, unread, host: g.ownerId === uid }
}
function post(ctx, g, message, recipients, title) {
  const { userId, now, services, id } = ctx
  const item = { id: id(), at: now, from: userId, ...message }
  g.messages.push(item)
  for (const recipientId of recipients) {
    if (recipientId !== userId)
      services.notify({ recipientId, kind: 'event', targetId: 'group:' + g.id, title })
  }
  return { messageId: item.id }
}

function openings(n, now) {
  const { reserved } = require('./events')
  return !n.mergeLock && !n.closedAt && now < n.deadline && now < n.start
    ? Math.max(0, n.capacity - n.entries.filter(reserved).length)
    : 0
}
const canRepeat = (n, uid) => n.ownerId === uid && !n.mergeLock
// 原场在确认截止或转场结算后可能收回、恢复资格，页面需及时重新读取。
function nextRefresh(ctx, events, next = 0) {
  const consider = (time) => {
    if (time > ctx.now && (!next || time < next)) next = time
  }
  for (const n of events) {
    if (!available(n) || n.closedAt) continue
    consider(n.deadline)
    consider(n.start)
    if (n.mergeLock) {
      const m = (ctx.state.merges || []).find((x) => x.orgId === ctx.orgId && x.id === n.mergeLock)
      if (m) consider(m.expiresAt)
    }
  }
  return next
}

// 明确列出可复用的字段，旧时间、集合点、图片、受托身份、名单和核验结果一律不带出。
function copyDraft(n, clean) {
  return {
    kind: 'event', category: n.category, area: n.area, venue: clean(n.venue || ''), place: '',
    title: clean(n.title), description: clean(n.description), reward: clean(n.reward),
    minimum: n.minimum, capacity: n.capacity, waitlist: n.waitlist, images: [],
    requireQualification: !!n.requireQualification,
    roles: n.roles.map((r) => ({ name: clean(r.name), minimum: r.minimum, skill: clean(r.skill) })),
    merge: false, publicSummary: false,
  }
}
function repeat(ctx, g, members, clean) {
  const { draft } = ctx.payload
  check(draft && typeof draft === 'object' && Array.isArray(draft.roles), '请核对复办草稿')
  const text = (v) => typeof v === 'string' ? clean(v) : v
  // 共用活动创建和时段检查。延迟加载以避免公共活动服务注册时的循环依赖。
  const n = require('./notices').createEvent(ctx, {
    ...draft, kind: 'event', images: [], merge: false, publicSummary: false,
    title: text(draft.title), description: text(draft.description), reward: text(draft.reward),
    venue: text(draft.venue),
    roles: draft.roles.map((r) => r && { ...r, name: text(r.name), skill: text(r.skill) }),
  }, { groupId: g.id })
  post(ctx, g, { kind: 'repeat', noticeId: n.id, text: '群内复办已发布，请查看新场并重新报名。' },
    members, '活动群有新场次，请查看并自主报名')
  return { id: n.id }
}

function handle(action, ctx) {
  const { state: s, orgId, userId, now, payload: p } = ctx
  if (action === 'list') {
    const items = []
    let refreshAt = 0
    for (const group of s.groups || []) {
      if (!canAccessGroup(s, orgId, userId, group.id)) continue
      const events = s.notices.filter((n) => related(group, n))
      refreshAt = nextRefresh(ctx, events, refreshAt)
      const root = events.find((n) => n.id === group.noticeId && available(n))
      const title = root ? events.reduce((v, n) => publicText(n, v), root.title) : '活动群'
      items.push(preview(group, userId, title))
    }
    return { items, refreshAt }
  }
  if (action === 'open') {
    const n = s.notices.find((x) => x.orgId === orgId && x.id === p.noticeId)
    if (!n) fail('NOT_FOUND')
    if (!canOpenGroup(s, orgId, userId, n)) fail('DENIED')
    const existing = groupOf(s, n)
    if (existing) return { groupId: existing.id }
    const groupId = ctx.id()
    if (!s.groups) s.groups = []
    s.groups.unshift({
      id: groupId, orgId, noticeId: n.id, ownerId: n.ownerId, createdAt: now,
      departed: [], messages: [], reads: [],
    })
    return { groupId }
  }

  const g = groupFor(s, orgId, p.groupId)
  if (!g) fail('NOT_FOUND')
  if (!canAccessGroup(s, orgId, userId, g.id)) fail('DENIED')
  if (action === 'leave') {
    g.departed.push(userId)
    return { groupId: g.id }
  }
  if (action === 'read') {
    const index = g.messages.findIndex((m) => m.id === p.messageId && visible(m, userId))
    if (index < 0) fail('NOT_FOUND')
    const cursor = g.reads.find((r) => r.userId === userId)
    if (!cursor) g.reads.push({ userId, next: index + 1 })
    else cursor.next = Math.max(cursor.next, index + 1)
    return { groupId: g.id }
  }
  const all = s.notices.filter((n) => related(g, n))
  // 复办后老群成员未必报名了新场。群聊一律过滤各次场地和历史集合点。
  const clean = (value) => all.reduce((v, n) => publicText(n, v), value)
  const events = all.filter(available)
  const members = roster(s, g, events)
  const host = g.ownerId === userId
  if (action === 'detail') {
    const root = events.find((n) => n.id === g.noticeId)
    const profiles = members.map((uid) => ({
      userId: uid, name: clean(name(s, g, uid)), host: uid === g.ownerId, me: uid === userId,
    }))
    return {
      ...preview(g, userId, root ? clean(root.title) : '活动群'),
      refreshAt: nextRefresh(ctx, events),
      members: profiles,
      events: events.map((n) => {
        const seats = openings(n, now)
        return {
          id: n.id, title: clean(n.title), start: n.start, seats, closed: !!n.closedAt,
          canRepeat: host && canRepeat(n, userId),
          candidates: host && n.ownerId === userId && seats
            ? profiles.filter((u) => !u.me && !n.entries.some((e) => e.userId === u.userId))
            : [],
        }
      }),
      messages: g.messages.filter((m) => visible(m, userId)).map((m) => ({
        id: m.id, kind: m.kind, at: m.at, mine: m.from === userId,
        sender: clean(name(s, g, m.from)), text: clean(m.text),
        noticeId: events.some((n) => n.id === m.noticeId) ? m.noticeId : '',
      })),
    }
  }
  if (action === 'send') {
    check(typeof p.text === 'string' && p.text.trim() && p.text.length <= 300, '请输入 1 至 300 字')
    check(p.announcement === undefined || typeof p.announcement === 'boolean', '请选择消息类型')
    if (p.announcement && !host) fail('DENIED')
    const kind = p.announcement ? 'announcement' : 'text'
    return post(ctx, g, { kind, text: clean(p.text.trim()) },
      p.announcement ? members : [], '活动群有新通知，请进入群内查看')
  }
  if (!host) fail('DENIED')
  const n = events.find((x) => x.id === p.noticeId)
  if (!n) fail('NOT_FOUND')
  if (n.ownerId !== userId) fail('DENIED')
  if (action === 'recruit') {
    check(openings(n, now) > 0, '该场暂无可补招名额')
    check(members.includes(p.userId) && p.userId !== userId, '请指定其他有效群成员')
    check(!n.entries.some((e) => e.userId === p.userId), '该成员已报名或登记候补')
    return post(ctx, g, {
      kind: 'recruit', to: p.userId, noticeId: n.id, text: '群内定向补招，请查看场次并自主报名。',
    }, [p.userId], '收到活动群的补招邀请，请自主报名')
  }
  check(canRepeat(n, userId), '合办确认期间不能复办')
  if (action === 'draft') return { draft: copyDraft(n, clean) }
  return repeat(ctx, g, members, clean)
}

const extensions = {}
for (const [action, fields] of Object.entries({
  list: '', open: 'noticeId', detail: 'groupId', leave: 'groupId',
  send: 'groupId text announcement', read: 'groupId messageId',
  recruit: 'groupId noticeId userId', draft: 'groupId noticeId', repeat: 'groupId noticeId draft',
})) {
  extensions['group.' + action] = {
    member: true, fields, write: !['list', 'detail', 'draft'].includes(action),
    handle: (ctx) => handle(action, ctx),
  }
}
module.exports = { extensions, canAccessGroup, canOpenGroup, protectInbox }
