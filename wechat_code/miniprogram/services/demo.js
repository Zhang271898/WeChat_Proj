// 本地数据和角色切换仅在 demo 模式下启用，不发送至云端。
const { createState } = require('./domain/seed')
const { run } = require('./domain/identity')
const { initialize, extensions: notices } = require('./domain/notices')
const events = require('./domain/events')
const records = require('./domain/records')
const merges = require('./domain/merges')
const reports = require('./domain/reports')
const statistics = require('./domain/statistics')
const groups = require('./domain/groups')
const help = require('./domain/helpConversion')
const delegation = require('./domain/delegation')
const positions = require('./domain/positions')
const operations = require('./domain/operations')
const verification = require('./domain/verification')
const forecast = require('./domain/forecast')
const flex = require('./domain/flex')
const support = require('./domain/support')
const { protectInbox } = require('./domain/location')
const assistant = require('./assistant/local')
const hostingReport = require('./assistant/hostingReport')
const extensions = {
  ...assistant.extensions,
  ...notices, ...events.extensions, ...records.extensions, ...merges.extensions, ...reports.extensions,
  ...statistics.extensions, ...groups.extensions, ...help.extensions, ...delegation.extensions,
  ...positions.extensions, ...operations.extensions, ...verification.extensions,
  ...forecast.extensions, ...flex.extensions, ...support.extensions,
  'flex.propose': {
    fields: 'noticeId peerId optionId', member: true, write: true,
    handle(ctx) {
      const { noticeId, peerId, optionId } = ctx.payload
      const option = flex.resolve(ctx, noticeId, peerId, optionId)
      return option.kind === 'support' ? support.propose(ctx, option) : merges.proposeFlex(ctx, option)
    },
  },
}
// 在本地写请求的事务内匹配。重试命中请求缓存时不会再运行，也不会单独写入半份通知。
const rosterChanges = [
  'notice.join',
  'notice.leave',
  'event.accept',
  'event.confirm',
  'event.leave',
  'event.remove',
  'position.switch',
]
for (const action of ['notice.create', 'notice.update', 'event.change', 'position.change', ...rosterChanges]) {
  const original = extensions[action]
  extensions[action] = {
    ...original,
    async handle(ctx) {
      const result = await original.handle(ctx)
      merges.recommend(ctx, result.id, rosterChanges.includes(action))
      return result
    },
  }
}
const KEY = 'circle.identity.demo.v1'
const users = [
  { userId: 'u03', name: '张统豪', label: '申请人' },
  { userId: 'u01', name: '管理员', label: '管理员' },
  { userId: 'u02', name: '林小满', label: '发起人' },
  { userId: 'u04', name: '周舟', label: '成员' },
  { userId: 'u05', name: '访客', label: '外圈用户' },
  { userId: 'u06', name: '陈雨', label: '备用管理员' },
]
// 给新旧演示存档提供独立复核人，已有成员身份和历史规则保持不变。
function ensureReviewer(s, now) {
  const backup = users.find((u) => u.userId === 'u06')
  if (s.profiles.some((u) => u.userId === backup.userId)) return false
  s.profiles.push(backup)
  for (const { orgId } of s.orgs) {
    if (!['org01', 'org02', 'org03'].includes(orgId)) continue
    s.members.push({
      orgId,
      memberId: 'backup-' + orgId,
      userId: backup.userId,
      role: 'admin',
      status: 'active',
      version: 1,
      createdAt: now,
    })
  }
  return true
}
function fresh() {
  const now = Date.now()
  const s = createState('u01', now)
  s.profiles = users.filter((u) => u.userId !== 'u06')
  for (const id of ['u02', 'u04'])
    s.members.push({
      orgId: 'org01',
      memberId: 'm' + id,
      userId: id,
      status: 'active',
      role: 'member',
      version: 1,
      createdAt: now,
    })
  return s
}
let queue = Promise.resolve()
let seq = 0
const id = () => Date.now().toString(36) + '-' + ++seq + '-' + Math.random().toString(36).slice(2)
const who = () => wx.getStorageSync(KEY + '.user') || 'u03'
// 仅前台运行，短时间内连续变更合并成一次检查。切换账号或圈子后只处理新身份的任务。
let visible = false, timer, changeTimer, checking = false
async function checkHosts() {
  if (!visible || checking) return
  checking = true
  try {
    const actor = who(), orgId = getApp().globalData.orgId
    const store = wx.getStorageSync(KEY + '.assistant.v1.' + actor + '.' + encodeURIComponent(orgId))
    if (!store || !store.box) return
    const hasHosts = (store.box.hosts || []).some(t =>
      ['active', 'pending'].includes(t.status) || t.status === 'done' && t.stop === 'end')
    const hasRepeats = (store.box.repeats || []).some(t =>
      t.status === 'active' || t.status === 'pending' || t.status === 'paused' && t.resumeAt)
    if (!hasHosts && !hasRepeats) return
    const result = await call({ apiVersion: 'v1', action: 'assistant.hostTick', orgId, payload: { actor } }, true)
    if (result && result.code !== 'OK' && !['STALE','DENIED'].includes(result.code))
      console.warn('自动检查暂未完成，请到助手任务中心核对。')
  } catch (_) {
    console.warn('自动检查中断，请到助手任务中心核对结果。')
  } finally {
    checking = false
  }
}
function changed() {
  if (!visible) return
  clearTimeout(changeTimer)
  changeTimer = setTimeout(checkHosts, 300)
}
function foreground(show) {
  visible = show
  clearInterval(timer)
  clearTimeout(changeTimer)
  if (visible) {
    timer = setInterval(checkHosts, 30000)
    return checkHosts()
  }
}
function call(req, automatic = false) {
  const userId = who()
  const work = queue.then(async () => {
    if (automatic && !visible) return
    const state = wx.getStorageSync(KEY) || fresh()
    // 本人确认的单次操作和已授权的托管在同一队列内复用原事务。
    const clock = { userId, id, now: Date.now() }
    const internal = typeof req.action === 'string' && req.action.startsWith('assistant.')
    const result = internal ? await assistant.call(KEY, state, req, clock, who,
        (command, guard) => runBusiness(/^assistant\.(host|repeat)/.test(req.action) ? wx.getStorageSync(KEY) || state : state,
          command, clock, guard)) : await runBusiness(state, req, clock)
    if (result.code === 'OK' && req.requestId && (!internal ||
      ['assistant.commit', 'assistant.hostCreate', 'assistant.hostControl'].includes(req.action))) changed()
    return result
  })
  queue = work.catch(() => {})
  return work
}
async function runBusiness(state, req, clock, guard) {
    const { userId, now } = clock
    const before = hostingReport.snapshot(state)
    const messageCount = state.messages.length
    const migrated = ensureReviewer(state, now)
    const seeded = /^(notice|event|merge|report|statistics|group|help|position|verification|forecast|flex|support)\./.test(req.action) && initialize(state, now)
    const upgraded = reports.migrate(state, id)
    // 先以事务前的状态核对预测时点，避免把到期清退或这次写入误当作当时的报名。
    const sampled = forecast.advance(state, clock)
    const progressed = merges.advance(state, clock)
    const advanced = events.advance(state, clock)
    const supportChanged = support.advance(state, clock)
    const casesChanged = verification.advance(state, clock)
    const reassigned = records.advance(state, clock)
    if (guard) await guard.recheck(state)
    const out = await run(
      state,
      req,
      {
        userId,
        traceId: id(),
        now,
        id,
        fingerprint: (value) => value,
        invite: (org, code) => code === 'JL2026',
        verify: async (f, path) => {
          if (f.purpose === 'appeal') {
            const ext = f.mime === 'image/png' ? 'png' : 'jpg'
            if (path !== wx.env.USER_DATA_PATH + '/jl-appeal-' + f.fileId + '.' + ext)
              throw Error('凭证路径不匹配')
          }
          return path
        },
        view: async (path) => path,
      },
      extensions
    )
    if (guard && out.result.code !== 'OK') return out.result
    // 兼容原有规则编辑器。只在首次成功启用时从对应版本继承核验名单。
    if (req.action === 'rule.activate' && out.changed && out.state.rules.length > state.rules.length) {
      const previous = state.rules.find((r) => r.orgId === req.orgId &&
        r.ruleVersion === (req.payload.restoreVersion || req.payload.version))
      if (previous && previous.verifierIds) {
        const next = out.state.rules[out.state.rules.length - 1]
        next.verifierIds = previous.verifierIds.filter((uid) => out.state.members.some((m) =>
          m.orgId === req.orgId && m.userId === uid && m.status === 'active'))
      }
    }
    if (out.result.code === 'OK' && ['rule.get', 'rule.activate'].includes(req.action)) {
      const data = out.result.data
      const rule = out.state.rules.find((r) => r.orgId === req.orgId && r.ruleVersion === data.rule.ruleVersion)
      if (rule && rule.verifierIds) data.rule.verifierIds = rule.verifierIds.slice()
    }
    if (req.action === 'grant.list' && out.result.code === 'OK') {
      for (const item of out.result.data.items) {
        const grant = out.state.grants.find((g) => g.orgId === req.orgId && g.grantId === item.grantId)
        if (grant && grant.scope) Object.assign(item, grant.scope, { used: !!grant.noticeId })
      }
    }
    if (out.changed) {
      flex.advance(out.state)
      merges.advance(out.state, clock)
      events.advance(out.state, clock)
      support.advance(out.state, clock)
      verification.advance(out.state, clock)
      records.advance(out.state, clock)
      forecast.advance(out.state, clock, state)
    }
    // 新消息在入库前处理。到期推进可能同时给不同圈子发信。
    const added = out.state.messages.length - messageCount
    if (added > 0) protectInbox(out.state, out.state.messages.slice(0, added))
    if (out.changed && ['notice.update', 'event.change', 'position.change'].includes(req.action)) {
      const n = out.state.notices.find(x => x.orgId === req.orgId && x.id === out.result.data.id)
      if (n && n.version !== (state.notices.find(x => x.id === n.id) || {}).version)
        n.hostTermsVersion = n.version
    }
    const tracked = hostingReport.track(out.state, now, before)
    // 回执中断时只能核对同请求号的业务结果。先记待核对，再提交事务。
    if (guard) guard.beforeSave()
    if (tracked || out.changed || seeded || advanced || migrated || upgraded || progressed || casesChanged ||
        reassigned || sampled || supportChanged)
      wx.setStorageSync(KEY, out.state)
    if (req.action === 'inbox.list' && out.result.code === 'OK') {
      protectInbox(out.state, out.result.data.items, req.orgId)
      reports.protectInbox(out.state, req.orgId, userId, out.result.data.items)
      groups.protectInbox(out.state, req.orgId, userId, out.result.data.items)
    }
    return out.result
}
module.exports = {
  extensions,
  users,
  who,
  call,
  foreground,
  switchUser: (i) => { wx.setStorageSync(KEY + '.user', users[i].userId); changed() },
  reset: () => {
    const data = wx.getStorageSync(KEY)
    assistant.reset(KEY)
    if (data && data.notices) {
      const { removeImages } = require('./noticeImages')
      data.notices.forEach((n) => removeImages(n.images))
    }
    if (data && data.files) {
      const proofs = data.files.filter((f) => f.purpose === 'appeal' && f.storageId)
      require('./noticeImages').removeImages(
        proofs.map((f) => f.storageId),
        'appeal'
      )
    }
    wx.removeStorageSync(KEY)
    wx.removeStorageSync(KEY + '.user')
  },
}
