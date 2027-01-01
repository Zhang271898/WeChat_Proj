const { formal, member } = require('./mergeMatch')
const { conflict } = require('./events')
const positions = require('./positions')

// 提议阶段只估计有机会参加的人数；最终转场仍按本人的意愿和新场确认判断。
function benefit(list, plan, minimum = plan.lower, entries = formal) {
  const people = new Map()
  const independent = new Set()
  const missing = (roles, rows) =>
    roles.reduce(
      (sum, r) => sum + Math.max(0, r.minimum - rows.filter((e) => e.role === r.name).length),
      0
    )
  let originalGap = 0,
    empty = 0,
    duplicates = 0
  for (const n of list) {
    const rows = entries(n)
    if (!rows.length) empty++
    originalGap += Math.max(0, n.minimum - rows.length)
    const enough = rows.length >= n.minimum && !missing(n.roles, rows)
    for (const e of rows) {
      if (enough) independent.add(e.userId)
      if (people.has(e.userId)) duplicates++
      else people.set(e.userId, e)
    }
  }
  const count = people.size
  const gap = Math.max(0, minimum - count)
  const excess = Math.max(0, count - plan.capacity)
  const roleGap = missing(plan.roles, [...people.values()])
  const ready = !gap && !roleGap && !excess && !duplicates
  return {
    minimum,
    count,
    gap,
    roleGap,
    excess,
    originalGap,
    duplicates,
    ready,
    empty,
    suggestedCapacity: Math.min(plan.capacity, Math.max(minimum, count)),
    // 不把降低门槛当作补进了新人。仅计原来人数或岗位不足、合办后有望参加的人。
    gain: ready ? count - independent.size : 0,
  }
}

// 组合内不重复遍历同一场的成员资格。正式报名本已检查日程，变更后再次排除冲突。
function eligible(s, proposed) {
  const cache = new Map()
  return (n) => {
    if (!cache.has(n))
      cache.set(
        n,
        formal(n).filter((e) => member(s, n.orgId, e.userId) && !conflict(s, n, e.userId) &&
          positions.eligible(s, n, e.userId, e.role) &&
          (!proposed || (positions.available(s, { ...proposed, orgId: n.orgId }, e.userId) &&
            !conflict(s, proposed, e.userId, [n.id]))))
      )
    return cache.get(n)
  }
}

function rank({ pairs, groups }, entries = formal) {
  for (const option of [...pairs, ...groups])
    option.benefit = benefit(option.list, option.plan, option.plan.lower, entries)
  // 先比较潜在新增参与人数，再比较缺口、协商成本和匹配度。
  const order = (a, b) =>
    b.benefit.gain - a.benefit.gain ||
    Number(b.benefit.ready) - Number(a.benefit.ready) ||
    a.benefit.roleGap - b.benefit.roleGap ||
    a.benefit.gap - b.benefit.gap ||
    a.list.length - b.list.length ||
    b.recommendation.score - a.recommendation.score ||
    b.recommendation.minutes - a.recommendation.minutes ||
    a.list
      .map((x) => x.id)
      .sort()
      .join(',')
      .localeCompare(
        b.list
          .map((x) => x.id)
          .sort()
          .join(',')
      )
  pairs.sort(order)
  // 多方需有实际人数收益，或仅多方可满足必要资源；避免为了凑场数拉入空场。
  const useful = groups.filter(
    ({ list, plan, benefit: b }) =>
      (b.gain > 0 && !b.empty) ||
      (plan.requires.length && !pairs.some((pair) => list.includes(pair.list[1])))
  )
  const best = [...pairs, ...useful].sort(order)[0]
  return { pairs, best }
}
module.exports = { benefit, eligible, rank }
