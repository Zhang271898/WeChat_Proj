// 双方先独立声明可协作的窗口、公开场馆。负责人选中方案后，在事务内重新生成并核对。
const { fail } = require('./identity')
const { open, terms, check, match, member } = require('./mergeMatch')
const { rule } = require('./mergeLifecycle')
const { publicText, readVenue } = require('./location')
const { areasFor } = require('./notices')
const { blocked, weights } = require('./feedback')
const { evaluate } = require('./mergeSimilarity')
const minute = 60000
// 编辑版本会记录个人排序距离的调整。只有双方约定变化才推进协商使用的 version。
const revision = (f) => f ? f.revision || f.version : 0

function inForce(s, n) {
  const f = n.flex
  if (!f || !f.enabled) return false
  const r = rule(s, n.orgId)
  return r && r.allowMerge && f.ruleVersion === r.ruleVersion && n.state === 'open' &&
    !n.cancelledAt && member(s, n.orgId, n.ownerId) && f.terms === terms(n)
}
// 对原场或圈子规则的修改会终止旧选择。即使原条件随后恢复，也需本人再次开启。
// 截止只停止新增建议，已达成的跨类别协作可继续履行。
function advance(s) {
  let changed = false
  for (const n of s.notices || []) {
    if (!n.flex || !n.flex.enabled || inForce(s, n)) continue
    n.flex = { version: revision(n.flex) + 1, enabled: false }
    changed = true
  }
  return changed
}
function owned(ctx, noticeId) {
  const { state: s, userId, orgId, now } = ctx
  const n = (s.notices || []).find((x) => x.id === noticeId && x.orgId === orgId)
  if (!n) fail('NOT_FOUND')
  if (n.ownerId !== userId) fail('DENIED')
  check(rule(s, orgId).allowMerge && open(s, n, now), '当前圈子或活动暂不可合办，请核对规则与报名截止时间')
  return n
}
function normalizeWindows(windows, n) {
  check(Array.isArray(windows) && windows.length && windows.length <= 4, '请设置 1 至 4 个时段')
  const rows = windows.map((w) => {
    check(w && Number.isSafeInteger(w.start) && Number.isSafeInteger(w.end) &&
      w.start >= n.deadline && w.end <= 8640000000000000 &&
      w.end - w.start >= (n.minMinutes || 1) * minute && w.end - w.start <= 1440 * minute,
    '时段须在报名截止后，满足本场最短时长且不超过 24 小时')
    return { start: w.start, end: w.end }
  }).sort((a, b) => a.start - b.start)
  check(rows.every((w, i) => !i || w.start >= rows[i - 1].end), '备选时段不能重叠')
  return rows
}
function normalizeVenues(venues, n, areas) {
  check(Array.isArray(venues) && venues.length && venues.length <= 4, '请设置 1 至 4 个公开场馆')
  const seen = new Set()
  return venues.map((v) => {
    check(v && areas.includes(v.area), '请选择圈内区域')
    check(typeof v.venue === 'string' && v.venue.trim(), '请填写公开场馆名称')
    const venue = readVenue(v.venue, n.place, n)
    const key = JSON.stringify([v.area, venue])
    check(!seen.has(key), '同一区域的场馆请勿重复添加')
    seen.add(key)
    const distance = v.distance == null ? null : v.distance
    check(distance === null || (Number.isFinite(distance) && distance >= 0 &&
      distance <= 20040 && Number.isInteger(distance * 10)), '距离请填 0 至 20040 公里，最多一位小数')
    return { area: v.area, venue, distance }
  })
}
function sameTerms(a, b) {
  if (!a.enabled || !b.enabled) return !a.enabled && !b.enabled
  return a.support === b.support && a.windows.length === b.windows.length &&
    a.windows.every((w) => b.windows.some((v) => w.start === v.start && w.end === v.end)) &&
    a.venues.length === b.venues.length &&
    a.venues.every((v) => b.venues.some((u) => v.area === u.area && v.venue === u.venue.trim()))
}
function save(ctx, n, areas) {
  const { state: s, payload: p } = ctx
  const version = revision(n.flex)
  if (version !== p.version || n.version !== p.noticeVersion) fail('STALE')
  check(typeof p.enabled === 'boolean' && (p.support === undefined || typeof p.support === 'boolean'),
    '请核对协作开关')
  const settings = { version: version + 1, enabled: p.enabled }
  if (p.enabled) Object.assign(settings, {
    terms: terms(n), ruleVersion: rule(s, n.orgId).ruleVersion, support: !!p.support,
    windows: normalizeWindows(p.windows, n), venues: normalizeVenues(p.venues, n, areas),
  })
  if (n.flex && (!n.flex.enabled || inForce(s, n)) && sameTerms(n.flex, settings)) {
    // 对换输入顺序不改变原有候选编号，避免已同意的资源协作因重新保存失效。
    if (settings.enabled) {
      const venues = n.flex.venues.map((v) =>
        settings.venues.find((u) => v.area === u.area && v.venue === u.venue))
      if (venues.some((v, i) => v.distance !== n.flex.venues[i].distance)) {
        n.flex.venues = venues
        n.flex.revision = version + 1
      }
    }
  } else n.flex = settings
  return { version: revision(n.flex), enabled: settings.enabled }
}

const safe = (a, b, word) => publicText(a, word) === word && publicText(b, word) === word
function resourcesFor(a, b) {
  const tokens = (str) => (str || '').split('、').filter(Boolean)
  const shared = (x, y) => tokens(x.requires).filter((t) => tokens(y.provides).includes(t))
  return [...new Set([...shared(a, b), ...shared(b, a)])].filter((t) => safe(a, b, t))
}
function choices(ctx, base, peer) {
  const { state: s, now } = ctx
  if (!peer || peer.ownerId === base.ownerId || peer.orgId !== base.orgId ||
      !open(s, peer, now) || !inForce(s, peer) || !inForce(s, base)) return []
  const support = base.category !== peer.category
  const list = [base, peer]
  const resources = resourcesFor(base, peer)
  if (support) {
    if (!base.flex.support || !peer.flex.support || !resources.length || blocked(s, list) ||
      (s.supports || []).some((m) => m.orgId === base.orgId && ['pending', 'agreed'].includes(m.state) &&
        list.every((n) => m.sources.some((x) => x.noticeId === n.id)))) return []
  } else if (s.merges && require('./merges').repeated(s, list, true)) return []
  else if (!s.merges && blocked(s, list)) return []
  const rows = []
  const min = Math.max(base.minMinutes || 1, peer.minMinutes || 1)
  for (const [i, a] of base.flex.windows.entries()) {
    for (const [j, b] of peer.flex.windows.entries()) {
      const start = Math.max(a.start, b.start), end = Math.min(a.end, b.end)
      if (end - start < min * minute) continue
      for (const [k, { area, venue, distance }] of base.flex.venues.entries()) {
        if (!peer.flex.venues.some((v) => v.area === area && v.venue === venue) ||
            !safe(base, peer, area) || !safe(base, peer, venue)) continue
        const virtual = list.map((n) => ({ ...n, area, place: venue, start, end }))
        const plan = support ? null : match(virtual)
        if (!support && !plan) continue
        // 不用名单、标题、详细地址、资源原文或对方距离生成候选凭证。
        const optionId = [base.id, peer.id, base.flex.version, peer.flex.version, i, j, k].join('.')
        rows.push({ base, peer, plan, kind: support ? 'support' : 'merge', resources,
          area, venue, distance, start, end, optionId })
      }
    }
  }
  return rows
}
// 时间、距离、互补和主题仅用于本人的列表排序，不能更改资格、容量或合办门槛。
function summarize(row, w) {
  const { base, peer, area, venue, distance, start, end, kind, resources, optionId } = row
  const minutes = Math.floor((end - start) / minute)
  const topic = kind === 'merge' && evaluate(
    { ...base, start, end }, { ...peer, start, end }, { start, end }
  )
  const parts = {
    time: Math.min(1, (end - start) / Math.max(base.end - base.start, peer.end - peer.start)),
    place: distance == null ? 0 : 1 / (1 + distance),
    resource: Math.min(1, resources.length / 2),
    topic: topic ? topic.parts.content / 30 : 0,
  }
  const score = Object.keys(parts).reduce((sum, key) => sum + w[key] * parts[key], 0)
  return { peerId: peer.id, category: peer.category, kind, optionId, area, venue, distance,
    start, end, minutes, resources, similar: !!topic, score }
}
function resolve(ctx, noticeId, peerId, optionId) {
  const base = owned(ctx, noticeId)
  const peer = ctx.state.notices.find((n) => n.id === peerId && n.orgId === ctx.orgId)
  const option = choices(ctx, base, peer).find((r) => r.optionId === optionId)
  if (!option) fail('STALE')
  return option
}
function handle(action, ctx) {
  const { state: s, orgId, userId } = ctx
  const n = owned(ctx, ctx.payload.noticeId)
  const areas = [...new Set(areasFor(s.orgs.find((o) => o.orgId === orgId)))]
  if (action === 'save') return save(ctx, n, areas)
  const enabled = !!inForce(s, n)
  if (action === 'get') return {
    version: revision(n.flex), noticeVersion: n.version,
    title: publicText(n, n.title), areas, area: n.area, venue: publicText(n, n.venue || ''),
    start: n.start, end: n.end, deadline: n.deadline, minMinutes: n.minMinutes || 1,
    requires: publicText(n, n.requires || ''), provides: publicText(n, n.provides || ''),
    enabled, support: enabled && n.flex.support,
    windows: enabled ? n.flex.windows : [], venues: enabled ? n.flex.venues : [],
  }
  const w = weights(s, orgId, userId)
  const options = enabled ? s.notices.flatMap((peer) => choices(ctx, n, peer))
    .map((row) => summarize(row, w))
    .sort((a, b) => b.score - a.score || a.start - b.start || a.optionId.localeCompare(b.optionId)) : []
  return { options, weights: w }
}

const extensions = {}
for (const [action, fields] of Object.entries({
  get: 'noticeId', options: 'noticeId',
  save: 'noticeId version noticeVersion enabled support venues windows',
})) {
  extensions['flex.' + action] = {
    fields, member: true, write: action === 'save', handle: (ctx) => handle(action, ctx),
  }
}
module.exports = { extensions, advance, resolve, sameTerms }
