// 仅本地演示扩展。新授权限定到一件事，旧授权继续遵守原来的范围及有效期。
const { fail } = require('./identity')

function issue(ctx) {
  const { state: s, orgId, userId, payload: p, now, services } = ctx
  if (!['event', 'help'].includes(p.kind) || typeof p.title !== 'string' ||
      !p.title.trim() || p.title.length > 40 || !Number.isSafeInteger(p.expiresAt) ||
      p.expiresAt <= now || p.expiresAt > now + 30 * 86400000)
    fail('INVALID', null, { hint: '请填写事项标题、类型和 30 天内的有效期' })
  if (p.agentId === userId || !s.members.some((m) =>
    m.orgId === orgId && m.userId === p.agentId && m.status === 'active'))
    fail('INVALID', 'agentId', { hint: '请选择本圈另一名有效成员' })
  const title = p.title.trim()
  // 防止旧版宽泛授权或同一事项的旧凭证绕过当前限制。
  for (const g of s.grants) {
    if (g.orgId === orgId && g.ownerId === userId && g.agentId === p.agentId &&
        (!g.scope || (g.scope.kind === p.kind && g.scope.title === title && !g.noticeId)))
      g.status = 'revoked'
  }
  const grantId = ctx.id()
  s.grants.unshift({
    grantId, orgId, ownerId: userId, agentId: p.agentId, expiresAt: p.expiresAt,
    status: 'active', scope: { kind: p.kind, title },
  })
  services.notify({ recipientId: p.agentId, kind: 'org', targetId: orgId, title: '你收到一项代发授权，请在发布页选择对应事项' })
  return { grantId }
}

function bind(ctx, grantId, notice) {
  const g = ctx.state.grants.find((v) => v.orgId === ctx.orgId && v.grantId === grantId)
  // 调用前 checkGrant 已在本次写事务中检查双方身份、撤销状态和有效期。
  if (g.scope) {
    if (g.noticeId || notice.kind !== g.scope.kind || notice.title !== g.scope.title)
      fail('DENIED', null, { hint: '本次授权只能按指定类型和标题代发一次' })
    g.noticeId = notice.id
  }
  notice.grantId = grantId
}
function activeAuthor(s, n, now) {
  return n.authorId !== n.ownerId && s.grants.some((g) =>
    g.orgId === n.orgId && g.ownerId === n.ownerId && g.agentId === n.authorId &&
    g.status === 'active' && g.expiresAt > now &&
    (n.grantId ? g.grantId === n.grantId : !g.scope))
}

const extensions = {
  'delegation.issue': {
    fields: 'agentId kind title expiresAt', member: true, write: true, handle: issue,
  },
}
module.exports = { extensions, bind, activeAuthor }
