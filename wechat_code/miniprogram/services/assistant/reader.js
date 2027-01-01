const { run } = require('../domain/identity')
const { spec } = require('../domain/contract')
const notices = require('../domain/notices')
const events = require('../domain/events')
const merges = require('../domain/merges')
const records = require('../domain/records')

// 不调用 demo.call，避免等待当前事务所在的队列。白名单内仍由原领域层做成员与资源权限检查。
const allowed = ['notice.list', 'notice.detail', 'notice.form', 'rule.get', 'event.list', 'event.detail',
  'merge.list', 'merge.detail', 'merge.candidates', 'record.list']
const extensions = { ...notices.extensions, ...events.extensions, ...merges.extensions, ...records.extensions }
// 只过滤按场次原规则已经失效的正式名额，包括其他圈子的日程占用。
// 不运行 events.advance，它还会邀请其他候补、写消息并改变场次版本。
function omitExpired(state, now, orgId, userId) {
  const expired = new Set()
  for (const n of state.notices) {
    if (!events.live(n) || n.provisional || now < n.deadline) continue
    const rule = state.rules.find(r => r.orgId === n.orgId && r.ruleVersion === n.ruleVersion)
    if (now < n.start && !(rule && rule.confirmRelease)) continue
    n.entries = n.entries.filter(e => {
      if (e.waiting || e.attendance || e.confirmedAt) return true
      if (n.orgId === orgId && e.userId === userId) expired.add(n.id)
      return false
    })
  }
  return expired
}
function reader(business, { userId, orgId, now, id = () => 'assistant-read' }) {
  const state = JSON.parse(JSON.stringify(business))
  const seeded = notices.initialize(state, now)
  const expired = omitExpired(state, now, orgId, userId)
  const member = state.members.some(m => m.userId === userId && m.orgId === orgId && m.status === 'active')
  return {
    now, orgId, userId, seeded,
    conflict(start, end) {
      return member && Number.isSafeInteger(start) && end > start && events.conflict(state, { start, end }, userId)
    },
    async read(action, payload = {}) {
      const entry = spec[action] || extensions[action]
      if (!member || !allowed.includes(action) || !entry || entry.write)
        throw Object.assign(Error('当前助手无权使用该功能'), { code: 'DENIED' })
      const req = { action, orgId, payload, apiVersion: 'v1' }
      const { result } = await run(state, req, { userId, now, id, traceId: id() }, extensions)
      if (result.code !== 'OK') throw Object.assign(Error(result.message), { code: result.code })
      if (action === 'record.list') {
        // 原记录页还包含分派给管理员的复核材料，助手只查看本人的结案摘要。
        return { items: result.data.items.map(({ id, category, title, role, result, label, closedAt, start, canViewEvent }) =>
          ({ id, category, title, role, result, label, closedAt, start, canViewEvent })) }
      }
      if (action === 'event.detail' && expired.has(result.data.id)) result.data.confirmationExpired = true
      return result.data
    },
  }
}
module.exports = { reader }
