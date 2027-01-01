// 按圈子和类别汇总，不输出个人信用分。风险提示不参与报名资格、合办阈值或最终成行判断。
const DAY = 86400000
function history(s, orgId, category, now, visit) {
  const closed = new Map(
    s.notices
      .filter(
        (n) =>
          n.orgId === orgId &&
          n.category === category &&
          n.kind === 'event' &&
          n.closedAt && n.closedAt <= now &&
          !n.cancelledAt &&
          n.state !== 'cancelled'
      )
      .map((n) => [n.id, n])
  )
  const key = (r) => JSON.stringify([r.eventId, r.userId])
  const skip = new Set(
    (s.appeals || []).filter((a) =>
      a.orgId === orgId && (a.status === 'pending' || a.decidedAt > now)).map(key)
  )
  const events = new Set(),
    people = new Set()
  let samples = 0,
    weight = 0,
    present = 0
  for (const r of s.fulfillments || []) {
    if (
      r.orgId !== orgId ||
      r.category !== category ||
      r.role !== 'member' ||
      !r.userId ||
      !closed.has(r.eventId) ||
      !['present', 'absent'].includes(r.result) ||
      !Number.isFinite(r.closedAt) ||
      skip.has(key(r))
    )
      continue
    const days = (now - r.closedAt) / DAY
    if (days < 0 || days > 365) continue
    skip.add(key(r))
    events.add(r.eventId)
    people.add(r.userId)
    const w = Math.pow(0.5, days / 90)
    if (visit) visit(r, w, closed.get(r.eventId))
    weight += w
    if (r.result === 'present') present += w
    samples++
  }
  if (samples < 6 || events.size < 3 || people.size < 3) return null
  return { samples, events: events.size, rate: present / weight }
}

function assess(s, m, now, advice, stats) {
  const transfer = m.state === 'transferring'
  const count = transfer ? stats.yes : advice.count
  const roleGap = transfer ? stats.roles.reduce((sum, r) => sum + r.gapNow, 0) : advice.roleGap
  const capacity = m.config ? m.config.capacity : m.capacity
  const info = history(s, m.orgId, m.category, now)
  const result = { basis: transfer ? '已同意转场' : '可参与', count, available: !!info }
  let short = false
  if (info) {
    const expected = Math.min(count, capacity) * info.rate
    short = expected < advice.minimum - 1e-8
    Object.assign(result, {
      samples: info.samples,
      events: info.events,
      rate: Math.round(info.rate * 1000) / 10,
      expected: Math.round(expected * 10) / 10,
    })
  }
  if (count > capacity) result.hint = '超过名额，请先协调转场人数。'
  else if (roleGap) result.hint = '必要岗位还缺 ' + roleGap + ' 人，请优先补齐岗位。'
  else if (count < advice.minimum)
    result.hint = '距最低人数还缺 ' + (advice.minimum - count) + ' 人，请继续征集意愿。'
  else if (!info) result.hint = '历史样本不足，暂不估算到场人数。'
  else if (short) result.hint = '预计到场人数不足，建议逐一提醒确认并准备候补。'
  else result.hint = '预计可达到最低人数，仍须成员逐一确认。'
  return result
}
module.exports = { assess, history }
