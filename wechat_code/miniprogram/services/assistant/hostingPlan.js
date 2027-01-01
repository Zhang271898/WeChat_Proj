// 调用方先推进原业务到期事务。本模块只读取当前场次，不修改名额、不发信或保存授权。
const events = require('../domain/events')
const { fail } = require('../domain/identity')
const { member, open } = require('../domain/mergeMatch')
const { eligible } = require('../domain/mergeBenefit')
const { assess } = require('../domain/mergeRisk')
const { negotiating, rule } = require('../domain/mergeLifecycle')
const { publicText } = require('../domain/location')
const { qualified } = require('../domain/positions')
const { when } = require('./draft')
const { reader } = require('./reader')
const { manual } = require('./cooperation')

const missing = (minimum, actual) => Math.max(0, minimum - actual)
const count = (rows, check) => rows.filter(check).length
const detailLink = (label, page, id, orgId) => ({
  label, url: '../' + page + '?id=' + encodeURIComponent(id) + '&orgId=' + encodeURIComponent(orgId),
})

// 正式、确认和可参与是不同口径。沿用原合办评估的资格、日程过滤和历史权重。
function attendance(state, n, now) {
  const people = eligible(state)(n)
  const roleGap = n.roles.reduce((sum, r) =>
    sum + missing(r.minimum, count(people, e => e.role === r.name)), 0)
  const r = assess(state, n, now, { count: people.length, minimum: n.minimum, roleGap })
  return {
    available: r.available, count: r.count, minimum: n.minimum, gap: missing(n.minimum, r.count), roleGap,
    events: r.events || 0, samples: r.samples || 0, rate: r.available ? r.rate : null,
    expected: r.available ? r.expected : null,
  }
}
function riskText(risk) {
  if (!risk.available) return '同圈同类历史样本不足，暂不估算到场人数。'
  return '按可参与 ' + risk.count + ' 人估算，预计到场 ' + risk.expected + ' 人。' +
    '参考本圈同类近 365 天 ' + risk.events + ' 场、' + risk.samples + ' 条有效记录，每 90 天权重减半。'
}

function roleLines(n, lines, counts) {
  if (!n.roles.length) return lines.push('岗位不限。')
  for (const r of n.roles) {
    const assigned = n.entries.filter(e => !e.waiting && e.role === r.name && qualified(n, e.userId, r.name))
    const confirmed = count(assigned, e => e.confirmedAt)
    const gap = missing(r.minimum, assigned.length)
    counts.roleGap += gap
    counts.confirmRoleGap += missing(r.minimum, confirmed)
    lines.push(publicText(n, r.name) + ' · 需 ' + r.minimum + ' 人，已报名 ' + assigned.length +
      ' 人，已确认 ' + confirmed + ' 人' + (gap ? '，还缺 ' + gap + ' 人' : '') +
      (r.skill ? '。技能要求 · ' + publicText(n, r.skill) : '。'))
  }
}

// 仅保留合办进度和汇总数量，不把报名凭证、发起人列表或个人决定写进触发依据。
function mergeStatus(state, n, now, lines, links) {
  const related = (state.merges || []).filter(m => m.orgId === n.orgId &&
    m.sources.some(src => src.noticeId === n.id && src.ownerId === n.ownerId))
  const live = related.filter(m => negotiating(m) || m.state === 'confirming')
  const latest = live[0] || related[0]
  const transfer = !!(n.provisional || n.mergeLock || live.some(m => ['transferring', 'confirming'].includes(m.state)))
  if (latest) {
    links.push(detailLink('查看合办进度', 'merge/detail', latest.id, n.orgId))
    if (live.length) {
      const label = { pending: '征求意向', agreed: '拟定方案', review: '共同确认方案',
        transferring: '征集转场意愿', confirming: '新场二次确认' }[latest.state]
      lines.push('已有 ' + live.length + ' 条合办建议或协商，' +
        (latest.expiresAt <= now ? '已到期限，请在原页核对处理结果。' : '当前进度 · ' + label + '。请本人在原页确认，不再发起意向。'))
    } else if (latest.state === 'failed') {
      lines.push('合办未成行，原业务已恢复 ' + (latest.restored || 0) + ' 人的原场报名，本次按恢复后的名单核对。')
    } else if (latest.state === 'activated') {
      lines.push('合办新场已启用。本任务仅检查原场，新场需由主办人另行授权。')
    } else lines.push('上次合办协商已结束。')
  }
  const stamp = (live.length ? live : related.slice(0, 1)).map(m => [
    m.id, m.state, m.expiresAt, m.config && m.config.planId, m.restored || 0,
    count(Object.values(m.consents || {}), vote => vote === 'agree'),
    count(Object.values(m.approvals || {}), Boolean),
    count(Object.values(m.transfers || {}), t => t.decision),
    count(Object.values(m.transfers || {}), t => !t.decision),
  ])
  const blocked = new Set()
  for (const m of related) {
    if (['rejected', 'cancelled', 'failed', 'expired'].includes(m.state))
      for (const src of m.sources) blocked.add(src.noticeId)
  }
  return { transfer, ongoing: !!live.length, stamp, blocked }
}

async function partners(state, n, clock, options, status, out) {
  const current = rule(state, n.orgId)
  if (!current.allowMerge || !n.merge) {
    out.lines.push(!current.allowMerge ? '本圈当前未开放合办。' : '本场未启用合办。')
    return
  }
  if (status.ongoing || status.transfer) return
  if (!open(state, n, clock.now)) {
    out.lines.push('本场当前不能发起合办。')
    return
  }
  out.lines.push('本场允许合办，暂无进行中的合办建议。')
  const specified = options.suggest === true && !!options.partnerId
  if (options.search !== true && !specified) return
  // 授权只对指定的一个伙伴生效，排序变化、候选失效或版本变化都不得替换对象。
  const ctx = reader(state, clock)
  const { notice, candidates } = await ctx.read('merge.candidates', { noticeId: n.id })
  const available = candidates.filter(c => !c.recommendationId && !status.blocked.has(c.noticeId))
  if (options.search === true) {
    out.candidates = available.map(c => {
      const card = manual(notice, c)
      return { id: c.noticeId, version: c.version, title: card.title, detail: card.subtitle + '。' + card.detail }
    })
    out.lines.push('当前有 ' + available.length + ' 个满足基础条件的手动候选，合办仍需各方确认。')
    if (available.length) {
      for (const peer of out.candidates.slice(0, 3)) out.lines.push(peer.title + ' · ' + peer.detail)
      out.links.push({ label: '查看合办机会', url: '../merge/index?noticeId=' + encodeURIComponent(n.id) +
        '&orgId=' + encodeURIComponent(n.orgId) })
    }
    out.links.push({
      label: '合办中心', url: '../merge/index?noticeId=' + encodeURIComponent(n.id) + '&orgId=' + encodeURIComponent(n.orgId),
    })
  }
  const peer = specified && available.find(c => c.noticeId === options.partnerId)
  out.maySuggest = specified ? !!peer : !!available.length
  if (!specified) return
  if (!peer || (options.partnerVersion != null && options.partnerVersion !== peer.version)) {
    out.maySuggest = false
    out.lines.push('指定伙伴已失效或条件变化，请重新核对授权。')
    return
  }
  if (out.counts.gap && !out.counts.invited)
    out.suggest = { payload: { noticeId: n.id, noticeIds: [peer.noticeId] }, title: peer.title }
}

function decision(n, now, options, info, out) {
  const c = out.counts
  if (out.transfer) return '正在转场，暂停原场提醒与新意向。请本人核对合办进度。'
  if (n.closedAt) return '已结案，请查看最新复盘。'
  if (!events.live(n) || n.state !== 'open') return '场次已取消或下架，停止招募和自动操作。'
  if (now >= n.end) return '活动已结束，等待核验和结案。'
  if (now >= n.deadline || now >= n.start) return '已过报名截止时间，停止招募和自动写入。确认与核验请按原场规则办理。'
  if (c.invited) return '已有补位邀请，等待候补本人决定。保留原岗位优先与候补顺序。'
  if (c.gap) return '正式报名还缺 ' + c.gap + ' 人。可继续招募、核对合办机会或由本人调整计划。'
  if (c.roleGap) return '人数达到门槛，关键岗位还缺 ' + c.roleGap + ' 人。请查看同岗候补与补招入口。'
  if (c.confirmed < n.minimum || c.confirmRoleGap) {
    const canRemind = options.remind === true && info.canRemind
    const cooling = n.remindedAt && now - n.remindedAt < 60000
    if (canRemind && !cooling)
      out.remind = { payload: { id: n.id, version: n.version }, count: c.formal - c.confirmed }
    return '人数或岗位确认尚未达标，' + (c.formal - c.confirmed) + ' 位正式报名者未确认。' +
      (canRemind && cooling ? '距上次提醒不足 60 秒，暂不重复提醒。' : '')
  }
  if (out.risk.available && out.risk.expected < n.minimum)
    return '当前已达到确认要求，预计到场人数偏低。建议准备候补，不调整已有名额。'
  return '当前报名和岗位确认均达标。'
}

async function inspect(state, notice, clock, options = {}) {
  const { orgId, userId, now } = clock
  const n = notice && notice.orgId === orgId && state.notices.find(row => row.id === notice.id && row.orgId === orgId)
  if (!n || n.kind !== 'event' || n.ownerId !== userId || !member(state, orgId, userId)) fail('DENIED')
  const info = events.summary({ ...clock, state }, n, true)
  const counts = {
    formal: info.count, confirmed: info.confirmed, waiting: info.waiting,
    invited: count(n.entries, e => e.waiting && e.inviteUntil > now),
    gap: missing(n.minimum, info.count), roleGap: 0, confirmRoleGap: 0,
  }
  const lines = [
    publicText(n, n.title) + ' · 负责人 ' + info.owner + ' · ' + info.phase,
    '报名截止 ' + when(n.deadline) + '，开场 ' + when(n.start) + '。',
    '最低 ' + n.minimum + ' 人，名额上限 ' + n.capacity + ' 人。正式报名 ' + counts.formal +
      ' 人，已确认 ' + counts.confirmed + ' 人，候补 ' + counts.waiting + ' 人。',
  ]
  const links = [detailLink('活动详情与候补', 'notice/detail', n.id, orgId)]
  roleLines(n, lines, counts)
  if (n.roles.length) links.push({
    label: '岗位与补招', url: '../positions/index?noticeId=' + encodeURIComponent(n.id) + '&orgId=' + encodeURIComponent(orgId),
  })
  if (counts.invited)
    lines.push('已向候补预留 ' + counts.invited + ' 个名额，最早于 ' + when(info.nextInvite) + ' 到期。')
  const status = mergeStatus(state, n, now, lines, links)
  const risk = attendance(state, n, now)
  const out = { counts, lines, links, risk, transfer: status.transfer,
    candidates: [], maySuggest: false, suggest: null, remind: null }
  await partners(state, n, clock, options, status, out)
  out.summary = decision(n, now, options, info, out)
  lines.push(out.summary)
  if (events.live(n) && now < n.start && !out.transfer) lines.push(riskText(risk))
  out.fingerprint = JSON.stringify([
    n.version, info.phase, now >= n.deadline, counts, info.nextInvite, risk, status.stamp,
    rule(state, orgId).ruleVersion, out.candidates.map(c => [c.id, c.version]), out.maySuggest,
  ])
  return out
}

module.exports = { inspect }
