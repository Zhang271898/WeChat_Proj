const { request, demo, date } = require('../../services/api')
const { categories } = require('../../services/domain/notices')
const tones = ['blue', 'teal', 'amber', 'purple', 'teal', 'amber']
function decorate(n) {
  const i = categories.indexOf(n.category)
  return {
    ...n,
    tone: tones[i],
    icon: '/assets/notice-' + i + '.svg',
    open: ['招募中', '求助中', '可候补'].includes(n.status),
    when: n.start ? date(n.start) : '时间可约',
    until: date(n.deadline),
    posted: date(n.createdAt),
    finish: n.end ? date(n.end) : '',
    percent: n.capacity ? Math.round((n.signed * 100) / n.capacity) : 0,
  }
}
function call(action, payload = {}, orgId) {
  if (!demo) throw Error('活动与互助目前仅支持本地演示')
  return request('notice.' + action, payload, { orgId })
}
function confirm(title, content, editable = false) {
  return new Promise((resolve, reject) =>
    wx.showModal({
      title,
      content: editable ? '' : content,
      editable,
      placeholderText: editable ? content : '',
      success: (r) => resolve(r.confirm ? (editable ? r.content || '' : true) : false),
      fail: reject,
    })
  )
}
function preview(e) {
  const urls = this.data.images || this.data.item.images
  wx.previewImage({ urls, current: urls[e.currentTarget.dataset.i] })
}
// 在截止或跨天时刷新，避免成员停留在页面上仍看到过期的报名按钮。
function schedule(page, times) {
  clearTimeout(page.timer)
  if (page.hidden) return
  const now = Date.now()
  const next = times.filter((t) => t > now).sort((a, b) => a - b)[0]
  if (!next) return
  function refresh() {
    if (page.hidden) return
    if (page.data.busy) page.timer = setTimeout(refresh, 500)
    else page.reload()
  }
  page.timer = setTimeout(refresh, Math.min(next - now + 100, 2147483647))
  if (page.timer && page.timer.unref) page.timer.unref()
}
function stop() {
  this.hidden = true
  clearTimeout(this.timer)
}
module.exports = { categories, decorate, call, confirm, preview, schedule, stop }
