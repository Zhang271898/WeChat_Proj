// 时段归个人和圈子所有。技能声明归单场岗位所有，既不授予报名名额，也不对外返回个人时段。
const { fail } = require('./identity')
const { publicText } = require('./location')

function check(ok, hint) {
  if (!ok) fail('INVALID', null, { hint })
}
const profile = (s, orgId, uid) =>
  (s.availability || []).find((a) => a.orgId === orgId && a.userId === uid)
function available(s, n, uid) {
  const a = profile(s, n.orgId, uid)
  return !a || !a.windows.length || a.windows.some((w) => w.start <= n.start && w.end >= n.end)
}
function qualified(n, uid, name) {
  if (n.mergedFrom && !name) return true
  if (!n.roles || !n.roles.length) return !name
  const r = n.roles.find((role) => role.name === name)
  return !!r && (!n.requireQualification || (n.roleChecks || []).some(
    (c) => c.userId === uid && c.role === name && c.skill === r.skill
  ))
}
function eligible(s, n, uid, role) {
  return available(s, n, uid) && qualified(n, uid, role)
}
function assertEligible(s, n, uid, role) {
  check(available(s, n, uid), '你的可用时段未覆盖整场活动，请先核对时段')
  check(qualified(n, uid, role), '请先在岗位页面确认当前岗位的技能要求')
}
const validTime = (v) => Number.isSafeInteger(v) && v > 0 && v <= 8640000000000000
function normalize(windows) {
  check(Array.isArray(windows), '请设置可用时段')
  const sorted = windows.map((w) => {
    check(w && validTime(w.start) && validTime(w.end) && w.start < w.end,
      '请检查时段，结束时间必须晚于开始时间')
    return { start: w.start, end: w.end }
  }).sort((a, b) => a.start - b.start)
  const result = []
  for (const w of sorted) {
    const last = result[result.length - 1]
    if (last && last.end >= w.start) last.end = Math.max(last.end, w.end)
    else result.push(w)
  }
  return result
}
function notify(ctx, n, recipientId, title) {
  ctx.services.notify({ recipientId, kind: 'event', targetId: 'position:' + n.id, title })
}
function releaseInvite(e) {
  delete e.inviteUntil
  delete e.vacancyId
}
function schedule(action, ctx) {
  const { state: s, userId, orgId, payload: p } = ctx
  const a = profile(s, orgId, userId)
  const version = a ? a.version : 0
  if (action === 'get') return {
    orgName: s.orgs.find((o) => o.orgId === orgId).name,
    windows: a ? a.windows : [], version,
  }
  if (p.version !== version) fail('STALE')
  const windows = normalize(p.windows)
  if (!s.availability) s.availability = []
  if (a) Object.assign(a, { windows, version: version + 1 })
  else s.availability.push({ orgId, userId, windows, version: 1 })
  // 正式报名仍由本人决定是否退出。撤回不再适用的补位邀请，交原候补队列顺延。
  for (const n of s.notices || []) {
    if (n.orgId !== orgId || n.kind !== 'event' || n.start <= ctx.now || available(s, n, userId)) continue
    const e = n.entries.find((x) => x.userId === userId && x.waiting && x.inviteUntil)
    if (!e) continue
    releaseInvite(e)
    n.version++
    notify(ctx, n, userId, '可用时段发生变化，已撤回本次补位邀请，保留候补登记')
  }
  return { version: version + 1 }
}

function roleByLabel(n, label) {
  const matches = n.roles.filter((r) => publicText(n, r.name) === label)
  check(matches.length === 1, '无法识别岗位，请重新选择')
  return matches[0]
}
// 仅展示当前报名对应的逐岗确认结果；不返回提交前的声明、个人时段或其他岗位资格。
function rosterChecks(s, n) {
  return n.entries.map((e) => {
    const person = s.profiles.find((p) => p.userId === e.userId)
    const hidden = s.hidden.some((h) => h.orgId === n.orgId && h.userId === e.userId)
    return {
      name: person && !hidden ? person.name : '同圈成员',
      role: e.role, waiting: !!e.waiting, qualified: qualified(n, e.userId, e.role),
    }
  })
}
function parseRoles(n, rows) {
  check(Array.isArray(rows) && rows.length <= 5, '最多设置 5 个岗位')
  const map = new Map()
  const roles = rows.map((r) => {
    check(r && typeof r.name === 'string' && r.name.trim() && r.name.length <= 16 &&
      typeof r.skill === 'string' && r.skill.length <= 60 &&
      Number.isInteger(r.minimum) && r.minimum >= 1,
    '请检查岗位名称、技能和最低人数')
    const name = r.name.trim()
    const previous = r.previous === undefined
      ? (n.roles.some((x) => x.name === name) ? name : '') : r.previous
    if (previous !== '') {
      check(n.roles.some((x) => x.name === previous) && !map.has(previous), '请核对变更前的岗位')
      map.set(previous, name)
    }
    return { name, minimum: r.minimum, skill: r.skill.trim() }
  })
  check(new Set(roles.map((r) => publicText(n, r.name))).size === roles.length, '岗位名称不能重复')
  check(roles.reduce((a, r) => a + r.minimum, 0) <= n.capacity, '岗位最低人数之和不能超过场次名额')
  return { map, roles }
}
function reconfirm(e) {
  delete e.confirmedAt
  e.reconfirm = true
}
function change(ctx, n) {
  const { payload: p, now } = ctx
  const { map, roles } = parseRoles(n, p.roles)
  const required = p.requireQualification === undefined ? !!n.requireQualification : p.requireQualification
  check(typeof required === 'boolean' && (!required || roles.length), '请先设置需要确认资格的岗位')
  const toggle = required !== !!n.requireQualification
  check(toggle || JSON.stringify(roles) !== JSON.stringify(n.roles), '岗位安排没有变化')
  if (p.fallback) check(roles.some((r) => r.name === p.fallback), '请核对转入岗位')
  for (const e of n.entries) {
    const original = n.roles.find((r) => r.name === e.role)
    const to = roles.length ? map.get(e.role) || p.fallback : ''
    check(!roles.length || to, '原岗位有报名，请明确安排转入岗位')
    const current = roles.find((r) => r.name === to)
    const affected = toggle || e.role !== to ||
      (original && current && (original.minimum !== current.minimum || original.skill !== current.skill))
    const withdrawn = e.waiting && e.inviteUntil
    if (withdrawn) releaseInvite(e)
    if (!affected && !withdrawn) continue
    e.role = to
    if (!e.waiting) reconfirm(e)
    notify(ctx, n, e.userId, e.waiting
      ? '活动岗位已调整，保留候补登记，请核对岗位并以最新邀请为准'
      : '活动岗位已调整，请核对新要求后重新确认参加，也可无责退出')
  }
  n.roleChange = {
    at: now, before: n.roles, after: roles,
    requireBefore: !!n.requireQualification, requireAfter: required,
  }
  n.roleChecks = toggle ? [] : (n.roleChecks || []).filter((c) =>
    roles.some((r) => r.name === c.role && r.skill === c.skill && map.get(c.role) === r.name))
  n.roles = roles
  n.requireQualification = required
  delete n.remindedAt
  n.version++
  return { id: n.id }
}
function switchRole(ctx, n, e) {
  const r = roleByLabel(n, ctx.payload.role)
  check(e.role !== r.name, '你已在这个岗位')
  assertEligible(ctx.state, n, e.userId, r.name)
  if (e.waiting) {
    // 改报其他岗位后按新申请时间排队，不能沿用原岗位的补位邀请。
    releaseInvite(e)
    n.entries.splice(n.entries.indexOf(e), 1)
    e.at = ctx.now
    n.entries.push(e)
  } else {
    const { checkSlot, roleFits } = require('./events')
    check(roleFits(n, r.name, e), '当前需保留必要岗位名额，暂时不能改报')
    checkSlot(ctx.state, n, e.userId)
    reconfirm(e)
  }
  e.role = r.name
  n.version++
  notify(ctx, n, n.ownerId, '有成员改报了其他岗位，请核对当前安排')
  return { id: n.id }
}
function handle(action, ctx) {
  if (action === 'get' || action === 'save') return schedule(action, ctx)
  const { state: s, orgId, userId, payload: p, now } = ctx
  const { visible, live } = require('./events')
  const n = s.notices.find((x) => x.orgId === orgId && x.id === p.id && x.kind === 'event')
  if (!n || !visible(ctx, n)) fail('NOT_FOUND')
  const host = n.ownerId === userId
  const me = n.entries.find((e) => e.userId === userId)
  if (n.state === 'hidden' && !host && !me) fail('NOT_FOUND')
  const before = live(n) && now < n.start && !n.entries.some((e) => e.attendance)
  const mutable = before && !n.mergeLock && !n.provisional && !n.mergedFrom &&
    n.state === 'open' && now < n.deadline
  const canQualify = !!(before && !host && n.requireQualification &&
    (me || (!n.mergeLock && n.state === 'open' && now < n.deadline)))
  if (action === 'detail') {
    const show = (text) => host ? text : publicText(n, text)
    const present = (r) => ({ name: show(r.name), skill: show(r.skill), minimum: r.minimum })
    const last = n.roleChange
    return {
      id: n.id, version: n.version, title: show(n.title), start: n.start, end: n.end,
      deadline: n.deadline, available: available(s, n, userId), host,
      canChange: host && mutable, canSwitch: !host && !!me && mutable && n.roles.length > 1,
      canQualify, requireQualification: !!n.requireQualification,
      checks: host && n.requireQualification ? rosterChecks(s, n) : [],
      role: me ? show(me.role) : '', reconfirm: !!(me && me.reconfirm),
      waiting: !!(me && me.waiting), capacity: n.capacity,
      unassigned: host ? n.entries.filter((e) => !e.role).length : 0,
      eligible: !!me && eligible(s, n, userId, me.role),
      canRespond: !!(me && before && !me.waiting && me.reconfirm),
      roles: n.roles.map((r) => ({
        ...present(r), qualified: qualified(n, userId, r.name),
        enrolled: n.entries.filter((e) => e.role === r.name).length,
      })),
      roleChange: last ? {
        at: last.at, requireBefore: last.requireBefore, requireAfter: last.requireAfter,
        before: last.before.map(present), after: last.after.map(present),
      } : null,
    }
  }
  if (p.version !== n.version) fail('STALE')
  if (action === 'change') {
    if (!host) fail('DENIED')
    check(mutable, '当前场次已锁定或截止，不能变更岗位')
    return change(ctx, n)
  }
  if (action === 'switch') {
    if (host || !me) fail('DENIED')
    check(mutable, '当前场次不能改报岗位')
    return switchRole(ctx, n, me)
  }
  check(canQualify, '当前无需或不能确认岗位资格')
  const r = roleByLabel(n, p.role)
  if (!qualified(n, userId, r.name)) {
    if (!n.roleChecks) n.roleChecks = []
    n.roleChecks.push({ userId, role: r.name, skill: r.skill, at: now })
  }
  return { id: n.id }
}
const extensions = {}
for (const [action, fields] of Object.entries({
  get: '', save: 'windows version', detail: 'id', qualify: 'id version role',
  change: 'id version roles requireQualification fallback', switch: 'id version role',
})) {
  extensions['position.' + action] = {
    member: true, fields, write: !['get', 'detail'].includes(action),
    handle: (ctx) => handle(action, ctx),
  }
}
module.exports = { extensions, available, eligible, assertEligible, qualified }
