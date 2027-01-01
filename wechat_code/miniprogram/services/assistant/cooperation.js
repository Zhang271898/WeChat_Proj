// 通过原合办接口读取判定。助手不自行组场，不修改门槛或代替本人确认方案。
const { when } = require('./draft')
const { fail } = require('../domain/identity')

const center = { label: '合办中心', url: '../merge/index' }
const toDetail = card => ({ label: '合办详情', url: card.url })
function period(start, end) {
  return when(start) + '–' + (when(start, true) === when(end, true) ? when(end).slice(-5) : when(end))
}

function benefitLines(row) {
  const b = row.benefit
  const lines = [
    '去重后可参与 ' + b.count + ' 人，' + (row.config ? '方案' : '建议') + '最低 ' + b.minimum +
      ' 人，容量上限 ' + row.capacity + ' 人。',
    '关键岗位缺 ' + b.roleGap + ' 人，预计新增参与 ' + b.gain + ' 人。',
  ]
  if (b.excess) lines.push('潜在人选超过容量 ' + b.excess + ' 人，需协调。')
  if (b.duplicates) lines.push('有重复报名，需本人核对。')
  return lines
}

// 仅把可见的汇总数字与固定文案投影到聊天，成员名单、对方标识、方案及转场凭证均不返回。
function cardFor(ctx, row) {
  const host = row.organizer && row.my.organizer
  const active = row.active && row.current && row.expiresAt > ctx.now
  const state = row.active && !active ? '已过期或条件已变' : row.stateLabel
  const lines = []
  if (active) {
    if (host && row.recommendation) {
      const r = row.recommendation
      lines.push('系统匹配 ' + r.score + ' 分，共同可用 ' + r.minutes + ' 分钟。匹配分不代表成行概率。')
      if (row.sourceCount > 2)
        lines.push('多场方案仅比较限定范围内的可行组合，仍需各方核对。')
    }
    if (host && row.benefit) lines.push(...benefitLines(row))
    const risk = host && row.risk
    if (risk) {
      if (risk.available) lines.push('参考本圈同类 ' + risk.events + ' 场有效记录，预计到场 ' + risk.expected + ' 人。')
      lines.push(risk.hint)
    }
    const next = row.canTransfer ? '请本人在原页决定是否转场。' :
      row.canReview ? '请本人在原页核对并确认最新方案。' :
        row.state === 'confirming' ? '正在等待成员确认新场，未达标时由原流程恢复报名。' :
          '请在原页核对当前方案和本人需确认的事项。'
    lines.push(when(row.expiresAt) + ' 截止。' + next)
  } else if (row.active) {
    lines.push('旧方案不能继续确认，请到合办中心核对最新处理结果。')
  } else {
    if (row.result) lines.push(row.result)
    if (row.restored) lines.push('原业务已恢复 ' + row.restored + ' 人的报名，请核对原场确认时间。')
  }
  return {
    id: row.id, active, selectable: false,
    title: row.sourceCount + ' 场' + (row.recommendation ? '系统建议' : '合办协商') + ' · ' + state,
    subtitle: period(row.start, row.end) + ' · ' + row.area,
    lines, detail: lines.join('\n'),
    url: '../merge/detail?id=' + encodeURIComponent(row.id) + '&orgId=' + encodeURIComponent(ctx.orgId),
  }
}
async function describe(ctx, id) {
  return cardFor(ctx, await ctx.read('merge.detail', { id }))
}

function manual(base, r) {
  const lines = ['共同可用 ' + r.overlapMinutes + ' 分钟，满足基础合办条件。', ...benefitLines(r)]
  return {
    id: r.noticeId, noticeId: base.id, suggest: true, selectable: false,
    title: r.title, subtitle: period(r.overlapStart, r.overlapEnd) + ' · ' + r.area,
    detail: lines.join('\n'),
  }
}

// 转场预留后原场暂时不能再参与合办，已有协商仍应能导航到本人确认页面。
async function ongoing(ctx, list, matches) {
  const existing = []
  for (const m of list.rows) {
    if (!m.active || m.expiresAt <= ctx.now) continue
    const detail = await ctx.read('merge.detail', { id: m.id })
    if (detail.current && matches(detail)) existing.push(cardFor(ctx, detail))
  }
  return existing
}

// 包括提前从其他页面发起的协商。只要原场在有效建议中，先走原建议，不重复发信。
async function inspect(ctx, noticeId, listing) {
  const list = listing || await ctx.read('merge.list')
  const base = list.mine.find(n => n.id === noticeId)
  const existing = await ongoing(ctx, list, m => m.sources.some(x => x.mine && x.noticeId === noticeId))
  if (existing.length || !base || !list.allowed) return { existing, candidates: [] }
  const { candidates } = await ctx.read('merge.candidates', { noticeId })
  // 在原业务尚未推进过期处理时，不允许把旧系统建议降级为手动邀请。
  return { existing, candidates: candidates.filter(r => !r.recommendationId) }
}

async function prepare(ctx, input, session) {
  const stop = (block, links = [center]) => ({
    action: 'merge.suggest', title: '合办意向', payload: null, lines: [], effect: '', stamp: {}, block, links,
  })
  if (!session || session.intent !== 'merge' || input.op !== 'suggest') fail('DENIED')
  if (session.restrictions.some(r => /不合办|不发送|仅查看/.test(r))) return stop('本次要求只查看或不发邀请。')
  const item = session.items.find(x => x.suggest && x.id === input.targetId)
  if (!item) {
    const current = session.items.find(x => x.active && x.url)
    if (current) return stop('已有合办建议，请直接查看。', [toDetail(current)])
    return stop('候选已变，请重新查询。')
  }
  const listing = await ctx.read('merge.list')
  const base = listing.mine.find(x => x.id === item.noticeId)
  const { existing, candidates } = await inspect(ctx, item.noticeId, listing)
  if (existing.length) return stop('已有合办建议，请直接查看。', [toDetail(existing[0])])
  if (!base) return stop('当前无法从这场活动发起合办，请核对本人的主办权限和截止时间。')
  const peer = candidates.slice(0, 3).find(r => r.noticeId === input.targetId)
  if (!peer) return stop('候选已变，请重新查询。')
  const card = manual(base, peer)
  const { rule } = await ctx.read('rule.get')
  return {
    action: 'merge.suggest', title: base.title, block: '',
    payload: { noticeId: base.id, noticeIds: [peer.noticeId] },
    lines: ['对方活动 · ' + card.title, card.subtitle, ...card.detail.split('\n'),
      '手动候选仅通过基础条件核对，未评估自动推荐分数。'],
    effect: '将向对方负责人发送一条站内信。发起意向不代表同意方案或转场，仍需各方本人确认。',
    stamp: { noticeId: base.id, version: base.version, peerId: peer.noticeId, peerVersion: peer.version,
      ruleVersion: rule.ruleVersion, start: peer.overlapStart, end: peer.overlapEnd, capacity: peer.capacity,
      count: peer.benefit.count, roleGap: peer.benefit.roleGap, gain: peer.benefit.gain },
    links: [center],
  }
}
async function readback(ctx, op, result) {
  if (op !== 'suggest' || !result || !result.id) fail('INVALID')
  const card = await describe(ctx, result.id)
  return {
    summary: (result.already ? '已复用原建议。' : '') + card.title,
    lines: [card.subtitle, ...card.lines], links: [toDetail(card)],
  }
}
module.exports = { describe, inspect, ongoing, manual, prepare, readback }
