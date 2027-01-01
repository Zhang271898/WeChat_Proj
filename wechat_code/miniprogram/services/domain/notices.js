// 本地扩展。成员、规则、代发授权和站内信沿用原来的圈子服务。
const { fail } = require('./identity')
const events = require('./events')
const reports = require('./reports')
const { canOpenGroup } = require('./groups')
const delegation = require('./delegation')
const positions = require('./positions')
const { hasPending } = require('./verification')
const { constraints } = require('./mergeMatch')
const { locationFor, publicText, shareTitle, readVenue, rememberPlace } = require('./location')
const DAY = 86400000
const categories = ['活动招募', '学习组队', '体育运动', '生活互助', '社区服务', '乡村互助']
const extraAreas = {
  school: ['西区', '图书馆', '体育馆'],
  community: ['中心广场', '活动室'],
  village: ['村委会', '田间'],
}
const areasFor = (org) => org.areas.map((a) => a.name).concat(extraAreas[org.type] || [])
const check = (ok, hint) => {
  if (!ok) fail('INVALID', null, { hint })
}
const clean = (s, max, label, optional = false) => {
  check(
    typeof s === 'string' && (optional || s.trim()) && s.length <= max,
    '请检查' + label + '（最多 ' + max + ' 字）'
  )
  return s.trim()
}
const count = (n) => Number.isInteger(n) && n > 0 && n <= 999
const member = (s, orgId, uid) =>
  s.members.find((m) => m.orgId === orgId && m.userId === uid && m.status === 'active')
function name(s, orgId, uid) {
  const user = s.profiles.find((u) => u.userId === uid)
  return user && !s.hidden.some((h) => h.orgId === orgId && h.userId === uid)
    ? user.name
    : '同圈成员'
}

// 只初始化一次。旧版缓存也能增加需求，不覆盖已有成员、授权或消息。
function initialize(s, now) {
  if (s.notices) return false
  s.notices = []
  s.noticeStars = []
  s.noticeReports = []
  const examples = [
    [
      '校园手机课堂招募志愿者',
      0,
      '东区',
      '带长者练习拍照、视频通话和调节字体。欢迎有耐心的同学一起备课。',
      'u02',
      6,
      2,
      '讲师',
    ],
    [
      '图书馆英语口语搭子',
      1,
      '图书馆',
      '带一本喜欢的书，用英语分享一段故事，每人十分钟。',
      'u04',
      4,
      1,
    ],
    [
      '羽毛球双打还差两人',
      2,
      '体育馆',
      '场地已订，自带球拍。新手也欢迎，先热身再轮换。',
      'u01',
      2,
      3,
    ],
    [
      '借一辆小推车搬书',
      3,
      '西区',
      '需要把两箱图书送到捐赠点，用完当天归还。时间可以商量。',
      'u02',
      0,
      0,
    ],
    ['邻里花园周末养护', 4, '邻里中心', '一起给花圃除草、换土，现场提供手套和工具。', 'u01', 5, 4],
    ['帮忙分装当季蔬菜', 5, '村民广场', '和村民一起分装蔬菜，完成后送到合作社。', 'u01', 8, 2],
  ]
  examples.forEach(([title, cat, area, description, ownerId, capacity, days, role], i) => {
    const orgId = i < 4 ? 'org01' : i === 4 ? 'org02' : 'org03'
    const start = new Date(now)
    start.setDate(start.getDate() + days)
    start.setHours(15, 0, 0, 0)
    s.notices.push({
      id: 'sample-' + i,
      orgId,
      ownerId,
      authorId: ownerId,
      title,
      description,
      category: categories[cat],
      area,
      place: area,
      images: [],
      reward: '',
      publicSummary: false,
      createdAt: now - (i + 1) * 60000,
      kind: capacity ? 'event' : 'help',
      capacity,
      minimum: capacity ? 2 : 0,
      start: capacity ? +start : 0,
      end: capacity ? +start + 7200000 : 0,
      deadline: capacity ? +start - 3600000 : now + DAY - (i + 1) * 60000,
      days: 1,
      waitlist: !!capacity,
      roles: role ? [{ name: role, minimum: 1, skill: '能独立演示手机操作' }] : [],
      merge: false,
      ruleVersion: 1,
      version: 1,
      entries: [],
      state: 'open',
      sample: true,
    })
  })
  return true
}

function status(n, now) {
  if (n.mergeLock) return events.mergePhase(n)
  if (n.state !== 'open')
    return { cancelled: '已取消', solved: '已解决', hidden: '已下架' }[n.state]
  if (n.convertedEventId) return '已转活动'
  if (now >= n.deadline) return '已截止'
  if (n.kind === 'help') return '求助中'
  if (n.entries.filter(events.reserved).length >= n.capacity)
    return n.waitlist ? '可候补' : '已满员'
  return '招募中'
}
function validate(d, areas, rules, now, old) {
  check(d && ['event', 'help'].includes(d.kind), '请选择发布类型')
  check(categories.includes(d.category) && areas.includes(d.area), '请选择分类和区域')
  const images = d.images
  check(
    Array.isArray(images) &&
      images.length <= 3 &&
      images.every(
        (path) => typeof path === 'string' && /\/jl-notice-[a-z0-9-]+\.(jpg|png)$/.test(path)
      ),
    '请重新选择图片'
  )
  const data = {
    kind: d.kind,
    category: d.category,
    area: d.area,
    title: clean(d.title, 40, '标题'),
    place: clean(d.place, 60, '地点', true),
    description: clean(d.description, 600, '需求说明'),
    reward: clean(d.reward, 80, '回报说明', true),
    publicSummary: !!d.publicSummary,
    merge: d.kind === 'event' && !!d.merge && rules.allowMerge,
    waitlist: false,
    roles: [],
    images,
    start: 0,
    end: 0,
    minimum: 0,
    capacity: 0,
    days: 1,
  }
  data.venue = readVenue(d.venue, data.place, old)
  if (d.kind === 'help') {
    check(count(d.days) && d.days <= 15, '求助展示时间为 1 至 15 天')
    data.days = d.days
    data.deadline = (old ? old.createdAt : now) + DAY * d.days
    check(data.deadline > now, '展示期限自首次发布起算，请延长展示时间')
  } else {
    check(data.place, '请填写活动地点')
    if (data.merge) Object.assign(data, constraints(d))
    check(
      [d.start, d.end, d.deadline].every(Number.isSafeInteger) &&
        d.deadline > now &&
        d.deadline <= d.start &&
        d.start < d.end,
      '报名截止须晚于现在且不晚于开始，结束须晚于开始'
    )
    check(
      count(d.minimum) && count(d.capacity) && d.minimum <= d.capacity,
      '人数限 1 至 999 人，最低人数不能超过名额上限'
    )
    check(Array.isArray(d.roles) && d.roles.length <= 5, '最多设置 5 个岗位')
    check(d.requireQualification === undefined || typeof d.requireQualification === 'boolean',
      '请核对岗位资格设置')
    check(!d.requireQualification || d.roles.length, '请先添加需要确认资格的岗位')
    data.requireQualification = !!d.requireQualification
    const roles = d.roles.map((r) => {
      check(r && count(r.minimum), '请填写岗位最低人数')
      return {
        name: clean(r.name, 16, '岗位名称'),
        minimum: r.minimum,
        skill: clean(r.skill, 60, '技能要求', true),
      }
    })
    check(new Set(roles.map((r) => r.name)).size === roles.length, '岗位名称不能重复')
    check(
      roles.reduce((sum, r) => sum + r.minimum, 0) <= d.capacity,
      '岗位最低人数之和不能超过名额上限'
    )
    Object.assign(data, {
      start: d.start,
      end: d.end,
      deadline: d.deadline,
      roles,
      minimum: d.minimum,
      capacity: d.capacity,
      waitlist: !!d.waitlist,
    })
  }
  if (old && old.entries.length) {
    check(!!data.requireQualification === !!old.requireQualification, '请在岗位管理中调整资格要求')
    check(data.venue === (old.venue || ''), '已有报名，请在活动管理中调整场地')
    for (const k of [
      'kind',
      'area',
      'place',
      'start',
      'end',
      'deadline',
      'minimum',
      'capacity',
      'waitlist',
      'roles',
    ]) {
      check(
        JSON.stringify(data[k]) === JSON.stringify(old[k]),
        '已有报名，不能更改时间、地点、名额和岗位等安排'
      )
    }
  }
  return data
}
// 三种发布都在当前写入事务内校验、落库。只接受业务模块构造的关联信息。
function publish(ctx, draft, ownerId, source) {
  const { state, userId, orgId, now, services } = ctx
  const rule = services.snapshot()
  const areas = areasFor(state.orgs.find((o) => o.orgId === orgId))
  const n = {
    ...validate(draft, areas, rule, now),
    id: ctx.id(), ownerId, authorId: userId, orgId, createdAt: now, version: 1,
    ruleVersion: rule.ruleVersion, entries: [], state: 'open',
  }
  if (source) {
    events.checkSlot(state, n, ownerId)
    if (source.groupId) n.groupId = source.groupId
    if (source.helpId) n.helpId = source.helpId
  }
  state.notices.unshift(n)
  return n
}
function createEvent(ctx, draft, source = {}) {
  return publish(ctx, {
    ...draft, kind: 'event', publicSummary: false, merge: false,
  }, ctx.userId, source)
}
function enroll(ctx, n, role, allowWaiting, expected) {
  const { state: s, orgId, userId, services, now } = ctx
  if (n.orgId !== orgId || !member(s, orgId, userId) || userId === n.ownerId) fail('DENIED')
  check(now < n.deadline, '报名已截止')
  check(!n.mergeLock, '合办确认期间暂时保留原场名额，不能报名或调整活动')
  check(!n.entries.some((e) => e.userId === userId), '你已经报名')
  const label = status(n, now)
  let waiting = label === '可候补'
  check(
    (waiting && allowWaiting) || label === '求助中' || (label === '招募中' && events.live(n)),
    '招募已结束或名额已满'
  )
  // 用当前版本的显示名定位岗位，报名仍保存原始名称，便于补位及合办。
  const matches = n.roles.filter((r) => publicText(n, r.name) === role)
  check(!n.roles.length || matches.length === 1, '请选择报名岗位')
  const roleName = n.roles.length ? matches[0].name : ''
  if (n.kind === 'event') {
    positions.assertEligible(s, n, userId, roleName)
    if (!waiting && !events.roleFits(n, roleName)) {
      check(allowWaiting && n.waitlist, '剩余名额需留给其他必要岗位')
      waiting = true
    }
  }
  // 以本次事务判定的总名额和岗位保留名额为准。发信、占位和补位统计前核对本人的选择。
  if (expected !== undefined && expected !== 'either' && expected !== (waiting ? 'waiting' : 'formal'))
    fail('STALE', 'expected', { hint: waiting
      ? '当前仅可候补，未登记。请重新核对报名方式。'
      : '当前有正式名额，未报名。请重新核对报名方式。' })
  const entry = {
    userId, waiting, role: roleName, at: now, entryId: ctx.id(),
  }
  if (n.kind === 'event' && !waiting) {
    events.checkSlot(s, n, userId)
    events.fillVacancy(s, n, now)
    services.notify({
      recipientId: userId, targetId: 'event:' + n.id, kind: 'event',
      title: '《' + n.title + '》报名成功，请确认参加',
    })
  }
  n.entries.push(entry)
  n.version++
  services.notify({
    recipientId: n.ownerId, targetId: n.id, kind: 'event',
    title: name(s, orgId, userId) + (n.kind === 'help' ? ' 已响应求助' : waiting ? ' 已登记候补' : ' 已报名') + '《' + n.title + '》',
  })
  return entry
}
function joinEvent(ctx, n, role = '') {
  check(n && n.kind === 'event', '请选择定时活动')
  return enroll(ctx, n, role, false)
}
const hasRemoval = (s, n) => (s.eventHistory || []).some(
  (h) => h.orgId === n.orgId && h.id === n.id && h.removed
)
function view(ctx, n, full) {
  const { state: s, userId, orgId, now } = ctx
  const mine = n.ownerId === userId
  const location = locationFor(ctx, n)
  const show = (text) => (mine ? text : publicText(n, text))
  const entry = n.entries.find((e) => e.userId === userId)
  const signed = n.entries.filter((e) => !e.waiting)
  const item = {
    // 同一次读取返回招募和场次快照，避免两次请求之间发生补位导致名单不同步。
    session: n.kind === 'event' ? events.summary(ctx, n, full, location) : null,
    id: n.id,
    title: show(n.title),
    category: n.category,
    area: n.area,
    kind: n.kind,
    sample: !!n.sample,
    excerpt: show(n.description),
    ...location,
    author: name(s, orgId, n.ownerId),
    agent: n.authorId !== n.ownerId ? name(s, orgId, n.authorId) : '',
    mine,
    viaMe: n.authorId === userId && delegation.activeAuthor(s, n, now),
    status: status(n, now),
    createdAt: n.createdAt,
    start: n.start,
    deadline: n.deadline,
    capacity: n.capacity,
    signed: signed.length,
    waiting: n.entries.length - signed.length,
    reservedCount: n.entries.filter((e) => e.inviteUntil).length,
    version: n.version,
    starred: s.noticeStars.some((f) => f.id === n.id && f.userId === userId),
    entry: entry ? { ...events.publicEntry(entry), role: show(entry.role) } : null,
  }
  if (!full) return item
  const report = s.noticeReports.find((r) => r.orgId === orgId && r.id === n.id && r.userId === userId)
  const converted = n.convertedEventId &&
    s.notices.find((x) => x.orgId === orgId && x.id === n.convertedEventId && x.helpId === n.id)
  const invited = entry && (n.helpInvites || []).some(
    (i) => i.userId === userId && i.entryId === entry.entryId
  )
  return {
    // 按字段构造详情，不能将原始记录、历史地点或内部快照展开给客户端。
    ...item,
    orgId,
    ownerId: n.ownerId,
    authorId: n.authorId,
    state: n.state,
    groupOnly: !!n.groupId,
    kindLocked: mine && hasRemoval(s, n),
    requireQualification: !!n.requireQualification,
    rolesChanged: !!n.roleChange,
    canOpenGroup: canOpenGroup(s, orgId, userId, n),
    fromHelp: !!n.helpId,
    converted: !!n.convertedEventId,
    convertedEventId: converted && (mine || (n.state === 'open' && converted.state !== 'hidden'))
      ? converted.id : '',
    invited: !!invited,
    description: item.excerpt,
    reward: show(n.reward),
    images: location.canSeePlace ? n.images : [],
    shareTitle: shareTitle(n),
    publicSummary: n.publicSummary,
    days: n.days,
    end: n.end,
    minimum: n.minimum,
    waitlist: n.waitlist,
    merge: n.merge,
    ruleVersion: n.ruleVersion,
    mergeLock: n.mergeLock || '',
    mergedFrom: n.mergedFrom,
    provisional: !!n.provisional,
    venueLimit: n.venueLimit,
    minMinutes: n.minMinutes,
    requires: show(n.requires),
    provides: show(n.provides),
    lastChange: item.session && item.session.lastChange,
    // 代发者和普通报名者不获取负责人专属的建议入口。
    recommendations:
      mine && n.merge && n.kind === 'event'
        ? (s.merges || [])
            .filter(
              (m) =>
                m.orgId === orgId &&
                m.recommendation &&
                m.state === 'pending' &&
                m.sources.some((x) => x.noticeId === n.id && x.ownerId === userId)
            )
            .map((m) => ({
              id: m.id,
              sourceCount: m.sources.length,
              score: m.recommendation.score,
              minutes: m.recommendation.minutes,
              expiresAt: m.expiresAt,
              waiting: m.consents[userId] === 'agree',
            }))
        : [],
    canMerge:
      mine &&
      n.kind === 'event' &&
      n.merge &&
      n.state === 'open' &&
      !n.mergeLock &&
      !n.closedAt &&
      !n.cancelledAt &&
      now < n.deadline &&
      now < n.start &&
      ctx.services.snapshot().allowMerge,
    confirmRelease: ctx.services.snapshot(n.ruleVersion).confirmRelease,
    roles: n.roles.map((r) => ({
      ...r,
      name: show(r.name),
      skill: show(r.skill),
      gap: Math.max(0, r.minimum - signed.filter((e) => e.role === r.name).length),
    })),
    entries: mine ? n.entries.map((e) => ({ ...events.publicEntry(e), name: name(s, orgId, e.userId) })) : [],
    reported: !!report,
    canReport: !mine && n.authorId !== userId,
    reportId: report ? report.reportId : '',
  }
}

function handle(action, ctx) {
  const { state: s, services, userId, orgId, now, payload: p } = ctx
  const org = s.orgs.find((o) => o.orgId === orgId)
  const areas = areasFor(org)
  const local = (n) => n.orgId === orgId
  const n = s.notices.find((x) => local(x) && x.id === p.id && events.visible(ctx, x))
  const me = member(s, orgId, userId)
  const send = (recipientId, title, targetId, kind = 'event') =>
    services.notify({ recipientId, title, targetId, kind })
  if (action === 'detail' && !me) {
    if (!n || !n.publicSummary || n.state !== 'open' || now >= n.deadline) fail('NOT_FOUND')
    return {
      summary: true,
      title: shareTitle(n),
      category: n.category,
      area: n.area,
      orgName: org.name,
      start: n.start,
    }
  }
  if (action === 'list') {
    const rows = s.notices
      .filter((x) => local(x) && events.visible(ctx, x))
      .filter(
        (x) =>
          x.state !== 'hidden' ||
          x.ownerId === userId ||
          (x.authorId === userId && delegation.activeAuthor(s, x, now)) ||
          x.entries.some((e) => e.userId === userId)
      )
    return {
      orgName: org.name,
      areas,
      items: rows.map((x) => view(ctx, x, false)).sort((a, b) => b.createdAt - a.createdAt),
    }
  }
  if (action === 'form') {
    if (p.id && (!n || n.ownerId !== userId)) fail('DENIED')
    if (n && n.convertedEventId) fail('DENIED')
    if (n) check(n.state === 'open' && n.deadline > now, '已结束的需求不可编辑')
    if (n) check(!n.mergeLock, '合办确认期间不可编辑活动')
    const grants = s.grants.filter(
      (g) =>
        local(g) &&
        g.agentId === userId &&
        g.status === 'active' &&
        !g.noticeId &&
        g.expiresAt > now &&
        member(s, orgId, g.ownerId)
    )
    return {
      orgName: org.name,
      areas,
      allowMerge:
        !(n && (n.mergedFrom || n.groupId || n.helpId)) &&
        services.snapshot().allowMerge &&
        services.snapshot(n && n.ruleVersion).allowMerge,
      grants: grants.map((g) => ({
        grantId: g.grantId,
        ...g.scope,
        label: '代 ' + name(s, orgId, g.ownerId) + ' 发布' + (g.scope ? ' · ' + g.scope.title : ''),
      })),
      item: n ? view(ctx, n, true) : null,
    }
  }
  if (action === 'create') {
    const ownerId = p.grantId ? services.checkGrant(p.grantId) : userId
    const data = publish(ctx, p.draft, ownerId)
    if (ownerId !== userId) {
      delegation.bind(ctx, p.grantId, data)
      send(ownerId, name(s, orgId, userId) + ' 已为你代发《' + data.title + '》', data.id)
    }
    return { id: data.id }
  }
  const owner = n && n.ownerId === userId
  const agent = n && n.authorId === userId && delegation.activeAuthor(s, n, now)
  const entry = n && n.entries.find((e) => e.userId === userId)
  // 已下架场次的退出者仍能从旧消息查到本人退出结果，不再加载活动内容和名单。
  if (
    action === 'detail' &&
    n &&
    n.state === 'hidden' &&
    n.kind === 'event' &&
    !owner &&
    !entry &&
    !agent
  ) {
    const receipt = (s.eventHistory || [])
      .filter((h) => h.orgId === orgId && h.id === n.id && h.userId === userId)
      .pop()
    if (receipt)
      return {
        withdrawn: true,
        title: publicText(n, n.title),
        reason: publicText(n, receipt.reason),
        at: receipt.at,
      }
  }
  if (!n || (n.state === 'hidden' && !owner && !agent && !entry)) fail('NOT_FOUND')
  if (action === 'detail') return view(ctx, n, true)
  if (action === 'star') {
    s.noticeStars = s.noticeStars.filter((f) => f.id !== n.id || f.userId !== userId)
    if (p.enabled) s.noticeStars.push({ id: n.id, userId })
    return { starred: !!p.enabled }
  }
  if (action === 'report') {
    return reports.submit(ctx, n, clean(p.reason, 120, '举报原因'))
  }
  if ((action === 'join' || action === 'update') && now >= n.deadline) check(false, '报名已截止')
  if (n.version !== p.version) fail('STALE')
  if (n.convertedEventId && action !== 'leave' && !(action === 'state' && p.state === 'hidden'))
    check(false, '已转为定时活动，请在关联场次操作')
  if (n.mergeLock && action !== 'leave')
    check(false, '合办确认期间暂时保留原场名额，不能报名或调整活动')
  if (action === 'join') {
    if (p.expected !== undefined) {
      check(n.kind === 'event' && ['formal', 'waiting', 'either'].includes(p.expected), '请核对定时活动的报名方式')
      check(n.roles.length || !p.role, '本场没有该岗位，请重新核对')
    }
    enroll(ctx, n, p.role, true, p.expected)
    return { id: n.id }
  }
  if (action === 'leave') {
    if (owner) fail('DENIED')
    const hiddenHelp = n.kind === 'help' && n.state === 'hidden'
    check(entry && (n.state === 'open' || hiddenHelp) && (!n.start || n.start > now), '当前无法退出')
    if (n.kind === 'event')
      events.exit(
        s, n, entry, now,
        entry.inviteUntil ? '拒绝补位' : entry.reconfirm ? '不同意变更，自愿退出' : '主动退出'
      )
    else n.entries = n.entries.filter((e) => e.userId !== userId)
    const actionText = n.kind === 'help' ? ' 已取消响应' : ' 已退出'
    send(n.ownerId, name(s, orgId, userId) + actionText + '《' + n.title + '》', n.id)
  } else {
    if (!owner) fail('DENIED')
    if (action === 'update') {
      check(n.state === 'open' && n.deadline > now, '已结束的需求不可编辑')
      if (hasRemoval(s, n))
        check(p.draft && p.draft.kind === 'event', '已有移除记录，需保留活动类型供成员申请复核')
      if (n.groupId || n.helpId)
        check(p.draft && p.draft.kind === 'event' && !p.draft.merge && !p.draft.publicSummary,
          '关联场次仅支持定时活动，不可公开摘要或开启合办')
      const data = validate(p.draft, areas, services.snapshot(n.ruleVersion), now, n)
      const rolesChanged = !!data.requireQualification !== !!n.requireQualification ||
        JSON.stringify(data.roles) !== JSON.stringify(n.roles)
      // 名单暂时为空时也可能有待恢复的报名，普通编辑不能让原确认沿用到新安排。
      if (rolesChanged || ['start', 'end', 'area', 'place', 'venue'].some((k) => (n[k] || '') !== (data[k] || '')))
        n.editedArrangementVersion = n.version + 1
      if (rolesChanged) {
        delete n.roleChecks
        delete n.roleChange
      }
      if ((n.groupId || n.helpId) && (data.start !== n.start || data.end !== n.end))
        events.checkSlot(s, { ...n, start: data.start, end: data.end }, userId)
      rememberPlace(n, data.place)
      Object.assign(n, data)
      if (n.mergedFrom || !services.snapshot().allowMerge) n.merge = false
      delete n.sample
    } else {
      check(
        ['cancelled', 'solved', 'hidden'].includes(p.state) && n.state !== 'hidden',
        '无法执行此操作'
      )
      if (p.state !== 'hidden')
        check(n.state === 'open' && (p.state !== 'solved' || n.kind === 'help'), '当前状态不可变更')
      if (p.state === 'cancelled' && n.kind === 'event') {
        check(!hasPending(s, n), '请等待补签复核完成')
        check(
          events.live(n) && !n.entries.some((e) => e.attendance),
          '已结案或已核验的活动不能取消'
        )
        events.cancel(n, now)
      }
      n.state = p.state
    }
    n.entries.forEach((e) =>
      send(
        e.userId,
        '《' + n.title + '》' + (action === 'update' ? '内容有更新' : status(n, now)),
        n.id
      )
    )
  }
  n.version++
  return { id: n.id }
}
const extensions = {}
for (const [action, fields] of Object.entries({
  list: '',
  form: 'id',
  detail: 'id',
  create: 'draft grantId',
  update: 'id version draft',
  state: 'id version state',
  join: 'id version role expected',
  leave: 'id version',
  star: 'id enabled',
  report: 'id reason',
})) {
  extensions['notice.' + action] = {
    fields,
    member: action !== 'detail',
    write: !['list', 'detail', 'form'].includes(action),
    handle: (ctx) => handle(action, ctx),
  }
}
module.exports = { extensions, initialize, categories, validate, createEvent, joinEvent, areasFor }
