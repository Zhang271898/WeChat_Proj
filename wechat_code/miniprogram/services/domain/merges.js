// 合办协商。所有来源发起人先同意意向，再逐一确认同一版最终方案。
const { fail } = require('./identity')
const { check, open, formal, terms, match, reasons } = require('./mergeMatch')
const { combinations } = require('./mergeGroups')
const { benefit, eligible, rank } = require('./mergeBenefit')
const { assess } = require('./mergeRisk')
const feedback = require('./feedback')
const { conflict } = require('./events')
const positions = require('./positions')
const { publicText, readVenue } = require('./location')
const {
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
} = require('./mergeLifecycle')
const labels = {
  pending: '征求同意中',
  agreed: '待拟定方案',
  review: '共同确认方案',
  transferring: '征集转场意愿',
  confirming: '成员确认中',
  activated: '已启用',
  rejected: '已拒绝',
  cancelled: '已取消',
  expired: '已超时',
  invalid: '已失效',
  failed: '未成行',
}
function display(s, orgId, uid) {
  const p = s.profiles.find((u) => u.userId === uid)
  return p && !s.hidden.some((h) => h.orgId === orgId && h.userId === uid) ? p.name : '同圈成员'
}
// 合办页只展示圈内场地或区域。需要查看集合点时走原场或新场的实时资格校验。
const label = (n) => publicText(n, n.venue) || n.area
const source = (n) => ({
  noticeId: n.id,
  title: publicText(n, n.title),
  ownerId: n.ownerId,
  start: n.start,
  end: n.end,
  area: n.area,
  place: label(n),
  minimum: n.minimum,
  capacity: n.capacity,
})
const baseInfo = (n) => ({
  ...source(n),
  id: n.id,
  category: n.category,
  deadline: n.deadline,
  version: n.version,
  signed: formal(n).length,
  gap: Math.max(0, n.minimum - formal(n).length),
})
// 尚无人回复的系统建议也能从手动入口打开，或和其他候选一起发起多方协商。
const untouched = (m) =>
  m.recommendation &&
  m.state === 'pending' &&
  owners(m).every((uid) => m.consents[uid] === 'pending')
function sameSources(m, list) {
  return (
    m.orgId === list[0].orgId &&
    m.sources.length === list.length &&
    m.sources.every((x) => list.some((n) => n.id === x.noticeId))
  )
}
// 一致同意后独占来源，其他待回复建议不再能进入方案阶段。
const overlaps = (m, list) => m.sources.some((x) => list.some((n) => n.id === x.noticeId))
const committed = (m) => ['agreed', 'review', 'transferring', 'confirming'].includes(m.state)
function claim(ctx, m, src) {
  for (const other of ctx.state.merges) {
    if (m === other || other.orgId !== m.orgId || !overlaps(other, src)) continue
    check(!committed(other), '有来源正参与其他方案，请刷新')
    if (other.state === 'pending')
      close(
        ctx.services,
        other,
        'invalid',
        '来源活动已确定其他协商，本建议关闭，原报名不变。',
        ctx.now
      )
  }
}
function repeated(s, list, manual = false) {
  if (manual && feedback.blocked(s, list)) return true
  return (s.merges || []).some((m) => {
    if (m.orgId !== list[0].orgId) return false
    if (committed(m) && overlaps(m, list)) return true
    if (manual && untouched(m)) return false
    const common = list.filter((n) => m.sources.some((x) => x.noticeId === n.id))
    if (common.length < 2) return false
    if (negotiating(m) || m.state === 'confirming') return true
    if (m.state !== 'activated') return false
    if (!m.after) return common.every((n) => !formal(n).some((e) => e.at > m.activatedAt))
    return common.every((n) => {
      const old = m.after.find((x) => x.id === n.id)
      return (
        old &&
        old.terms === terms(n) &&
        !formal(n).some((e) => !old.tickets.includes(e.entryId || e.at))
      )
    })
  })
}
function candidates(s, base, now) {
  const items = []
  const entries = eligible(s)
  for (const n of s.notices) {
    if (n.orgId !== base.orgId || n.ownerId === base.ownerId || !open(s, n, now)) continue
    const list = [base, n],
      plan = match(list)
    if (!plan || repeated(s, list, true)) continue
    const existing = s.merges.find((m) => untouched(m) && sameSources(m, list))
    // 候选只返回类别、人数与地点等摘要，协商开始前不传递姓名或原始标题。
    const summary = reasons(list, plan)
    items.push({
      noticeId: n.id,
      version: n.version,
      recommendationId: existing ? existing.id : '',
      title: n.category + ' · ' + label(n),
      category: n.category,
      place: label(n),
      area: n.area,
      start: n.start,
      end: n.end,
      overlapStart: plan.start,
      overlapEnd: plan.end,
      minimum: plan.minimum,
      capacity: plan.capacity,
      deadline: n.deadline,
      ...summary,
      roles: summary.roles.map((r) => publicRole(n, r)),
      reasons: summary.reasons.map((text) => publicText(n, text)),
      benefit: benefit(list, plan, plan.lower, entries),
    })
  }
  return items.sort(
    (a, b) =>
      b.benefit.gain - a.benefit.gain ||
      b.filled - a.filled ||
      b.overlapMinutes - a.overlapMinutes ||
      a.gap - b.gap
  )
}
function suggest(ctx, base) {
  const { state: s, userId, now, orgId, services, payload: p } = ctx
  const ids = p.noticeIds
  check(
    Array.isArray(ids) && ids.length && ids.length <= 4 && new Set(ids).size === ids.length,
    '请选择 1 至 4 条不同的需求'
  )
  const list = [base, ...ids.map((id) => s.notices.find((n) => n.id === id && n.orgId === orgId))]
  check(
    list.every((n) => open(s, n, now)) && list.slice(1).every((n) => n.ownerId !== userId),
    '需求不可用，请刷新候选'
  )
  const plan = match(list)
  check(plan, '共同时间、地点、场地容量、资源或岗位要求不兼容')
  check(!feedback.blocked(s, list), '有负责人已拒绝该组合，请选择其他活动')
  const pending = s.merges.find(
    (m) => m.recommendation && m.state === 'pending' && sameSources(m, list)
  )
  if (pending) return { id: pending.id, already: true }
  check(!repeated(s, list, true), '该组合已在协商中或没有新需求，请刷新候选')
  const m = createSuggestion(ctx, list, plan)
  signal(
    services,
    m,
    owners(m).filter((uid) => uid !== userId),
    '收到合办建议，请查看并回复'
  )
  return { id: m.id }
}
function createSuggestion(ctx, list, plan, recommendation) {
  const { state: s, orgId, now } = ctx
  const base = list[0]
  const m = {
    ...plan,
    id: 'mg-' + ctx.id(),
    orgId,
    createdBy: base.ownerId,
    createdAt: now,
    state: 'pending',
    expiresAt: Math.min(now + DAY, ...list.map((n) => n.deadline)),
    category: base.category,
    area: base.area,
    venue: list.every((n) => n.venue === base.venue) ? base.venue || '' : '',
    place: base.place,
    sources: list.map((n) => ({ ...source(n), terms: terms(n) })),
    ruleVersion: rule(s, orgId).ruleVersion,
    consents: {},
    transfers: {},
    config: null,
    approvals: {},
    newId: '',
    result: '',
  }
  if (recommendation) m.recommendation = recommendation
  for (const n of list) m.consents[n.ownerId] = 'pending'
  if (!s.merges) s.merges = []
  s.merges.unshift(m)
  return m
}
function supersede(s, m, now, reason = 'regrouped') {
  m.state = 'invalid'
  m.invalidReason = reason
  m.result = reason === 'flex'
    ? '双方已有灵活合办建议，此建议已关闭，原场不变。'
    : '系统已重新评估组合，此建议已关闭，原场不变。'
  m.endedAt = now
  for (const mail of s.messages)
    if (mail.orgId === m.orgId && mail.eventKey === 'recommend:' + m.id && !mail.readAt)
      mail.readAt = now
}
// 仅接收在本次写事务中从双方偏好重新算出的候选，不接收客户端传入的时间、岗位或场馆。
function proposeFlex(ctx, option) {
  const { state: s, userId, orgId, now, services } = ctx
  const { base, peer, plan, area, venue } = option
  const list = [base, peer]
  check(option.kind === 'merge' && plan && base.category === peer.category &&
    base.ownerId === userId && peer.ownerId !== userId && rule(s, orgId).allowMerge &&
    list.every((n) => n.orgId === orgId && open(s, n, now) && n.flex && n.flex.enabled),
    '请重新核对双方协作设置')
  check(!repeated(s, list, true), '此组合已拒绝、已在协商或没有新需求')
  for (const old of s.merges || [])
    if (untouched(old) && sameSources(old, list)) supersede(s, old, now, 'flex')
  const m = createSuggestion(ctx, list, plan)
  m.flex = true
  m.area = area
  m.venue = venue
  // 新方案使用独立的集合点。原活动的私有地点只用于过滤自由文本。
  m.place = ''
  m.priorPlaces = [...new Set(list.flatMap((n) => [n.place, ...(n.priorPlaces || [])]))]
  for (const [i, n] of list.entries()) m.sources[i].flexVersion = n.flex.version
  signal(services, m, [peer.ownerId], '收到灵活合办建议，请核对备选时间和场馆')
  return { kind: 'merge', id: m.id }
}
function recommend(ctx, noticeId, rosterOnly = false) {
  const { state: s, now, orgId, services } = ctx
  const base = s.notices.find((n) => n.id === noticeId && n.orgId === orgId)
  if (!open(s, base, now) || !rule(s, orgId).allowMerge) return
  if (!s.merges) s.merges = []
  advance(s, ctx)
  // 已有人表态的协商不自动改组。拒绝、取消或超时过的组合也不能靠第三场绕过。
  const locked = new Set()
  const blocked = new Set()
  const key = (a, b) => JSON.stringify([a, b].sort())
  const pending = []
  for (const m of s.merges) {
    if (m.orgId !== orgId) continue
    if (untouched(m)) pending.push(m)
    else if (negotiating(m) || m.state === 'confirming')
      for (const x of m.sources) locked.add(x.noticeId)
    else if (['rejected', 'cancelled', 'expired', 'failed'].includes(m.state))
      for (const x of m.sources) for (const y of m.sources) blocked.add(key(x.noticeId, y.noticeId))
  }
  if (locked.has(base.id)) return
  const peers = s.notices.filter(
    (n) => n.orgId === orgId && n.ownerId !== base.ownerId && !locked.has(n.id) && open(s, n, now)
  )
  const options = combinations(
    base,
    peers,
    (a, b) => !blocked.has(key(a.id, b.id)) && !repeated(s, [a, b], true)
  )
  const entries = eligible(s)
  const { pairs, best } = rank(options, entries)
  if (!best) return
  const order = new Map(s.notices.map((n, i) => [n.id, i]))
  let found
  if (best.list.length > 2 || best.benefit.gain > 0) {
    const existing = pending.find((m) => sameSources(m, best.list))
    const replaced = pending.filter((m) => m !== existing && overlaps(m, best.list))
    // 不拆掉已有多方组合。仅当新方案包含整组且新增了参与收益，才扩大范围。
    for (const m of replaced) {
      const src = sources(s, m)
      const oldGain = benefit(src, m, m.lower, entries).gain
      if (
        m.sources.length > 2 &&
        (!src.every((n) => best.list.includes(n)) || oldGain >= best.benefit.gain)
      )
        return
      if (oldGain && oldGain >= best.benefit.gain) return
    }
    for (const m of replaced) supersede(s, m, now)
    if (existing) return
    found = [best]
  } else {
    if (rosterOnly) return
    // 尚无多场增益时保留原有的两两意向询问。已在多方建议中的活动不重复发信。
    const reserved = new Set()
    const sent = new Set()
    for (const m of pending) {
      if (m.sources.length > 2 || benefit(sources(s, m), m, m.lower, entries).gain) {
        for (const x of m.sources) reserved.add(x.noticeId)
      } else sent.add(key(m.sources[0].noticeId, m.sources[1].noticeId))
    }
    found = pairs.filter(
      ({ list: [a, b] }) => !reserved.has(a.id) && !reserved.has(b.id) && !sent.has(key(a.id, b.id))
    )
  }
  for (const { list, plan, recommendation: r } of found.reverse()) {
    list.sort((a, b) => order.get(b.id) - order.get(a.id))
    if (list.length > 2) r.limited = options.limited
    const m = createSuggestion(ctx, list, plan, r)
    for (const n of list) {
      services.notify({
        recipientId: n.ownerId,
        kind: 'merge',
        targetId: 'merge:' + m.id,
        eventKey: 'recommend:' + m.id,
        expiresAt: m.expiresAt,
        title:
          '《' +
          n.title +
          '》' +
          (list.length > 2 ? list.length + ' 场联合建议' : '发现相似活动') +
          '，匹配度 ' +
          r.score +
          '%，同一地点，时段重合 ' +
          r.minutes +
          ' 分钟。是否愿意合办？',
      })
    }
  }
}
function proposal(ctx, m) {
  const { state: s, payload: p, now, userId, services } = ctx
  check(m.state === 'agreed', '请先等待各方发起人同意')
  check(userId === m.createdBy, '只有建议发起人可以拟定方案')
  const title = typeof p.title === 'string' ? p.title.trim() : ''
  check(title && title.length <= 40, '合办活动名称限 1 至 40 字')
  if (m.flex) {
    const point = typeof p.place === 'string' ? p.place.trim() : ''
    check(point && point.length <= 60 && point !== m.area, '请填写新场具体集合点，最多 60 字')
    readVenue(m.venue, point, m)
    m.place = point
  }
  check(publicText(m, title) === title, '请勿在合办活动名称填写具体集合点')
  check(owners(m).includes(p.hostId), '请选择参与协商的主办人')
  // 旧版请求没有明确同意降低门槛时，保留原先按各场合计的保守值。新版表单显式提交预填值。
  const minimum = p.minimum === undefined ? m.minimum : p.minimum
  check(
    Number.isInteger(minimum) && minimum >= m.lower && minimum <= m.capacity,
    '最低人数不能低于各单场要求与岗位总数，且不能超过可用名额'
  )
  check(Number.isInteger(p.capacity) && p.capacity >= minimum, '名额不能低于最低人数')
  check(p.capacity <= m.capacity, '名额不能超过可用上限')
  const venueLimit = p.venueLimit === undefined ? m.venueLimit : p.venueLimit
  check(
    Number.isInteger(venueLimit) &&
      venueLimit >= p.capacity &&
      venueLimit <= 999 &&
      (!m.venueLimit || venueLimit <= m.venueLimit),
    '请核实并填写场地人数上限，名额不能超过场地容量'
  )
  check(
    Number.isSafeInteger(p.start) &&
      Number.isSafeInteger(p.end) &&
      p.start >= m.start &&
      p.start > now &&
      p.end <= m.end &&
      p.end - p.start >= m.minMinutes * 60000,
    '请在共同时间内选择满足最短时长的安排'
  )
  const cfg = {
    title,
    hostId: p.hostId,
    start: p.start,
    end: p.end,
    capacity: p.capacity,
    minimum,
    venueLimit,
    area: m.area,
    place: m.place,
    category: m.category,
    roles: m.roles,
    ruleVersion: m.ruleVersion,
    planId: ctx.id(),
  }
  check(
    !conflict(
      s,
      cfg,
      p.hostId,
      m.sources.filter((x) => x.ownerId === p.hostId).map((x) => x.noticeId)
    ),
    '主办人同时段已有活动'
  )
  m.config = cfg
  m.approvals = { [userId]: true }
  m.state = 'review'
  signal(
    services,
    m,
    owners(m).filter((u) => u !== userId),
    '请核对主办人、时间、地点、名额和规则，确认最终方案'
  )
  return { state: m.state, planId: cfg.planId }
}
function review(ctx, m, src) {
  const { userId, payload: p, services } = ctx
  check(m.state === 'review' && owners(m).includes(userId), '当前不能确认方案')
  if (!m.config || m.config.planId !== p.planId) fail('STALE')
  check(['agree', 'reject'].includes(p.decision), '请选择确认或拒绝')
  check(!m.approvals[userId], '你已确认过这版方案')
  if (p.decision === 'reject') {
    feedback.record(ctx, m, p.reason)
    m.rejectedBy = userId
    close(services, m, 'rejected', '发起人未同意最终方案，原场不变。', ctx.now)
  } else {
    m.approvals[userId] = true
    if (owners(m).every((uid) => m.approvals[uid])) {
      m.state = 'transferring'
      signal(services, m, owners(m), '最终方案已共同确认，开始征集转场意愿')
      signal(services, m, [...pool(src).keys()], '请决定是否愿意转场')
    }
  }
  return { state: m.state }
}
function visible(s, m, uid) {
  if (owners(m).includes(uid) || m.transfers[uid]) return true
  if ((m.recommendation || m.flex) && !m.config) return false
  // 新报名者可以参与进行中的建议，不能因事后报名看到之前的协商。
  if (m.audience) return m.audience.includes(uid)
  return negotiating(m) && pool(sources(s, m)).has(uid)
}
function publicRole(n, r) {
  return { ...r, name: publicText(n, r.name), skill: publicText(n, r.skill) }
}
// 页面只需绑定原场、报名编号和岗位序号。内部仍按原始报名核对，兼容旧存档。
function transferTicket(m, entries) {
  return JSON.stringify(
    entries.map(([id, entry, role]) => [id, entry, m.roles.findIndex((r) => r.name === role)])
  )
}
function view(ctx, m, full) {
  const { state: s, userId: uid, orgId } = ctx
  const src = sources(s, m),
    cfg = m.config,
    organizer = owners(m).includes(uid)
  const active = negotiating(m) || m.state === 'confirming'
  const data = tally(s, m, src)
  const stats = m.final || data.stats
  const mine = m.transfers[uid]
  // 开始确认时意愿名单已固定。原场后续补报不改变历史身份，也不生成新的转场凭证。
  const participant = m.audience ? m.audience.includes(uid) : data.people.has(uid)
  const canTransfer = m.state === 'transferring' && data.people.has(uid)
  const ownSource = m.sources.find((x) => x.ownerId === uid)
  const anonymous = (m.recommendation || m.flex) && !m.mutual
  const show = (text) => publicText(m, text)
  // 预估与最终承诺分开。已确认的方案只按各方认定的最低人数计算。
  const target = cfg ? cfg.minimum : m.lower || m.minimum
  const advice = organizer && negotiating(m)
    ? benefit(src, cfg || m, target, eligible(s, m.flex ? cfg || m : null)) : null
  const head = {
    id: m.id,
    orgId,
    state: m.state,
    flex: !!m.flex,
    recommendation: m.recommendation || null,
    benefit: advice,
    coordinator: m.createdBy === uid,
    stateLabel: m.state === 'activated' && !m.approvals ? '已启用（旧版）' : labels[m.state],
    legacy: m.state === 'activated' && !m.approvals,
    category: m.category,
    area: m.area,
    place: label(m),
    title: anonymous
      ? show(ownSource.title) + ' · 合办建议'
      : cfg
        ? show(cfg.title)
        : m.sources
            .map((x) => show(x.title))
            .join(' + ')
            .slice(0, 40) + '（合办）',
    start: cfg ? cfg.start : m.start,
    end: cfg ? cfg.end : m.end,
    minimum: target,
    capacity: cfg ? cfg.capacity : m.capacity,
    sourceCount: m.sources.length,
    distinctIntentions: stats.distinct,
    gap: advice ? advice.gap : Math.max(0, target - stats.distinct),
    transferYes: stats.yes,
    expiresAt: m.expiresAt,
    active,
    endedAt: m.endedAt || m.activatedAt || 0,
    createdAt: m.createdAt,
    organizer,
    myConsent: m.consents[uid] || '',
    participant,
    newId: m.newId || '',
    result: show(m.result || ''),
    restored: m.restored || 0,
  }
  if (!full) return head
  const host = !!cfg && cfg.hostId === uid
  const activity = s.notices.find((n) => n.orgId === orgId && n.id === m.newId)
  const approved = m.approvals || {}
  const ownerName = (id) => display(s, orgId, id)
  const blocked = m.state === 'transferring' ? data.hint : ''
  return {
    ...head,
    // 只读助手不会推进到期事务。过期或来源有变时不能把旧方案当作有效建议。
    current: active && ctx.now < m.expiresAt && valid(s, m, src),
    myReason: m.feedback && m.feedback.userId === uid ? m.feedback.code : '',
    risk: advice ? assess(s, m, ctx.now, advice, stats) : null,
    lower: m.lower || m.minimum,
    venueLimit: m.venueLimit || 0,
    minMinutes: m.minMinutes || 1,
    requires: (m.requires || []).map(show),
    provides: (m.provides || []).map(show),
    ruleVersion: m.ruleVersion || (cfg && cfg.ruleVersion) || 0,
    reasons: negotiating(m)
      ? reasons(src, { ...m, ...cfg, minimum: target }, !advice).reasons.map(show)
      : [],
    sources: m.sources.map((x) => {
      const n = src.find((y) => y.id === x.noticeId)
      // 旧版快照的 place 和 terms 均含原始地点，只取需要展示的字段。
      const hidden = anonymous && x.ownerId !== uid
      return {
        noticeId: x.noticeId,
        title: hidden ? (m.flex ? '同圈备选活动' : '同圈相似活动') : show(x.title),
        ownerId: hidden ? '' : x.ownerId,
        ownerName: hidden ? '对方负责人' : ownerName(x.ownerId),
        start: x.start,
        end: x.end,
        area: x.area,
        place: m.flex && n ? show(label(n)) : head.place,
        minimum: x.minimum,
        capacity: x.capacity,
        mine: x.ownerId === uid,
        signed: n ? formal(n).length : 0,
      }
    }),
    roles: m.roles.map((r) => {
      const fr = (stats.roles || []).find((x) => x.name === r.name)
      const got = fr ? fr.got : 0
      return { ...publicRole(m, r), got, gapNow: Math.max(0, r.minimum - got) }
    }),
    consents: owners(m).map((userId, index) => ({
      userId: anonymous && userId !== uid ? 'other-' + index : userId,
      name: anonymous && userId !== uid ? '对方负责人' : ownerName(userId),
      mine: userId === uid,
      decision: m.consents[userId],
      approved: !!approved[userId],
      rejected: m.rejectedBy === userId,
    })),
    config: cfg
      ? {
          ...cfg,
          place: head.place,
          title: show(cfg.title),
          roles: (cfg.roles || []).map((r) => publicRole(m, r)),
          hostName: ownerName(cfg.hostId),
        }
      : null,
    transferCounts: {
      yes: stats.yes,
      no: stats.no,
      undecided: stats.undecided,
      total: stats.distinct,
    },
    confirmed: activity ? formal(activity).filter((e) => e.confirmedAt).length : 0,
    my: {
      organizer,
      createdByMe: m.createdBy === uid,
      isHost: host,
      participant: participant || !!mine,
      consent: m.consents[uid] || '',
      transfer: mine ? mine.decision : null,
      ticket: canTransfer ? transferTicket(m, data.people.get(uid)) : '',
    },
    canReply: m.state === 'pending' && organizer && m.consents[uid] === 'pending',
    canWithdraw:
      negotiating(m) && m.consents[uid] === 'agree' && ((!m.flex && !!anonymous) || m.createdBy !== uid),
    canConfirm: m.state === 'agreed' && m.createdBy === uid,
    canReview: m.state === 'review' && organizer && !approved[uid],
    canCancel:
      (negotiating(m) && (!anonymous || !!m.flex) && m.createdBy === uid) || (m.state === 'confirming' && host),
    canTransfer,
    canActivate: m.state === 'transferring' && host && !blocked,
    activationHint: host ? show(blocked) : '',
    canOpenNew:
      !!activity &&
      (activity.state !== 'hidden' ||
        activity.ownerId === uid ||
        activity.entries.some((e) => e.userId === uid)),
  }
}
function handle(action, ctx) {
  const { state: s, userId, orgId, services, payload: p, now } = ctx
  if (!s.merges) s.merges = []
  const allowed = rule(s, orgId).allowMerge
  if (action === 'list') {
    const rows = s.merges
      .filter((m) => m.orgId === orgId && visible(s, m, userId))
      .map((m) => view(ctx, m, false))
    return {
      orgName: s.orgs.find((o) => o.orgId === orgId).name,
      allowed,
      ...feedback.orderPending(rows, feedback.weights(s, orgId, userId)),
      mine: allowed
        ? s.notices
            .filter((n) => n.orgId === orgId && n.ownerId === userId && open(s, n, now))
            .sort((a, b) => a.start - b.start)
            .map(baseInfo)
        : [],
    }
  }
  if (action === 'candidates' || action === 'suggest') {
    const base = s.notices.find((n) => n.orgId === orgId && n.id === p.noticeId)
    if (!base) fail('NOT_FOUND')
    if (base.ownerId !== userId) fail('DENIED')
    check(allowed && open(s, base, now), '本圈或这条活动当前不允许合办')
    return action === 'candidates'
      ? { notice: baseInfo(base), candidates: candidates(s, base, now) }
      : suggest(ctx, base)
  }
  const m = s.merges.find((x) => x.orgId === orgId && x.id === p.id)
  if (!m) fail('NOT_FOUND')
  if (action === 'detail') {
    if (!visible(s, m, userId)) fail('DENIED')
    return view(ctx, m, true)
  }
  const src = sources(s, m)
  if (action === 'activate' && m.newId && ['activated', 'confirming'].includes(m.state)) {
    if (m.config.hostId !== userId) fail('DENIED')
    return { id: m.newId, already: true }
  }
  if (action === 'cancel') {
    if (m.state === 'confirming') {
      if (m.config.hostId !== userId) fail('DENIED')
      const n = s.notices.find((x) => x.orgId === orgId && x.id === m.newId)
      n.cancelledAt = now
      advance(s, ctx)
    } else {
      check(!m.recommendation || m.mutual, '请在合办意向中回复')
      check(negotiating(m) && m.createdBy === userId, '仅建议发起人可取消协商中的建议')
      close(services, m, 'cancelled', '建议已取消，原场不变。', now)
    }
    return { state: m.state }
  }
  check(negotiating(m) && now < m.expiresAt && valid(s, m, src), '合办协商已结束或已超时，请刷新')
  if (action === 'withdraw') {
    check(m.consents[userId] === 'agree', '只有已同意的负责人能撤回意向')
    close(services, m, 'cancelled', '有负责人撤回合办意向，协商已关闭，原报名不变。', now)
    return { state: m.state }
  }
  if (action === 'reply') {
    check(m.state === 'pending', '合办意向阶段已结束')
    check(m.consents[userId] !== 'agree', '你已同意此次协商')
    check(owners(m).includes(userId), '只有本次合办的发起人可以回复')
    check(p.decision === 'agree' || p.decision === 'reject', '请选择同意或拒绝')
    if (m.recommendation) {
      const invite = s.messages.find(
        (x) => x.orgId === orgId && x.recipientId === userId && x.eventKey === 'recommend:' + m.id
      )
      if (invite && !invite.readAt) invite.readAt = now
    }
    m.consents[userId] = p.decision
    if (p.decision === 'reject') {
      feedback.record(ctx, m, p.reason)
      close(services, m, 'rejected', '有发起人拒绝合办，原场不变。', now)
    } else if (owners(m).every((uid) => m.consents[uid] === 'agree')) {
      claim(ctx, m, src)
      m.state = 'agreed'
      if (m.flex) m.mutual = true
      if (m.recommendation) {
        m.mutual = true
        signal(
          services,
          m,
          owners(m).filter((id) => id !== m.createdBy),
          '各方都有意合办，等待先发布的一方拟定方案'
        )
      }
      signal(services, m, [m.createdBy], '各方同意合办，请拟定最终方案')
    }
    return { state: m.state }
  }
  if (action === 'confirm') return proposal(ctx, m)
  if (action === 'review') return review(ctx, m, src)
  check(m.state === 'transferring', '当前不在征集转场意愿阶段，请先完成共同确认')
  if (p.planId !== undefined && p.planId !== m.config.planId) fail('STALE')
  if (action === 'transfer') {
    check(typeof p.decision === 'boolean', '请选择是否参加新场次')
    const entries = pool(src).get(userId)
    check(entries, '你没有可转场的正式报名')
    check(entries.length === 1 || !p.decision, '存在多条重叠报名，请先保留一条再同意转场')
    if (p.ticket !== undefined && p.ticket !== transferTicket(m, entries)) fail('STALE')
    if (p.decision)
      check(positions.available(s, { ...m.config, orgId }, userId), '你的可用时段未覆盖合办场次')
    if (p.decision)
      check(
        !conflict(
          s,
          m.config,
          userId,
          entries.map((t) => t[0])
        ),
        '新场次与你的其他活动时间冲突'
      )
    m.transfers[userId] = { at: now, decision: p.decision, ticket: JSON.stringify(entries) }
    return { decision: p.decision }
  }
  if (action === 'activate') {
    if (m.config.hostId !== userId) fail('DENIED')
    return reserve(ctx, m, src)
  }
  fail('NOT_FOUND')
}
const extensions = {}
for (const [action, fields] of Object.entries({
  list: '',
  detail: 'id',
  candidates: 'noticeId',
  suggest: 'noticeId noticeIds',
  reply: 'id decision reason',
  confirm: 'id title hostId capacity minimum venueLimit start end place',
  review: 'id planId decision reason',
  transfer: 'id decision planId ticket',
  activate: 'id planId',
  withdraw: 'id',
  cancel: 'id',
})) {
  extensions['merge.' + action] = {
    fields,
    member: true,
    write: !['list', 'detail', 'candidates'].includes(action),
    handle: (ctx) => handle(action, ctx),
  }
}
module.exports = { extensions, labels, MERGE_TTL: DAY, advance, recommend, repeated, proposeFlex }
