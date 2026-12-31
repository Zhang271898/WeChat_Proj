const { request, task, date, demo } = require('../../services/api')
Page({
  data: { demo: !!demo, agentId: '', days: ['1 天', '3 天', '7 天'], day: 0, items: [] },
  onShow() {
    task(this, () => this.load())
  },
  onPullDownRefresh() {
    this.onShow()
  },
  async load() {
    const items = []
    let cursor
    do {
      const data = await request('grant.list', cursor ? { cursor } : {})
      items.push(...data.items.map((x) => ({ ...x, end: date(x.expiresAt) })))
      cursor = data.nextCursor
    } while (cursor)
    this.setData({ items })
  },
  input(e) {
    this.setData({ agentId: e.detail.value })
  },
  change(e) {
    this.setData({ day: Number(e.detail.value) })
  },
  save(e) {
    const g = e.currentTarget.dataset.id
    const p = g
      ? { agentId: e.currentTarget.dataset.agent, grantId: g, decision: 'revoke' }
      : {
          agentId: this.data.agentId.trim(),
          decision: 'grant',
          expiresAt: Date.now() + [1, 3, 7][this.data.day] * 86400000,
        }
    if (!p.agentId) return
    wx.showModal({
      title: g ? '撤销代发授权？' : '确认授权？',
      content: g
        ? '撤销后对方不能再替你发布。'
        : '允许 ' +
          p.agentId +
          ' 在本圈为你发布通知，有效期 ' +
          this.data.days[this.data.day] +
          '。',
      success: (r) => {
        if (!r.confirm) return
        task(this, async () => {
          await request('grant.change', p)
          this.setData({ agentId: '' })
          await this.load()
          wx.showToast({ title: g ? '已撤销' : '已授权' })
        })
      },
    })
  },
})
