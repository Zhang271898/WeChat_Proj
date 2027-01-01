// C2 正式预测只用有效确认和同圈同类汇总，不写报名、候补或履约结果。
const { fail } = require('./identity')
const { categories } = require('./notices')
const { history } = require('./mergeRisk')
const { publicText } = require('./location')
const leadMinutes = 30
const cutoff = (n) => n.start - leadMinutes * 60000
const cancelled = (n) => n.cancelledAt || n.state === 'cancelled'
const locked = (n) => n.mergeLock || n.provisional
const key = (n) => JSON.stringify([n.orgId, n.id])
const rounded = (v) => Math.round(v * 10) / 10
const currentRows = (s) => new Map((s.forecasts || []).filter((r) => !r.supersededAt)
  .map((r) => [key(r), r]))

function gaps(n, entries) {
  const roles = n.roles.map((r) => {
    const count = entries.filter((e) => e.role === r.name).length
    return { name: publicText(n, r.name), minimum: r.minimum, count, gap: Math.max(0, r.minimum - count) }
  })
  const gap = Math.max(0, n.minimum - entries.length)
  return { minimum: n.minimum, gap, roles, roleGap: roles.reduce((sum, r) => sum + r.gap, 0) }
}

// 内部对照只返回整场人数是否不足。岗位证据限原场有效报名，不把其他职责的表现混入。
function trialShort(s, n, at, confirmed, groupRate) {
  const historyByMember = new Map(confirmed.map((e) => [
    e.userId, { role: e.role || '', samples: 0, weight: 0, present: 0 },
  ]))
  history(s, n.orgId, n.category, at, (r, weight, prior) => {
    const h = historyByMember.get(r.userId)
    if (!h) return
    const entry = (prior.entries || []).find((e) => e.userId === r.userId)
    if (h.role || (prior.roles && prior.roles.length) || (entry && entry.role)) {
      if (!entry || !entry.confirmedAt || entry.confirmedAt > prior.closedAt || entry.waiting || entry.reconfirm ||
          !h.role || entry.role !== h.role ||
          !(prior.roles || []).some((role) => role.name === h.role)) return
    }
    h.samples++
    h.weight += weight
    if (r.result === 'present') h.present += weight
  })
  // 不足三场直接使用群体值，其余按六条等权群体记录作为先验向群体收缩。
  let total = 0
  for (const h of historyByMember.values())
    total += h.samples < 3 ? groupRate : (h.present + 6 * groupRate) / (h.weight + 6)
  return total < n.minimum - 1e-8
}

function estimate(s, n, at, frozen) {
  const active = new Set(s.members.filter((m) => m.orgId === n.orgId && m.status === 'active')
    .map((m) => m.userId))
  const confirmed = []
  for (const e of n.entries) {
    if (!e.waiting && !e.inviteUntil && !e.reconfirm && e.confirmedAt > 0 && e.confirmedAt <= at &&
        active.delete(e.userId)) confirmed.push(e)
  }
  const counts = gaps(n, confirmed)
  const info = history(s, n.orgId, n.category, at)
  if (frozen && info && confirmed.length >= 3)
    frozen.trialShort = trialShort(s, n, at, confirmed, info.rate)
  const expected = info ? info.rate * confirmed.length : null
  const short = info ? expected < n.minimum - 1e-8 : counts.gap > 0
  return {
    ...counts, confirmed: confirmed.length, short, risk: short || counts.roleGap > 0,
    rate: info ? rounded(100 * info.rate) : null,
    samples: info ? info.samples : null,
    events: info ? info.events : null,
    expected: info ? rounded(expected) : null,
  }
}

function revised(old, n) {
  if (!old) return false
  const fields = ['kind', 'category', 'start', 'end', 'minimum', 'capacity', 'place', 'area']
  return fields.some((k) => old[k] !== n[k]) || (old.venue || '') !== (n.venue || '') ||
    !!old.requireQualification !== !!n.requireQualification ||
    JSON.stringify(old.roles) !== JSON.stringify(n.roles)
}

// 每次请求在到期清退、转场、履约更正和本次操作之前调用，成功写入后再核对新安排。
// 两次本机请求之间没有其他事务；跨时点时只读上一笔提交的状态，并按固定时点截断。
// 初见已过时点、合办预留中或事后变更的场次不回填。旧快照保留但不再用于新安排。
function advance(s, { now }, previous) {
  if (!s.notices) return false
  const rows = currentRows(s)
  const before = new Map(((previous && previous.notices) || []).map((n) => [key(n), n]))
  let changed = false
  for (const n of s.notices) {
    const k = key(n)
    const at = cutoff(n)
    let row = rows.get(k)
    if (row && (at !== row.at || revised(before.get(k), n))) {
      if (row.snapshot) row.supersededAt = now
      else s.forecasts = s.forecasts.filter((r) => r !== row)
      rows.delete(k)
      row = null
      changed = true
    }
    if (n.kind !== 'event' || cancelled(n) || n.closedAt || !Number.isSafeInteger(at)) continue
    if (!row && !n.provisional) {
      row = { id: n.id, orgId: n.orgId, at, observedAt: now }
      // 记下错过的时点，以免本机时钟回退后回填。时点恰逢修改时，以操作前的安排为准。
      if (now > at || (previous && now === at)) row.missed = true
      if (!s.forecasts) s.forecasts = []
      s.forecasts.push(row)
      rows.set(k, row)
      changed = true
    }
    if (!row || now < at || row.snapshot || row.missed) continue
    if (locked(n) || !Number.isSafeInteger(row.observedAt) || row.observedAt > at ||
        n.createdAt > at || n.entries.some((e) => e.attendance))
      row.missed = true
    else row.snapshot = estimate(s, n, at, row)
    changed = true
  }
  return changed
}

// 结案结果每次重新核对：申诉期间暂停整场复验，更正只影响真实结果，不改预测。
function evaluate(s, n, now, row) {
  if (cancelled(n)) return { phase: 'cancelled' }
  if (locked(n)) return { phase: 'locked' }
  if (row && row.missed) return { phase: 'missed' }
  if (!row || !row.snapshot || row.at !== cutoff(n) || row.at > now)
    return { phase: !n.closedAt && now < cutoff(n) ? 'tracking' : 'missed' }
  if (!n.closedAt || n.closedAt > now) return { phase: 'frozen' }
  const sameEvent = (r) => r.orgId === n.orgId && r.eventId === n.id
  if ((s.appeals || []).some((a) => sameEvent(a) && a.status === 'pending')) return { phase: 'pending' }
  const missing = { phase: 'incomplete' }
  const results = new Map()
  for (const r of s.fulfillments || []) {
    if (!sameEvent(r) || r.role !== 'member') continue
    if (!r.userId || r.category !== n.category || r.closedAt !== n.closedAt ||
        !['present', 'absent'].includes(r.result) ||
        (results.has(r.userId) && results.get(r.userId) !== r.result)) return missing
    results.set(r.userId, r.result)
  }
  const confirmed = n.entries.filter((e) => !e.waiting && !e.reconfirm && e.confirmedAt)
  const present = []
  if (!confirmed.length) return missing
  for (const e of confirmed) {
    if (!results.has(e.userId) || (n.roles.length && !n.roles.some((r) => r.name === e.role))) return missing
    if (results.get(e.userId) === 'present') present.push(e)
    results.delete(e.userId)
  }
  if (results.size) return missing
  const counts = gaps(n, present)
  return {
    phase: 'closed',
    actual: { ...counts, present: present.length, short: !!counts.gap, risk: !!(counts.gap || counts.roleGap) },
  }
}

function detail({ state: s, orgId, payload, userId, now }) {
  const n = (s.notices || []).find((item) =>
    item.orgId === orgId && item.kind === 'event' && item.id === payload.id)
  if (!n || n.ownerId !== userId) fail('NOT_FOUND')
  const row = currentRows(s).get(key(n))
  const { phase, actual } = evaluate(s, n, now, row)
  return {
    demo: true, title: publicText(n, n.title), category: n.category, start: n.start,
    at: cutoff(n), leadMinutes, phase, actual: actual || null,
    live: !n.closedAt && !cancelled(n) && !locked(n) && now < n.start ? estimate(s, n, now) : null,
    snapshot: row && row.at === cutoff(n) && row.at <= now && row.snapshot || null,
  }
}

function metrics() {
  return { samples: 0, alerts: 0, shortages: 0, falsePositives: 0, falseNegatives: 0 }
}
function count(group, predicted, actual) {
  group.samples++
  if (predicted) group.alerts++
  if (actual) group.shortages++
  if (predicted && !actual) group.falsePositives++
  if (!predicted && actual) group.falseNegatives++
}

function rates(group) {
  const enough = group.samples - group.shortages
  group.falsePositiveRate = enough ? rounded(100 * group.falsePositives / enough) : null
  group.falseNegativeRate = group.shortages ? rounded(100 * group.falseNegatives / group.shortages) : null
  return group
}

function visitEvents(s, orgId, now, select, visit) {
  const seen = new Set()
  const rows = currentRows(s)
  for (const n of s.notices || []) {
    if (n.orgId !== orgId || n.kind !== 'event' || !Number.isSafeInteger(n.start) ||
        !select(n) || seen.has(n.id)) continue
    seen.add(n.id)
    const row = rows.get(key(n))
    visit(row, evaluate(s, n, now, row))
  }
}

// 仅供离线验证。没有对应的微信请求接口，前台汇总从不读取对照组。
function compare(s, orgId, now) {
  const official = metrics()
  const trial = metrics()
  visitEvents(s, orgId, now, () => true, (row, { actual }) => {
    if (!actual || typeof row.trialShort !== 'boolean') return
    count(official, row.snapshot.short, actual.short)
    count(trial, row.trialShort, actual.short)
  })
  return { official: rates(official), trial: rates(trial) }
}

function summary({ state: s, orgId, payload, now, services }) {
  if (services.access('forecast.summary').role !== 'admin') fail('DENIED')
  const { category = '', from = 0, to = 8640000000000000 } = payload
  if (category !== '' && !categories.includes(category)) fail('INVALID', 'category')
  if (!Number.isSafeInteger(from) || from < 0 || !Number.isSafeInteger(to) || from >= to)
    fail('INVALID', 'from', { hint: '请核对起止日期' })
  const data = {
    demo: true, orgName: s.orgs.find((o) => o.orgId === orgId).name, leadMinutes,
    total: 0, tracked: 0, waiting: 0, missed: 0, pending: 0, incomplete: 0, excluded: 0,
    evaluated: 0, overall: metrics(), people: metrics(), positions: metrics(), history: metrics(),
  }
  const select = (n) => (!category || category === n.category) && n.start >= from && n.start < to
  visitEvents(s, orgId, now, select, (row, { phase, actual }) => {
    data.total++
    if (phase === 'locked' || phase === 'cancelled') data.excluded++
    else if (phase === 'tracking') data.waiting++
    else if (phase === 'missed') data.missed++
    else {
      data.tracked++
      if (phase === 'pending') data.pending++
      if (phase === 'incomplete') data.incomplete++
      if (!actual) return
      data.evaluated++
      const p = row.snapshot
      count(data.overall, p.risk, actual.risk)
      count(data.people, p.short, actual.short)
      if (p.roles.length) count(data.positions, !!p.roleGap, !!actual.roleGap)
      if (p.expected !== null) count(data.history, p.short, actual.short)
    }
  })
  for (const group of [data.overall, data.people, data.positions, data.history]) rates(group)
  return data
}

const extensions = {
  'forecast.detail': { member: true, fields: 'id', handle: detail },
  'forecast.summary': { member: true, fields: 'category from to', handle: summary },
}
module.exports = { advance, compare, extensions }
