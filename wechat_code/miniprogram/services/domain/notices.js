// 本地扩展。成员、规则、代发授权和站内信沿用原来的圈子服务。
const { fail } = require('./identity')
const events = require('./events')
const { constraints } = require('./mergeMatch')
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
  if (n.mergeLock) return n.provisional ? '转场待确认' : '名额预留中'
  if (n.state !== 'open')
    return { cancelled: '已取消', solved: '已解决', hidden: '已下架' }[n.state]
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
function view(ctx, n, full) {
  const { state: s, userId, orgId, now } = ctx
  const mine = n.ownerId === userId
  const signed = n.entries.filter((e) => !e.waiting)
  const item = {
    // 同一次读取返回招募和场次快照，避免两次请求之间发生补位导致名单不同步。
    session: n.kind === 'event' ? events.summary(ctx, n, full) : null,
    id: n.id,
    title: n.title,
    category: n.category,
    area: n.area,
    kind: n.kind,
    sample: !!n.sample,
    excerpt: n.description,
    place: n.place,
    author: name(s, orgId, n.ownerId),
    agent: n.authorId !== n.ownerId ? name(s, orgId, n.authorId) : '',
    mine,
    viaMe: n.authorId === userId && !mine,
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
    entry: n.entries.find((e) => e.userId === userId) || null,
  }
  if (!full) return item
  return {
    ...n,
    ...item,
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
      gap: Math.max(0, r.minimum - signed.filter((e) => e.role === r.name).length),
    })),
    entries: mine ? n.entries.map((e) => ({ ...e, name: name(s, orgId, e.userId) })) : [],
    reported: s.noticeReports.some((r) => r.id === n.id && r.userId === userId),
  }
}

function handle(action, ctx) {
  const { state: s, services, userId, orgId, now, id, payload: p } = ctx
  const org = s.orgs.find((o) => o.orgId === orgId)
  const areas = areasFor(org)
  const local = (n) => n.orgId === orgId
  const n = s.notices.find((x) => local(x) && x.id === p.id)
  const me = member(s, orgId, userId)
  const send = (recipientId, title, targetId, kind = 'event') =>
    services.notify({ recipientId, title, targetId, kind })
  if (action === 'detail' && !me) {
    if (!n || !n.publicSummary || n.state !== 'open' || now >= n.deadline) fail('NOT_FOUND')
    return {
      summary: true,
      title: n.title,
      category: n.category,
      area: n.area,
      orgName: org.name,
      start: n.start,
    }
  }
  if (action === 'list') {
    const rows = s.notices
      .filter(local)
      .filter(
        (x) =>
          x.state !== 'hidden' ||
          [x.ownerId, x.authorId].includes(userId) ||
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
    if (n) check(n.state === 'open' && n.deadline > now, '已结束的需求不可编辑')
    if (n) check(!n.mergeLock, '合办确认期间不可编辑活动')
    const grants = s.grants.filter(
      (g) =>
        local(g) &&
        g.agentId === userId &&
        g.status === 'active' &&
        g.expiresAt > now &&
        member(s, orgId, g.ownerId)
    )
    return {
      orgName: org.name,
      areas,
      allowMerge:
        !(n && n.mergedFrom) &&
        services.snapshot().allowMerge &&
        services.snapshot(n && n.ruleVersion).allowMerge,
      grants: grants.map((g) => ({
        grantId: g.grantId,
        label: '代 ' + name(s, orgId, g.ownerId) + ' 发布',
      })),
      item: n ? view(ctx, n, true) : null,
    }
  }
  if (action === 'create') {
    const ownerId = p.grantId ? services.checkGrant(p.grantId) : userId
    const rule = services.snapshot()
    const data = validate(p.draft, areas, rule, now)
    const key = id()
    s.notices.unshift({
      ...data,
      id: key,
      ownerId,
      authorId: userId,
      orgId,
      createdAt: now,
      version: 1,
      ruleVersion: rule.ruleVersion,
      entries: [],
      state: 'open',
    })
    if (ownerId !== userId)
      send(ownerId, name(s, orgId, userId) + ' 已为你代发《' + data.title + '》', key)
    return { id: key }
  }
  const owner = n && n.ownerId === userId
  const entry = n && n.entries.find((e) => e.userId === userId)
  // 已下架场次的退出者仍能从旧消息查到本人退出结果，不再加载活动内容和名单。
  if (
    action === 'detail' &&
    n &&
    n.state === 'hidden' &&
    n.kind === 'event' &&
    !owner &&
    !entry &&
    n.authorId !== userId
  ) {
    const receipt = (s.eventHistory || [])
      .filter((h) => h.orgId === orgId && h.id === n.id && h.userId === userId)
      .pop()
    if (receipt) return { withdrawn: true, title: n.title, reason: receipt.reason, at: receipt.at }
  }
  if (!n || (n.state === 'hidden' && !owner && n.authorId !== userId && !entry)) fail('NOT_FOUND')
  if (action === 'detail') return view(ctx, n, true)
  if (action === 'star') {
    s.noticeStars = s.noticeStars.filter((f) => f.id !== n.id || f.userId !== userId)
    if (p.enabled) s.noticeStars.push({ id: n.id, userId })
    return { starred: !!p.enabled }
  }
  if (action === 'report') {
    if (owner || n.authorId === userId) fail('DENIED')
    check(!s.noticeReports.some((r) => r.id === n.id && r.userId === userId), '已经举报过该需求')
    const reason = clean(p.reason, 120, '举报原因')
    s.noticeReports.push({ id: n.id, userId, orgId, reason, createdAt: now })
    s.members
      .filter((m) => local(m) && m.role === 'admin' && m.status === 'active')
      .forEach((m) => send(m.userId, '收到举报《' + n.title + '》 · ' + reason, n.id, 'report'))
    return { reported: true }
  }
  if ((action === 'join' || action === 'update') && now >= n.deadline) check(false, '报名已截止')
  if (n.version !== p.version) fail('STALE')
  if (n.mergeLock && action !== 'leave')
    check(false, '合办确认期间暂时保留原场名额，不能报名或调整活动')
  if (action === 'join' || action === 'leave') {
    if (owner) fail('DENIED')
    if (action === 'join') {
      check(!entry, '你已经报名')
      check(['招募中', '可候补', '求助中'].includes(status(n, now)), '招募已结束或名额已满')
      check(!n.roles.length || n.roles.some((r) => r.name === p.role), '请选择报名岗位')
      const waiting = status(n, now) === '可候补'
      if (n.kind === 'event' && !waiting) events.checkSlot(s, n, userId)
      n.entries.push({
        userId,
        waiting,
        role: n.roles.length ? p.role : '',
        at: now,
        entryId: id(),
      })
      if (n.kind === 'event' && !waiting)
        services.notify({
          recipientId: userId,
          targetId: 'event:' + n.id,
          kind: 'event',
          title: '《' + n.title + '》报名成功，请确认参加',
        })
      send(
        n.ownerId,
        name(s, orgId, userId) + (waiting ? ' 已登记候补' : ' 已报名') + '《' + n.title + '》',
        n.id
      )
    } else {
      check(entry && n.state === 'open' && (!n.start || n.start > now), '当前无法退出')
      if (n.kind === 'event')
        events.exit(
          s,
          n,
          entry,
          now,
          entry.inviteUntil ? '拒绝补位' : entry.reconfirm ? '不同意变更，自愿退出' : '主动退出'
        )
      else n.entries = n.entries.filter((e) => e.userId !== userId)
      send(n.ownerId, name(s, orgId, userId) + ' 已退出《' + n.title + '》', n.id)
    }
  } else {
    if (!owner) fail('DENIED')
    if (action === 'update') {
      check(n.state === 'open' && n.deadline > now, '已结束的需求不可编辑')
      Object.assign(n, validate(p.draft, areas, services.snapshot(n.ruleVersion), now, n))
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
        check(
          events.live(n) && !n.entries.some((e) => e.attendance),
          '已结案或已核验的活动不能取消'
        )
        n.cancelledAt = now
        for (const e of n.entries) delete e.inviteUntil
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
  join: 'id version role',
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
module.exports = { extensions, initialize, categories, validate }
