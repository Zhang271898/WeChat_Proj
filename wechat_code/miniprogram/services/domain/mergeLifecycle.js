const { internal } = require('./identity')
const { check, member, terms, formal } = require('./mergeMatch')
const { conflict, openVacancy } = require('./events')
const positions = require('./positions')
const { blocked } = require('./feedback')
const DAY = 86400000
const negotiating = (m) => ['pending', 'agreed', 'review', 'transferring'].includes(m.state)
const sources = (s, m) =>
  m.sources
    .map((x) => s.notices.find((n) => n.id === x.noticeId && n.orgId === m.orgId))
    .filter(Boolean)
const owners = (m) => Object.keys(m.consents)
const rule = (s, org) => s.rules.filter((r) => r.orgId === org).slice(-1)[0]
const enrolled = (n, e) => [n.id, e.entryId || e.at, e.role]
function pool(src) {
  const people = new Map()
  for (const n of src)
    for (const e of formal(n)) {
      if (!people.has(e.userId)) people.set(e.userId, [])
      people.get(e.userId).push(enrolled(n, e))
    }
  return people
}
function signal(services, m, recipients, text, eventId) {
  for (const recipientId of new Set(recipients)) {
    const mine = m.sources.find((x) => x.ownerId === recipientId)
    const title = m.config
      ? m.config.title
      : (m.recommendation || m.flex) && mine
        ? mine.title
        : m.sources[0].title + '等活动'
    services.notify({
      recipientId,
      kind: eventId ? 'event' : 'merge',
      targetId: eventId ? 'event:' + eventId : 'merge:' + m.id,
      title: '《' + title + '》' + text,
    })
  }
}
function close(services, m, state, text, now) {
  m.state = state
  m.result = text
  m.endedAt = now
  signal(services, m, [...owners(m), ...Object.keys(m.transfers)], text)
}
function unanimous(m) {
  return !!(
    m.config &&
    m.config.planId &&
    m.approvals &&
    m.sources.every(
      ({ ownerId }) => m.consents[ownerId] === 'agree' && m.approvals[ownerId] === true
    )
  )
}
function valid(s, m, src) {
  const current = rule(s, m.orgId)
  return (
    (!['transferring', 'confirming'].includes(m.state) || unanimous(m)) &&
    current &&
    current.allowMerge &&
    current.ruleVersion === m.ruleVersion &&
    src.length === m.sources.length &&
    !blocked(s, src) &&
    src.every(
      (n, i) =>
        m.sources[i].terms === terms(n) &&
        (!m.flex || (n.flex && n.flex.enabled && n.flex.version === m.sources[i].flexVersion)) &&
        n.merge &&
        n.state === 'open' &&
        !n.closedAt &&
        !n.cancelledAt &&
        !n.entries.some((e) => e.attendance) &&
        member(s, m.orgId, n.ownerId) &&
        (!n.mergeLock || n.mergeLock === m.id)
    )
  )
}
const qualified = (cfg, rows) =>
  rows.length >= cfg.minimum &&
  rows.length <= cfg.capacity &&
  cfg.roles.every((r) => rows.filter((e) => e.role === r.name).length >= r.minimum)
function tally(s, m, src) {
  const cfg = m.config || m
  const people = pool(src)
  const yes = []
  let no = 0
  for (const [uid, entries] of people) {
    const reply = m.transfers[uid]
    if (!reply || reply.ticket !== JSON.stringify(entries)) continue
    if (!reply.decision) {
      no++
      continue
    }
    yes.push({ userId: uid, role: entries[0][2], source: entries.map((t) => t[0]) })
  }
  const distinct = people.size
  const roles = cfg.roles.map((r) => {
    const got = yes.filter((e) => e.role === r.name).length
    return { ...r, got, gapNow: Math.max(0, r.minimum - got) }
  })
  let hint = ''
  if (m.state === 'transferring') {
    if (yes.length > cfg.capacity)
      hint = '超过名额 ' + (yes.length - cfg.capacity) + ' 人，请协调转场选择或重新协商名额'
    else if (yes.length < cfg.minimum) hint = '仍缺 ' + (cfg.minimum - yes.length) + ' 人同意转场'
    else if (roles.some((r) => r.gapNow))
      hint =
        '岗位仍缺：' +
        roles
          .filter((r) => r.gapNow)
          .map((r) => r.name + ' ' + r.gapNow + ' 人')
          .join('、')
    else if (
      conflict(
        s,
        cfg,
        cfg.hostId,
        src.filter((n) => n.ownerId === cfg.hostId).map((n) => n.id)
      )
    )
      hint = '主办人有其他时间冲突，请先调整日程'
    else if (yes.some((e) => !member(s, m.orgId, e.userId) ||
      !positions.available(s, { ...cfg, orgId: m.orgId }, e.userId) ||
      conflict(s, cfg, e.userId, e.source)))
      hint = '有成员资格或日程发生变化，请重新核对转场意愿'
  }
  return {
    people,
    yes,
    hint,
    stats: {
      distinct,
      yes: yes.length,
      no,
      undecided: distinct - no - yes.length,
      gap: Math.max(0, cfg.minimum - distinct),
      roles,
    },
  }
}
// 预留原名额。原报名完整保存在本轮协商里，不放进对外返回的活动数据。
function reserve(ctx, m, src) {
  const { state: s, userId, id, now, orgId, services } = ctx
  const cfg = m.config
  const { people, yes, hint, stats } = tally(s, m, src)
  check(!hint, hint)
  check(
    valid(s, m, src) &&
      src.every((n) => !n.mergeLock && now < n.start && now < n.deadline) &&
      now < cfg.start &&
      now < m.expiresAt,
    '原场条件已变或已过截止时间'
  )
  check(qualified(cfg, yes), '人数或岗位不符合方案')
  const newId = id()
  const moving = new Set(yes.map((e) => e.userId))
  m.holds = []
  for (const n of src) {
    n.entries.forEach((e, index) => {
      if (moving.has(e.userId) && !e.waiting) m.holds.push({ noticeId: n.id, index, entry: e })
    })
    n.entries = n.entries.filter((e) => e.waiting || !moving.has(e.userId))
    n.mergeLock = m.id
    n.version++
  }
  m.state = 'confirming'
  m.audience = [...people.keys()]
  m.final = stats
  m.newId = newId
  // 留出至多十分钟，让未转场者仍有时间确认原报名。临近截止时平分剩余时间。
  const cutoff = Math.min(...src.map((n) => Math.min(n.deadline, n.start)), cfg.start)
  m.expiresAt = Math.min(now + DAY, cutoff - Math.min(600000, Math.floor((cutoff - now) / 2)))
  const n = {
    id: newId,
    orgId,
    ownerId: userId,
    authorId: userId,
    title: cfg.title,
    description: '由 ' + src.length + ' 场活动合办，按个人报名保留来源。',
    category: m.category,
    area: m.area,
    venue: m.venue || '',
    place: m.place,
    ...(m.flex ? { priorPlaces: m.priorPlaces.slice() } : {}),
    images: [],
    reward: '',
    publicSummary: false,
    createdAt: now,
    kind: 'event',
    capacity: cfg.capacity,
    minimum: cfg.minimum,
    start: cfg.start,
    end: cfg.end,
    deadline: m.expiresAt,
    days: 1,
    waitlist: true,
    roles: cfg.roles,
    requireQualification: src.some((x) => x.requireQualification),
    merge: false,
    ruleVersion: cfg.ruleVersion,
    version: 1,
    state: 'open',
    entries: yes.map((e) => ({ ...e, waiting: false, at: now, entryId: id() })),
    mergedFrom: src.map((x) => x.id),
    mergeLock: m.id,
    provisional: true,
    venueLimit: cfg.venueLimit,
    minMinutes: m.minMinutes,
    requires: m.requires.join('、'),
    provides: m.provides.join('、'),
  }
  s.notices.unshift(n)
  signal(services, m, moving, '合办待确认，请在截止前确认参加。未成行将恢复原报名。', newId)
  signal(services, m, owners(m), '已预留原名额，正在等待成员确认')
  return { id: newId }
}
function recoveryReason(m, n, confirmed, now) {
  if (n && (n.cancelledAt || n.state === 'cancelled')) return '新场已取消'
  if (!n || !unanimous(m)) return '新场或共同确认记录不完整'
  const prefix = now >= m.expiresAt ? '确认截止，' : ''
  if (confirmed.length < n.minimum)
    return prefix + '有效确认 ' + confirmed.length + ' 人，未达到最低 ' + n.minimum + ' 人'
  if (confirmed.length > n.capacity) return '确认人数超过名额'
  return prefix + '必要岗位确认不足'
}
// 确认窗口关闭时，达标者转场，其他人恢复原报名。失败时全量恢复，包括确认时间和岗位。
function settle(s, m, src, n, confirmed, validPlan, services, now) {
  const ok = validPlan && qualified(n, confirmed)
  const changed = !validPlan && n && !n.cancelledAt && n.state === 'open' && unanimous(m)
  const reason = ok
    ? ''
    : changed
      ? '来源、权限、规则或主办人日程已变化'
      : recoveryReason(m, n, confirmed, now)
  const moved = new Set(ok ? confirmed.map((e) => e.userId) : [])
  const restored = new Set()
  for (const x of src) {
    let leftForNew = 0
    for (const h of m.holds.filter((h) => h.noticeId === x.id)) {
      if (moved.has(h.entry.userId)) {
        openVacancy(s, x, now)
        leftForNew++
        continue
      }
      x.entries.splice(h.index - leftForNew, 0, h.entry)
      restored.add(h.entry.userId)
    }
    delete x.mergeLock
    x.version++
  }
  if (n) {
    delete n.provisional
    delete n.mergeLock
    n.version++
    n.entries = ok ? confirmed : []
    if (ok) n.deadline = n.start
    else {
      n.state = 'cancelled'
      n.cancelledAt = now
    }
  }
  m.confirmed = moved.size
  m.endedAt = now
  m.restored = restored.size + (m.returnedEarly || 0)
  delete m.holds
  m.state = ok ? 'activated' : 'failed'
  m.result = ok
    ? '已正式转场 ' + moved.size + ' 人，其余成员保留原报名。'
    : reason + '。已恢复原报名，原场截止和确认规则继续生效。'
  if (ok) {
    m.activatedAt = now
    m.after = src.map((x) => ({
      id: x.id,
      terms: terms(x),
      tickets: formal(x).map((e) => e.entryId || e.at),
    }))
  }
  signal(services, m, owners(m), m.result)
  signal(services, m, restored, '已恢复原报名，请查看原场日程和确认期限。')
  if (ok) signal(services, m, moved, '确认人数和岗位达标，已正式转场。', n.id)
}
// 本地每次读写前后推进，在普通场次清退及候补之前执行，避免丢失原报名。
function advance(s, ctx) {
  let changed = false
  const { now } = ctx
  for (const m of s.merges || []) {
    if (!negotiating(m) && m.state !== 'confirming') continue
    const src = sources(s, m)
    const services = internal(s, ctx, m.orgId)
    if (m.state === 'confirming') {
      const n = s.notices.find((x) => x.id === m.newId && x.orgId === m.orgId)
      const ok =
        n &&
        n.state === 'open' &&
        !n.cancelledAt &&
        valid(s, m, src) &&
        !conflict(
          s,
          n,
          n.ownerId,
          src.filter((x) => x.ownerId === n.ownerId).map((x) => x.id)
        )
      const available = ok
        ? n.entries.filter((e) => member(s, m.orgId, e.userId) && !conflict(s, n, e.userId) &&
            positions.available(s, n, e.userId) &&
            (!e.confirmedAt || positions.qualified(n, e.userId, e.role)))
        : []
      const confirmed = available.filter((e) => e.confirmedAt)
      if (
        ok &&
        now < m.expiresAt &&
        qualified(n, available) &&
        confirmed.length < n.entries.length
      ) {
        // 有人主动退出新场时立即恢复其原名额，其他人继续确认。
        const left = m.holds.filter((h) => !n.entries.some((e) => e.userId === h.entry.userId))
        for (const h of left) {
          const x = src.find((x) => x.id === h.noticeId)
          const pendingBefore = m.holds.filter(
            (other) => other.noticeId === h.noticeId && other.index < h.index
          ).length
          x.entries.splice(h.index - pendingBefore, 0, h.entry)
          x.version++
          m.holds = m.holds.filter((other) => other !== h)
          m.returnedEarly = (m.returnedEarly || 0) + 1
          signal(services, m, [h.entry.userId], '已退出新场，原报名已恢复，请留意原场确认期限。')
          changed = true
        }
        continue
      }
      settle(s, m, src, n, confirmed, ok, services, now)
      changed = true
    } else if (now >= m.expiresAt) {
      close(services, m, 'expired', '合办已超时关闭，原场继续按原规则运行。', now)
      changed = true
    } else if (!valid(s, m, src)) {
      close(services, m, 'invalid', '来源、权限或规则有变，原方案失效，请重新协商。', now)
      changed = true
    } else if (m.state === 'transferring') {
      const people = pool(src)
      for (const uid of Object.keys(m.transfers)) {
        if (m.transfers[uid].ticket !== JSON.stringify(people.get(uid))) {
          delete m.transfers[uid]
          changed = true
        }
      }
    }
  }
  return changed
}
module.exports = {
  DAY,
  negotiating,
  sources,
  owners,
  rule,
  pool,
  signal,
  close,
  valid,
  tally,
  reserve,
  advance,
}
