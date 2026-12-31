const { spec } = require('./contract')
const DAY = 86400000
const statuses = ['pending', 'active', 'rejected', 'blocked']
const kinds = ['org', 'event', 'invite', 'appeal', 'merge', 'report']
const errors = {
  LOGIN_REQUIRED: '请重新登录',
  ORG_REQUIRED: '请先加入这个圈子',
  INVALID: '请检查填写的内容',
  INVITE_INVALID: '邀请码无效，请向管理员核对',
  BAD_VERSION: '请更新小程序',
  NOT_FOUND: '记录不存在或暂不可见',
  DENIED: '当前身份无权执行此操作',
  KEY_REUSED: '请求编号重复，请刷新后重试',
  STALE: '数据已经更新，请刷新后重试',
  LIMIT: '操作过于频繁，请稍后重试',
  RULE_INVALID: '规则有未解决的问题',
  TEMPORARY: '服务暂时不可用，请稍后重试',
  NOT_READY: '此功能尚未接入',
}
function fail(code, field, extra = {}) {
  const err = new Error(errors[code])
  err.apiCode = code
  err.detail = { retryable: ['LIMIT', 'TEMPORARY'].includes(code), ...extra }
  if (field) err.detail.field = field
  throw err
}
function requireValue(ok, key) {
  if (!ok) fail('INVALID', key)
}
const plain = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
const validText = (x, n = 100) => typeof x === 'string' && x.trim().length > 0 && x.length <= n
const positive = (n) => Number.isSafeInteger(n) && n > 0
const pick = (v, keys) =>
  Object.keys(v).reduce((out, k) => {
    if (keys.split(' ').includes(k)) out[k] = v[k]
    return out
  }, {})
const membership = (m) => pick(m, 'memberId userId orgId status role version reason')
const ruleData = (r) =>
  pick(
    r,
    'name checkinMode confirmRelease inviteMinutes reviewerIds allowMerge ruleVersion effectiveAt',
  )
const own = (table, k) => Object.prototype.hasOwnProperty.call(table, k)
function display(s, id, orgId) {
  const user = s.profiles.find((x) => x.userId === id)
  return user && user.name && !s.hidden.some((x) => x.orgId === orgId && x.userId === id)
    ? user.name
    : '同圈用户 ' + id.slice(-6)
}
function page(rows, p, map = (x) => x) {
  const cursor = p.cursor === undefined ? '0' : p.cursor,
    limit = p.limit === undefined ? 20 : p.limit
  requireValue(typeof cursor === 'string' && /^\d{1,8}$/.test(cursor), 'cursor')
  requireValue(positive(limit) && limit <= 50, 'limit')
  const start = Number(cursor),
    end = start + limit
  return {
    items: rows.slice(start, end).map(map),
    nextCursor: end < rows.length ? String(end) : null,
  }
}
function checkVersion(value, current) {
  requireValue(positive(value), 'version')
  if (value !== current) fail('STALE', 'version', { currentVersion: current })
}
function current(s, orgId) {
  const rules = s.rules.filter((x) => x.orgId === orgId)
  if (!rules.length) fail('NOT_FOUND')
  return rules[rules.length - 1]
}
function active(s, orgId, userId) {
  return s.members.find((m) => m.orgId === orgId && m.userId === userId && m.status === 'active')
}
function notify(s, ctx, orgId, msg) {
  if (!kinds.includes(msg.kind) || !validText(msg.title, 250) || !msg.recipientId) fail('INVALID')
  if (
    msg.eventKey &&
    s.messages.some(
      (m) => m.orgId === orgId && m.eventKey === msg.eventKey && m.recipientId === msg.recipientId,
    )
  )
    return
  s.messages.unshift({
    ...pick(msg, 'recipientId kind title targetId expiresAt eventKey'),
    orgId,
    messageId: ctx.id(),
    createdAt: ctx.now,
  })
}

// 只供云端模块调用。resource 必须由调用模块从服务端查询，不可信任页面传入的归属信息。
function internal(s, ctx, orgId) {
  const userId = ctx.userId
  function access(permission, resource) {
    const m = active(s, orgId, userId)
    if (!m) fail('ORG_REQUIRED')
    if (!validText(permission)) fail('DENIED')
    if (resource && resource.orgId !== orgId) fail('NOT_FOUND')
    if (
      [
        'event.roster',
        'event.checkin',
        'event.finish',
        'event.cancel',
        'event.change',
        'event.remove',
        'event.recruit',
        'event.remind',
        'seat.review',
        'waitlist.review',
      ].includes(permission) &&
      (!resource || resource.hostId !== userId)
    )
      fail('DENIED')
    if (
      ['event.confirm', 'event.leave', 'invite.reply', 'inbox.read'].includes(permission) &&
      (!resource || resource.userId !== userId)
    )
      fail('DENIED')
    if (
      [
        'org.members',
        'org.decide',
        'rule.preview',
        'rule.activate',
        'report.decide',
        'appeal.decide',
      ].includes(permission) &&
      m.role !== 'admin'
    )
      fail('DENIED')
    return { userId, role: m.role, ruleVersion: current(s, orgId).ruleVersion }
  }
  return {
    access,
    snapshot(version) {
      access('rule.get')
      const r =
        version === undefined
          ? current(s, orgId)
          : s.rules.find((x) => x.orgId === orgId && x.ruleVersion === version)
      if (!r) fail('NOT_FOUND')
      return JSON.parse(JSON.stringify(ruleData(r)))
    },
    notify: (msg) => notify(s, ctx, orgId, msg),
    checkGrant(grantId) {
      access('notice.create')
      const g = s.grants.find(
        (x) => x.orgId === orgId && x.agentId === userId && x.grantId === grantId,
      )
      if (!g || g.status !== 'active' || g.expiresAt <= ctx.now || !active(s, orgId, g.ownerId))
        fail('DENIED')
      return g.ownerId
    },
    hide({ targetType, targetId, reportId }, hideNotice) {
      access('report.decide')
      if (!reportId || !targetId) fail('INVALID')
      if (targetType === 'profile') {
        if (!s.members.some((m) => m.userId === targetId && m.orgId === orgId)) fail('NOT_FOUND')
        if (!s.hidden.some((x) => x.orgId === orgId && x.userId === targetId))
          s.hidden.push({ orgId, userId: targetId })
        return { hidden: true }
      }
      if (!hideNotice) fail('NOT_READY')
      return hideNotice({ targetType, targetId, orgId, reportId })
    },
  }
}
function issues(s, orgId, draft) {
  const list = []
  if (!validText(draft.name, 40)) list.push('规则名称限 1 至 40 字')
  if (draft.checkinMode !== 'host') list.push('当前版本仅支持发起人核验')
  if (typeof draft.confirmRelease !== 'boolean' || typeof draft.allowMerge !== 'boolean')
    list.push('请明确超时和合办设置')
  if (!positive(draft.inviteMinutes) || draft.inviteMinutes > 1440)
    list.push('邀请时长需为 1 至 1440 分钟')
  if (
    !Array.isArray(draft.reviewerIds) ||
    !draft.reviewerIds.length ||
    draft.reviewerIds.some((id) => {
      const m = active(s, orgId, id)
      return !m || m.role !== 'admin'
    })
  )
    list.push('复核人须为本圈在任管理员')
  return list
}
function authorize(s, ctx, action, orgId, meta, p) {
  if (!ctx.userId) fail('LOGIN_REQUIRED')
  requireValue(plain(p), 'payload')
  const allowed = (meta.fields || '').split(' ')
  for (const key of Object.keys(p)) requireValue(allowed.includes(key), key)
  if (meta.global) {
    requireValue(orgId === undefined, 'orgId')
    return {}
  }
  requireValue(validText(orgId), 'orgId')
  const org = s.orgs.find((x) => x.orgId === orgId)
  if (!org) fail('NOT_FOUND')
  const me = s.members.find((x) => x.orgId === orgId && x.userId === ctx.userId)
  if (me && me.status === 'blocked' && !['org.detail', 'inbox.list', 'inbox.read'].includes(action))
    fail('DENIED')
  if (meta.admin || meta.member) internal(s, ctx, orgId).access(action)
  return { org, me }
}
async function dispatch(s, ctx, req, org, me) {
  const { action, orgId, payload: p } = req
  const { userId, now, id } = ctx
  const local = (x) => x.orgId === orgId
  const mine = (x) => local(x) && x.userId === userId
  const services = internal(s, ctx, orgId)
  const newMessage = (recipientId, title) =>
    services.notify({ recipientId, title, kind: 'org', targetId: orgId })
  switch (action) {
    case 'session.open':
      return {
        userId,
        displayName: display(s, userId),
        memberships: s.members.filter((m) => m.userId === userId).map(membership),
      }
    case 'org.list': {
      if (p.keyword !== undefined)
        requireValue(typeof p.keyword === 'string' && p.keyword.length <= 40, 'keyword')
      if (p.type !== undefined)
        requireValue(['school', 'community', 'village'].includes(p.type), 'type')
      return page(
        s.orgs.filter(
          (x) =>
            x.discoverable &&
            (!p.type || x.type === p.type) &&
            x.name.includes((p.keyword || '').trim()),
        ),
        p,
        (x) => pick(x, 'orgId name type methods areas categories'),
      )
    }
    case 'org.detail':
      return {
        org: pick(org, 'orgId name type methods areas categories'),
        ...(me ? { membership: membership(me) } : {}),
      }
    case 'org.apply': {
      if (me && ['pending', 'active'].includes(me.status)) return { membership: membership(me) }
      requireValue(org.methods.includes(p.method), 'method')
      const invite = p.method === 'invite'
      if (invite) {
        requireValue(validText(p.inviteCode, 64), 'inviteCode')
        const recent = s.attempts.filter((x) => mine(x) && now - x.at < 600000)
        if (recent.length >= 5)
          fail('LIMIT', 'inviteCode', {
            retryAfterSec: Math.ceil((recent[0].at + 600000 - now) / 1000),
          })
        if (!ctx.invite(orgId, p.inviteCode.trim())) fail('INVITE_INVALID', 'inviteCode')
      } else {
        requireValue(validText(p.statement, 300), 'statement')
      }
      const ids = p.fileIds === undefined ? [] : p.fileIds
      requireValue(Array.isArray(ids) && ids.length <= 3 && (!invite || !ids.length), 'fileIds')
      for (const key of ids) {
        const f = s.files.find(
          (x) => mine(x) && x.fileId === key && x.purpose === 'org' && x.storageId && !x.bound,
        )
        requireValue(f && f.expiresAt > now, 'fileIds')
        f.bound = true
      }
      const m = me || { memberId: id(), userId, orgId, version: 0, role: 'member' }
      Object.assign(m, {
        status: invite ? 'active' : 'pending',
        createdAt: now,
        version: m.version + 1,
        fileIds: ids,
      })
      delete m.reason
      if (!invite) m.statement = p.statement.trim()
      if (!me) s.members.unshift(m)
      newMessage(userId, invite ? '已加入' + org.name : '入圈申请已提交，等待管理员审核')
      if (!invite)
        s.members
          .filter((x) => local(x) && x.status === 'active' && x.role === 'admin')
          .forEach((x) => newMessage(x.userId, '收到新的入圈申请'))
      return { membership: membership(m) }
    }
    case 'org.members': {
      if (p.status !== undefined) requireValue(statuses.includes(p.status), 'status')
      if (p.keyword !== undefined) {
        requireValue(typeof p.keyword === 'string' && p.keyword.length <= 64, 'keyword')
      }
      const keyword = (p.keyword || '').trim().toLowerCase()
      // 先限定圈子和状态，再用管理员可见的名称或编号查找，最后分页。
      const rows = s.members
        .filter((x) => local(x) && (!p.status || x.status === p.status))
        .filter(
          (x) =>
            !keyword ||
            x.userId.toLowerCase().includes(keyword) ||
            display(s, x.userId, orgId).toLowerCase().includes(keyword),
        )
        .sort((a, b) => b.createdAt - a.createdAt)
      return page(rows, p, (m) => ({
        membership: membership(m),
        displayName: display(s, m.userId, orgId),
        ...(m.status === 'pending' ? pick(m, 'statement fileIds') : {}),
      }))
    }
    case 'org.decide': {
      const m = s.members.find((x) => local(x) && x.memberId === p.memberId)
      if (!m) fail('NOT_FOUND')
      if (m.userId === userId || m.role === 'admin') fail('DENIED')
      checkVersion(p.version, m.version)
      const transitions = {
        approve: ['pending', 'active'],
        reject: ['pending', 'rejected'],
        block: ['active', 'blocked'],
        restore: ['blocked', 'active'],
      }
      requireValue(own(transitions, p.decision), 'decision')
      const [from, to] = transitions[p.decision]
      if (m.status !== from) fail('STALE')
      if (p.decision !== 'approve') {
        requireValue(validText(p.reason, 200), 'reason')
        m.reason = p.reason.trim()
      }
      m.status = to
      m.version++
      delete m.statement
      delete m.fileIds
      if (to === 'blocked')
        for (const g of s.grants) {
          if (local(g) && (g.agentId === m.userId || g.ownerId === m.userId)) g.status = 'revoked'
        }
      s.outbox.push({
        eventKey: id(),
        kind: 'access.changed',
        orgId,
        entityId: m.memberId,
        entityVersion: m.version,
        occurredAt: now,
        traceId: ctx.traceId,
        body: { userId: m.userId, status: to },
      })
      const label = {
        approve: '入圈审核通过',
        reject: '入圈申请被退回',
        block: '圈子权限已暂停',
        restore: '圈子权限已恢复',
      }
      newMessage(m.userId, label[p.decision] + (m.reason ? ' · ' + m.reason : ''))
      return { membership: membership(m) }
    }
    case 'inbox.list': {
      if (p.kind !== undefined) requireValue(kinds.includes(p.kind), 'kind')
      if (p.unreadOnly !== undefined) requireValue(typeof p.unreadOnly === 'boolean', 'unreadOnly')
      const msgs = s.messages.filter((x) => local(x) && x.recipientId === userId)
      return {
        ...page(
          msgs.filter((x) => (!p.unreadOnly || !x.readAt) && (!p.kind || x.kind === p.kind)),
          p,
          (x) => pick(x, 'messageId kind targetId title createdAt expiresAt readAt'),
        ),
        unreadCount: msgs.filter((x) => !x.readAt).length,
        preferences: s.preferences.filter(mine).map((x) => pick(x, 'kind enabled')),
      }
    }
    case 'inbox.read': {
      const m = s.messages.find(
        (x) => local(x) && x.messageId === p.messageId && x.recipientId === userId,
      )
      if (!m) fail('NOT_FOUND')
      if (!m.readAt) m.readAt = now
      return pick(m, 'messageId readAt')
    }
    case 'inbox.preference': {
      requireValue(['event', 'invite', 'appeal'].includes(p.kind), 'kind')
      requireValue(typeof p.enabled === 'boolean', 'enabled')
      const item = s.preferences.find((x) => mine(x) && x.kind === p.kind)
      if (item) item.enabled = p.enabled
      else s.preferences.push({ orgId, userId, ...p })
      return p
    }
    case 'rule.get':
      if (p.ruleVersion !== undefined) requireValue(positive(p.ruleVersion), 'ruleVersion')
      return {
        rule: services.snapshot(p.ruleVersion),
        activeVersion: current(s, orgId).ruleVersion,
      }
    case 'rule.preview': {
      checkVersion(p.version, current(s, orgId).ruleVersion)
      requireValue(plain(p.draft), 'draft')
      const draft = pick(
        p.draft,
        'name checkinMode confirmRelease inviteMinutes reviewerIds allowMerge',
      )
      const previewId = id(),
        expiresAt = now + 600000
      const problems = issues(s, orgId, draft)
      if (!problems.length)
        s.previews.push({ previewId, orgId, userId, expiresAt, draft, version: p.version })
      return {
        previewId,
        expiresAt,
        issues: problems,
        summary: problems.length
          ? '请先修正规则'
          : draft.name + '，候补邀请有效 ' + draft.inviteMinutes + ' 分钟，仅影响新活动',
      }
    }
    case 'rule.activate': {
      checkVersion(p.version, current(s, orgId).ruleVersion)
      requireValue((p.previewId !== undefined) !== (p.restoreVersion !== undefined), 'previewId')
      let draft
      if (p.restoreVersion !== undefined) {
        requireValue(positive(p.restoreVersion) && p.restoreVersion < p.version, 'restoreVersion')
        draft = services.snapshot(p.restoreVersion)
      } else {
        const preview = s.previews.find(
          (x) => mine(x) && x.previewId === p.previewId && x.version === p.version,
        )
        if (!preview || preview.expiresAt <= now) fail('STALE')
        draft = preview.draft
      }
      if (issues(s, orgId, draft).length) fail('RULE_INVALID')
      const rule = { ...draft, ruleVersion: p.version + 1, effectiveAt: now }
      s.rules.push({ ...rule, orgId })
      return { rule }
    }
    case 'grant.list':
      return page(
        s.grants.filter(
          (x) => local(x) && x.ownerId === userId && x.status === 'active' && x.expiresAt > now,
        ),
        p,
        (x) => pick(x, 'grantId agentId expiresAt status'),
      )
    case 'grant.change': {
      requireValue(validText(p.agentId) && p.agentId !== userId, 'agentId')
      requireValue(['grant', 'revoke'].includes(p.decision), 'decision')
      const grants = s.grants.filter(
        (x) => local(x) && x.agentId === p.agentId && x.ownerId === userId,
      )
      let g
      if (p.decision === 'grant') {
        if (!active(s, orgId, p.agentId)) fail('NOT_FOUND')
        requireValue(
          positive(p.expiresAt) && p.expiresAt > now && p.expiresAt - now <= 30 * DAY,
          'expiresAt',
        )
        for (const old of grants) old.status = 'revoked'
        g = {
          orgId,
          ownerId: userId,
          agentId: p.agentId,
          expiresAt: p.expiresAt,
          status: 'active',
          grantId: id(),
        }
        s.grants.unshift(g)
      } else {
        g = grants.find((x) => x.grantId === p.grantId)
        if (!g) fail('NOT_FOUND')
        g.status = 'revoked'
      }
      newMessage(p.agentId, p.decision === 'grant' ? '你已获得本圈代发权限' : '代发权限已撤销')
      return pick(g, 'grantId status expiresAt')
    }
    case 'file.prepare': {
      requireValue(['org', 'appeal', 'report'].includes(p.purpose), 'purpose')
      requireValue(['image/jpeg', 'image/png'].includes(p.mime), 'mime')
      requireValue(positive(p.bytes) && p.bytes <= 5242880, 'bytes')
      const fileId = id(),
        expiresAt = now + 900000
      const uploadPath =
        'incoming/' + orgId + '/' + fileId + (p.mime === 'image/jpeg' ? '.jpg' : '.png')
      s.files.push({ orgId, userId, ...p, fileId, uploadPath, expiresAt })
      return { fileId, uploadPath, expiresAt }
    }
    case 'file.complete': {
      const file = s.files.find((x) => mine(x) && x.fileId === p.fileId)
      if (!file || file.expiresAt <= now || file.storageId) fail('STALE')
      requireValue(validText(p.storageId, 1024), 'storageId')
      file.storageId = await ctx.verify(file, p.storageId)
      return { fileId: file.fileId }
    }
    case 'file.view': {
      const f = s.files.find((x) => local(x) && x.fileId === p.fileId && x.storageId)
      if (!f) fail('NOT_FOUND')
      const reviewing =
        me &&
        me.role === 'admin' &&
        me.status === 'active' &&
        f.purpose === 'org' &&
        s.members.some(
          (m) =>
            local(m) &&
            m.status === 'pending' &&
            m.userId === f.userId &&
            m.fileIds.includes(f.fileId),
        )
      if (!mine(f) && !reviewing) fail('DENIED')
      if (!f.bound && f.expiresAt <= now) fail('STALE')
      return { viewUrl: await ctx.view(f.storageId), expiresAt: now + 300000 }
    }
    default:
      fail('NOT_FOUND')
  }
}

function failure(error, traceId, serverAt) {
  return {
    code: error.apiCode || 'TEMPORARY',
    message: errors[error.apiCode] || errors.TEMPORARY,
    traceId,
    serverAt,
    data: null,
    error: error.detail || { retryable: true },
  }
}
function ordered(value) {
  if (Array.isArray(value)) return ['array', value.map(ordered)]
  if (!plain(value)) return value
  return [
    'object',
    Object.keys(value)
      .sort()
      .map((k) => [k, ordered(value[k])]),
  ]
}
// 每次调用在独立的副本中处理，只有成功时才提交。失败的邀请码尝试单独计数。
async function run(state, req, ctx, extensions = {}) {
  const { traceId, now, userId } = ctx
  try {
    if (!plain(req) || req.apiVersion !== 'v1') fail('BAD_VERSION')
    const { action, orgId, requestId, payload } = req
    requireValue(validText(action), 'action')
    const builtIn = own(spec, action)
    if (!builtIn && !own(extensions, action)) fail('NOT_FOUND')
    const meta = builtIn ? spec[action] : extensions[action]
    const s = meta.write ? JSON.parse(JSON.stringify(state)) : state
    const { org, me } = authorize(s, ctx, action, orgId, meta, payload)
    const ok = (data) => ({
      state: s,
      changed: !!meta.write,
      result: { code: 'OK', message: '成功', data, traceId, serverAt: now, error: null },
    })
    let fingerprint
    if (meta.write) {
      requireValue(
        typeof requestId === 'string' && /^[a-z0-9-]{16,64}$/i.test(requestId),
        'requestId',
      )
      fingerprint = ctx.fingerprint(JSON.stringify(ordered(payload)))
      s.requests = s.requests.filter((x) => x.expiresAt > now)
      const prior = s.requests.find(
        (x) =>
          x.userId === userId &&
          x.orgId === orgId &&
          x.action === action &&
          x.requestId === requestId,
      )
      if (prior) {
        if (prior.fingerprint !== fingerprint) fail('KEY_REUSED')
        return ok(prior.data)
      }
      s.previews = s.previews.filter((x) => x.expiresAt > now)
      s.attempts = s.attempts.filter((x) => x.at > now - 600000)
    }
    const data = builtIn
      ? await dispatch(s, ctx, req, org, me)
      : await meta.handle({
          state: s,
          userId,
          orgId,
          payload,
          now,
          id: ctx.id,
          services: internal(s, ctx, orgId),
        })
    if (meta.write)
      s.requests.push({ orgId, userId, action, requestId, fingerprint, data, expiresAt: now + DAY })
    return ok(data)
  } catch (error) {
    const count = error.apiCode === 'INVITE_INVALID'
    if (count)
      state = {
        ...state,
        attempts: [
          ...state.attempts.filter((x) => x.at > now - 600000),
          { orgId: req.orgId, userId, at: now },
        ],
      }
    return { state, changed: count, result: failure(error, traceId, now) }
  }
}
module.exports = { run, internal, fail, failure }
