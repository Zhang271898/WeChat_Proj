// 常规合办按集合点匹配。灵活方案只在双方已选同一场馆时用共同窗口和场馆校验副本。
const { fail } = require('./identity')
const check = (ok, hint) => {
  if (!ok) fail('INVALID', null, { hint })
}
const member = (s, orgId, uid) =>
  s.members.some((m) => m.orgId === orgId && m.userId === uid && m.status === 'active')
const formal = (n) => n.entries.filter((e) => !e.waiting && !e.reconfirm)
const open = (s, n, now) =>
  n &&
  n.kind === 'event' &&
  n.state === 'open' &&
  n.merge === true &&
  !n.closedAt &&
  !n.cancelledAt &&
  !n.mergeLock &&
  now < n.deadline &&
  now < n.start &&
  member(s, n.orgId, n.ownerId) &&
  !n.entries.some((e) => e.attendance)
const roleFloor = (roles) => roles.reduce((v, r) => v + r.minimum, 0)
const terms = (n) =>
  JSON.stringify([
    n.orgId,
    n.ownerId,
    n.kind,
    n.category,
    n.title,
    n.description,
    n.reward,
    n.images,
    n.area,
    n.place,
    n.deadline,
    n.start,
    n.end,
    n.minimum,
    n.capacity,
    n.roles,
    n.merge,
    n.ruleVersion,
    n.waitlist,
    n.venueLimit,
    n.minMinutes,
    n.requires,
    n.provides,
    // 无圈内场地时保持旧版协议快照不变，避免旧存档的进行中合办失效。
    ...(n.venue ? [n.venue] : []),
    ...(n.requireQualification ? [true] : []),
  ])
function tokens(value) {
  check(value == null || (typeof value === 'string' && value.length <= 120), '资源清单最多 120 字')
  return [
    ...new Set(
      (value || '')
        .split(/[,，、\n]/)
        .map((t) => t.trim())
        .filter(Boolean)
    ),
  ]
}
function constraints(d) {
  const venueLimit = d.venueLimit == null ? 0 : d.venueLimit
  const minMinutes = d.minMinutes == null ? 1 : d.minMinutes
  check(
    Number.isSafeInteger(venueLimit) &&
      venueLimit >= 0 &&
      venueLimit <= 999 &&
      (!venueLimit || venueLimit >= d.capacity),
    '场地人数上限不能小于本场名额，最多 999 人'
  )
  check(
    Number.isSafeInteger(minMinutes) && minMinutes > 0 && minMinutes * 60000 <= d.end - d.start,
    '最短时长须为正整数，不能超过活动时长'
  )
  return {
    venueLimit,
    minMinutes,
    requires: tokens(d.requires).join('、'),
    provides: tokens(d.provides).join('、'),
  }
}
function match(list) {
  const first = list[0]
  if (
    list.some(
      (n) =>
        n.orgId !== first.orgId ||
        n.category !== first.category ||
        n.area !== first.area ||
        n.place.trim() !== first.place.trim()
    )
  )
    return null
  const start = Math.max(...list.map((n) => n.start)),
    end = Math.min(...list.map((n) => n.end))
  const minMinutes = Math.max(...list.map((n) => n.minMinutes || 1))
  if (end - start < minMinutes * 60000) return null
  const requires = [...new Set(list.flatMap((n) => tokens(n.requires)))]
  const provides = [...new Set(list.flatMap((n) => tokens(n.provides)))]
  if (requires.some((t) => !provides.includes(t))) return null
  const jobs = new Map()
  for (const n of list)
    for (const r of n.roles) {
      const prior = jobs.get(r.name)
      // 两个同名岗位的必需技能不同，不能当成可互换的人手。
      if (prior && prior.skill !== r.skill) return null
      if (prior) prior.minimum += r.minimum
      else jobs.set(r.name, { ...r })
    }
  const roles = [...jobs.values()]
  const lower = Math.max(roleFloor(roles), ...list.map((n) => n.minimum))
  const venueLimit = Math.min(...list.map((n) => n.venueLimit || Infinity))
  const capacity = Math.min(
    999,
    venueLimit,
    list.reduce((sum, n) => sum + n.capacity, 0)
  )
  if (capacity < lower || roles.length > 5) return null
  const minimum = Math.max(
    lower,
    Math.min(
      capacity,
      list.reduce((v, n) => v + n.minimum, 0)
    )
  )
  return {
    start,
    end,
    minMinutes,
    requires,
    provides,
    roles,
    lower,
    minimum,
    capacity,
    venueLimit: Number.isFinite(venueLimit) ? venueLimit : 0,
  }
}
function reasons(list, plan, showGap = true) {
  const people = new Map()
  for (const n of list)
    for (const e of formal(n)) if (!people.has(e.userId)) people.set(e.userId, e)
  const distinct = people.size
  const gap = Math.max(0, plan.minimum - distinct)
  const oldGap = list.reduce((sum, n) => sum + Math.max(0, n.minimum - formal(n).length), 0)
  // 调低最低人数本身不会产生补位人手，补缺量还受其他场次富余人数限制。
  const surplus = list.reduce((sum, n) => sum + Math.max(0, formal(n).length - n.minimum), 0)
  const filled = Math.min(surplus, Math.max(0, oldGap - gap))
  const overlapMinutes = Math.floor((plan.end - plan.start) / 60000)
  const roles = plan.roles.map((r) => ({
    ...r,
    gap: Math.max(0, r.minimum - [...people.values()].filter((e) => e.role === r.name).length),
  }))
  const reasons = [(plan.flex ? '共同备选场馆' : '同一地点') + ' · 共同可用时段重合 ' + overlapMinutes + ' 分钟']
  if (showGap)
    reasons.push(
      (plan.planId ? '按方案最低人数计算，' : '按建议最低人数计算，') +
        (gap ? '原场报名仍缺 ' + gap + ' 人' : '原场报名合计已达标') +
        (filled ? '，可补齐 ' + filled + ' 个缺额' : '')
    )
  for (const r of roles) if (r.gap) reasons.push(r.name + ' 还缺 ' + r.gap + ' 人')
  if (plan.requires.length) reasons.push('可提供所需资源 · ' + plan.requires.join('、'))
  reasons.push(
    plan.venueLimit ? '已填场地上限 ' + plan.venueLimit + ' 人' : '场地容量待核对，提交方案时请填写'
  )
  return { roles, distinct, gap, filled, overlapMinutes, reasons }
}
module.exports = { check, member, open, formal, terms, roleFloor, match, reasons, constraints }
