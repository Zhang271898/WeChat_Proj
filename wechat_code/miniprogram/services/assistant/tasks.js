// 阶段一只执行这里列出的两步本地演示。目标文本始终当作资料，不解释为业务指令。
const { fail } = require('../domain/identity')
const WEEK = 7 * 86400000
const intents = [
  { id: 'find', label: '找活动', stage: 3, plan: ['整理查找条件', '生成模拟查找回执'] },
  { id: 'publish', label: '帮我发布', stage: 3, plan: ['整理活动要求', '生成模拟发布回执'] },
  { id: 'host', label: '托管活动', stage: 4, plan: ['列出监测项目', '生成模拟托管回执'] },
  { id: 'report', label: '查看复盘', stage: 4, plan: ['列出复盘项目', '生成模拟复盘回执'] },
]
const states = {
  missing: ['待补充', 0, '选择要演示的意图', 'choose pause cancel'],
  confirm: ['待确认', 0, '核对计划和授权范围', 'choose confirm pause cancel'],
  ready: ['待执行', 1, '', 'step pause cancel'],
  running: ['执行中', 1, '', 'step pause cancel'],
  paused: ['已暂停', 2, '恢复时重新核对条件', 'resume cancel'],
  done: ['已完成', 3, '查看模拟回执', ''],
  cancelled: ['已取消', 3, '无需继续', ''],
  expired: ['已过期', 3, '如仍需要，请新建任务', ''],
}
const grantLabels = { active: '有效', revoked: '已撤销', used: '已用完', expired: '已过期' }
const operations = {
  create: '保存目标', choose: '补充条件', confirm: '确认模拟', step: '推进模拟',
  pause: '暂停任务', resume: '恢复任务', cancel: '取消任务', revoke: '撤销授权',
  halt: '暂停全部自动执行', unhalt: '解除全部暂停', expire: '任务到期', check: '成员资格变更',
  failed: '执行前检查失败',
}
function format(time) {
  if (!time) return '尚未使用'
  const d = new Date(time)
  const pad = n => ('0' + n).slice(-2)
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
    ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}
function goalText(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 160) fail('INVALID', 'goal')
  return value.trim()
}
function intentOf(id) {
  const intent = intents.find(i => i.id === id)
  if (!intent) fail('INVALID', 'intent')
  return intent
}
function available(t, halted) {
  return states[t.status][3].split(' ').filter(op => op && !(halted && ['step', 'confirm', 'resume'].includes(op)))
}
function snapshot(box, scope) {
  const tasks = box.tasks.map(t => {
    const kind = t.intent && intentOf(t.intent)
    const [statusLabel, group, prompt] = states[t.status]
    const plan = kind ? kind.plan : []
    const next = box.halted && ['confirm', 'ready', 'running', 'paused'].includes(t.status)
      ? '先在授权管理解除全部暂停' : prompt || plan[t.completed]
    return {
      ...t, statusLabel, group, plan, next, intentLabel: kind ? kind.label : '未选择',
      deadlineText: format(t.deadline), updatedText: format(t.updatedAt), actions: available(t, box.halted),
    }
  })
  const grants = box.grants.map(g => ({
    ...g, remaining: g.status === 'active' ? g.limit - g.used : 0, statusLabel: grantLabels[g.status],
    expiresText: format(g.expiresAt), lastUsedText: format(g.lastUsedAt),
  }))
  const logs = box.logs.map(l => ({ ...l, timeText: format(l.at) }))
  return { scope, tasks, grants, logs, intents, halted: box.halted, revision: box.revision }
}
function record(ctx, action, task, result, basis = '本人在当前圈子的操作') {
  const { box, id, now } = ctx
  if (task) {
    task.version++
    task.updatedAt = now
    task.result = result
    box.tasks = [task, ...box.tasks.filter(t => t.id !== task.id)]
  }
  box.revision++
  const source = action === 'step' ? '助手受托操作' :
    ['check', 'expire', 'failed'].includes(action) ? '系统检查' : '本人操作'
  box.logs.unshift({
    id: id(), taskId: task ? task.id : '', goal: task ? task.goal : '本圈全部任务',
    version: task ? task.version : box.revision, at: now, action, actionLabel: operations[action],
    source, result, basis, grantId: task ? task.grantId : '', requestId: ctx.requestId || '',
    ...(action === 'create' ? { intent: task.intent } : {}),
  })
  return { id: task ? task.id : 'success' }
}
function closeGrant(g, status, now) {
  if (g && g.status === 'active') {
    g.status = status
    g.version++
    if (status === 'revoked') g.revokedAt = now
  }
}
function validGrant(t, g, now) {
  return g && g.status === 'active' && g.taskId === t.id && g.expiresAt > now &&
    g.expiresAt === t.deadline && g.intent === t.intent && g.goal === t.goal &&
    g.approvedVersion > 0 && g.approvedVersion < t.version && g.version === g.used + 1 &&
    g.used >= 0 && g.used <= t.completed && g.limit > g.used &&
    g.limit - g.used === intentOf(t.intent).plan.length - t.completed
}
// 检查任务期限与授权人资格，读写均执行。只检查当前账号及当前圈子的存档。
function reconcile(ctx, member) {
  const { box, now } = ctx
  const key = member.memberId + '/' + member.version
  for (const t of box.tasks) {
    if (states[t.status][1] === 3) continue
    const g = box.grants.find(g => g.id === t.grantId)
    if (t.deadline <= now) {
      t.status = 'expired'
      closeGrant(g, 'expired', now)
      record(ctx, 'expire', t, '已到截止时间，未完成的步骤已停止', '任务有效期结束')
    } else if (box.memberKey !== key) {
      t.status = 'paused'
      closeGrant(g, 'revoked', now)
      record(ctx, 'check', t, '成员资格有变，恢复后需重新确认', '成员版本已改变')
    } else if ((states[t.status][1] === 1 || (g && g.status === 'active')) && !validGrant(t, g, now)) {
      t.status = 'paused'
      t.failedStep = t.completed + 1
      closeGrant(g, 'revoked', now)
      record(ctx, 'failed', t, '第 ' + t.failedStep + ' 步授权检查失败，未执行。恢复后请重新确认。', '授权与当前计划不符或已失效')
    }
  }
  box.memberKey = key
}
function change(ctx, op, p) {
  const { now, id, box } = ctx
  if (op === 'create') {
    const intent = p.intent === undefined || p.intent === '' ? '' : intentOf(p.intent).id
    const goal = goalText(p.goal)
    const prior = box.logs.find(l => l.action === op && l.requestId === ctx.requestId)
    if (prior) {
      if (prior.goal !== goal || prior.intent !== intent) fail('KEY_REUSED')
      return { id: prior.taskId }
    }
    const t = { id: id(), goal, intent, version: 0, completed: 0, grantId: '',
      createdAt: now, deadline: now + WEEK, status: intent ? 'confirm' : 'missing' }
    return record(ctx, op, t, intent ? '已生成模拟计划，等待确认' : '目标已保存，待选择意图')
  }
  if (op === 'halt' || op === 'unhalt') {
    if (p.revision !== box.revision || box.halted === (op === 'halt')) fail('STALE')
    box.halted = op === 'halt'
    if (box.halted) {
      for (const t of box.tasks) {
        if (states[t.status][1] !== 1) continue
        t.status = 'paused'
        record(ctx, op, t, '本圈已暂停全部自动执行，授权仍保留')
      }
    }
    return record(ctx, op, null, box.halted ? '本圈已暂停全部自动执行' : '已解除全部暂停，任务需逐项恢复')
  }
  if (op === 'revoke') {
    const grant = box.grants.find(x => x.id === p.grantId)
    if (!grant) fail('NOT_FOUND')
    if (grant.version !== p.version || grant.status !== 'active') fail('STALE')
    const task = box.tasks.find(t => t.id === grant.taskId && t.grantId === grant.id)
    if (!task) fail('STALE')
    closeGrant(grant, 'revoked', now)
    task.status = 'paused'
    return record(ctx, op, task, '授权已撤销，后续模拟已停止')
  }
  const t = box.tasks.find(x => x.id === p.id)
  if (!t) fail('NOT_FOUND')
  if (t.version !== p.version) fail('STALE')
  if (!available(t, box.halted).includes(op)) fail('DENIED')
  const g = box.grants.find(x => x.id === t.grantId)
  switch (op) {
    case 'choose':
      t.intent = intentOf(p.intent).id
      if (p.goal !== undefined) t.goal = goalText(p.goal)
      t.status = 'confirm'
      t.completed = 0
      t.grantId = ''
      return record(ctx, op, t, '已更新模拟计划，需重新确认')
    case 'confirm': {
      const kind = intentOf(t.intent)
      t.grantId = id()
      t.status = 'ready'
      box.grants.unshift({
        id: t.grantId, taskId: t.id, goal: t.goal, intent: t.intent, actionLabel: '模拟 · ' + kind.label,
        limit: kind.plan.length - t.completed, used: 0, lastUsedAt: 0, approvedVersion: t.version,
        version: 1, status: 'active', createdAt: now, expiresAt: t.deadline,
      })
      return record(ctx, op, t, '仅授权本任务的剩余模拟步骤', '本人确认计划 V' + p.version)
    }
    case 'step': {
      if (!validGrant(t, g, now)) fail('DENIED')
      const plan = intentOf(t.intent).plan
      const result = plan[t.completed]
      g.used++
      g.version++
      g.lastUsedAt = now
      t.completed++
      if (g.used === g.limit) g.status = 'used'
      t.status = t.completed === plan.length ? 'done' : 'running'
      return record(ctx, op, t, '模拟完成 · ' + result,
        '本人确认的计划 V' + g.approvedVersion + '，授权第 ' + g.used + '/' + g.limit + ' 次')
    }
    case 'pause':
      t.status = 'paused'
      return record(ctx, op, t, '已暂停，计划和进度保留')
    case 'resume':
      t.failedStep = 0
      t.status = g && g.status === 'active' ? (t.completed ? 'running' : 'ready') : t.intent ? 'confirm' : 'missing'
      return record(ctx, op, t, t.status === 'confirm' ? '已恢复，等待重新确认' : '已核对并恢复计划')
    case 'cancel':
      t.status = 'cancelled'
      closeGrant(g, 'revoked', now)
      return record(ctx, op, t, '任务已取消，保留此前模拟记录')
    default: fail('NOT_FOUND')
  }
}
module.exports = { change, snapshot, reconcile }
