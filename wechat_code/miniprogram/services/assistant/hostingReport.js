// 报名、提醒与转场都由原业务负责。只比较事务前后的结果，不触发补位或发信。
// 临时索引只存在本次调用中。持久化仅记录每场的总量，不保存名单、报名凭证或个人履约。
const { publicText } = require('../domain/location')
const key = (orgId, id) => JSON.stringify([orgId, id])
const cancelled = n => n.state === 'cancelled' || !!n.cancelledAt
const roster = n => (n.entries || []).filter(e => !e.waiting && !e.inviteUntil)
const size = n => n.provisional ? 0 : roster(n).length
const confirmed = n => roster(n).filter(e => e.confirmedAt && !e.reconfirm)
const activated = m => m.state === 'activated' && m.newId

function snapshot(state) {
  const events = new Map()
  for (const n of state.notices || []) {
    if (n.kind !== 'event') continue
    const waiting = new Set()
    for (const e of n.entries || []) if (e.waiting) waiting.add(e.entryId || e.userId)
    events.set(key(n.orgId, n.id), { waiting, size: size(n), remindedAt: n.remindedAt })
  }
  const merged = new Set((state.merges || []).filter(activated).map(m => key(m.orgId, m.newId)))
  return { events, merged }
}

// 以最终启用时新场的真实来源为准，不把同意转场、临时预留或恢复原报名当成成功转场。
function transfers(state, previous, events) {
  const moved = new Map()
  for (const m of state.merges || []) {
    if (!activated(m)) continue
    const id = key(m.orgId, m.newId)
    if (previous.merged.has(id)) continue
    const next = events.get(id)
    if (!next || next.provisional || cancelled(next)) continue
    const sources = new Set((m.sources || []).map(s => s.noticeId))
    const rows = confirmed(next)
    const complete = rows.length === m.confirmed && rows.every(e =>
      Array.isArray(e.source) && e.source.length && e.source.every(s => sources.has(s)))
    for (const source of sources) {
      const k = key(m.orgId, source)
      if (!complete) moved.set(k, null)
      else if (moved.get(k) !== null)
        moved.set(k, (moved.get(k) || 0) + rows.filter(e => e.source.includes(source)).length)
    }
  }
  return moved
}

function track(state, now, before) {
  if (!before || !state.notices) return false
  const previous = before.events instanceof Map ? before : snapshot(before)
  const events = new Map(state.notices.filter(n => n.kind === 'event').map(n => [key(n.orgId, n.id), n]))
  const stats = new Map((state.hostingStats || []).map(r => [key(r.orgId, r.id), r]))
  const moved = transfers(state, previous, events)
  let changed = false
  for (const [k, n] of events) {
    const old = previous.events.get(k)
    const counts = stats.get(k)
    if (cancelled(n) || n.closedAt) continue
    if (counts && Number.isInteger(n.version) && counts.lastVersion === n.version) continue
    const promoted = old && old.waiting.size ? confirmed(n).filter(e =>
      e.confirmedAt === now && old.waiting.has(e.entryId || e.userId)).length : 0
    // event.remind 给每位尚未确认的正式成员发送一条站内信。同一次事务重试时 remindedAt 不变。
    const reminded = old && old.remindedAt !== n.remindedAt && n.remindedAt === now ?
      roster(n).filter(e => !e.confirmedAt).length : 0
    // 旧场首次改变正式人数时，保留变化前后可观察的峰值，不能据此断言历史最高值。
    const current = size(n)
    if (old && !counts && old.size === current && !promoted && !reminded && !moved.has(k)) continue
    const peak = Math.max(old ? old.size : 0, current)
    if (counts && !promoted && !reminded && !moved.has(k) && peak <= counts.peak) continue
    const row = counts || { orgId: n.orgId, id: n.id, since: now, complete: !old,
      peak: 0, promoted: 0, reminded: 0, moved: 0 }
    row.peak = Math.max(row.peak, peak)
    if (Number.isInteger(n.version)) row.lastVersion = n.version
    row.promoted += promoted
    row.reminded += reminded
    if (moved.has(k)) row.moved = moved.get(k) === null || row.moved === null ? null : row.moved + moved.get(k)
    if (!counts) {
      if (!state.hostingStats) state.hostingStats = []
      state.hostingStats.push(row)
    }
    changed = true
  }
  return changed
}

// 仅按场次本人最终确认的正式报名和履约结果计数。冲突的旧记录按未核实处理。
function attendance(state, n, people, now) {
  const same = r => r.orgId === n.orgId && r.eventId === n.id
  const pending = new Set()
  const corrected = new Set()
  for (const a of state.appeals || []) {
    if (!same(a)) continue
    if (a.status === 'pending' || a.decidedAt > now) pending.add(a.userId)
    else if (a.status === 'correct') corrected.add(a.userId)
  }
  const results = new Map()
  for (const r of state.fulfillments || []) {
    if (!same(r) || r.role !== 'member' || !r.userId || r.closedAt !== n.closedAt ||
        r.category !== n.category || !['present', 'absent'].includes(r.result)) continue
    const old = results.get(r.userId)
    results.set(r.userId, old === undefined || old === r.result ? r.result : null)
  }
  const present = [], absent = []
  let reviewing = 0
  for (const e of people) {
    if (pending.has(e.userId)) reviewing++
    else if (results.get(e.userId) === 'present') present.push(e)
    else if (results.get(e.userId) === 'absent') absent.push(e)
  }
  const effective = present.length + absent.length
  const missing = people.length - effective - reviewing
  const gaps = (n.roles || []).map(r => ({
    name: publicText(n, r.name),
    gap: Math.max(0, r.minimum - present.filter(e => e.role === r.name).length),
  })).filter(r => r.gap)
  return {
    present: present.length, absent: absent.length, effective, pending: reviewing, missing,
    corrected: people.filter(e => corrected.has(e.userId) && !pending.has(e.userId)).length,
    rate: effective ? Math.round(present.length * 1000 / effective) / 10 : null,
    gap: Math.max(0, n.minimum - present.length), gaps,
  }
}

function history(state, n, metrics, lines) {
  const row = (state.hostingStats || []).find(r => r.orgId === n.orgId && r.id === n.id)
  function total(k, unit) {
    const num = row && row[k]
    const full = row && row.complete && Number.isInteger(num)
    metrics[k] = full ? num : null
    if (full) return num + ' ' + unit
    return '未记录' + (num > 0 ? '（开始记录后观察到 ' + num + ' ' + unit + '）' : '')
  }
  lines.push('正式报名峰值 ' + total('peak', '人') + '，候补转正 ' + total('promoted', '人次') + '。')
  lines.push('提醒触达 ' + total('reminded', '人次') + '，按站内信发送计，不代表已读。')
  const merge = (state.merges || []).find(m => m.orgId === n.orgId && m.newId === n.id && activated(m))
  const sources = (n.mergedFrom || []).length || (merge && merge.sources && merge.sources.length)
  const incoming = merge && Number.isInteger(merge.confirmed) ? merge.confirmed : null
  metrics.sources = sources || 0
  metrics.incoming = incoming
  const origin = sources ? '合办来源 ' + sources + ' 场，正式转入 ' +
    (incoming === null ? '未记录' : incoming + ' 人') : '未关联合办来源场次'
  lines.push(origin + '，正式转出 ' + total('moved', '人次') + '。')
}
function advice(m, lines) {
  const gaps = []
  if (m.gap) gaps.push('距最低人数还缺 ' + m.gap + ' 人')
  if (m.gaps.length) gaps.push(m.gaps.map(r => r.name + '缺 ' + r.gap + ' 人').join('、'))
  if (m.pending || m.missing) {
    lines.push('待复核 ' + m.pending + ' 人，缺少有效记录 ' + m.missing + ' 人，均未计入到场率。')
    lines.push('建议先核对履约记录，暂不判定是否达标。')
  } else if (gaps.length) {
    lines.push('按有效到场人数未达标，' + gaps.join('，') + '。')
    lines.push(m.gaps.length ? '下次建议提前核对必要岗位，定向补招并准备对应岗位的候补。' :
      '下次建议提前提醒确认并准备候补，保留原最低人数要求。')
  } else {
    lines.push('有效到场人数和必要岗位达到要求。')
    lines.push(m.absent ? '下次建议提前核对缺席风险，并准备候补。' : '下次可沿用本场人数和岗位安排。')
  }
}

// 调用方已核对当前活动主办权。除版本时间外，报告不因再次打开页面或其他场次变化而更新。
function build(state, n, now, previous) {
  // 设备时间回拨时，旧时刻不能把已经生成的报告退回“未结案”或重算成更早的版本。
  if (previous && previous.closed && previous.generatedAt > now) return previous
  const people = [...new Map(confirmed(n).filter(e => e.userId && e.userId !== n.ownerId)
    .map(e => [e.userId, e])).values()]
  const closed = !cancelled(n) && !!n.closedAt && n.closedAt <= now
  const lines = []
  const metrics = { confirmed: people.length, verified: people.filter(e => e.attendance).length }
  let title
  if (!closed) {
    title = cancelled(n) ? '活动已取消' : now >= n.end ? '等待核验' : '活动尚未结束'
    lines.push('确认参加 ' + people.length + ' 人，已核验 ' + metrics.verified + ' 人。')
    lines.push(cancelled(n) ? '本场不生成结案报告。' : '完成核验并结案后生成正式报告。')
  } else {
    title = '结案复盘'
    Object.assign(metrics, attendance(state, n, people, now))
    lines.push('报名按同时持有正式名额的人数统计，不含候补和转场预留。最终确认 ' + people.length + ' 人。')
    lines.push('有效到场 ' + metrics.present + ' 人，有效缺席 ' + metrics.absent + ' 人。')
    if (metrics.corrected) lines.push('已按复核结论更新 ' + metrics.corrected + ' 人的履约记录。')
    lines.push(metrics.rate === null ? '到场率暂无有效数据。' :
      '到场率 ' + metrics.rate + '%（' + metrics.present + ' / ' + metrics.effective + '，按有效到场和缺席人数计）。')
    history(state, n, metrics, lines)
    advice(metrics, lines)
  }
  if (previous && previous.title === title && JSON.stringify(previous.metrics) === JSON.stringify(metrics) &&
      JSON.stringify(previous.lines) === JSON.stringify(lines)) return previous
  return { title, closed, lines, metrics, generatedAt: now, version: closed ? (previous && previous.version || 0) + 1 : 0 }
}

module.exports = { snapshot, track, build }
