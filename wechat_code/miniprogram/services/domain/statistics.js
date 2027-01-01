// 本地协作统计。圈子、类别和日期只决定入选的记录，后续结案、补位和复核跟随原记录。
const { fail } = require('./identity')
const { categories } = require('./notices')

const timestamp = (t) => Number.isSafeInteger(t) && t > 0
const duration = (n) => Number.isSafeInteger(n) && n > 0 && n <= 1440
const rounded = (n) => Math.round(n * 10) / 10

function admin(ctx, action) {
  if (ctx.services.access(action).role !== 'admin') fail('DENIED')
}
function record(ctx) {
  admin(ctx, 'statistics.record')
  const { state, orgId, now, payload: { category, observedAt, minutes } } = ctx
  if (!categories.includes(category)) fail('INVALID', 'category')
  if (!timestamp(observedAt) || observedAt > now)
    fail('INVALID', 'observedAt', { hint: '请选择今天或更早的观察日期' })
  if (!duration(minutes)) fail('INVALID', 'minutes', { hint: '请填写 1 至 1440 的整数分钟' })
  if (!state.pilotRecords) state.pilotRecords = []
  state.pilotRecords.push({ id: ctx.id(), orgId, category, observedAt, minutes })
  return { saved: true }
}

function failureKind(m) {
  if (m.state !== 'invalid') return m.state
  // 旧存档只有系统固定文案。其他失效（如来源变动）不能推定为系统重组。
  if (m.invalidReason === 'regrouped' ||
      (!m.invalidReason && m.result === '系统已重新评估组合，此建议已关闭，原场不变。'))
    return 'regrouped'
  return 'invalid'
}

// 一场内按人去重，不跨场去重。仅核对本圈新场的结案与成员记录，复核完成后自动更新。
function outcomes(s, orgId, activated, now) {
  const events = new Map((s.notices || [])
    .filter((n) => n.orgId === orgId && n.kind === 'event')
    .map((n) => [n.id, n]))
  const pending = new Set((s.appeals || [])
    .filter((a) => a.orgId === orgId && a.status === 'pending')
    .map((a) => JSON.stringify([a.eventId, a.userId])))
  const attendance = new Map()
  for (const r of s.fulfillments || []) {
    if (r.orgId !== orgId || r.role !== 'member' || !r.userId ||
        !['absent', 'present'].includes(r.result) || pending.has(JSON.stringify([r.eventId, r.userId])))
      continue
    if (!attendance.has(r.eventId)) attendance.set(r.eventId, new Set())
    if (r.result === 'present') attendance.get(r.eventId).add(r.userId)
  }
  let held = 0
  let present = 0
  for (const id of new Set(activated.map((m) => m.newId))) {
    const n = events.get(id)
    // 找不到关联的新场时不能核实整批结果，不能把其余场次的小计当作整批总数。
    if (!id || !n) return { held: null, present: null }
    if (n.provisional || n.cancelledAt || n.state === 'cancelled' ||
        !timestamp(n.closedAt) || n.closedAt > now) continue
    if (!attendance.has(id)) return { held: null, present: null }
    const count = attendance.get(id).size
    if (count) held++
    present += count
  }
  return { held, present }
}

function summary(ctx) {
  admin(ctx, 'statistics.summary')
  const { state: s, orgId, now } = ctx
  const { category = '', from = 0, to = now + 1 } = ctx.payload
  if (category !== '' && !categories.includes(category)) fail('INVALID', 'category')
  if (!Number.isSafeInteger(from) || from < 0 || !timestamp(to) || from >= to)
    fail('INVALID', 'from', { hint: '请核对起止日期' })
  function select(rows, field, combine) {
    const unique = new Map()
    for (const row of rows || []) {
      const t = row[field]
      if (row.orgId !== orgId || !row.id || (category && row.category !== category) ||
          !timestamp(t) || t < from || t >= to || t > now) continue
      const prior = unique.get(row.id)
      if (!prior) unique.set(row.id, row)
      else if (combine) unique.set(row.id, combine(prior, row))
    }
    return Array.from(unique.values())
  }
  const batch = select(s.merges, 'createdAt', (prior, row) => {
    // 同一已启用建议的完整副本可补充新场编号，不改写原存档。
    if (prior.state === 'activated' && row.state === 'activated' &&
        prior.category === row.category && !prior.newId && row.newId)
      return { ...prior, newId: row.newId }
    return prior
  })
  const failures = { regrouped: 0, rejected: 0, invalid: 0, expired: 0, failed: 0, cancelled: 0 }
  let agreed = 0
  for (const m of batch) {
    const kind = failureKind(m)
    if (Object.prototype.hasOwnProperty.call(failures, kind)) failures[kind]++
    // 意向同意与审核最终方案是两次表态。后续失败不撤销首次同意。
    const owners = m.sources ? m.sources.map((x) => x.ownerId) : Object.keys(m.consents || {})
    if (owners.length < 2 || owners.some((id) => !m.consents || !m.consents[id])) agreed = null
    else if (agreed !== null && owners.every((id) => m.consents[id] === 'agree')) agreed++
  }
  const activated = batch.filter((m) => m.state === 'activated')
  const vacancies = select(s.vacancies, 'openedAt')
  const filled = vacancies.filter((v) =>
    timestamp(v.filledAt) && v.filledAt >= v.openedAt && v.filledAt <= now).length
  const samples = select(s.pilotRecords, 'observedAt').filter((r) => duration(r.minutes))
  const total = samples.reduce((sum, r) => sum + r.minutes, 0)
  return {
    demo: true,
    orgName: s.orgs.find((o) => o.orgId === orgId).name,
    suggestions: batch.length,
    agreed,
    activated: activated.length,
    ...outcomes(s, orgId, activated, now),
    failures,
    vacancies: vacancies.length,
    filled,
    fillRate: vacancies.length ? rounded(filled * 100 / vacancies.length) : null,
    observations: samples.length,
    totalMinutes: samples.length ? total : null,
    averageMinutes: samples.length ? rounded(total / samples.length) : null,
  }
}

const extensions = {
  'statistics.summary': { member: true, fields: 'category from to', handle: summary },
  'statistics.record': {
    member: true, write: true, fields: 'category observedAt minutes', handle: record,
  },
}
module.exports = { extensions }

