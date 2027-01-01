// 仅准备单个业务请求或回读已有结果。不进入 demo 队列，不使用页面提供的草稿、授权或名单。
const { fail } = require('../domain/identity')
const { publicText } = require('../domain/location')
const { normalize, preview, when } = require('./draft')
const { topicOf } = require('./parse')

const choices = { formal: '只接受正式报名', waiting: '只登记候补', either: '正式报名或候补均可' }
const link = (label, url) => ({ label, url })
const org = ctx => 'orgId=' + encodeURIComponent(ctx.orgId)
const calendar = () => link('查看我的日程', '../notice/index?tab=schedule')
const notice = (ctx, id, label = '查看活动详情') =>
  link(label, '../notice/detail?id=' + encodeURIComponent(id) + '&' + org(ctx))
const time = n => when(n.start) + ' 至 ' +
  (when(n.start, true) === when(n.end, true) ? when(n.end).slice(-5) : when(n.end))
const optional = s => s || ''

// 草稿未发布时仅对可见活动做主题、时间、类别和公开区域比较，不调用合办写接口。
function related(n, f, now) {
  if (n.kind !== f.kind || n.area !== f.area || n.category !== f.category ||
      n.deadline <= now || !['招募中', '可候补', '已满员', '求助中'].includes(n.status)) return false
  if (f.kind === 'help') return n.title === f.title
  if (n.start >= f.end || n.session.end <= f.start || n.session.archived || n.session.hidden) return false
  const a = topicOf(n.title), b = topicOf(f.title)
  return (!a.keyword || !b.keyword || a.keyword === b.keyword) &&
    (!a.purpose || !b.purpose || a.purpose === b.purpose)
}
function sameDraft(n, f) {
  if (n.title !== f.title || n.excerpt !== f.description || n.images.length || n.agent) return false
  if (['place', 'venue', 'reward'].some(k => optional(n[k]) !== optional(f[k])) ||
      n.publicSummary !== !!f.publicSummary) return false
  if (f.kind === 'help') return n.days === f.days
  return ['start', 'end', 'deadline', 'capacity', 'minimum'].every(k => n[k] === f[k]) &&
    ['waitlist', 'requireQualification', 'merge'].every(k => !!n[k] === !!f[k]) &&
    n.roles.length === f.roles.length && n.roles.every((r, i) =>
      ['name', 'skill', 'minimum'].every(k => r[k] === f.roles[i][k])) &&
    (!f.merge || ((f.minMinutes || 1) === n.minMinutes && (f.venueLimit || 0) === n.venueLimit &&
      ['requires', 'provides'].every(k => optional(n[k]) === optional(f[k]))))
}
async function publish(ctx, session) {
  if (!session || !session.editing || !session.fields || !['help', 'event'].includes(session.fields.kind))
    fail('STALE', 'draft')
  const { areas, allowMerge } = await ctx.read('notice.form')
  const { rule } = await ctx.read('rule.get')
  const f = normalize(session.fields, session.fields.kind)
  const draft = { place: '', venue: '', reward: '', roles: [], ...f, images: [] }
  const check = preview({ fields: f, sources: {} }, { areas, rule, now: ctx.now })
  const stamp = { draftId: session.id, version: session.version, ruleVersion: rule.ruleVersion }
  const help = draft.kind === 'help'
  const lines = ['本人发布 · 现行规则 V' + rule.ruleVersion]
  const links = []
  const effect = '确认后将在本圈发布' + (help ? '临时求助' : '定时活动') +
    (f.publicSummary ? '，圈外可查看摘要。' : '，圈外摘要关闭。') +
    (f.merge ? '系统可能生成合办建议并向各方发送站内信。' : '')
  const out = {
    action: 'notice.create', payload: { draft }, title: check.preview.member.title,
    block: check.preview.error, stamp, effect, lines, links,
  }
  if (f.merge && !allowMerge) out.block = '本圈未开放合办，请先关闭合办建议。'
  if (out.block) return out
  for (const row of check.rows) lines.push(row.label + '　' + row.value)
  if (help) lines.push('从首次发布起计算展示期限，响应求助不表示确认到场。')
  else {
    stamp.conflict = ctx.conflict(f.start, f.end)
    if (stamp.conflict) {
      lines.unshift('这个时段已有日程，请核对后决定是否继续。')
      links.push(calendar())
    }
  }
  const { items } = await ctx.read('notice.list')
  const matches = items.filter(n => related(n, f, ctx.now))
  for (const n of matches.filter(m => m.mine && m.title === f.title)) {
    if (sameDraft(await ctx.read('notice.detail', { id: n.id }), draft)) {
      out.block = '你已有内容相同的发布，请先核对原记录。'
      links.push(notice(ctx, n.id, '查看已有发布'))
      return out
    }
  }
  const shown = matches.slice(0, 3)
  stamp.related = shown.map(n => [n.id, n.version])
  if (shown.length) {
    lines.unshift(help ? '本圈有同名求助，可以先查看已有内容。' :
      '本圈有时间重叠的相关活动。可到详情核对能否参加、了解合办，或继续创建。')
    for (const n of shown) {
      const label = publicText(n, n.title) + ' · ' + (help ? n.status : when(n.start))
      links.push(notice(ctx, n.id, label))
    }
    if (!help && allowMerge) links.push(link('了解合办机会', '../merge/index'))
  }
  return out
}

function join(ctx, input, d, card) {
  const s = d.session
  const role = input.role || ''
  const expected = input.expected || ''
  const matches = s.roles.filter(r => r.name === role)
  const selected = matches.length === 1 ? matches[0] : null
  const waiting = s.full || !!(selected && selected.waitingOnly)
  const needsSkill = !!(selected && selected.skill)
  const { stamp, lines, links } = card
  const choice = typeof expected === 'string' && Object.prototype.hasOwnProperty.call(choices, expected) && choices[expected]
  const seats = Math.max(0, d.capacity - d.signed - d.reservedCount)
  Object.assign(stamp, {
    role, expected, waiting, seats, available: s.available, conflict: s.conflict,
    qualified: !!(selected && selected.qualified), skillRead: input.qualified === true,
  })
  lines.push('报名截止 ' + when(d.deadline), '剩余名额 ' + seats + '，已登记候补 ' + d.waiting + ' 人')
  if (selected) lines.push('岗位　' + selected.name + (selected.skill ? ' · ' + selected.skill : ''))
  if (s.roles.length) links.push(link('查看岗位与资格', '../positions/index?noticeId=' + encodeURIComponent(d.id) + '&' + org(ctx)))
  if (!s.available) links.push(link('核对可用时间', '../positions/index?' + org(ctx)))
  if (s.conflict) links.push(calendar())
  if (choice) lines.push('本次选择　' + choice)
  let block = ''
  if (d.mine) block = '发起人不能报名自己的活动。'
  else if (d.entry) block = d.entry.waiting ? '你已登记候补，请到活动详情查看进度。' : '你已报名，不能重复报名。'
  else if (d.deadline <= ctx.now || s.archived || !s.before || d.state !== 'open') block = '招募已结束，请重新选择。'
  else if (d.mergeLock) block = '合办确认期间不能报名。'
  else if (s.nextInvite && s.nextInvite <= ctx.now) block = '候补邀请已过期，请刷新名额后再确认。'
  else if (!s.canJoin) block = '本场暂时不能报名或登记候补。'
  else if (!s.available) block = '你的可用时段未覆盖整场活动，请先核对时段。'
  else if ((s.roles.length || role) && !selected) block = '请明确选择一个有效岗位。'
  else if (selected && !selected.qualified) block = '请本人先到岗位页确认技能要求，再重新核对。'
  else if (waiting && !d.waitlist) block = '剩余名额需要留给其他岗位，本场未开放候补。'
  else if (!waiting && s.conflict) block = '你的日程有冲突，暂时不能正式报名。'
  else if (!choice) block = '请明确选择接受的报名结果。'
  else if (waiting && expected === 'formal') block = '目前仅可登记候补，未执行正式报名。'
  else if (!waiting && expected === 'waiting') block = '目前有正式名额，不能直接登记候补。'
  else if (needsSkill && input.qualified !== true) block = '请先核对所选岗位的技能要求。'
  const effect = waiting ?
    '当前仅可登记候补，不占正式名额。收到邀请后需本人决定是否接受。' :
    '正式报名占用名额，仍需本人在 ' + when(s.confirmBy) + ' 前确认参加。候补需等邀请，不占正式名额。'
  return {
    ...card, action: 'notice.join', payload: { id: d.id, version: d.version, expected, role },
    block, effect: effect + '报名或登记候补会通知发起人。', roles: s.roles.map(r => r.name), needsSkill,
  }
}

async function prepare(ctx, input, session) {
  const { op, targetId: id } = input
  if (op === 'publish') return publish(ctx, session)
  if (!['join', 'star', 'remind'].includes(op) || !id) fail('INVALID', 'op')
  const d = await ctx.read('notice.detail', { id })
  if (d.id !== id || d.orgId !== ctx.orgId || d.summary || d.withdrawn) fail('NOT_FOUND')
  const { activeVersion } = await ctx.read('rule.get', { ruleVersion: d.ruleVersion })
  // 尚未落盘的预置场次按日期生成。即使版本相同，跨天重新生成后也要重新核对。
  const stamp = { id, version: d.version, ruleVersion: d.ruleVersion, activeVersion, start: d.start, end: d.end }
  const lines = [d.category + ' · ' + d.area + ' · 本场规则 V' + d.ruleVersion]
  if (d.kind === 'event') lines.push(time(d))
  const card = { title: publicText(d, d.title), stamp, lines, links: [notice(ctx, id)] }
  if (op === 'star') {
    const enabled = input.value === undefined ? true : input.value
    if (typeof enabled !== 'boolean') fail('INVALID', 'value')
    stamp.starred = d.starred
    stamp.enabled = enabled
    return {
      ...card, action: 'notice.star', payload: { id, enabled },
      block: d.starred === enabled ? (enabled ? '已收藏该活动，无需重复操作。' : '该活动未收藏，无需重复操作。') : '',
      effect: enabled ? '加入我的收藏，不占用名额，不发送消息。' : '移出我的收藏，报名和候补不受影响。',
    }
  }
  if (!d.session || d.kind !== 'event') fail('INVALID', 'targetId', { hint: '请选择定时活动。' })
  if (op === 'join') return join(ctx, input, d, card)
  if (!d.mine || !d.session.host) fail('DENIED')
  stamp.count = d.session.count - d.session.confirmed
  return {
    ...card, action: 'event.remind', payload: { id, version: d.version },
    block: d.session.canRemind && stamp.count > 0 ? '' : '当前没有可提醒的未确认成员。',
    effect: '向 ' + stamp.count + ' 名尚未确认的正式报名者各发一条系统站内信。消息发出后无法撤回。',
  }
}

// 仅回读本人当前有权查看的状态。任务已提交但状态发生变化时，不把历史成功当作当前名额。
async function readback(ctx, op, result, targetId) {
  if (!result) fail('STALE', 'result')
  const id = op === 'publish' ? result.id : targetId || result.id
  if (!id || (op !== 'publish' && result.id && result.id !== id)) fail('STALE', 'targetId')
  const d = await ctx.read('notice.detail', { id })
  if (d.id !== id || d.orgId !== ctx.orgId || d.withdrawn || d.summary) fail('NOT_FOUND')
  const lines = [], links = [notice(ctx, id, d.kind === 'help' ? '查看求助详情' : '查看活动详情')]
  let summary
  if (op === 'publish') {
    if (!d.mine || d.authorId !== ctx.userId) fail('DENIED')
    summary = d.kind === 'event' ? '定时活动已发布' : '临时求助已发布'
    lines.push('当前状态 · ' + d.status, d.kind === 'event' ? time(d) : '展示至 ' + when(d.deadline))
    if (d.merge) {
      const { describe } = require('./cooperation')
      const active = d.recommendations.filter(r => r.expiresAt > ctx.now)
      if (!active.length) lines.push('目前没有待处理的自动合办建议。')
      for (const r of active) {
        const rec = await describe(ctx, r.id)
        if (!rec.active) continue
        lines.push(rec.title, rec.subtitle, ...rec.lines)
        links.push(link('查看合办建议', rec.url))
      }
      links.push(link('合办中心', '../merge/index?noticeId=' + encodeURIComponent(id) + '&' + org(ctx)))
    }
  } else if (op === 'join') {
    const e = d.entry
    if (!e || !d.session || d.session.archived) {
      summary = '当前未持有有效报名或候补名额'
      lines.push('请到活动详情核对最新状态。')
    } else if (e.waiting && (ctx.now >= d.start || (e.inviteUntil && ctx.now >= e.inviteUntil))) {
      summary = '候补已结束或邀请已过期'
      lines.push('请到原页面核对名额，不会自动转为正式报名。')
    } else if (e.waiting) {
      summary = '已登记候补'
      lines.push(e.inviteUntil ? '候补邀请截止 ' + when(e.inviteUntil) + '，请本人到详情核对。' :
        '尚未获得正式名额，收到邀请后请本人决定是否接受。')
    } else if (e.confirmedAt) summary = '已确认参加'
    else {
      summary = '已报名，待本人确认'
      lines.push('请在 ' + when(d.session.confirmBy) + ' 前到详情确认参加。')
    }
  } else if (op === 'star') summary = d.starred ? '已收藏' : '当前未收藏'
  else if (op === 'remind') {
    if (!d.mine || !d.session) fail('DENIED')
    summary = '已发送确认提醒'
    if (Number.isInteger(result.count) && result.count > 0) lines.push('本次通知 ' + result.count + ' 人。')
    lines.push('当前尚有 ' + (d.session.count - d.session.confirmed) + ' 名正式报名者未确认。')
  } else fail('INVALID', 'op')
  return { summary, lines, links }
}

module.exports = { prepare, readback }
