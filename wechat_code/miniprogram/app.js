const config = require('./config')
App({
  onLaunch() {
    if (config.mode === 'cloud' && config.env && wx.cloud) {
      wx.cloud.init({ env: config.env })
    }
  },
  onShow() {
    // 首次 onShow 时 App 可能尚未注册完毕，等本轮生命周期返回后再读取当前圈子。
    clearTimeout(this.hostStart)
    if (config.mode === 'demo') this.hostStart = setTimeout(() => require('./services/demo').foreground(true), 0)
  },
  onHide() {
    clearTimeout(this.hostStart)
    if (config.mode === 'demo') require('./services/demo').foreground(false)
  },
  globalData: { orgId: 'org01' },
})
