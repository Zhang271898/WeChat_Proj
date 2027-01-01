const { request, task, showError, demo } = require('../../services/api')
const labels = { pending: '待审核', active: '已加入', rejected: '已退回', blocked: '已暂停' }
const tabs = ['', ...Object.keys(labels)]
Page({
  data: {
    names: ['全部', ...Object.values(labels)],
    tab: 0,
    items: [],
    cursor: null,
    keyword: '',
    searching: false,
    loading: false,
    failed: false,
  },
  onShow() {
    this.hidden = false
    return this.load()
  },
  onHide() {
    this.hidden = true
    clearTimeout(this.timer)
    this.queryId = null
  },
  onUnload() {
    this.onHide()
  },
  onPullDownRefresh() {
    return this.load().finally(() => wx.stopPullDownRefresh())
  },
  filter(e) {
    if (this.hidden || this.data.busy) return
    wx.hideKeyboard()
    this.setData({ tab: Number(e.currentTarget.dataset.i) })
    return this.load()
  },
  search(e) {
    if (this.hidden) return
    const keyword = e.detail.value
    clearTimeout(this.timer)
    this.queryId = null
    this.setData({
      keyword,
      searching: !!keyword.trim(),
      items: [],
      cursor: null,
      loading: true,
      failed: false,
    })
    this.timer = setTimeout(() => this.load(), 200)
  },
  clearSearch() {
    if (this.hidden) return
    wx.hideKeyboard()
    this.setData({ keyword: '', searching: false })
    return this.load()
  },
  confirmSearch() {
    return this.load()
  },
  async load(append = false) {
    if (this.hidden) return
    clearTimeout(this.timer)
    // 快速输入或切换分类时，旧请求即使晚返回也不能覆盖新列表。
    const id = (this.queryId = {})
    const p = {}
    // “全部”省略状态条件，保留圈子、关键词和分页限制。
    const status = tabs[this.data.tab]
    if (status) p.status = status
    const keyword = this.data.keyword.trim()
    if (keyword) p.keyword = keyword
    if (append) p.cursor = this.data.cursor
    this.setData({ loading: true, failed: false, ...(append ? {} : { items: [], cursor: null }) })
    try {
      const res = await request('org.members', p)
      if (this.queryId !== id) return
      const rows = res.items.map((x) => ({
        ...x,
        key: x.membership.memberId,
        statusLabel: labels[x.membership.status],
      }))
      this.setData({ items: append ? this.data.items.concat(rows) : rows, cursor: res.nextCursor })
    } catch (error) {
      if (this.queryId !== id) return
      this.setData({ failed: true })
      showError(error)
    } finally {
      if (this.queryId === id) {
        this.setData({ loading: false })
      }
    }
  },
  more() {
    if (!this.data.loading && this.data.cursor) return this.load(true)
  },
  preview(e) {
    if (this.hidden) return
    wx.hideKeyboard()
    task(this, async () => {
      const { viewUrl } = await request('file.view', { fileId: e.currentTarget.dataset.id })
      if (!this.hidden) await wx.previewImage({ urls: [viewUrl] })
    })
  },
  decide(e) {
    if (this.hidden || this.data.busy || this.dialogOpen) return
    const { memberId, op } = e.currentTarget.dataset
    const row = this.data.items.find((item) => item.key === memberId)
    if (!row) return
    const m = row.membership
    const allowed = { pending: ['approve', 'reject'], active: ['block'], blocked: ['restore'] }
    if (m.role === 'admin' || !(allowed[m.status] || []).includes(op)) return
    const label = {
      approve: '通过申请',
      reject: '退回申请',
      block: '暂停权限',
      restore: '恢复权限',
    }[op]
    const need = op !== 'approve'
    // 可编辑弹窗的正文是原因输入框，不能把名额变动说明预填成给成员的理由。
    const impact = demo && {
      block: '将释放未开场的报名名额',
      restore: '已释放名额需重新报名',
    }[op]
    const title = need ? label + ' · ' + row.displayName : label
    this.dialogOpen = true
    wx.hideKeyboard()
    wx.showModal({
      title: impact ? title + '（' + m.userId + '）\n' + impact : title,
      editable: need,
      content: need ? '' : '确认同意 ' + row.displayName + ' 加入圈子？',
      placeholderText: '请填写处理原因，对方可见',
      success: (r) => {
        if (!r.confirm || this.hidden) return
        task(this, async () => {
          const p = { memberId: m.memberId, version: m.version, decision: op }
          if (need) {
            p.reason = (r.content || '').trim()
            if (!p.reason || p.reason.length > 200) throw Error('请填写 1 至 200 字的处理原因')
          }
          try {
            await request('org.decide', p)
          } finally {
            await this.load()
          }
          if (!this.hidden && !this.data.failed) wx.showToast({ title: '已处理' })
        })
      },
      complete: () => {
        this.dialogOpen = false
      },
    })
  },
})
