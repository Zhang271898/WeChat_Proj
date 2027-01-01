const { request, demo, date, task } = require('../../services/api')
const { openService } = require('../identity/navigation')
const { confirm } = require('../notice/common')

const choices = [
  { key: 'keep', label: '保留现状', hint: '不改变当前发布状态和报名安排。' },
  { key: 'hide', label: '隐藏内容', hint: '从广场下架，停止新报名，已报名成员仍可处理场次。' },
  { key: 'cancel', label: '取消活动', hint: '通知参加者无需到场，结束报名并撤销候补邀请。' },
]
const emptyForm = { choice: '', reason: '' }
const decorate = (row) => ({
  ...row,
  submitted: date(row.createdAt),
  decided: row.decidedAt ? date(row.decidedAt) : '',
  pending: row.status === 'pending',
})
Page({
  openService,
  data: {
    mine: false,
    ready: false,
    tab: 0,
    rows: [],
    item: null,
    ...emptyForm,
  },
  onLoad(query) {
    this.orgId = query.orgId || getApp().globalData.orgId
    this.reportId = query.reportId || ''
    this.setData({ mine: query.mine === '1' })
  },
  onShow() {
    return this.reload()
  },
  onPullDownRefresh() {
    return this.reload()
  },
  reload() {
    return task(this, () => this.load())
  },
  async load() {
    const { mine } = this.data
    const options = { orgId: this.orgId }
    try {
      if (!demo) throw Error('举报处理目前仅支持本地演示')
      const user = demo.who()
      const id = this.reportId
      let item
      if (id && !mine) {
        item = await request('report.detail', { reportId: id }, options)
      } else {
        const list = await request(mine ? 'report.mine' : 'report.list', {}, options)
        if (!id) {
          this.all = list.items.map((row) => ({
            ...decorate(row),
            url: '../report/index?orgId=' + encodeURIComponent(this.orgId) +
              '&reportId=' + encodeURIComponent(row.reportId) + (mine ? '&mine=1' : ''),
          }))
          this.setData({ orgName: list.orgName, ready: true })
          this.filter(this.data.tab)
          return
        }
        item = list.items.find((x) => x.reportId === id)
        if (!item) throw Error('当前账号没有这条举报记录')
      }
      const old = this.data.item
      const retain = !mine && this.user === user && old &&
        old.version === item.version && item.status === 'pending'
      this.user = user
      // 已处理案件展示当时核对的版本，避免后续编辑改变处理依据。
      const current = item.reviewed || item.current
      const changed = current && !item.legacy && (item.title !== current.title ||
        item.originalDescription !== current.description || item.category !== current.category)
      this.setData({
        ready: true,
        item: decorate(item),
        content: current || null,
        changed: !!changed,
        actions: choices.filter((x) => item.options && item.options[x.key]).map((x) =>
          x.key === 'hide' && current.kind === 'help'
            ? { ...x, hint: '从广场下架，停止接收新响应。已有响应者仍可退出。' }
            : x
        ),
        ...(retain ? {} : emptyForm),
      })
    } catch (error) {
      this.all = []
      this.setData({ ready: false, rows: [], item: null, content: null, actions: [], ...emptyForm })
      throw error
    }
  },
  filter(tab) {
    const pending = this.all.filter((r) => r.pending).length
    const rows = this.data.mine ? this.all : this.all.filter((r) => r.pending === (tab === 0))
    this.setData({ tab, rows, pending, resolved: this.all.length - pending })
  },
  switchTab(e) {
    if (!this.data.busy) this.filter(Number(e.currentTarget.dataset.tab))
  },
  choose(e) {
    if (!this.data.busy) this.setData({ choice: e.currentTarget.dataset.key })
  },
  input(e) {
    this.setData({ reason: e.detail.value })
  },
  submit() {
    const { item, actions, choice, reason, mine } = this.data
    if (!demo || mine || !item || !item.pending) return
    return task(this, async () => {
      const action = actions.find((x) => x.key === choice)
      if (!action) throw Error('请选择处理方式')
      if (!reason.trim() || reason.length > 200) throw Error('请填写处理理由，最多 200 字')
      if (!(await confirm('确认' + action.label + '？', action.hint + '提交后不可修改。'))) return
      try {
        if (demo.who() !== this.user) throw Error('演示身份已切换，请重新核对')
        await request('report.decide', {
          reportId: item.reportId,
          version: item.version,
          decision: choice,
          reason: reason.trim(),
        }, { orgId: this.orgId })
      } catch (error) {
        await this.load()
        throw error
      }
      await this.load()
      wx.showToast({ title: '已处理并反馈', icon: 'none' })
    })
  },
})
