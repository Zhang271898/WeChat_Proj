const config = require('./config')
App({
  onLaunch() {
    if (config.mode === 'cloud' && config.env && wx.cloud) {
      wx.cloud.init({ env: config.env })
    }
  },
  globalData: { orgId: 'org01' },
})
