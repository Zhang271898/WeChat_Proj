// 兼容旧版页面路径，重定向不增加返回层级。
Page({
  onLoad(query) {
    const url = '../notice/index?' + (query.tab === 'mine' ? 'tab=schedule' : 'view=calendar')
    wx.redirectTo({ url })
  },
})
