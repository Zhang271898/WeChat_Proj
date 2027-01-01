// 周期检查只生成可复核的候选和单个业务请求。授权、时点、次数、版本复核和提交由调度层负责。
const { areasFor } = require('../domain/notices')
const { member } = require('../domain/mergeMatch')
const { available } = require('../domain/positions')
const { reader } = require('./reader')
const { lookup } = require('./lookup')
const { prepare } = require('./actions')
const { normalize, preview, when } = require('./draft')
const { day, minutes } = require('./repeatDates')

const hhmm = t => when(t).slice(-5)
const result = (block, lines = [], links = []) => ({ items: [], command: null, block, lines, links })
const hasScope = (s, clock) => member(s, clock.orgId, clock.userId)
const currentRule = (s, clock) => s.rules.filter(r => r.orgId === clock.orgId).slice(-1)[0]

// 当前业务只有说明与回报文本，没有结构化的费用、附加承诺声明。报名时两项都须明确，
// 其他地方出现相反或不明确的条件仍转人工。审核过的本人发布模板不要求固定写法。
const free = /^(?:本次|本场|本)?(?:活动|报名|参与|参加|场次)?(?:全程|完全)?(?:免费|不收费|不收取?(?:任何)?费用|无(?:任何)?费用|无需付费|免收费用)$/
const clear = /^(?:本次|本场|本)?(?:活动|报名)?(?:无|无需|无须|没有|不需|不需要)(?:任何)?(?:额外|其他|附加|其它)?(?:承诺|要求|条件|义务|约定)$/
function commitments(f, join) {
  const parts = text => String(text || '').split(/[，,。；;、！!\n]|并且|且/).map(x => x.replace(/\s+/g, ''))
  const words = parts(f.description)
  const conditions = [f.title, f.venue, f.reward, f.requires, f.provides, ...f.roles.map(r => r.name)]
    .concat(join ? [] : [f.place, ...f.roles.map(r => r.skill)])
    .map(parts).concat([words])
  const extra = [].concat(...conditions).filter(x => !free.test(x) && !clear.test(x)).join('，')
  if (/费|押金|定金|订金|保证金|预付|收款|支付|缴|转账|付款|自理|自付|分摊|平摊|均摊|红包|酬金|报酬|价格|门票|[¥￥$]|[一二三四五六七八九十百千两\d０-９]+(?:[元块]|[\/／]人)|[aａ][aａ]|cny|rmb/i.test(extra))
    return '涉及费用或回报，请本人到原页核对。'
  if ((f.reward && !/^(无|无偿)$/.test(f.reward) && !free.test(f.reward)) ||
      /承诺|保证|条款|协议|签署|免责|合同|须|需要|自备|自带|携带|请带|务必|义务|条件|要求|责任|违约|处罚|待定|另行|再议|另议|待通知|另通知|私聊|进群|详见|请咨询|以.*为准/.test(extra))
    return '有额外要求或尚不明确的承诺，请本人核对。'
  if (join) {
    if (!words.some(w => free.test(w)) || !words.some(w => clear.test(w)))
      return '活动说明未明确免费及无额外承诺，请本人核对。'
    // 有其他无法判断含义的条款时，不能仅凭两句声明代替本人接受。
    const neutral = /^(?:欢迎(?:大家|各位)?(?:参加|参与|报名)|请准时(?:到场|参加|集合))$/
    if (words.some(w => w && !free.test(w) && !clear.test(w) && !neutral.test(w)))
      return '活动说明还有其他内容，请本人核对是否涉及额外承诺。'
  }
  return ''
}

// 只接受本圈对话存档中的原草稿。确认后单独保存固定模板，后续编辑对话不会改动旧授权。
function snapshot(s, clock, draft) {
  if (!hasScope(s, clock) || !draft || !draft.id || !Number.isInteger(draft.version) || draft.version < 1) return null
  const p = draft.plan
  if (!p || p.intent !== 'publish' || !p.fields || p.fields.kind !== 'event' || p.pendingCount ||
      (p.questions && p.questions.length)) return null
  const limits = (p.restrictions || []).join(' ')
  if (/仅查看|不发布|不发送|仅收藏|不托管/.test(limits) || (p.fields.merge && /不合办|不邀请/.test(limits))) return null
  const org = s.orgs.find(x => x.orgId === clock.orgId)
  const rule = currentRule(s, clock)
  if (!org || !rule) return null
  let fields
  try {
    fields = normalize(p.fields, 'event')
  } catch (e) {
    if (e.apiCode === 'INVALID') return null
    throw e
  }
  const f = fields
  if ((f.merge && !rule.allowMerge) || day(f.start) !== day(f.end) ||
      [f.start, f.end, f.deadline].some(t => !Number.isSafeInteger(t) || t % 60000)) return null
  const check = preview({ fields, sources: {} }, { areas: areasFor(org), rule, now: clock.now })
  const defaults = { minMinutes: '1', venueLimit: '未设置', requires: '未设置', provides: '未设置' }
  const lines = check.rows.map(r => r.label + '　' + (!f[r.key] && defaults[r.key] || r.value))
  lines.push('仅开始、结束、报名截止随目标日期平移，时刻、间隔和其他内容固定。')
  if (f.merge) lines.push('发布可能生成合办建议，并向各方发送站内信。')
  const template = { id: draft.id, version: draft.version, userId: clock.userId, orgId: clock.orgId,
    ruleVersion: rule.ruleVersion, title: check.preview.member.title, merge: !!f.merge, area: f.area,
    category: f.category, from: hhmm(f.start), to: hhmm(f.end), fields, lines }
  return { valid: check.preview.valid, template }
}
function capture(s, clock, draft) {
  const saved = snapshot(s, clock, draft)
  return saved && saved.valid ? saved.template : null
}

async function publish(s, ctx, c, round, template) {
  const links = [{ label: '查看我的日程', url: '../notice/index?tab=schedule' }]
  const f = template && template.fields
  const changed = () => result('固定模板、圈子或规则已变化，请重新审核。', [], links)
  if (!f || f.kind !== 'event' || template.userId !== ctx.userId || template.orgId !== ctx.orgId ||
      template.ruleVersion !== currentRule(s, ctx).ruleVersion) return changed()
  // 原日期可能已过。先比对本人审核过的原表单，再对平移后的三个时间用当前时钟重新校验。
  const saved = snapshot(s, ctx, { id: template.id, version: template.version, plan: { intent: 'publish', fields: f } })
  if (!saved || JSON.stringify(saved.template) !== JSON.stringify(template) ||
      ['area', 'category', 'from', 'to'].some(k => c[k] !== template[k])) return changed()
  const shift = round.target - day(f.start)
  const fields = { ...f, start: f.start + shift, end: f.end + shift, deadline: f.deadline + shift }
  if (fields.start !== round.start || fields.end !== round.end) return changed()
  const lines = ['固定模板 · ' + template.title, '开始 ' + when(fields.start) + '，结束 ' + when(fields.end),
    '报名截止 ' + when(fields.deadline)]
  if (template.merge && c.allowMerge !== true)
    return result('合办可能触发站内信，需单独授权。', lines, links)
  const check = await prepare(ctx, { op: 'publish' }, { id: template.id, version: template.version, fields, editing: true })
  const block = check.block || (check.stamp.conflict && '目标时段已有日程冲突，请本人核对。') ||
    (!available(s, { ...fields, orgId: ctx.orgId }, ctx.userId) && '本人可用时段未覆盖整场活动。') ||
    commitments(check.payload.draft, false)
  const out = result(block, lines.concat(check.effect), check.links.length ? check.links : links)
  if (!block) out.command = { action: check.action, payload: check.payload, targetId: template.id, title: check.title }
  return out
}

function joinBlock(s, d, c, check) {
  if (check.block) return check.block
  if (!c.category || !c.area || typeof c.role !== 'string' || !['formal', 'waiting', 'either'].includes(c.expected))
    return '请先明确授权类别、区域、岗位和是否接受候补。'
  if (d.session.prior || d.rolesChanged || d.reported)
    return '曾退出、举报或岗位安排有变化，请本人重新核对。'
  if (d.requireQualification || check.needsSkill) return '岗位涉及技能确认，请本人办理。'
  // 报名者看不到的图片也可能包含附加要求。只核对有无图片，不读取图片内容。
  const original = (s.notices || []).find(n => n.orgId === d.orgId && n.id === d.id)
  if (original && original.images && original.images.length) return '未能核实全部活动资料，请本人核对完整条件。'
  return commitments(d, true)
}

async function candidate(s, ctx, c, item, activeVersion) {
  const d = await ctx.read('notice.detail', { id: item.id })
  const r = d.session
  const role = r.roles.find(x => x.name === c.role)
  const waiting = r.full || !!(role && role.waitingOnly)
  const mode = waiting ? 'waiting' : 'formal'
  const signature = JSON.stringify([d.start, d.end, d.deadline, d.area, d.category, d.capacity,
    d.waitlist, item.status, mode, r.conflict, r.available, d.entry && !!d.entry.waiting])
  const stamp = JSON.stringify([d.id, d.version, d.ruleVersion, activeVersion, signature, d.starred,
    d.signed, d.waiting, d.reservedCount, r.nextInvite, d.requireQualification, !!(role && role.qualified)])
  const detail = [item.subtitle, item.reason, item.verify, item.detail, d.starred && '已收藏'].filter(Boolean).join('。')
  const card = { id: item.id, version: d.version, title: item.title, detail, mode, signature, stamp, url: item.url, block: '' }
  if (c.op === 'watch') return { card }
  // 即使同时允许两种结果，也固定本次读取到的名额类型，不允许提交时互换。
  const expected = c.expected === 'either' ? mode : c.expected
  const check = await prepare(ctx, { op: c.op, targetId: d.id, expected, role: c.role })
  if (ctx.seeded) card.block = '本地预置活动尚未保存，请到活动页核对。'
  else if (d.version !== item.version || d.state !== 'open' || d.provisional || d.mergeLock || d.deadline <= ctx.now)
    card.block = '活动状态已改变，请本人核对。'
  else if (d.mine || d.entry) card.block = d.mine ? '这是本人发起的活动。' : '已报名或登记候补，请本人查看进度。'
  else if (r.conflict) card.block = '与本人日程冲突，请到原页核对。'
  else card.block = c.op === 'join' ? joinBlock(s, d, c, check) : check.block
  return { card, check }
}

async function inspect(s, clock, c, round, template) {
  if (!hasScope(s, clock)) return result('当前身份无权查看本圈活动。')
  if (!c || !['watch', 'star', 'join', 'publish'].includes(c.op) || !round ||
      ![round.start, round.end, round.target].every(Number.isSafeInteger) ||
      day(round.start) !== round.target || round.end <= round.start ||
      round.start !== round.target + minutes(c.from) * 60000 || round.end !== round.target + minutes(c.to) * 60000)
    return result('请核对目标日期与活动时段。')
  const ctx = reader(s, clock)
  if (c.op === 'publish') return publish(s, ctx, c, round, template)
  if (!c.category && !c.keyword) return result('请明确活动类别或关键词。')
  const { activeVersion } = await ctx.read('rule.get')
  // 先检查完整时段和容量，再使用原查找的主题匹配、岗位、冲突与排序。不能先截取前三项。
  const filtered = { ...ctx, async read(action, payload) {
    const data = await ctx.read(action, payload)
    if (action !== 'event.list') return data
    const items = []
    for (const n of data.items) {
      if (n.hidden || n.archived || n.provisional || n.mergeLock || n.host || n.deadline <= ctx.now ||
          n.start < round.start || n.end > round.end || (c.min && n.capacity < c.min) ||
          (c.max && n.capacity > c.max)) continue
      // 排序器按可报名性过滤时会一起排除日程冲突。这里单独核对名额，以支持“显示冲突”。
      const noRoles = c.op === 'join' && !c.role
      let waiting = n.full
      if (noRoles || (!waiting && c.role && c.expected !== 'either')) {
        const d = await ctx.read('notice.detail', { id: n.id })
        if (noRoles && d.session.roles.length) continue
        waiting = waiting || d.session.roles.some(r => r.name === c.role && r.waitingOnly)
      }
      if (c.expected !== 'either' && (waiting ? !n.waitlist || c.expected !== 'waiting' : c.expected !== 'formal')) continue
      items.push(n)
    }
    return { items }
  } }
  const search = { role: c.role, free: c.conflict === 'exclude', omit: c.exclude || [] }
  const list = await lookup({ intent: 'repeat', dates: [round.target], keyword: c.keyword,
    fields: { area: c.area, category: c.category }, search }, filtered)
  const out = result('', list.notes, list.links)
  for (const item of list.items) {
    const { card, check } = await candidate(s, ctx, c, item, activeVersion)
    out.items.push(card)
    if (out.items.length !== 1 || !check) continue
    out.block = card.block
    out.links = check.links.concat(list.links)
    if (!card.block) {
      out.command = { action: check.action, payload: check.payload, targetId: card.id, title: card.title }
      out.lines = out.lines.concat(check.effect)
    }
  }
  if (!out.items.length) out.block = list.answer
  return out
}
module.exports = { inspect, capture }
