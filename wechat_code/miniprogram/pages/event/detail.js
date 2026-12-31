// 兼容旧版页面路径，重定向不增加返回层级。
Page({
  onLoad(query) {
    const url = query.id
      ? '../notice/detail?id=' +
        encodeURIComponent(query.id) +
        (query.orgId ? '&orgId=' + encodeURIComponent(query.orgId) : '')
      : '../notice/index'
    wx.redirectTo({ url })
  },
})
