// 查找只生成筛选条件，不把用户对名额类型的偏好当作报名授权。
const { numbers } = require('./time')

function preferred(text, term) {
  const pos = text.indexOf(term)
  return pos >= 0 && (/(?:优先|最好|倾向|尽量)(?:选|考虑|在|找|有)?$/.test(text.slice(0, pos)) ||
    /^(?:的)?(?:岗位)?优先/.test(text.slice(pos + term.length)))
}
function searchOptions(raw, out, prev, areas) {
  const text = raw.replace(/[《“「"][^》”」"]+[》”」"]/g, '').replace(/\s/g, '')
  const search = { ...prev.search }
  const area = areas.find(a => text.includes(a))
  if (area || /区域不限|不限区域|哪个区都行/.test(text)) {
    delete search.preferArea
    if (!area || preferred(text, area)) {
      delete out.fields.area
      delete out.sources.area
      if (area) search.preferArea = area
    }
  }
  const period = text.match(/上午|下午|晚上|早上|中午|傍晚|凌晨/)
  if (period) {
    delete search.preferTime
    if (preferred(text, period[0]) && out.timeRange.length === 2 && out.clock.start == null) {
      search.preferTime = out.timeRange
      out.timeRange = []
    }
  }
  if (/时段不限|时间不限|不限时间/.test(text)) {
    out.timeRange = []
    out.clock = {}
    delete search.preferTime
  }
  const role = text.match(/(讲师|志愿者|主持人|裁判员?|签到|摄影师?|记录员|领队|教练|队长|后勤|计分员|队员)(?=岗|优先|职位)/) ||
    text.match(/岗位(?:改成|改为|为|是|[:：])?([^，,。；;、！？?\n]{1,16}?)(?:优先|$|[，,。；;、！？?\n])/)
  if (/岗位不限|不限岗位/.test(text)) {
    delete search.role
    delete search.preferRole
  } else if (role && !/^(?:的)?活动$/.test(role[1])) {
    delete search.role
    delete search.preferRole
    const name = role[1].replace(/的活动$/, '')
    if (name) {
      const soft = preferred(text, name) || preferred(text, role[0].replace(/[，,。；;、！？?\n]$/, ''))
      search[soft ? 'preferRole' : 'role'] = name
      if (out.keyword === name || out.keyword === name + '岗位') out.keyword = ''
    }
  }
  const numberText = numbers(text)
  const seats = numberText.match(/(?:还有|至少|不少于|空出|剩余?|需要|空位|名额)(?:有|剩|还有)?(\d+)(?:个)?(?:空位|名额|余位|位置|人能参加)/) ||
    numberText.match(/(?:空位|名额|余位)(?:至少|不低于|不少于)(\d+)/)
  if (seats) search.seats = Number(seats[1])
  if (/名额不限|不限名额/.test(text)) {
    delete search.seats
    delete search.preferSeats
  }
  if (/(?:^|[^有])无(?:日程|时间)?冲突|(?:没有|避开|排除|不与|不要).{0,6}冲突|不冲突/.test(text)) search.free = true
  if (/冲突也行|允许冲突/.test(text)) delete search.free
  const formal = /[只仅](?:想|能|接受|要|找|看|考虑|允许)?(?:可|能|可以)?(?:正式|直接报名|报名)|不(?:接受|要|想|登记|允许)?候补|必须(?:能|有)(?:正式|报名|空位)|有(?:空位|余位)的活动/.test(text)
  const wait = /只(?:想|能|接受|要|找|看|考虑|允许)?(?:登记|可|能|可以)?候补|仅(?:登记|可)?候补/.test(text)
  const either = /(?:正式|报名).{0,5}候补(?:都|均|也)?(?:可以|行|接受|可)|(?:报名|候补)(?:方式)?不限|候补也(?:可以|行|接受)|两者都(?:可以|行|接受)/.test(text)
  if (formal && wait) out.questions.push('只接受正式报名，还是只登记候补？请选一种或说明两者都可以。')
  else if (formal || wait || either) search.expected = formal ? 'formal' : wait ? 'waiting' : 'either'
  if (/优先(?:有)?(?:空位|名额)|(?:余位|名额|空位)多/.test(text)) search.preferSeats = true
  out.search = search
}

function classify(info, search, now) {
  const r = info.session
  if (r.mine) return 'mine'
  if (!r.available || !r.canJoin || (r.nextInvite && r.nextInvite <= now)) return 'blocked'
  const roles = r.roles.filter(role => !search.role || role.name === search.role)
  const capable = roles.filter(role => role.qualified)
  if (r.roles.length && !capable.length) return 'blocked'
  const onlyWait = r.full || (capable.length && capable.every(role => role.waitingOnly))
  if (onlyWait && !r.waitlist) return 'blocked'
  if (r.conflict) return 'conflict'
  return onlyWait ? 'waiting' : 'formal'
}

function rank(info, p, now) {
  const r = info.session
  const s = p.search || {}
  if (!r || info.state !== 'open' || (s.role && !r.roles.some(role => role.name === s.role))) return
  // 正式成员与已获候补邀请者均占位，不能仅拿报名人数推算可用名额。
  const seats = Math.max(0, r.capacity - r.count - info.reservedCount)
  if ((s.seats && seats < s.seats) || (s.free && r.conflict)) return
  const status = classify(info, s, now)
  const canJoin = status === 'formal' || status === 'waiting'
  if (s.expected && (!canJoin || (s.expected !== 'either' && status !== s.expected))) return
  const preferredRole = s.preferRole && r.roles.find(role => role.name === s.preferRole)
  const role = r.roles.find(role => role.name === s.role) || preferredRole
  const minute = Math.floor((r.start + 28800000) / 60000) % 1440
  const preferredTime = s.preferTime && minute >= s.preferTime[0] && minute < s.preferTime[1]
  const reasons = []
  if (preferredTime || (p.dates && p.dates.length) || (p.timeRange && p.timeRange.length))
    reasons.push('开场时间符合要求')
  reasons.push((r.area === s.preferArea ? '优先区域' : '') + r.area)
  if (role) reasons.push('设有' + role.name + '岗')
  reasons.push('已报 ' + r.count + '/' + r.capacity + ' 人' + (info.reservedCount ? '，邀请预留 ' + info.reservedCount + ' 个名额' : ''))
  const checks = []
  const gaps = r.roles.filter(role => role.gap).map(role => role.name + '缺 ' + role.gap + ' 人')
  if (gaps.length) checks.push('按已确认人数，' + gaps.join('、'))
  if (status !== 'mine') {
    if (r.conflict) checks.push('与本人日程冲突')
    if (!r.available) checks.push('可用时段未覆盖整场')
    if (r.nextInvite && r.nextInvite <= now) checks.push('有到期邀请，名额待刷新')
    if (role && !role.qualified) checks.push('需本人确认岗位技能')
    else if (r.roles.length) checks.push('需核对岗位及技能要求')
    if (status === 'waiting') checks.push('候补不保证转正')
    if (r.full && !r.waitlist) checks.push('满员且不开放候补')
  }
  const next = {
    formal: '可正式报名，提交前核对名额',
    waiting: '仅可候补，需单独确认登记',
    conflict: '请先核对日程或另选时段',
    blocked: '暂不能报名，可查看详情或自行组织',
    mine: r.host ? '我发起的活动，可查看管理页' : '已参与，请到原页面核对进度',
  }[status]
  const preferences = [preferredTime, r.area === s.preferArea, preferredRole && preferredRole.qualified].filter(Boolean).length
  return {
    // 同等可参与性先比较本人明确偏好，再考虑名额和开场时间。相同条件沿用原候选顺序。
    priority: { formal: 4, waiting: 3, conflict: 2, mine: 1, blocked: 0 }[status],
    preferences,
    card: { status, canJoin, seats, starred: info.starred, role: s.role || '', expected: s.expected || '',
      reason: reasons.join(' · '), verify: checks.join('。') || '报名状态和名额以提交时为准', next },
  }
}

async function ranked(rows, p, ctx, preferred = () => []) {
  const choices = []
  for (const row of rows) {
    if (p.fields.category && row.category !== p.fields.category) continue
    const info = await ctx.read('notice.detail', { id: row.id })
    const result = rank(info, p, ctx.now)
    if (result) {
      const hits = preferred(row)
      if (hits.length) result.card.reason += ' · 符合偏好（' + hits.join('、') + '）'
      choices.push({ row, ...result, matches: hits.length })
    }
  }
  return choices.sort((a, b) => b.priority - a.priority || b.preferences - a.preferences ||
    (p.search && p.search.preferSeats && b.card.seats - a.card.seats) ||
    b.matches - a.matches || a.row.start - b.row.start || b.card.seats - a.card.seats)
}

module.exports = { searchOptions, ranked }
