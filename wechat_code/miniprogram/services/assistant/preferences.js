// 只接受本人从当前圈子选项中逐项确认的值。查询内容、原始文本和其他成员的资料均不能成为记忆。
const { fail } = require('../domain/identity')
const { areasFor } = require('../domain/notices')
const { when } = require('./draft')
const { parse, alias } = require('./parse')
const { readTime, numbers } = require('./time')
const dates = require('./repeatDates')
const keywords = [
  '篮球', '羽毛球', '乒乓球', '足球', '排球', '网球', '跑步', '骑行', '游泳', '徒步', '瑜伽', '飞盘',
  '英语', '读书会', '编程', '摄影', '绘画', '合唱', '植树', '助老', '支教', '采摘',
]
const times = [['06:00', '09:00'], ['09:00', '12:00'], ['12:00', '14:00'], ['14:00', '18:00'], ['18:00', '22:00']]
const sizes = [[1, 5], [6, 10], [11, 20], [21, 50], [51, 100], [101, 999]]
const choices = items => items.map(value => ({ text: value, value }))
const source = '本人手动设置'
const duration = '长期保存在本机，直至本人删除'
function sections(org) {
  return [
    { key: 'keyword', name: '兴趣', hint: '优先展示标题含这个关键词的活动。', options: choices(keywords) },
    { key: 'area', name: '常用公开区域', hint: '从本圈公开区域选择，不保存详细地址。',
      options: choices([...new Set(areasFor(org))]) },
    { key: 'time', name: '可用时段', hint: '按北京时间的开场时刻推荐，不改变报名资格。',
      options: times.map(([from, to]) => ({ text: from + '–' + to, value: { from, to } })) },
    { key: 'size', name: '活动规模', hint: '按活动的名额上限推荐，不按当前报名人数。',
      options: sizes.map(([min, max]) => ({ text: min + '–' + max + ' 人', value: { min, max } })) },
    { key: 'notify', name: '提醒偏好', hint: '仅供周期监测选择，不向其他人发送消息。',
      options: [{ text: '任务内提示', value: 'task' }, { text: '仅记录', value: 'silent' }] },
  ]
}
function equal(a, b) {
  if (typeof a === 'string') return a === b
  return !!b && typeof b === 'object' && !Array.isArray(b) && Object.keys(b).length === 2 &&
    Object.keys(a).every(k => Object.prototype.hasOwnProperty.call(b, k) && a[k] === b[k])
}
function list(box) {
  return (box.preferences || []).filter(p => p.enabled).map(({ key, value, version, label }) =>
    ({ key, value, version, label }))
}
function read({ state }) {
  const { scope, box } = state
  const rows = !scope.active ? [] : sections(state.orgs[0]).map(section => {
    const row = (box.preferences || []).find(p => p.key === section.key)
    if (!row) return { ...section, saved: false }
    const index = section.options.findIndex(o => equal(o.value, row.value))
    return {
      ...section, index, saved: true, enabled: row.enabled && index >= 0, label: row.label,
      selected: index >= 0 ? section.options[index].text : '原选项已失效，请重新选择或删除',
      orgName: scope.orgName, source: row.source, modified: when(row.updatedAt), version: row.version,
    }
  })
  return { scope, revision: box.revision, rows, duration, lastTurn: box.lastPreferenceTurn || null }
}
function update({ state, payload: p, now }, op) {
  const { box } = state
  if (p.revision !== box.revision) fail('STALE', 'revision')
  if (p.confirmed !== true) fail('INVALID', 'confirmed', { hint: '请逐项确认要保存或删除的偏好。' })
  const section = sections(state.orgs[0]).find(s => s.key === p.key)
  if (!section) fail('INVALID', 'key')
  const items = box.preferences || []
  const prior = items.find(r => r.key === p.key)
  const next = items.filter(r => r.key !== p.key)
  if (op === 'prefDelete') {
    if (!prior) fail('NOT_FOUND')
  } else {
    const option = section.options.find(o => equal(o.value, p.value))
    if (!option || typeof p.enabled !== 'boolean' || (!prior && !p.enabled)) fail('INVALID', 'value')
    if (prior && prior.enabled === p.enabled && equal(option.value, prior.value))
      fail('INVALID', 'value', { hint: '偏好没有变化。' })
    // 只复制白名单中的规范值。整条替换，不保留历史值或单独的偏好快照。
    next.push({ key: p.key, value: option.value, label: section.name + ' · ' + option.text,
      source, enabled: p.enabled, updatedAt: now, version: box.revision + 1 })
  }
  box.preferences = next
  box.revision++
  box.lastPreferenceTurn = { requestId: state.requestId, action: op, id: p.key }
  return { id: p.key }
}
const extensions = {
  'assistant.preferences': { fields: 'actor', handle: read },
  'assistant.prefSave': { member: true, write: true, fields: 'actor key value enabled confirmed revision',
    handle: ctx => update(ctx, 'prefSave') },
  'assistant.prefDelete': { member: true, write: true, fields: 'actor key confirmed revision',
    handle: ctx => update(ctx, 'prefDelete') },
}
// 仅解析本次明说的限制。与长期偏好分开，改删偏好不会撤销对话中的排除条件。
function search(text, options, plan) {
  const instruction = text.replace(/[《“「"][^》”」"]+[》”」"]/g, ' ')
  const current = instruction.match(/(?:偏好|平时|通常|以往|之前|上次).{0,60}?(?:这次|本次|这一回|这回)(.+)/)
  const command = current ? current[1] : instruction
  const only = /仅(?:查看|查询|看)|只查看/.test(command)
  const { areas, categories } = options
  if (plan.intent !== 'find' && plan.intent !== 'repeat' && !(plan.intent === 'clarify' && only &&
      (/活动/.test(command) || areas.some(a => command.includes(a))))) return plan
  const periods = ['上午', '下午', '晚上', '凌晨', '早上', '中午', '傍晚']
  const terms = [...areas, ...keywords, ...categories, ...periods].sort((a, b) => b.length - a.length)
  const omit = []
  const suppress = /(?:忽略|不(?:要)?(?:按|参考|使用|用|考虑|采用)|关闭|排除|跳过)(?:我|我的)?(?:长期|个人|已保存的|所有)?偏好/.test(command)
  const clean = alias(command).replace(/(?:不要|排除|除去|除了|不看|不选|不去|不想|避开|不考虑|别)(?:推荐|考虑|选|看|找|参加)?\s*([^，,。；;！？?\s]+)/g,
    (all, rest) => {
      let term = terms.find(t => rest.startsWith(t))
      if (!term) return all
      while (term) {
        const type = areas.includes(term) ? 'area' : categories.includes(term) ? 'category' :
          periods.includes(term) ? 'time' : 'keyword'
        const rule = { type, term }
        if (type === 'time') {
          const temp = { fields: {}, clock: {}, questions: [], dates: [], timeRange: [] }
          readTime(term, temp, options.now)
          rule.range = temp.timeRange
        }
        omit.push(rule)
        rest = rest.slice(term.length)
        if (!/^[和或、及]/.test(rest)) break
        rest = rest.slice(1)
        term = terms.find(t => rest.startsWith(t))
      }
      return ' ' + rest
    })
  if (current || omit.length || plan.intent === 'clarify') {
    const original = plan.restrictions
    plan = parse(clean, { ...options, intent: plan.intent === 'repeat' ? 'repeat' : 'find' })
    plan.restrictions = [...new Set([...original, ...plan.restrictions])]
  }
  if (only && !plan.restrictions.includes('仅查看，不执行写入')) plan.restrictions.push('仅查看，不执行写入')
  const s = plan.search
  if (plan.keyword === plan.fields.category) plan.keyword = ''
  if (suppress) s.noMemory = true
  if (/提醒我|任务内提示|任务内提醒/.test(command)) s.notify = true
  if (/区域不限|不限区域|哪个区都行/.test(command)) s.anyArea = true
  if (/时间不限|时段不限|不限时间|不限时段/.test(command)) s.anyTime = true
  if (/规模不限|不限规模|人数不限|不限人数/.test(command)) {
    delete s.capacity
    s.anySize = true
  }
  const capacity = numbers(command).replace(/\s/g, '').match(/(?:规模|容量|人数上限|名额上限)(?:是|为|在)?(最多|不超过|至多|至少|不少于)?(\d+)(?:(?:到|至|[-~～])(\d+))?人?/)
  if (capacity) {
    if (numbers(plan.keyword || '') === capacity[0]) plan.keyword = ''
    const [, limit, n, end] = capacity
    const min = /最多|不超过|至多/.test(limit) ? 1 : Number(n)
    const max = /至少|不少于/.test(limit) ? 999 : Number(end || n)
    if (min < 1 || max > 999 || min > max) plan.questions.push('请确认活动规模，名额上限应在 1 到 999 人之间。')
    else s.capacity = { min, max }
  }
  if (s.omit) s.omit = s.omit.filter(r => !clean.includes(r.term) && !omit.some(o => o.term === r.term))
  if (omit.length) {
    s.omit = [...(s.omit || []), ...omit]
    for (const { type, term } of omit) {
      if (plan.fields[type] === term) delete plan.fields[type]
      if (plan.keyword === term) plan.keyword = ''
      if (type === 'time' && !periods.some(t => clean.includes(t)) && !/点|\d:\d/.test(clean)) {
        plan.timeRange = []
        plan.clock = {}
      }
    }
  }
  if (s.omit && !s.omit.length) delete s.omit
  return plan
}

function blocked(plan) {
  const s = plan.search || {}
  const fields = plan.fields || {}
  const locked = {
    keyword: plan.keyword || fields.category,
    area: fields.area || s.preferArea || s.anyArea,
    time: (plan.timeRange || []).length || s.preferTime || s.anyTime,
    size: s.capacity || s.anySize,
    notify: dates.silent(plan) || s.notify,
  }
  return Object.keys(locked).filter(key => s.noMemory || locked[key] || (s.omit || []).some(r => r.type === key))
}
function limits(box) {
  const p = box.topic && box.topic.plan
  if (!p || p.intent !== 'repeat') return { blocked: [], silent: false, excluded: [] }
  return { blocked: blocked(p), silent: dates.silent(p), excluded: p.search && p.search.omit || [] }
}
// 只在读取候选时构造临时排序条件。不得写回会话、草稿、审批单或请求缓存。
function apply(box, plan, areas) {
  if (plan.intent !== 'find' || plan.targetId) return plan
  const skip = blocked(plan)
  const memory = {}
  for (const { key, value } of list(box)) {
    if (key === 'notify' || skip.includes(key)) continue
    if (key === 'area' && !areas.includes(value)) continue
    memory[key] = value
  }
  return Object.keys(memory).length ? { ...plan, memory } : plan
}
module.exports = { extensions, list, search, apply, limits }
