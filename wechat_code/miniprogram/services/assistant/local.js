const { run, fail, failure } = require('../domain/identity')
const { change, reconcile, snapshot } = require('./tasks')
const chat = require('./conversation')
const execution = require('./execution')
const hosting = require('./hosting')
const { tick } = require('./hostingClock')
const preferences = require('./preferences')
const repeat = require('./repeat')
const repeatClock = require('./repeatClock')

// 与业务共享请求校验、串行队列及当前身份。事务副本中没有活动、消息、报名和代发授权。
const fields = {
  create: 'goal intent', choose: 'id version goal intent', confirm: 'id version',
  step: 'id version', pause: 'id version', resume: 'id version', cancel: 'id version',
  revoke: 'grantId version', halt: 'revision', unhalt: 'revision',
}
const extensions = {
  ...chat.extensions,
  ...execution.extensions,
  ...hosting.extensions,
  ...preferences.extensions,
  ...repeat.extensions,
  'assistant.hostTick': { fields: 'actor', member: true, handle: () => ({ checked: true }) },
  'assistant.snapshot': { fields: 'actor', handle: ({ state, now }) => ({
    ...snapshot(state.box, state.scope), session: chat.summary(state.box),
    orders: execution.cards(state.box, now), hosts: hosting.summary(state.box),
    repeats: repeat.summary(state.box), preferenceCount: preferences.list(state.box).length,
  }) },
}
for (const op of Object.keys(fields)) {
  extensions['assistant.' + op] = {
    member: true, write: true, fields: 'actor ' + fields[op],
    handle: ({ state, payload, id, now }) => {
      const changed = change({ box: state.box, id, now, requestId: state.requestId }, op, payload)
      if (op === 'halt') hosting.pauseAll(state.box, { id, now })
      if (op === 'halt') repeat.pauseAll(state.box, { id, now })
      return changed
    },
  }
}
const emptyBox = () => ({ tasks: [], grants: [], logs: [], halted: false, revision: 0 })
const namespace = prefix => prefix + '.assistant.v1.'
function reset(prefix) {
  if (!wx.getStorageInfoSync) return
  const keys = wx.getStorageInfoSync().keys
  for (const key of keys) if (key.startsWith(namespace(prefix))) wx.removeStorageSync(key)
}
async function call(prefix, business, req, clock, who, transact) {
  const { now, userId, id } = clock
  const { orgId, payload, action } = req
  const traceId = id()
  function validateScope() {
    if (!payload || payload.actor !== userId || who() !== userId || getApp().globalData.orgId !== orgId)
      fail('STALE', 'actor', { hint: '身份或圈子已切换，请刷新后重新核对' })
  }
  try {
    validateScope()
    const org = business.orgs.find(o => o.orgId === orgId)
    if (!org) fail('NOT_FOUND')
    const me = business.members.find(m => m.orgId === orgId && m.userId === userId)
    const profile = business.profiles.find(p => p.userId === userId)
    const scope = { orgId, orgName: org.name, userId, userName: profile ? profile.name : userId,
      active: !!me && me.status === 'active', blocked: !!me && me.status === 'blocked' }
    const key = namespace(prefix) + userId + '.' + encodeURIComponent(orgId)
    const saved = scope.active && wx.getStorageSync(key)
    const box = saved ? saved.box : emptyBox()
    const revision = box.revision
    if (scope.active) {
      execution.recover(box, business, scope, now)
      if (box.memberKey !== me.memberId + '/' + me.version && (box.draft || box.topic)) {
        if (box.draft) box.draft.version++
        if (box.topic) box.topic.version++
        box.revision++
      }
      reconcile({ box, id, now }, me)
    }
    // 被暂停者与未加入者都只拿到使用说明，不读取其历史私有内容。
    const state = {
      scope, box, orgs: [org], members: me && (scope.active ||
        !['assistant.snapshot', 'assistant.conversation', 'assistant.hosting',
          'assistant.preferences', 'assistant.repeat'].includes(action)) ? [me] : [],
      rules: business.rules.filter(rule => rule.orgId === orgId),
      requests: saved ? saved.requests : [], previews: [], attempts: [], requestId: req.requestId,
    }
    // 只为这次选场绑定只读业务快照。由 run 先校验身份及重复请求，命中旧回执时无需再选场。
    let routes = extensions
    let pending = false
    const hostClock = { ...clock, orgId }
    const tickOnly = action === 'assistant.hostTick'
    const checkRepeat = tickOnly || action === 'assistant.repeat'
    if (scope.active && (checkRepeat || action === 'assistant.hosting' || action === 'assistant.hostCreate')) {
      if (checkRepeat || action === 'assistant.hosting') {
        if (req.apiVersion !== 'v1' || Object.keys(payload).some(k => k !== 'actor')) fail('INVALID')
      }
      const readBusiness = () => wx.getStorageSync(prefix) || business
      const active = action !== 'assistant.repeat' && hosting.rows(box).some(t => t.status === 'active' || t.status === 'pending')
        || checkRepeat && repeatClock.due(box, now)
      if (active || action === 'assistant.hostCreate') {
        // 先让原业务处理候补、过期和合办恢复，再用同一个串行队列读取最终名单。
        validateScope()
        const result = await transact({ apiVersion: 'v1', action: 'event.list', orgId, payload: {} })
        if (result.code !== 'OK') fail(result.code)
        business = readBusiness()
      } else if (!tickOnly && !business.notices) {
        business = JSON.parse(JSON.stringify(business))
        require('../domain/notices').initialize(business, now)
      }
      if (action !== 'assistant.hostCreate' && (hosting.rows(box).length || repeat.rows(box).length)) {
        const save = () => {
          validateScope()
          wx.setStorageSync(key, { box, requests: state.requests })
          validateScope()
        }
        const env = { box, clock: hostClock, business, validate: validateScope, save, transact, readBusiness }
        if (action !== 'assistant.repeat') await tick(env, me.memberId + '/' + me.version)
        if (checkRepeat) await repeatClock.tick(env, me.memberId + '/' + me.version)
        business = env.business
      }
    }
    if (hosting.extensions[action])
      routes = { ...extensions, [action]: hosting.route(action, business, hostClock) }
    if (repeat.extensions[action])
      routes = { ...extensions, [action]: repeat.route(action, business, hostClock) }
    if (action === 'assistant.select')
      routes = { ...extensions, [action]: chat.selection(business, clock) }
    if (execution.extensions[action]) {
      const savePending = next => {
        validateScope()
        pending = true
        wx.setStorageSync(key, { box: next.box, requests: next.requests })
        validateScope()
      }
      routes = { ...extensions, [action]: execution.route(action, { business, clock, transact, savePending }) }
    }
    const out = await run(state, req, { ...clock, traceId, fingerprint: value => value }, routes)
    if (pending && out.result.code !== 'OK') return out.result
    if (out.changed && out.state.box.revision !== state.box.revision &&
      (action === 'assistant.prefSave' || action === 'assistant.prefDelete'))
      repeat.changedPreference(out.state.box, payload.key, hostClock)
    if (action === 'assistant.conversation' && out.result.code === 'OK')
      out.result.data = execution.decorate(await chat.conversation(out.state, business, clock), out.state.box, now)
    validateScope()
    if (scope.active && (out.changed || box.revision !== revision)) {
      // 仅保留最近一个对话写请求的去重凭据，不在旧请求中积存历版草稿。
      // 偏好和周期核对表中可能含用户随后要删除的值，不在业务去重记录中留副本。
      const requests = out.state.requests.filter(r => r.action !== 'assistant.prefSave' &&
        r.action !== 'assistant.repeatPreview' && (!chat.extensions[r.action] ||
        (out.state.box.lastTurn && r.requestId === out.state.box.lastTurn.requestId)))
      wx.setStorageSync(key, { box: out.state.box, requests })
    }
    return out.result
  } catch (error) {
    if (!error.apiCode) throw error
    return failure(error, traceId, now)
  }
}
module.exports = { extensions, call, reset }
