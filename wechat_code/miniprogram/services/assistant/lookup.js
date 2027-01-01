// 所有查询经 reader 重新核验身份。页面只得到能定位原业务页的摘要，不复制报名名单。
const { alias, topicOf } = require('./parse')
const { ranked } = require('./ranking')
const cooperation = require('./cooperation')
const DAY = 86400000, OFFSET = 8 * 3600000
const midnight = t => Math.floor((t + OFFSET) / DAY) * DAY - OFFSET
const minute = t => Math.floor((t - midnight(t)) / 60000)
const pad = n => ('0' + n).slice(-2)
function when(t, short = false) {
  const d = new Date(t + OFFSET)
  const date = d.getUTCFullYear() + '年' + (d.getUTCMonth() + 1) + '月' + d.getUTCDate() +
    '日 星期' + '日一二三四五六'[d.getUTCDay()] + ' '
  return (short ? '' : date) + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes())
}
const span = (a, b) => when(a) + '–' + when(b, midnight(a) === midnight(b))
const link = (label, url) => ({ label, url })
const calendar = link('我的日程', '../notice/index?tab=schedule')
const board = link('活动与互助', '../notice/index')
const rules = link('协作规则', '../identity/rules')
const merge = link('合办中心', '../merge/index')
const detail = (ctx, id) => '../notice/detail?id=' + encodeURIComponent(id) + '&orgId=' + encodeURIComponent(ctx.orgId)
const reply = (answer, basis, links, items = [], notes = []) => ({ answer, basis, links, items, notes })
const normalize = text => alias((text || '').toLowerCase().replace(/\s+/g, ''))
const question = p => p.questionText || p.text || ''
const named = p => (question(p).match(/[《“「"]([^》”」"]+)[》”」"]/) || [])[1] || ''

function matches(row, p) {
  const { fields: f = {}, dates = [], timeRange: hours = [] } = p
  // 消歧后只保留已选场次。改期、改区域或改标题后，仍须满足原检索的硬条件。
  if (p.targetId) {
    if (row.id !== p.targetId) return false
    if (!['find', 'repeat'].includes(p.intent)) return true
  }
  if (f.area && row.area !== f.area) return false
  if ((p.intent === 'find' || p.intent === 'repeat') && p.search) {
    const { omit = [], capacity } = p.search
    if (capacity && (row.capacity < capacity.min || row.capacity > capacity.max)) return false
    for (const { type, term, range } of omit) {
      if (type === 'time' && minute(row.start) >= range[0] && minute(row.start) < range[1]) return false
      if (type === 'keyword' && normalize(row.title).includes(term)) return false
      if (type === 'area' && row.area === term || type === 'category' && row.category === term) return false
    }
  }
  if (p.intent === 'schedule' && dates.length) {
    // 日程看时段占用，正在进行和跨天的活动也要算。查找活动则按开场时刻匹配。
    const [from, to] = hours.length === 2 ? hours : [0, 1440]
    if (!dates.some(d => row.start < d + to * 60000 && row.end > d + from * 60000)) return false
  } else {
    if (dates.length && !dates.includes(midnight(row.start))) return false
    if (hours.length === 2 && (minute(row.start) < hours[0] || minute(row.start) >= hours[1])) return false
  }
  const title = normalize(row.title)
  if (named(p)) return title === normalize(named(p))
  const term = normalize(p.keyword)
  // 同为篮球时，约球、比赛与裁判课程仍是不同目的。
  if (!p.purpose && !term) return true
  const purpose = topicOf(title).purpose
  const course = p.purpose === '裁判培训' || term.endsWith('裁判培训')
  if ((purpose === '裁判培训') !== course) return false
  if (p.purpose && purpose && p.purpose !== purpose) return false
  return title.includes(course ? term.replace(/裁判培训$/, '') : term)
}

function state(row, now) {
  if (row.archived || row.transferReserved) return row.phase
  if (row.host) return '我发起 · ' + row.phase
  const e = row.entry
  if (e && e.waiting) {
    if (e.inviteUntil) return now < e.inviteUntil ? '候补待接受' : '候补邀请已过期'
    return now < row.start ? '候补排队中' : '候补已结束'
  }
  if (!e) {
    if (now >= row.deadline) return '报名已截止'
    if (row.nextInvite && row.nextInvite <= now) return '名额待核对'
    return row.full ? (row.waitlist ? '可候补' : '已满员') : row.phase
  }
  if (e.confirmedAt) return '已确认参加'
  return now >= row.confirmBy ? '确认期限已过' : '已报名，待确认'
}
function item(ctx, row, selectable) {
  return {
    id: row.id, title: row.title, url: detail(ctx, row.id), selectable,
    version: row.version, host: !!row.host,
    canRemind: !!(row.host && row.before && row.count > row.confirmed),
    subtitle: span(row.start, row.end) + ' · ' + row.area + ' · ' + state(row, ctx.now),
    detail: row.conflict ? '这段时间已有其他安排' :
      row.entry && row.entry.inviteUntil ? '候补邀请截止 ' + when(row.entry.inviteUntil) :
      '报名截止 ' + when(row.deadline),
  }
}
function choose(ctx, rows, basis, links) {
  const duplicate = new Set(rows.map(r => r.title)).size !== rows.length
  return reply((duplicate ? '有同名活动' : '有多场活动符合条件') + '，请按日期、区域和状态选择一场。',
    basis, links, rows.map(row => item(ctx, row, true)))
}
function ruleText(rule, row) {
  const wait = row && !row.waitlist ? '本场未开放候补登记。' :
    '候补邀请最多保留 ' + rule.inviteMinutes + ' 分钟，最晚到开场。'
  return 'V' + rule.ruleVersion + '，' + wait +
    (rule.confirmRelease ? '报名截止时释放未确认名额。' : '未确认名额保留至开场。') +
    (rule.allowMerge ? '本版允许合办。' : '本版未开放合办。')
}
function registration(row, now) {
  if (row.archived || row.hidden) return '本场已停止招募，不能再报名。'
  if (now >= row.deadline || now >= row.start) return '本场报名已截止。'
  if (row.mergeLock) return '本场正在处理合办，暂不开放报名。'
  if (row.host) return '你是本场发起人，不能再报名自己的活动。'
  if (row.entry) return row.entry.waiting ? waiting(row, now) : '你已报名，不能重复报名。'
  if (!row.available) return '你的可用时段未覆盖整场活动，请先核对时段。'
  if (row.nextInvite && row.nextInvite <= now) return '有候补邀请到期，请到活动详情核对最新名额。'
  if (row.full && !row.waitlist) return '本场名额已满。'
  if (!row.canJoin) return '当前不能报名，请到活动详情核对。'
  const roles = row.roles || []
  const onlyWait = row.full || (roles.length && roles.every(r => r.waitingOnly))
  if (onlyWait && !row.waitlist) return '暂无可报名的岗位名额。'
  if (!onlyWait && row.conflict) return '你的日程有冲突，暂时不能正式报名。'
  const status = onlyWait ? '目前仅可登记候补。' : '本场正在招募，实际名额以报名时为准。'
  return status + (roles.length ? '请在活动详情选择岗位，核对技能要求及该岗名额。' : '')
}
function waiting(row, now) {
  const e = row.entry
  if (row.archived) return '本场已取消或结案，没有有效的候补邀请。'
  if (row.confirmationExpired || row.prior === '未按时确认，名额已释放')
    return '本场已过确认期限，未按时确认的正式名额不再有效。'
  if (e && e.waiting && e.inviteUntil) {
    const until = Math.min(e.inviteUntil, row.start)
    if (now >= until) return '你的候补邀请已过期，截止时间为 ' + when(until) + '。'
    const left = Math.ceil((until - now) / 60000)
    return '你的候补邀请还剩约 ' + left + ' 分钟，' + when(until) + ' 失效。请本人前往活动页决定是否接受。'
  }
  if (e && e.waiting) return now < row.start ? '你仍在候补队列中，尚未收到邀请，暂时没有倒计时。' : '已开场，候补已结束。'
  if (e) return '你已有正式名额，无需接受候补邀请。'
  return row.prior === '候补邀请已过期' ? '你的候补邀请已过期。' : '查不到你在这场活动的有效候补记录。'
}
async function answerRules(p, ctx) {
  const text = question(p).replace(/[《“「"][^》”」"]+[》”」"]/g, '')
  const personal = /候补|补位/.test(text) &&
    (/还剩|还[有要]多久|已失效|过期了|收到/.test(text) || (/我/.test(text) && !/规则/.test(text)))
  const signup = /报名条件|怎么报名|(?:还能|能否|是否|可以|允许|能不能).*报名|怎么加入活动/.test(text)
  const { rule: current } = await ctx.read('rule.get')
  const specified = text.match(/(?:[vV]\s*|第)(\d+)\s*版?/)
  const specific = p.targetId || named(p) || p.keyword || personal || /本场|这场|那场|旧活动|原场|我的报名/.test(text)
  if (!specific && !signup && /(?:怎么|如何)加入|入圈/.test(text)) {
    return reply('你已加入当前圈子。若要参加活动，请在活动详情核对名额和报名条件。',
      '当前圈子成员身份', [link('圈子详情', '../identity/detail?orgId=' + encodeURIComponent(ctx.orgId)), board])
  }
  const supported = signup || specified || /候补|补位|确认|名额|合办|版本|哪一?版|报名截止/.test(text) ||
    /^(?:请|查询|查看|介绍|说明|解释|当前|现在|本场|本圈|这场|的|圈子|活动|协作|现行|旧)*(?:规则|规定)/.test(text)
  if (!supported && text)
    return reply('现有协作规则中未找到依据，请到原页面核对。', '当前圈子协作规则', [rules, board])
  if (!specific) {
    const rule = specified ? (await ctx.read('rule.get', { ruleVersion: Number(specified[1]) })).rule : current
    if (signup) return reply('请先选择一场活动，在详情核对报名截止、名额、岗位要求和本人可用时段。',
      '当前圈子规则 V' + rule.ruleVersion, [board, calendar])
    return reply((rule.ruleVersion === current.ruleVersion ? '本圈当前规则 ' : '本圈历史规则 ') + ruleText(rule),
      '协作规则 · 当前 V' + current.ruleVersion, [rules])
  }
  const { items } = await ctx.read('event.list')
  let rows = items.filter(r => matches(r, p))
  if (!p.targetId && !named(p)) {
    if (personal) {
      const pending = rows.filter(r => r.entry && r.entry.waiting && !r.archived)
      rows = pending.length ? pending : rows.filter(r => r.prior === '候补邀请已过期')
    } else if (!p.keyword) rows = rows.filter(r => r.mine || r.transferReserved)
  }
  const basis = '本人可见场次 · 当前圈子规则 V' + current.ruleVersion
  if (!rows.length) return reply(personal ? '没有查到对应的候补邀请，无法计算剩余时间。' :
    '未找到可查看的对应场次，无法核对活动规则。', basis, [calendar, rules])
  if (rows.length > 1) return choose(ctx, rows, basis, [calendar])
  const row = rows[0]
  const full = await ctx.read('event.detail', { id: row.id })
  const { rule } = await ctx.read('rule.get', { ruleVersion: full.ruleVersion })
  const different = rule.ruleVersion !== current.ruleVersion
  const personalInfo = signup ? registration(full, ctx.now) : personal ? waiting(full, ctx.now) :
    full.entry && !full.entry.waiting && !full.entry.confirmedAt && !full.archived ?
      '本场确认截止时间为 ' + when(full.confirmBy) + '。' : ''
  return reply(personalInfo + '本场适用规则 ' + ruleText(rule, full) +
    (different ? '当前圈子已使用 V' + current.ruleVersion + '，本场沿用旧版。' : ''),
    basis + ' · 本场 V' + rule.ruleVersion, [rules], [item(ctx, row, false)])
}

async function mergeCandidates(p, ctx) {
  const listing = await ctx.read('merge.list')
  const { mine, allowed } = listing
  const basis = '本圈合办规则与本人可合办的已发布活动'
  if (!allowed) return reply('当前圈子未开放合办。', basis, [rules])
  const rows = mine.filter(r => matches(r, p))
  if (!rows.length) {
    const active = await cooperation.ongoing(ctx, listing, m =>
      matches(m, p) || m.sources.some(x => x.mine && matches({ ...x, id: x.noticeId }, p)))
    if (active.length) return reply('有 ' + active.length + ' 条进行中的合办，请到详情核对本人需要确认的事项。',
      '本人可见的合办进度', [merge], active.slice(0, 3))
    return reply('没有找到由你发起且可合办的场次。请核对招募期限和合办设置。', basis, [merge])
  }
  if (rows.length > 1) return choose(ctx, rows.map(r => ({ ...r, host: true, phase: '可合办' })), basis, [merge])
  const id = rows[0].id
  const target = link('查看合办', '../merge/index?noticeId=' + encodeURIComponent(id) + '&orgId=' + encodeURIComponent(ctx.orgId))
  const { existing, candidates } = await cooperation.inspect(ctx, id, listing)
  if (existing.length) return reply('已有 ' + existing.length + ' 条合办建议或协商，请继续核对原记录。未发起新意向。',
    '合办详情 · 当前方案和授权可见的汇总', [target], existing.slice(0, 3))
  const items = candidates.slice(0, 3).map(r => cooperation.manual(rows[0], r))
  return reply('找到 ' + candidates.length + ' 个满足基础条件的合办候选。未发出邀请。',
    '合办中心 · 手动候选，未评估自动推荐分数', [target], items)
}

async function draftHints(p, ctx) {
  const { start, end, merge: wanted, category } = p.fields
  if (!(end > start && start > ctx.now)) return reply('', '', [])
  const { items } = await ctx.read('event.list')
  const notes = [ctx.conflict(start, end) ? '拟定时段已占用，请核对个人日程。' : '拟定时段暂未发现日程冲突。']
  if (wanted || (p.goals || []).includes('merge')) {
    // 草稿只比较公开区域、类别和时间，不拿私密集合点试配，也不创建临时活动。
    const related = items.filter(r => !r.mine && !r.archived && !r.hidden && !r.mergeLock &&
      r.deadline > ctx.now && r.start < end && start < r.end && (!category || r.category === category) &&
      matches(r, { ...p, targetId: '', dates: [], timeRange: [] }))
    notes.push('草稿尚未发布。本圈有 ' + related.length + ' 场相关活动时间重叠，能否合办需发布后再核对。')
  }
  return reply('', '本人的日程占用情况与本圈可见场次', [calendar], [], notes)
}

function preferred(row, memory) {
  const hits = []
  if (!memory) return hits
  const { keyword, area, time, size } = memory
  if (keyword && normalize(row.title).includes(keyword)) hits.push('兴趣')
  if (area && row.area === area) hits.push('区域')
  if (time && when(row.start, true) >= time.from && when(row.start, true) < time.to) hits.push('时段')
  if (size && row.capacity >= size.min && row.capacity <= size.max) hits.push('规模')
  return hits
}
async function activities(p, ctx) {
  const schedule = p.intent === 'schedule'
  const links = [schedule ? calendar : board]
  const basis = schedule ? (p.hostOnly ? '本圈本人发起的场次' : '本圈本人发起、已报名和候补的场次') : '本圈可见且未截止的活动'
  const { items } = await ctx.read('event.list')
  const rows = items.filter(r => matches(r, p) && !r.archived &&
    (schedule ? (p.hostOnly ? r.host : r.mine || r.transferReserved) && r.end > ctx.now :
      !r.hidden && !r.mergeLock && r.deadline > ctx.now && r.start > ctx.now))
    .sort((a, b) => a.start - b.start)
  const notes = []
  if (!schedule) {
    const choices = await ranked(rows, p, ctx, row => preferred(row, p.memory))
    if (!choices.length) return {
      ...reply('没有找到符合条件的招募活动，可以调整时间、区域或关键词，也可以自己组织。', basis, links),
      canDraft: !p.targetId,
    }
    const sameName = new Set(choices.map(c => c.row.title)).size < choices.length
    const shown = choices.slice(0, 3)
    const answer = '找到 ' + choices.length + ' 场' + (choices.length > 3 ? '，先展示优先匹配的 3 场。' : '。') +
      (sameName ? '有同名活动，请按日期、区域和状态选择一场。' : '')
    const cards = shown.map(({ row, card }) => ({ ...item(ctx, row, sameName), ...card }))
    return { ...reply(answer, basis, links, cards), canDraft: !choices.some(c => c.card.canJoin) }
  }
  if (p.dates && p.dates.length && p.timeRange && p.timeRange.length === 2) {
    const [from, to] = p.timeRange
    const occupied = p.dates.some(d => ctx.conflict(d + from * 60000, d + to * 60000))
    notes.push(occupied ? '所查时段已占用，其他圈子的安排仅提示冲突。' : '所查时段暂未发现日程冲突。')
  }
  if (!rows.length) return reply('本圈没有符合条件的进行中或后续日程。', basis, links, [], notes)
  if (new Set(rows.map(r => r.title)).size !== rows.length) return choose(ctx, rows, basis, links)
  return reply('符合条件的日程有 ' + rows.length + ' 场。', basis, links,
    rows.map(r => item(ctx, r, false)), notes)
}

async function lookup(plan, ctx) {
  const p = { fields: {}, ...plan }
  try {
    let result
    if (p.intent === 'rules') result = await answerRules(p, ctx)
    else if (p.intent === 'merge') result = await mergeCandidates(p, ctx)
    else if (p.intent === 'publish') result = await draftHints(p, ctx)
    else if (['schedule', 'find', 'repeat'].includes(p.intent)) result = await activities(p, ctx)
    else return reply('', '', [])
    if (ctx.seeded && result.basis && (p.intent !== 'rules' || result.items.length))
      result.notes.push('当前使用本地预置样例，未保存到活动列表。')
    return result
  } catch (e) {
    if (!e.code) throw e
    return reply('暂时无法核对相关记录，请到原页面查看当前权限和状态。', '未取得可用依据',
      p.intent === 'rules' ? [rules, calendar] : [p.intent === 'merge' ? merge : board])
  }
}
module.exports = { lookup }
