const { fail } = require('../domain/identity')
const { areasFor, categories } = require('../domain/notices')
const { normalize, preview, when } = require('./draft')
const { lookup } = require('./lookup')
const { reader } = require('./reader')
const { parse } = require('./parse')
const preferences = require('./preferences')
const labels = {
  find: '找活动', publish: '定时活动草稿', help: '临时求助草稿', schedule: '我的日程',
  rules: '规则问答', merge: '合办分析', host: '托管计划', repeat: '周期搜寻', report: '复盘计划',
  clarify: '需要补充', cancel: '核对取消对象',
}
const actions = {
  ask: 'text zone intent revision fresh', select: 'targetId revision',
  editDraft: 'id version fields', discard: 'id version', resumeDraft: 'id version',
}
const writing = type => ['publish', 'help'].includes(type)
const current = box => box.topic || box.draft
const check = (ok, key) => { if (!ok) fail('INVALID', key) }
const same = ok => {
  if (!ok) fail('STALE', 'version', { hint: '内容已更新，请重新核对当前版本。' })
}
function settings(state) {
  return { areas: areasFor(state.orgs[0]), rule: state.rules[state.rules.length - 1] }
}
function draftOf(box, p) {
  if (!box.draft || box.draft.id !== p.id) fail('NOT_FOUND')
  same(p.version === box.draft.version)
  return box.draft
}
function form({ state, payload }) {
  const { areas, rule } = settings(state)
  const { plan } = draftOf(state.box, payload)
  return { fields: plan.fields, areas, allowMerge: !!rule.allowMerge, orgName: state.scope.orgName, dates: plan.dates }
}
function revise(draft, fields, now) {
  const plan = draft.plan
  const next = normalize(fields, plan.fields.kind)
  const sources = {}
  for (const k of Object.keys(next)) {
    sources[k] = JSON.stringify(next[k]) === JSON.stringify(plan.fields[k]) && plan.sources[k] ?
      plan.sources[k] : '用户给出'
  }
  // 只改说明、人数等字段时，保留尚未精确到时刻的日期和相对截止条件。
  const sameTime = ['start', 'end', 'deadline'].every(k => next[k] === plan.fields[k])
  const day = next.start && Math.floor((next.start + 28800000) / 86400000) * 86400000 - 28800000
  const clock = sameTime ? plan.clock : {}
  const timeRange = sameTime ? plan.timeRange : []
  if (!sameTime && day) {
    clock.start = (next.start - day) / 60000
    if (next.end && next.end > next.start && next.end < day + 86400000) {
      clock.end = (next.end - day) / 60000
      timeRange.push(clock.start, clock.end)
    }
  }
  draft.plan = {
    ...plan, fields: next, sources, dates: day ? [day] : sameTime ? plan.dates : [],
    timeRange, clock, questions: [], pendingCount: 0,
    keyword: next.title === plan.fields.title ? plan.keyword : '', ambiguousBall: false,
  }
  draft.version++
  draft.updatedAt = now
  draft.turns = draft.turns.concat('已通过原表单逐项修改草稿').slice(-4)
}
function ask(box, p, ctx) {
  const { state, now, id } = ctx
  same(p.revision === box.revision)
  check(typeof p.text === 'string' && p.text.trim() && p.text.length <= 1000, 'text')
  check(p.zone === 'Asia/Shanghai', 'zone')
  check(p.fresh === undefined || typeof p.fresh === 'boolean', 'fresh')
  check(!p.intent || Object.prototype.hasOwnProperty.call(labels, p.intent), 'intent')
  const prev = !p.fresh && current(box)
  const text = p.text.trim()
  const options = { now, areas: settings(state).areas, categories,
    previous: prev ? prev.plan : null, intent: p.intent || '' }
  const plan = preferences.search(text, options, parse(text, options))
  check(Object.prototype.hasOwnProperty.call(labels, plan.intent), 'intent')
  plan.text = text
  if (plan.intent === 'rules') plan.questionText = text
  const isDraft = writing(plan.intent)
  if (isDraft) {
    const kind = plan.intent === 'help' ? 'help' : 'event'
    plan.fields = normalize({ ...plan.fields, kind }, kind)
  }
  const continuing = prev && (prev.plan.intent === plan.intent || prev.plan.intent === 'clarify') &&
    (!isDraft || prev === box.draft || !box.draft)
  const turn = {
    id: continuing ? prev.id : id(), version: continuing ? prev.version + 1 : 1,
    turns: (continuing ? prev.turns : []).concat(text).slice(-4), updatedAt: now, plan,
  }
  if (isDraft) {
    box.draft = turn
    delete box.topic
  } else box.topic = turn
}
async function update(ctx, op, readSession) {
  const { state, payload: p, now } = ctx
  const { box } = state
  if (op === 'ask') ask(box, p, ctx)
  else if (op === 'select') {
    same(p.revision === box.revision)
    check(typeof p.targetId === 'string' && p.targetId.length > 0 && p.targetId.length <= 120, 'targetId')
    const s = box.topic
    if (!readSession || !s || !['rules', 'find', 'schedule', 'merge', 'repeat'].includes(s.plan.intent)) fail('DENIED')
    // 用原计划重建当前可见的答复，不能先填入目标来跳过筛选或待补问条件。
    const { session } = await readSession(state)
    same(session && session.items.some(item => item.selectable && item.id === p.targetId))
    s.plan.targetId = p.targetId
    s.version++
    s.updatedAt = now
  } else {
    const draft = draftOf(box, p)
    if (op === 'discard') {
      delete box.draft
      if (box.topic && box.topic.plan.intent === 'cancel') delete box.topic
    } else {
      if (op === 'editDraft') revise(draft, p.fields, now)
      delete box.topic
    }
  }
  box.revision++
  const s = current(box)
  box.lastTurn = { id: s ? s.id : 'discarded', requestId: state.requestId, action: op, at: now }
  return { id: box.lastTurn.id }
}
function summary(box) {
  const s = current(box)
  return s ? { id: s.id, version: s.version, label: labels[s.plan.intent] } : null
}
const extensions = {
  'assistant.conversation': { fields: 'actor', handle: () => ({}) },
  'assistant.form': { fields: 'actor id version', member: true, handle: form },
}
for (const op of Object.keys(actions)) {
  extensions['assistant.' + op] = {
    member: true, write: true, fields: 'actor ' + actions[op], handle: ctx => update(ctx, op),
  }
}
function selection(business, clock) {
  const readSession = state => conversation(state, business, clock)
  return { ...extensions['assistant.select'], handle: ctx => update(ctx, 'select', readSession) }
}
const minuteText = m => ('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + m % 60).slice(-2)
function conditions(plan) {
  const list = []
  if (plan.keyword) list.push(plan.keyword)
  if (plan.fields.area) list.push(plan.fields.area)
  if (plan.dates.length) list.push(plan.dates.map(d => when(d, true)).join('、'))
  if (plan.timeRange.length === 2) list.push(plan.timeRange.map(minuteText).join('–'))
  if (plan.search && plan.search.omit) list.push('排除' + plan.search.omit.map(x => x.term).join('、'))
  if (plan.search && plan.search.capacity) {
    const { min, max } = plan.search.capacity
    list.push('名额上限 ' + min + '–' + max + ' 人')
  }
  return list
}
// 只保存本人输入与当前计划。每次回到对话，重新读取规则、活动和个人日程，避免把名单或旧答复写入存档。
async function conversation(state, business, clock) {
  const { box, scope } = state
  const s = current(box)
  const out = {
    scope, revision: box.revision, session: null, lastTurn: box.lastTurn || null,
    draft: box.draft ? { id: box.draft.id, version: box.draft.version, label: labels[box.draft.plan.intent] } : null,
    taskCount: box.tasks.filter(t => !['cancelled', 'done', 'expired'].includes(t.status)).length,
  }
  if (!scope.active || !s) return out
  const { plan } = s
  const { intent, fields, steps, restrictions } = plan
  const editing = writing(intent)
  const ctx = reader(business, { ...clock, orgId: scope.orgId })
  const { areas, rule } = settings(state)
  const result = editing ? preview(plan, { areas, rule, now: clock.now }) : { questions: plan.questions }
  const uncertain = !editing && result.questions.length && ['find', 'repeat', 'schedule'].includes(intent)
  const query = uncertain ? plan : preferences.apply(box, plan, areas)
  const reply = uncertain ? { answer: '请先确认查询条件。' } : await lookup(query, ctx)
  const session = {
    ...summary(box), turns: s.turns, intent, fields, steps, restrictions, conditions: conditions(plan),
    keyword: plan.keyword || '',
    items: [], links: [], notes: [], basis: '', answer: '', ...reply, ...result,
    updatedText: when(s.updatedAt), editing,
  }
  if (query.memory) session.notes.push('同等条件下，优先展示符合本圈偏好的活动。本次要求优先。')
  if (editing) {
    session.answer = result.preview.valid ? '草稿已通过发布表单校验，可核对两个展示视角。' :
      '草稿已保存。可以继续补充，或打开表单逐项修改。'
    session.basis = scope.orgName + ' · 现行规则 V' + rule.ruleVersion
    if (fields.merge) session.notes.push('启用合办可能在正式发布时触发系统站内信。本次预览不发送邀请。')
  }
  if (intent === 'host') {
    session.answer = '选一场本人主办的活动，再设置检查时间和权限。只能提醒未确认的正式报名者，不能向全员群发。本次未启动托管。'
    if (!restrictions.includes('不托管')) session.links.push({ label: '设置活动托管', url: './hosting' })
  }
  if (intent === 'report') Object.assign(session, await require('./recap').recap(plan, ctx))
  if (intent === 'report') session.links.push({ label: '主办人复盘与核验进度', url: './hosting' })
  if (intent === 'host') session.links.push({ label: '查看日程', url: '../notice/index?tab=schedule' })
  if (intent === 'repeat') {
    session.notes.push('可带入当前条件，选择每天或每周检查。尚未创建任务、保存偏好或授权。')
    session.links.push({ label: '设置周期任务', url: './repeat?id=new' })
  }
  if (query.memory || intent === 'repeat' || intent === 'cancel')
    session.links.push({ label: '管理偏好记忆', url: './preferences' })
  if (intent === 'clarify') session.answer = '我还不能确定你的目标。可以换个说法，或从下方选择。'
  if (intent === 'cancel') {
    session.answer = '请先选择要处理的对象。未取消任何报名、活动或任务。'
    if ((box.hosts || []).length) session.links.push({ label: '管理或停止托管', url: './hosting' })
    if ((box.repeats || []).length) session.links.push({ label: '管理或停止周期任务', url: './repeat' })
    session.links.push({ label: '查看我的报名', url: '../notice/index?tab=schedule' })
  }
  out.session = session
  return out
}
module.exports = { extensions, conversation, summary, selection }
