// area 是圈外摘要的区域，venue 是发布人明确提供的圈内场地。
// 旧版 place 也按受限集合点处理。原值只在存档里参与匹配，不用它补全 venue。
const { fail } = require('./identity')

function canSeePlace({ state, userId, orgId, now }, n) {
  const active = state.members.some(
    (m) => m.orgId === orgId && m.userId === userId && m.status === 'active'
  )
  if (n.orgId !== orgId || !active) return false
  if (n.ownerId === userId) return true
  if (n.cancelledAt || n.state === 'cancelled') return false
  const entry = n.entries.find((e) => e.userId === userId)
  if (!entry || entry.waiting || entry.inviteUntil) return false
  if (n.kind === 'help') return n.state === 'open' && now < n.deadline
  // 原场改期后，已有正式名额的成员需要查看新安排才能决定是否继续。
  // 合办新场的预留名额必须先由本人二次确认。
  return !n.provisional || !!entry.confirmedAt
}

// 旧存档和手填内容可能在标题、说明、变更理由等位置重复集合点。
// 只处理展示文本，不替换标识、时间、报名凭证或原始匹配条件。
function publicText(n, text) {
  if (!text || !n) return text
  const points = new Set([n.place, n.lastChange && n.lastChange.place, ...(n.priorPlaces || [])])
  for (const point of [...points].filter(Boolean).sort((a, b) => b.length - a.length)) {
    if (point === n.area) continue
    // 兼容门牌号前后多余的空格、换行和大小写差异。逐字转义以支持括号等字符。
    const compact = point.replace(/\s/g, '')
    if (!compact || !text.replace(/\s/g, '').toLowerCase().includes(compact.toLowerCase())) continue
    const pattern = Array.from(compact, (c) => c.replace(/[.*+?^$()|[\]\\]/g, '\\$&')).join('\\s*')
    text = text.replace(new RegExp(pattern, 'gi'), '【集合点】')
  }
  return text
}

// 分享卡片和圈外摘要连圈内场地也不带，发布人自己分享也遵循同一规则。
function shareTitle(n) {
  return publicText({ place: n.venue, area: n.area }, publicText(n, n.title))
}

function readVenue(value, place, old) {
  if (value === undefined) value = (old && old.venue) || ''
  if (typeof value !== 'string' || value.length > 40)
    fail('INVALID', 'venue', { hint: '圈内场地最多 40 字' })
  const venue = value.trim()
  if (publicText({ place }, venue) !== venue || publicText(old, venue) !== venue)
    fail('INVALID', 'venue', { hint: '请勿在圈内场地填写具体集合点' })
  return venue
}

// 调整多次后仍要过滤旧消息里引用的地点。这个字段只在内部使用。
function rememberPlace(n, next) {
  if (n.place && n.place !== n.area && n.place !== next)
    n.priorPlaces = [...new Set([...(n.priorPlaces || []), n.place])]
}

function locationFor(ctx, n) {
  const allowed = canSeePlace(ctx, n)
  return {
    venue: publicText(n, n.venue || ''),
    place: allowed ? n.place : '',
    canSeePlace: allowed,
    restricted: !allowed && !!((n.place && n.place !== n.area) || (n.images && n.images.length)),
  }
}

// 站内信允许已暂停成员读取。无论当前是否有名额，消息预览一律不带集合点。
function protectInbox(s, items, orgId) {
  for (const msg of items) {
    const local = (x) => x.orgId === (orgId || msg.orgId)
    const notice = (id) => (s.notices || []).find((n) => local(n) && n.id === id)
    const target = msg.targetId || ''
    let item
    if (target.startsWith('merge:'))
      item = (s.merges || []).find((m) => local(m) && m.id === target.slice(6))
    else if (target.startsWith('review:')) {
      const appeal = (s.appeals || []).find((a) => local(a) && a.id === target.slice(7))
      item = appeal && notice(appeal.eventId)
    } else item = notice(target.replace(/^(event|record):/, ''))
    msg.title = publicText(item, msg.title)
  }
}

module.exports = { locationFor, publicText, shareTitle, readVenue, rememberPlace, protectInbox }
