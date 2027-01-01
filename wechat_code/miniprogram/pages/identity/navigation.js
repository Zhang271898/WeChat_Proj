// 后台页面即使收到延迟的点击，也不能再从当前页面跳走。
function isCurrent(page, pages = getCurrentPages()) {
  const top = pages[pages.length - 1]
  if (!top || !page) return false
  if (top === page) return true
  // 部分基础库给事件回调和页面栈提供不同的代理对象。同一路由也可能打开多次，要比实例编号。
  if (typeof top.getPageId !== 'function' || typeof page.getPageId !== 'function') return false
  const id = page.getPageId()
  return id != null && id !== '' && id === top.getPageId()
}

function openService(e) {
  const pages = getCurrentPages()
  if (!isCurrent(this, pages) || this.opening) return
  const url = e.currentTarget.dataset.url
  const previous = pages[pages.length - 2]
  this.opening = true
  const complete = () => { this.opening = false }
  // 从岗位、活动群等子页回看同一场活动时复用上页，避免往返叠加页面。
  if (previous && previous.route === 'pages/notice/detail' && previous.orgId && previous.id) {
    const org = 'orgId=' + encodeURIComponent(previous.orgId)
    const id = 'id=' + encodeURIComponent(previous.id)
    const base = '../notice/detail?'
    if (url === base + org + '&' + id || url === base + id + '&' + org)
      return wx.navigateBack({ complete })
  }
  wx.navigateTo({ url, complete })
}

module.exports = { isCurrent, openService }
