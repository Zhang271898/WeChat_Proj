// 仅在本地演示中注册。身份、规则沿用原存档，授权名单与规则预览按需建立。
const { fail, internal } = require('./identity')

const templates = [
  { type: 'school', name: '校园协作', inviteMinutes: 15, confirmRelease: true, allowMerge: true },
  { type: 'community', name: '社区互助', inviteMinutes: 30, confirmRelease: true, allowMerge: false },
  { type: 'village', name: '乡村互助', inviteMinutes: 60, confirmRelease: false, allowMerge: false },
]
const check = (ok, hint) => { if (!ok) fail('INVALID', null, { hint }) }
const member = (s, orgId, uid) =>
  s.members.find((m) => m.orgId === orgId && m.userId === uid)
const active = (s, orgId, uid) => {
  const m = member(s, orgId, uid)
  return m && m.status === 'active' ? m : null
}
const admin = (s, orgId, uid) => {
  const m = active(s, orgId, uid)
  return !!m && m.role === 'admin'
}
function name(s, orgId, uid) {
  const profile = s.profiles.find((x) => x.userId === uid)
  return profile && !s.hidden.some((x) => x.orgId === orgId && x.userId === uid)
    ? profile.name : '同圈用户'
}
function latest(s, orgId) {
  return s.rules.filter((r) => r.orgId === orgId).slice(-1)[0]
}
function notify(ctx, recipientId, title) {
  ctx.services.notify({ kind: 'org', recipientId, targetId: ctx.orgId, title })
}
function settings(template, existing) {
  const rule = template === 'current' ? existing : templates.find((t) => t.type === template)
  check(rule, '请选择可用的规则模板')
  const { name, inviteMinutes, confirmRelease, allowMerge } = rule
  return { name, inviteMinutes, confirmRelease, allowMerge, checkinMode: 'host' }
}
function create(ctx) {
  const { state: s, payload: p, userId, now, id } = ctx
  const initial = settings(p.type)
  check(typeof p.name === 'string' && p.name.trim() && p.name.length <= 30, '请填写 1 至 30 字的圈名')
  check(typeof p.area === 'string' && p.area.trim() && p.area.length <= 24, '请填写 1 至 24 字的服务区域')
  const name = p.name.trim()
  check(!s.orgs.some((o) => o.name.toLowerCase() === name.toLowerCase()), '已有同名圈子，请更换名称')
  const orgId = 'org-' + id()
  // 自建圈不提供预置邀请码。名单授权另行按本人账号验证。
  s.orgs.push({
    orgId, name, type: p.type, demo: true, discoverable: true, methods: ['review'],
    areas: [{ areaId: id(), name: p.area.trim() }], categories: ['volunteer', 'study', 'life'],
  })
  s.members.push({
    orgId, userId, memberId: id(), role: 'admin', status: 'active', version: 1, createdAt: now,
  })
  s.rules.push({
    ...initial, orgId, ruleVersion: 1, effectiveAt: now, reviewerIds: [userId], verifierIds: [],
  })
  internal(s, ctx, orgId).notify({
    kind: 'org', targetId: orgId, recipientId: userId, title: '已创建本地演示圈子“' + name + '”',
  })
  return { orgId }
}

function validInvite(ctx, row) {
  if (row.orgId !== ctx.orgId || row.status !== 'pending' || row.expiresAt <= ctx.now ||
      !admin(ctx.state, ctx.orgId, row.issuerId)) return false
  const m = member(ctx.state, ctx.orgId, row.userId)
  // 拒绝过的申请只能使用管理员此后另发的授权。
  return !m || (m.status === 'pending' && [row.version, row.version + 1].includes(m.version)) ||
    (m.status === 'rejected' && row.version === m.version)
}
function detail(ctx) {
  const { state: s, orgId, userId } = ctx
  const me = member(s, orgId, userId)
  const org = s.orgs.find((o) => o.orgId === orgId)
  const base = { name: org.name, active: !!me && me.status === 'active', admin: admin(s, orgId, userId) }
  const invites = (s.joinInvites || []).filter((x) => validInvite(ctx, x))
  if (!base.admin) {
    const row = invites.find((i) => i.userId === userId)
    return { ...base, invite: row ? { id: row.id, expiresAt: row.expiresAt } : null }
  }
  const rule = latest(s, orgId)
  const members = s.members.filter((m) => m.orgId === orgId && m.status === 'active')
  return {
    ...base, version: rule.ruleVersion,
    rule: {
      ...settings('current', rule), reviewerIds: rule.reviewerIds, verifierIds: rule.verifierIds || [],
    },
    members: members.map((m) => ({
      name: name(s, orgId, m.userId), userId: m.userId, role: m.role, version: m.version,
    })),
    invites: invites.map(({ id, userId, expiresAt }) => ({ id, userId, expiresAt })),
  }
}

function authorize(ctx) {
  const { state: s, payload: { userId }, orgId, now } = ctx
  check(s.profiles.some((x) => x.userId === userId), '请核对本机演示账号编号')
  const m = member(s, orgId, userId)
  check(!m || ['pending', 'rejected'].includes(m.status), '已加入或已暂停的账号不能通过名单加入')
  if (!s.joinInvites) s.joinInvites = []
  const existing = s.joinInvites.find((i) => i.userId === userId && validInvite(ctx, i))
  if (existing) return { id: existing.id }
  const id = ctx.id()
  s.joinInvites.push({
    id, orgId, userId, issuerId: ctx.userId, version: m ? m.version : 0,
    status: 'pending', createdAt: now, expiresAt: now + 7 * 86400000,
  })
  notify(ctx, userId, '已收到名单入圈授权，请在圈子详情确认是否加入')
  return { id }
}
function respond(ctx, revoke) {
  const { state: s, payload: p, orgId, userId, now } = ctx
  const row = (s.joinInvites || []).find((i) => i.orgId === orgId && i.id === p.id)
  if (!row || (!revoke && row.userId !== userId)) fail('NOT_FOUND')
  if (!validInvite(ctx, row)) fail('STALE', null, { hint: '名单授权已失效，请重新核对' })
  row.at = now
  row.decidedBy = userId
  if (revoke) {
    row.status = 'revoked'
    notify(ctx, row.userId, '管理员已撤回名单入圈授权')
    return { id: row.id }
  }
  row.status = 'accepted'
  let m = member(s, orgId, userId)
  if (!m) {
    m = { orgId, userId, memberId: ctx.id(), version: 0 }
    s.members.push(m)
  }
  Object.assign(m, { status: 'active', role: 'member', version: m.version + 1, createdAt: now })
  delete m.reason
  delete m.statement
  delete m.fileIds
  notify(ctx, userId, '你已确认授权并加入本圈')
  notify(ctx, row.issuerId, '一位名单成员已确认加入本圈')
  return { orgId }
}

function validatePeople(ctx, rule) {
  const { state: s, orgId } = ctx
  for (const [ids, isReviewer] of [[rule.reviewerIds, true], [rule.verifierIds, false]]) {
    check(Array.isArray(ids) && ids.length === new Set(ids).size, '请核对人员选择，不能重复')
    if (isReviewer)
      check(ids.length && ids.every((uid) => admin(s, orgId, uid)), '请至少指定一名在任管理员复核')
    else check(ids.every((uid) => active(s, orgId, uid)), '核验人须为本圈有效成员')
  }
}
function configure(ctx, current, preview) {
  const { state: s, orgId, userId, now, payload: p } = ctx
  // 独立于旧版 rule.preview，避免用另一入口跳过核验人资格检查。
  s.operationPreviews = (s.operationPreviews || []).filter((x) => x.expiresAt > now)
  if (preview) {
    const rule = {
      ...settings(p.template, current), reviewerIds: p.reviewerIds, verifierIds: p.verifierIds,
    }
    validatePeople(ctx, rule)
    const result = { previewId: ctx.id(), rule, expiresAt: now + 600000 }
    s.operationPreviews.push({ ...result, orgId, userId, version: p.version })
    return result
  }
  const entry = s.operationPreviews.find((x) => x.orgId === orgId && x.userId === userId &&
    x.version === p.version && x.previewId === p.previewId)
  if (!entry) fail('STALE')
  validatePeople(ctx, entry.rule)
  const version = p.version + 1
  s.rules.push({ ...entry.rule, orgId, effectiveAt: now, ruleVersion: version })
  return { version }
}

function changeAdmin(ctx, current, handover) {
  const { state: s, orgId, userId, now, payload: p } = ctx
  const target = active(s, orgId, p.userId)
  check(target && target.role === 'member' && target.userId !== userId, '请选择本圈有效普通成员')
  if (target.version !== p.memberVersion) fail('STALE')
  target.role = 'admin'
  target.version++
  if (handover) {
    const me = member(s, orgId, userId)
    me.role = 'member'
    me.version++
    // 不修改历史规则。原复核职责交给接任者，其余在任管理员继续负责。
    const reviewers = current.reviewerIds.map((id) => id === userId ? target.userId : id)
    const reviewerIds = [...new Set(reviewers.filter((id) => admin(s, orgId, id)))]
    if (!reviewerIds.length) reviewerIds.push(target.userId)
    const verifierIds = (current.verifierIds || []).filter((id) => active(s, orgId, id))
    s.rules.push({
      ...current, reviewerIds, verifierIds, effectiveAt: now, ruleVersion: current.ruleVersion + 1,
    })
    for (const i of s.joinInvites || []) {
      if (i.orgId === orgId && i.issuerId === userId && i.status === 'pending') {
        Object.assign(i, { status: 'revoked', at: now, decidedBy: userId })
        if (i.expiresAt > now) notify(ctx, i.userId, '管理员已交接，原名单授权已撤回')
      }
    }
    notify(ctx, userId, '已交接管理权限，你仍是本圈成员')
  }
  if (!s.adminChanges) s.adminChanges = []
  s.adminChanges.push({ orgId, handover, operatorId: userId, targetId: target.userId, at: now })
  notify(ctx, target.userId, '你已成为本圈管理员，请前往圈子详情查看职责')
  return { version: latest(s, orgId).ruleVersion }
}

function manage(action, ctx) {
  ctx.services.access('org.members')
  if (action === 'authorize') return authorize(ctx)
  if (action === 'revoke') return respond(ctx, true)
  const current = latest(ctx.state, ctx.orgId)
  if (ctx.payload.version !== current.ruleVersion) fail('STALE')
  if (action === 'preview' || action === 'activate') return configure(ctx, current, action === 'preview')
  return changeAdmin(ctx, current, action === 'handover')
}
const extensions = {
  'operations.create': { global: true, write: true, fields: 'name type area', handle: create },
  'operations.detail': { handle: detail },
  'operations.accept': { write: true, fields: 'id', handle: (ctx) => respond(ctx, false) },
}
for (const [action, fields] of Object.entries({
  authorize: 'userId', revoke: 'id', handover: 'userId memberVersion version',
  appoint: 'userId memberVersion version', preview: 'version template reviewerIds verifierIds',
  activate: 'version previewId',
})) {
  extensions['operations.' + action] = {
    member: true, write: true, fields, handle: (ctx) => manage(action, ctx),
  }
}
module.exports = { extensions, templates }
