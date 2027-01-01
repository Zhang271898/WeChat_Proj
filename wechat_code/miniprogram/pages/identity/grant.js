const { request, task, date, demo } = require('../../services/api')
const { confirm } = require('../notice/common')
const empty = { agentId: '', title: '', kind: 0, day: 0, items: [] }
Page({
  data: { ...empty, demo: !!demo, days: ['1 天', '3 天', '7 天'], kinds: ['定时活动', '临时求助'] },
  onShow() {
    return task(this, async () => {
      const orgId = getApp().globalData.orgId
      const user = demo && demo.who()
      if (user !== this.user || orgId !== this.orgId) this.setData(empty)
      this.user = user
      this.orgId = orgId
      await this.load()
    })
  },
  onPullDownRefresh() {
    return this.onShow()
  },
  async call(action, payload) {
    const check = () => {
      if ((demo && this.user !== demo.who()) || this.orgId !== getApp().globalData.orgId) {
        this.setData(empty)
        throw Error('圈子或身份已切换，请刷新后重试')
      }
    }
    check()
    try {
      const result = await request(action, payload, { orgId: this.orgId })
      check()
      return result
    } catch (e) {
      if (['DENIED', 'ORG_REQUIRED'].includes(e.code)) this.setData(empty)
      throw e
    }
  },
  async load() {
    const items = []
    let cursor
    do {
      const data = await this.call('grant.list', cursor ? { cursor } : {})
      items.push(...data.items.map((x) => ({ ...x, end: date(x.expiresAt) })))
      cursor = data.nextCursor
    } while (cursor)
    this.setData({ items })
  },
  input(e) {
    const key = e.currentTarget.dataset.key === 'title' ? 'title' : 'agentId'
    this.setData({ [key]: e.detail.value })
  },
  change(e) {
    const key = e.currentTarget.dataset.key === 'kind' ? 'kind' : 'day'
    this.setData({ [key]: Number(e.detail.value) })
  },
  save(e) {
    return task(this, async () => {
      const grantId = e.currentTarget.dataset.id
      if (grantId) {
        const row = this.data.items.find((x) => x.grantId === grantId)
        if (!row) throw Error('授权记录已变化，请刷新后重试')
        const subject = row.kind ? '《' + row.title + '》' : '本圈通知'
        if (!await confirm('撤销代发授权？',
          '立即撤销 ' + row.agentId + ' 的' + subject + '代发权限。已发布事项仍由你管理。')) return
        await this.call('grant.change', { agentId: row.agentId, grantId, decision: 'revoke' })
      } else {
        const { kind, kinds, day, days } = this.data
        const agentId = this.data.agentId.trim()
        const title = this.data.title.trim()
        if (!agentId) throw Error('请填写代发人编号')
        if (demo && !title) throw Error('请填写事项标题')
        const scope = demo
          ? '代发一次' + kinds[kind] + '《' + title + '》'
          : '在本圈为你发布通知'
        if (!await confirm('确认授权？', '允许 ' + agentId + ' ' + scope +
          '，有效期 ' + days[day] + '。')) return
        const expiresAt = Date.now() + [1, 3, 7][day] * 86400000
        if (demo) await this.call('delegation.issue', { agentId, title, kind: kind ? 'help' : 'event', expiresAt })
        else await this.call('grant.change', { agentId, decision: 'grant', expiresAt })
        this.setData({ agentId: '', title: '' })
      }
      await this.load()
      wx.showToast({ title: grantId ? '已撤销' : '已授权' })
    })
  },
})
