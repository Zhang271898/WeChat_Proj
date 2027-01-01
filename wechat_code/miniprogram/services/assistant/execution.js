// 单次操作只接受当前对话中展示过的目标。页面不能传业务参数、执行接口名、代发授权或接收人。
const { fail } = require('../domain/identity')
const { reader } = require('./reader')
const { conversation } = require('./conversation')
const { when } = require('./draft')
const actions = require('./actions')
const cooperation = require('./cooperation')
const definitions = {
  publish: ['notice.create', '发布'], join: ['notice.join', '报名'],
  star: ['notice.star', '收藏'], remind: ['event.remind', '提醒未确认成员'],
  suggest: ['merge.suggest', '发起合办意向'],
}
const extensions = {
  'assistant.prepare': { member: true, write: true, fields: 'actor revision op targetId' },
  'assistant.configure': { member: true, write: true, fields: 'actor id version expected role qualified' },
  'assistant.review': { member: true, fields: 'actor id' },
  'assistant.commit': { member: true, write: true, fields: 'actor id version confirmed' },
  'assistant.dismiss': { member: true, write: true, fields: 'actor id version checked' },
}
const tool = op => op === 'suggest' ? cooperation : actions
const label = op => definitions[op][1]
const same = (ok, hint = '内容或名额已变化，请返回对话刷新后重新核对。') => {
  if (!ok) fail('STALE', 'version', { hint })
}
const check = (ok, field) => { if (!ok) fail('INVALID', field) }
const visible = (s, op, item) => {
  const rules = s.restrictions.join(' ')
  if (/仅查看/.test(rules)) return false
  if (op === 'publish')
    return !!(s.editing && s.preview.valid && !/不发布|不发送/.test(rules) &&
      !(s.fields.merge && /不合办|不邀请/.test(rules)))
  if (!item || item.selectable) return false
  if (op === 'suggest') return s.intent === 'merge' && item.suggest && !/不合办|不发送|不邀请/.test(rules)
  if (op === 'remind') return s.intent === 'schedule' && item.host && item.canRemind && !/不提醒|不发送/.test(rules)
  if (s.intent !== 'find') return false
  if (op === 'star') return !item.starred && !/不收藏/.test(rules)
  return op === 'join' && item.canJoin && !/不报名|不参加|不发送/.test(rules)
}
function decorate(out, box, now) {
  const s = out.session
  const latest = cards(box, now)[0]
  out.order = latest && (latest.status === 'pending' || latest.status === 'ready' ||
    box.lastTurn && box.lastTurn.id === latest.id) ? latest : null
  if (!s) return out
  if (/仅查看/.test(s.restrictions.join(' '))) {
    s.canDraft = false
    s.notes.push('本轮仅查看。如需办理，请点“新话题”重新说明。')
  }
  s.canPublish = visible(s, 'publish')
  for (const it of s.items) {
    it.operations = ['join', 'star', 'remind', 'suggest'].filter(op => visible(s, op, it))
      .map(op => ({ op, label: op === 'join' ? '核对报名' : label(op) }))
  }
  return out
}
function card(row, box, now) {
  const stale = row.status === 'ready' && (row.revision !== box.revision ||
    row.expiresAt <= now || box.memberKey !== row.memberKey || box.halted)
  const status = stale ? 'expired' : row.status
  return {
    id: row.id, version: row.version, op: row.input.op, label: label(row.input.op), title: row.title,
    at: when(row.at), until: when(row.expiresAt), status, requestId: row.requestId || '',
    statusText: { ready: '待核对', expired: '已失效', pending: '待查结果', done: '已执行',
      stopped: '已停止', closed: '已人工核对' }[status],
    result: row.summary || '', count: row.count || 0,
  }
}
function cards(box, now) {
  return [box.review, ...(box.orders || [])].filter(Boolean).map(o => card(o, box, now))
}
function finish(box, row, now, status, receipt) {
  row.status = status
  row.at = now
  if (receipt) {
    row.receipt = receipt
    row.summary = row.input.op === 'join' ? (row.waiting ? '已登记候补' : '已正式报名') :
      row.input.op === 'remind' ? '已提醒 ' + row.count + ' 位未确认成员' :
      row.input.op === 'suggest' && receipt.already ? '已沿用现有合办建议' : '已完成' + label(row.input.op)
  }
  delete row.stamp
  delete box.review
  box.orders = [row, ...(box.orders || [])]
  // 已发布草稿只能查结果。写入中断期间用户新建的另一份草稿不受影响。
  if (row.input.op === 'publish' && ['done', 'closed'].includes(status) &&
    box.draft && box.draft.id === row.sourceId && box.draft.version === row.sourceVersion)
    delete box.draft
  box.revision++
  box.lastTurn = { id: row.id, requestId: row.confirmation, action: 'commit', at: now }
}
// 业务事务已落盘，助手回执可能还没写。只根据同一人、圈子、动作及请求号核对，绝不按标题猜测或重发。
function recover(box, business, scope, now) {
  const row = box.review
  if (!row || row.status !== 'pending') return
  const prior = business.requests.find(r => r.requestId === row.requestId && r.action === row.action &&
    r.orgId === scope.orgId && r.userId === scope.userId)
  if (prior) finish(box, row, now, 'done', prior.data)
}
function context(state, business, clock) {
  return reader(business, { ...clock, orgId: state.scope.orgId })
}
async function resolve(state, business, clock, row, first = false) {
  const { session } = await conversation(state, business, clock)
  const { op, targetId } = row.input
  same(session && session.id === row.sourceId && session.version === row.sourceVersion)
  const item = session.items.find(it => it.id === targetId)
  same(visible(session, op, item), '此操作不在当前可选范围内，可能已完成、名额已变化或受本轮限制。请返回对话核对。')
  if (first && op === 'join') {
    row.input.role = item.role || ''
    row.input.expected = item.expected || ''
    row.fixed = item.expected || ''
    row.fixedRole = item.role || ''
    row.input.qualified = false
  }
  const data = await tool(op).prepare(context(state, business, clock), row.input, session)
  const stamp = JSON.stringify([state.rules[state.rules.length - 1].ruleVersion, item && item.version, data.stamp])
  return { data, stamp }
}
function receipt(row, state, business, clock) {
  return tool(row.input.op).readback(context(state, business, clock), row.input.op,
    { ...row.receipt, count: row.count }, row.input.targetId)
}
async function view(state, business, clock, id) {
  const { box, scope } = state
  const row = [box.review, ...(box.orders || [])].find(r => r && r.id === id)
  if (!row) fail('NOT_FOUND')
  const summary = card(row, box, clock.now)
  const result = { scope, revision: box.revision, lastTurn: box.lastTurn, order: summary,
    info: { lines: [], links: [], roles: [] }, choices: {}, sourceVersion: row.sourceVersion }
  if (summary.status === 'ready') {
    try {
      const { data, stamp } = await resolve(state, business, clock, row)
      if (row.stamp !== stamp) {
        const [rule, version, original] = JSON.parse(row.stamp)
        const [currentRule, currentVersion, latest] = JSON.parse(stamp)
        const diff = []
        if (rule !== currentRule) diff.push('圈子规则从 V' + rule + ' 更新到 V' + currentRule)
        if (version !== currentVersion && currentVersion) diff.push('场次从 V' + version + ' 更新到 V' + currentVersion)
        if (original.seats !== latest.seats && latest.seats != null)
          diff.push('剩余名额从 ' + original.seats + ' 人变为 ' + latest.seats + ' 人')
        if (original.count !== latest.count && latest.count != null)
          diff.push('未确认人数从 ' + original.count + ' 人变为 ' + latest.count + ' 人')
        same(false, diff.length ? diff.join('，') + '。' : '日程或活动条件已变化。')
      }
      const { lines = [], links = [], roles = [], needsSkill = false, effect = '', block = '' } = data
      result.info = { lines, links, roles, needsSkill, effect, block }
      result.choices = { ...row.input, fixed: row.fixed || '', fixedRole: row.fixedRole || '' }
    } catch (e) {
      if (!e.apiCode && !e.code) throw e
      result.order.status = 'expired'
      result.order.statusText = '已失效'
      result.info.block = e.detail && e.detail.hint || '活动或权限已更新，请重新核对。'
    }
  } else if (summary.status === 'done') {
    try {
      result.info = await receipt(row, state, business, clock)
    } catch (e) {
      result.info.summary = '业务已提交，当前无法读取最新状态。请到原页面核实，请勿重复提交。'
    }
  } else if (summary.status === 'pending') {
    result.info.links = [{ label: '前往原页面核对', url: row.input.op === 'suggest' ? '../merge/index' : '../notice/index' }]
  }
  return result
}
function checkCurrent(box, p, now) {
  const row = box.review
  same(row && row.id === p.id && row.version === p.version && card(row, box, now).status === 'ready')
  return row
}
async function update(ctx, action, env) {
  const { state, payload: p, now, id } = ctx
  const { box } = state
  const { business, clock, transact, savePending } = env
  const op = action.slice(10)
  if (op === 'review') return view(state, business, clock, p.id)
  let row = box.review
  if (op === 'dismiss') {
    same(row && p.id === row.id && p.version === row.version)
    const pending = row.status === 'pending'
    if (pending) check(p.checked === true, 'checked')
    finish(box, row, now, pending ? 'closed' : 'stopped')
  } else if (op === 'prepare') {
    same(p.revision === box.revision)
    check(typeof p.op === 'string' && Object.prototype.hasOwnProperty.call(definitions, p.op), 'op')
    const targetId = p.targetId || ''
    check(typeof targetId === 'string' && targetId.length <= 120 && (p.op === 'publish' ? !targetId : !!targetId), 'targetId')
    same(!box.halted, '已暂停执行，请先到授权管理解除暂停。')
    same(!row || row.status !== 'pending', '仍有一项操作待查结果，请先核对。')
    const source = box.topic || box.draft
    same(source)
    row = {
      id: 'order-' + id(), input: { op: p.op, targetId }, version: 1, status: 'ready',
      at: now, expiresAt: now + 600000, memberKey: box.memberKey,
      sourceId: source.id, sourceVersion: source.version, action: definitions[p.op][0],
    }
    const { data, stamp } = await resolve(state, business, clock, row, true)
    row.title = data.title
    row.stamp = stamp
    row.revision = ++box.revision
    box.review = row
  } else if (op === 'configure') {
    row = checkCurrent(box, p, now)
    check(row.input.op === 'join', 'op')
    const before = await resolve(state, business, clock, row)
    same(before.stamp === row.stamp)
    check(['formal', 'waiting', 'either', ''].includes(p.expected) &&
      (!row.fixed || row.fixed === p.expected), 'expected')
    check(typeof p.role === 'string' && (!row.fixedRole || row.fixedRole === p.role) &&
      (!p.role || (before.data.roles || []).includes(p.role)), 'role')
    check(typeof p.qualified === 'boolean', 'qualified')
    const qualified = p.role === row.input.role && p.qualified
    row.input = { ...row.input, expected: p.expected, role: p.role, qualified }
    row.stamp = (await resolve(state, business, clock, row)).stamp
    row.version++
    row.revision = ++box.revision
  } else if (op === 'commit') {
    check(p.confirmed === true, 'confirmed')
    const done = (box.orders || []).find(r => r.id === p.id && r.version === p.version && r.status === 'done')
    if (done) return { id: done.id }
    same(!(box.repeats || []).some(t => t.pending), '还有周期操作待查结果，请先核对。')
    row = checkCurrent(box, p, now)
    const { data, stamp } = await resolve(state, business, clock, row)
    same(stamp === row.stamp)
    if (data.block) fail('INVALID', 'approval', { hint: data.block })
    same(data.action === row.action && data.payload && !data.payload.grantId)
    row.requestId = row.id
    row.confirmation = state.requestId
    row.count = row.input.op === 'remind' ? data.stamp.count : 0
    if (row.input.op === 'join') row.waiting = data.stamp.waiting
    const command = { apiVersion: 'v1', action: row.action, orgId: ctx.orgId, requestId: row.requestId, payload: data.payload }
    const result = await transact(command, {
      async recheck(latest) {
        const next = await resolve(state, latest, clock, row)
        same(!next.data.block && next.stamp === stamp &&
          JSON.stringify(data.payload) === JSON.stringify(next.data.payload))
      },
      beforeSave() {
        row.status = 'pending'
        box.revision++
        savePending(state)
      },
    })
    if (result.code !== 'OK') fail(result.code, 'approval', result.error || {})
    finish(box, row, now, 'done', result.data)
  } else fail('DENIED')
  box.lastTurn = { id: row.id, requestId: state.requestId, action: op, at: now }
  return { id: row.id }
}
function route(action, env) {
  return { ...extensions[action], handle: ctx => update(ctx, action, env) }
}
module.exports = { extensions, route, recover, decorate, cards }
