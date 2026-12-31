// 后台页面即使收到延迟的点击，也不能再从当前页面跳走。
function isCurrent(page) {
  const pages = getCurrentPages()
  return pages[pages.length - 1] === page
}

function openService(e) {
  if (!isCurrent(this) || this.opening) return
  this.opening = true
  wx.navigateTo({
    url: e.currentTarget.dataset.url,
    complete: () => { this.opening = false },
  })
}

module.exports = { isCurrent, openService }
