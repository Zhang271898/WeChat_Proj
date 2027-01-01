// 仅按当前圈子本人已结案的履约记录查摘要。无权读取详情时不借助其他列表补全。
const { when } = require('./draft')
const { alias, topicOf } = require('./parse')
const mine = { present: '我已到场', absent: '我未到场', closed: '我发起的活动已结案' }
const link = (label, url) => ({ label, url })

function matches(plan, row) {
  if (!row.closedAt || (plan.targetId && plan.targetId !== row.id)) return false
  if (plan.fields && plan.fields.category && plan.fields.category !== row.category) return false
  if (plan.keyword) {
    const exact = (plan.text || '').match(/[《“「"]([^》”」"]+)[》”」"]/)
    if (exact ? alias(row.title) !== alias(exact[1]) : !alias(row.title).includes(alias(plan.keyword))) return false
    const purpose = topicOf(row.title).purpose
    if (purpose && plan.purpose && purpose !== plan.purpose) return false
  }
  const minute = Math.floor((row.start + 28800000) / 60000) % 1440
  if (plan.dates && plan.dates.length &&
      !plan.dates.some(day => row.start >= day && row.start < day + 86400000)) return false
  const span = plan.timeRange || []
  return span.length !== 2 || (minute >= span[0] && minute < span[1])
}
async function read(ctx, action, id) {
  try {
    return await ctx.read(action, id ? { id } : {})
  } catch (e) {
    if (!e.code && !e.apiCode) throw e
    return null
  }
}

async function recap(plan, ctx) {
  const org = 'orgId=' + encodeURIComponent(ctx.orgId)
  const records = '../record/index?' + org
  const links = [link('我的履约记录', records), link('查看日程', '../notice/index?tab=schedule')]
  const items = [], notes = []
  const out = { answer: '', basis: '本圈本人履约记录', items, links, notes }
  const list = await read(ctx, 'record.list')
  if (!list) {
    out.answer = '未取得本人的履约记录，请在原页面核对权限。'
    return out
  }
  const rows = list.items.filter(r => matches(plan, r))
  let merges, unavailable = false, hasSummary = false, hasMerge = false
  for (const row of rows) {
    if (items.length >= 3) break
    const e = row.canViewEvent && await read(ctx, 'event.detail', row.id)
    const visible = e && e.id === row.id && e.orgId === ctx.orgId && e.mine && e.closedAt
    if (plan.fields && plan.fields.area && (!visible || e.area !== plan.fields.area)) continue
    const lines = [mine[row.result] || '请到履约记录核对本人结果。']
    const item = {
      id: row.id, title: row.canViewEvent ? row.title : '本人履约记录', subtitle: when(row.closedAt) + ' 结案',
      url: visible ? '../notice/detail?id=' + encodeURIComponent(row.id) + '&' + org : '',
    }
    if (visible) {
      hasSummary = true
      lines.push('全场确认 ' + e.confirmed + ' 人，已核验 ' + e.verified + ' 人，记录到场 ' + e.present + ' 人。')
      if (merges === undefined) merges = await read(ctx, 'merge.list')
      // 只有已启用的新场才能关联到本场结案。未参与原协商的事后报名者不获协商入口。
      const match = merges && merges.rows.find(m => m.newId === row.id && m.state === 'activated')
      if (match) {
        const m = await read(ctx, 'merge.detail', match.id)
        if (m && m.orgId === ctx.orgId && m.newId === row.id && m.state === 'activated' &&
            (m.organizer || m.participant || (m.my && m.my.participant))) {
          lines.push('本场由 ' + m.sourceCount + ' 场活动合办。')
          links.push(link('第 ' + (items.length + 1) + ' 场合办详情',
            '../merge/detail?id=' + encodeURIComponent(match.id) + '&' + org))
          hasMerge = true
        }
      }
    } else unavailable = true
    item.detail = lines.join('\n')
    items.push(item)
  }
  if (!items.length) {
    out.answer = '本圈暂无符合条件的本人结案记录。未结案活动可到日程查看进度。'
    return out
  }
  if (items.length === 1) links[0] = link('查看本人履约记录', records + '&record=' + encodeURIComponent(items[0].id))
  if (hasSummary) out.basis += ' · 活动核验汇总'
  if (hasMerge) out.basis += ' · 合办详情'
  out.answer = '按结案时间展示最近 ' + items.length + ' 场本人记录。'
  if (unavailable) notes.push('部分活动详情无法核对，仅展示本人记录。')
  notes.push('以上为本人记录摘要。主办人可在活动托管中查看结案复盘和更正版本。')
  return out
}

module.exports = { recap }
