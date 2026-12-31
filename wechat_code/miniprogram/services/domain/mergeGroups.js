// 以发生变化的活动为中心。双场全部检查，多场在最相近的 12 个候选中穷举，最多 781 个多场组合。
const { match } = require('./mergeMatch')
const { evaluate, THRESHOLD } = require('./mergeSimilarity')
const MAX_PEERS = 12
const MAX_SOURCES = 5

function combinations(base, peers, allowed = () => true) {
  const pairs = [],
    groups = []
  const edges = new Map()
  // 资源可以由第三场补足，不能因为两场尚缺资源就提前剪掉整个分支。
  function edge(a, b) {
    if (
      a.ownerId === b.ownerId ||
      a.orgId !== b.orgId ||
      a.category !== b.category ||
      a.area !== b.area ||
      a.place.trim() !== b.place.trim() ||
      !allowed(a, b)
    )
      return null
    const start = Math.max(a.start, b.start)
    const end = Math.min(a.end, b.end)
    if (end - start < Math.max(a.minMinutes || 1, b.minMinutes || 1) * 60000) return null
    const result = evaluate(a, b, { start, end })
    return result && { ...result, shorter: Math.min(a.end - a.start, b.end - b.start) }
  }
  const neighbors = []
  for (const n of peers) {
    const score = edge(base, n)
    if (!score) continue
    const list = [base, n]
    const plan = match(list)
    if (plan) {
      const { shorter, ...recommendation } = score
      pairs.push({ list, plan, recommendation })
    }
    neighbors.push({ n, score })
  }
  const shortlist = neighbors
    .sort(
      (a, b) =>
        b.score.score - a.score.score ||
        b.score.minutes - a.score.minutes ||
        a.n.id.localeCompare(b.n.id)
    )
    .slice(0, MAX_PEERS)
  edges.set(base, new Map(shortlist.map(({ n, score }) => [n, score])))
  for (const [i, { n }] of shortlist.entries())
    edges.set(n, new Map(shortlist.slice(i + 1).map(({ n: other }) => [other, edge(n, other)])))

  function extend(list, start, links) {
    for (let i = start; i < shortlist.length; i++) {
      const n = shortlist[i].n
      const added = list.map((a) => edges.get(a).get(n))
      if (added.some((x) => !x)) continue
      const next = list.concat(n)
      const all = links.concat(added)
      if (next.length >= 3) {
        const plan = match(next)
        if (plan) {
          const recommendation = groupScore(all, plan)
          if (recommendation) groups.push({ list: next, plan, recommendation })
        }
      }
      if (next.length < MAX_SOURCES) extend(next, i + 1, all)
    }
  }
  if (shortlist.length >= 2) extend([base], 0, [])
  return { pairs, groups, limited: neighbors.length > MAX_PEERS }
}

// 只展示同一对的最低评分，时间分按整个组合的共同窗口重新计算。
function groupScore(links, plan) {
  const duration = plan.end - plan.start
  let weakest
  for (const link of links) {
    const time = Math.round((25 * duration) / link.shorter)
    const score = link.score - link.parts.time + time
    if (score < THRESHOLD) return null
    if (!weakest || score < weakest.score) weakest = { score, parts: { ...link.parts, time } }
  }
  return {
    ...weakest,
    topic: links.every((x) => x.topic === links[0].topic) ? links[0].topic : '',
    start: plan.start,
    end: plan.end,
    minutes: Math.floor(duration / 60000),
  }
}
module.exports = { combinations }
