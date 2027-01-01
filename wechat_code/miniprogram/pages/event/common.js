const { demo, request, date } = require('../../services/api')
const { schedule, confirm } = require('../notice/common')
const pad = (n) => ('0' + n).slice(-2)
function split(ms) {
  const d = new Date(ms)
  return {
    date: [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-'),
    time: pad(d.getHours()) + ':' + pad(d.getMinutes()),
  }
}
function stamp(parts) {
  const [year, month, day] = parts.date.split('-').map(Number)
  const [hour, minute] = parts.time.split(':').map(Number)
  return +new Date(year, month - 1, day, hour, minute)
}
function span(n) {
  const a = split(n.start),
    b = split(n.end)
  return date(n.start) + ' – ' + (a.date === b.date ? b.time : date(n.end))
}
function entryLabel(e) {
  if (e.attendance) return e.attendance === 'present' ? '已到场' : '未到场'
  if (e.inviteUntil) return '待接受补位'
  if (e.waiting) return '候补中'
  if (e.confirmedAt) return '已确认'
  return e.reconfirm ? '待重新确认' : '待确认'
}
function format(n) {
  const me = n.entry
  const label = n.host
    ? '我发起的'
    : me
      ? n.phase === '已取消'
        ? '已取消'
        : entryLabel(me)
      : n.prior
        ? '已退出'
        : ''
  const brief =
    n.action === 'accept'
      ? '请在 ' + date(me.inviteUntil) + ' 前回应'
      : n.action === 'confirm'
        ? '请在 ' + date(n.confirmBy) + ' 前确认'
        : n.prior
          ? '上次退出原因 · ' + n.prior
          : ''
  return {
    ...n,
    label: n.transferReserved ? '原名额已预留' : label,
    brief,
    when: span(n),
    day: split(n.start).date,
    time: split(n.start).time,
    location: [...new Set([n.area, n.venue, n.place].filter(Boolean))].join(' · '),
  }
}
function call(action, payload = {}, orgId) {
  if (!demo) throw Error('活动与互助目前仅支持本地演示')
  return request('event.' + action, payload, { orgId })
}
function refreshAt(page, items) {
  const times = [new Date().setHours(24, 0, 0, 0)]
  for (const n of items)
    if (!n.archived) times.push(n.deadline, n.start, n.end, n.nextInvite, n.mergeDeadline)
  schedule(page, times)
}
module.exports = { split, stamp, span, entryLabel, format, call, refreshAt, confirm }
