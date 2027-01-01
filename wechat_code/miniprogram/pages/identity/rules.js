const { request, task, date, demo } = require('../../services/api')
const { openService } = require('./navigation')
Page({
  openService,
  data: { admin: false, version: 0, draft: null, preview: null, restore: '' },
  onShow() {
    return task(this, () => this.load())
  },
  onPullDownRefresh() {
    this.onShow()
  },
  async load() {
    const { membership: m } = await request('org.detail')
    const { rule: r, activeVersion } = await request('rule.get')
    const { name, inviteMinutes, allowMerge, checkinMode, reviewerIds, confirmRelease } = r
    this.setData({
      admin: m && m.role === 'admin' && m.status === 'active',
      version: activeVersion,
      adminsLink: demo ? '../operations/index?orgId=' + encodeURIComponent(getApp().globalData.orgId) : '',
      verifierCount: (r.verifierIds || []).length,
      preview: null,
      effective: date(r.effectiveAt),
      draft: { name, inviteMinutes, allowMerge, checkinMode, reviewerIds, confirmRelease },
      restore: '',
    })
  },
  edit(e) {
    this.setData({ ['draft.' + e.currentTarget.dataset.key]: e.detail.value, preview: null })
  },
  fill(e) {
    this.setData({ restore: e.detail.value })
  },
  preview() {
    task(this, async () => {
      const draft = { ...this.data.draft, inviteMinutes: Number(this.data.draft.inviteMinutes) }
      const preview = await request('rule.preview', { draft, version: this.data.version })
      this.setData({ preview })
    })
  },
  apply(e) {
    const restore = e.currentTarget.dataset.mode === 'restore'
    const p = { version: this.data.version }
    if (restore) p.restoreVersion = Number(this.data.restore)
    else p.previewId = this.data.preview.previewId
    wx.showModal({
      title: restore ? '恢复历史规则？' : '启用预览规则？',
      content: '将生成新的规则版本，已发布的活动沿用原版本。',
      success: (r) => {
        if (!r.confirm) return
        task(this, async () => {
          await request('rule.activate', p)
          await this.load()
          wx.showToast({ title: '已启用新版本' })
        })
      },
    })
  },
})
