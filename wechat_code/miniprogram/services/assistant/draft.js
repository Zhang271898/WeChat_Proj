// 共享发布页的校验、场地脱敏和可见性规则。只构造本地预览，不创建临时需求。
const { fail } = require('../domain/identity')
const { validate, categories } = require('../domain/notices')
const { publicText, shareTitle } = require('../domain/location')

const names = {
  title: '标题', category: '类别', description: '说明', area: '区域', venue: '圈内场地', place: '具体集合点',
  start: '开始时间', end: '结束时间', deadline: '报名截止', minimum: '最低人数', capacity: '人数上限',
  roles: '岗位与技能', requireQualification: '报名确认技能', waitlist: '允许候补', days: '展示天数',
  reward: '回报说明', publicSummary: '圈外摘要', merge: '合办建议', venueLimit: '场地人数上限',
  minMinutes: '最短时长（分钟）', requires: '必需资源', provides: '可提供资源',
}
const flags = ['waitlist', 'requireQualification', 'publicSummary', 'merge']
const integers = ['minimum', 'capacity', 'venueLimit', 'minMinutes', 'start', 'end', 'deadline', 'days']
const help = ['area', 'category', 'description', 'days', 'title', 'place', 'venue', 'reward', 'publicSummary']
const event = ['area', 'category', 'start', 'end', 'deadline', 'place', 'minimum', 'capacity', 'title',
  'description', 'venue', 'roles', 'requireQualification', 'waitlist', 'reward', 'publicSummary', 'merge']
const resources = ['minMinutes', 'venueLimit', 'requires', 'provides']
const valid = (v, k) => { if (!v) fail('INVALID', k) }
function normalize(fields, kind) {
  valid(fields && typeof fields === 'object' && !Array.isArray(fields) && fields.kind === kind, 'kind')
  const next = { kind }
  for (const [k, value] of Object.entries(fields)) {
    if (k === 'kind') continue
    if (k === 'images') {
      valid(Array.isArray(value) && !value.length, k)
      continue
    }
    valid(Object.prototype.hasOwnProperty.call(names, k), k)
    if (value == null || value === '') continue
    if (flags.includes(k)) valid(typeof value === 'boolean', k)
    else if (integers.includes(k)) valid(Number.isSafeInteger(value), k)
    else if (k === 'roles') {
      valid(Array.isArray(value) && value.length <= 25, k)
      next.roles = value.map(r => {
        valid(r && typeof r.name === 'string' && (r.skill == null || typeof r.skill === 'string') &&
          (r.minimum == null || Number.isSafeInteger(r.minimum)), k)
        return { name: r.name, skill: r.skill || '', minimum: r.minimum || 0 }
      })
      continue
    } else valid(typeof value === 'string' && value.length <= 2000, k)
    if (kind === 'help' && !help.includes(k)) continue
    next[k] = value
  }
  if (kind === 'help') delete next.roles
  if (next.merge === false) for (const k of resources) delete next[k]
  return next
}
const pad = n => ('0' + n).slice(-2)
function when(time, dateOnly = false) {
  const d = new Date(time + 8 * 3600000)
  return d.getUTCFullYear() + '年' + (d.getUTCMonth() + 1) + '月' + d.getUTCDate() + '日 周' +
    '日一二三四五六'[d.getUTCDay()] + (dateOnly ? '' : ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()))
}
function show(k, v) {
  if (['deadline', 'start', 'end'].includes(k)) return when(v)
  if (flags.includes(k)) return v ? '开启' : '关闭'
  if (k === 'roles') return v.map(r => (r.name || '岗位待补充') + ' × ' + (r.minimum || '人数待补充') + (r.skill ? ' · ' + r.skill : '')).join('、')
  return String(v)
}
function preview(plan, { areas, rule, now }) {
  const f = plan.fields
  const isHelp = f.kind === 'help'
  const keys = isHelp ? help : event.concat(f.merge ? resources : [])
  const required = isHelp ? help.slice(0, 5) : event.slice(0, 10)
  const missing = required.filter(k => f[k] == null || f[k] === '')
  const rows = []
  for (const key of keys) {
    const absent = f[key] == null || f[key] === '' || (key === 'roles' && !f.roles.length)
    if (absent && !missing.includes(key) && !flags.includes(key) && !resources.includes(key)) continue
    const value = absent ? (flags.includes(key) ? '关闭' : '待补充') : show(key, f[key])
    const source = absent ? (flags.includes(key) ? '规则建议' : '待确认') : plan.sources[key] || '用户给出'
    rows.push({ key, label: names[key], value, source })
  }
  const questions = [...new Set(plan.questions || [])]
  if (missing.length) {
    if (missing.includes('area')) questions.push('请选择本圈区域（' + areas.join('、') + '）。')
    if (missing.includes('category')) questions.push('请选择类别（' + categories.join('、') + '）。')
    const remaining = missing.filter(k => !['area', 'category'].includes(k))
    if (remaining.length) questions.push('还需补充' + remaining.map(k => names[k]).join('、') + '。')
  }
  if (f.merge && !rule.allowMerge) questions.push('本圈当前未开放合办建议，请关闭合办或到规则页核实。')
  if (f.merge && rule.allowMerge) {
    const absent = resources.filter(k => !f[k])
    if (absent.length) questions.push('请核对合办条件中的' + absent.map(k => names[k]).join('、') + '。')
  }
  let error = ''
  try {
    validate({ venue: '', place: '', roles: [], reward: '', ...f, images: [] }, areas, rule, now)
  } catch (e) {
    if (!e.apiCode) throw e
    error = (e.detail && e.detail.hint) || e.message
  }
  // 不把编辑者可见的私有集合点传入其他视角。即使用户在标题或说明中重复，也沿用原页脱敏。
  const sameDay = f.start && f.end && when(f.start, true) === when(f.end, true)
  const member = {
    title: publicText(f, f.title || '') || '标题待补充', description: publicText(f, f.description || ''),
    area: f.area || '', venue: publicText(f, f.venue || ''), category: f.category || '',
    when: isHelp ? (f.days ? '自首次发布起展示 ' + f.days + ' 天' : '') :
      sameDay ? when(f.start) + '–' + when(f.end).slice(-5) :
        [f.start && when(f.start) + ' 开始', f.end && when(f.end) + ' 结束'].filter(Boolean).join(' 至 '),
    capacity: !isHelp && f.capacity ? (f.minimum || '待定') + ' 至 ' + f.capacity + ' 人' : '',
    reward: publicText(f, f.reward || ''),
  }
  const outside = {
    title: shareTitle(f) || '标题待补充', category: f.category || '', area: f.area || '',
    when: !isHelp && f.start ? when(f.start) : '',
  }
  if (error && !missing.length && !questions.includes(error)) questions.unshift(error)
  return { rows, questions, preview: {
    valid: !error, error, member, outside, publicSummary: !!f.publicSummary,
    ruleVersion: rule.ruleVersion, isHelp, merge: !!f.merge,
  } }
}
module.exports = { normalize, preview, when }
