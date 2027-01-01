const { demo, request, task, date } = require('../../services/api')
const { span } = require('../event/common')
const { confirm, schedule, stop } = require('../notice/common')
const labels = {
  pending: '等待回复', agreed: '已约定', withdrawn: '已撤回', rejected: '已拒绝',
  cancelled: '已取消', invalid: '已失效', expired: '已超时', completed: '时段已结束',
}
const { reasons } = require('../../services/domain/feedback')
const actions = {
  agree: ['同意资源协作', '确认向对方展示活动标题和负责人。请各自协调成员，两场活动的时间和名单不变。'],
  reject: ['拒绝协作', '两场活动不再互相推荐。所选原因仅供本人参考和调整推荐排序。'],
  withdraw: ['撤回邀请', '对方将不能再接受此次邀请。'],
  cancel: ['取消协作', '本次约定将结束，原活动和报名不变。'],
}
const empty = { items: [], ready: false }
Page({
  data: { ...empty, focused: false, reasons: Object.values(reasons) },
  onLoad(query) {
    this.orgId = query.orgId || getApp().globalData.orgId
    this.recordId = query.id
    this.setData({ focused: !!this.recordId })
    wx.hideShareMenu()
  },
  onShow() {
    this.hidden = false
    return this.reload()
  },
  onHide: stop,
  onUnload: stop,
  onPullDownRefresh() {
    return this.reload()
  },
  reload() {
    return task(this, () => this.load())
  },
  showAll() {
    if (this.data.busy) return
    this.recordId = ''
    this.setData({ focused: false })
    return this.reload()
  },
  async load() {
    if (!demo) throw Error('资源协作仅支持本地演示')
    const uid = demo.who()
    if (uid !== this.uid) this.setData(empty)
    try {
      const params = this.recordId ? { id: this.recordId } : {}
      const { items } = await request('support.list', params, { orgId: this.orgId })
      if (uid !== demo.who()) throw Error('演示身份已切换，请重新核对')
      this.uid = uid
      const rows = items.map(m => ({
        ...m, label: m.canReply ? '待我回复' : labels[m.state],
        when: span(m), until: date(m.expiresAt),
        provide: m.give.join('、'), need: m.receive.join('、'),
        selection: 0, reasonLabel: m.myReason ? reasons[m.myReason] : '',
      }))
      this.setData({ items: rows, ready: true })
      schedule(this, items.map(m => m.state === 'pending' ? m.expiresAt : m.canCancel ? m.end : 0))
    } catch (e) {
      this.setData(empty)
      throw e
    }
  },
  reason(e) {
    if (this.data.busy) return
    const { id } = e.currentTarget.dataset
    const i = Number(e.detail.value)
    this.setData({ items: this.data.items.map(m => m.id === id ? { ...m, selection: i } : m) })
  },
  decide(e) {
    return task(this, async () => {
      const { id, decision } = e.currentTarget.dataset
      const m = this.data.items.find(x => x.id === id)
      if (!m || !actions[decision]) return
      const [label, text] = actions[decision]
      if (!await confirm(label + '？', m.title + ' · ' + m.when + '\n' + text)) return
      if (this.uid !== demo.who()) {
        this.setData(empty)
        throw Error('演示身份已切换，请重新核对')
      }
      const reply = decision === 'agree' || decision === 'reject'
      const payload = { id, version: m.version }
      if (reply) payload.decision = decision
      if (decision === 'reject') payload.reason = Object.keys(reasons)[m.selection]
      try {
        await request(reply ? 'support.reply' : 'support.cancel', payload, { orgId: this.orgId })
      } finally {
        await this.load()
      }
      wx.showToast({ title: '已更新', icon: 'success' })
    })
  },
})
