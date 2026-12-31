const { request, task, demo, date } = require('../../services/api')
const files = require('../../services/noticeImages')
const { openService } = require('../identity/navigation')
const { confirm, categories } = require('../notice/common')
const { practice } = require('./practice')
const labels = { pending: '复核中', correct: '已更正', uphold: '维持原记录' }
const reset = { filter: 0, category: 0, expanded: '', editing: '', reason: '', proof: null }
const time = (t) => (t ? new Date(t).getFullYear() + '年' + date(t) : '')
function decorate(row, orgId) {
  const a = row.appeal
  return {
    ...row,
    key: row.applicant ? a.id : row.id,
    icon: '/assets/notice-' + Math.max(0, categories.indexOf(row.category)) + '.svg',
    when: time(row.start || row.closedAt),
    checked: time(row.checkedAt),
    closed: time(row.closedAt),
    pending: !!a && a.status === 'pending',
    progress: a ? labels[a.status] : '',
    submitted: a ? time(a.at) : '',
    decided: a ? time(a.decidedAt) : '',
    opposite: row.result === 'present' ? '未到场' : '已到场',
    link: '../notice/detail?id=' + row.id + '&orgId=' + orgId,
  }
}
Page({
  openService,
  openActivity(e) {
    const stack = getCurrentPages()
    const previous = stack[stack.length - 2]
    if (
      previous &&
      previous.route === 'pages/notice/detail' &&
      previous.id === e.currentTarget.dataset.id &&
      previous.orgId === this.orgId
    )
      return wx.navigateBack()
    this.openService(e)
  },
  data: {
    ...reset,
    ready: false,
    rows: [],
    review: false,
    practice: false,
    admin: false,
    filters: ['全部', '我参与的', '我发起的', '我的申诉'],
    reviewFilters: ['待复核', '已处理'],
  },
  onLoad(q) {
    this.orgId = q.orgId || getApp().globalData.orgId
    this.focus = q.record || q.review || ''
    this.setData({
      review: !!q.review || q.tab === 'review',
      board: '../notice/index?orgId=' + this.orgId,
    })
  },
  onShow() {
    // 选图和预览返回时保留未提交的表单。
    return this.reload()
  },
  onPullDownRefresh() {
    return this.reload()
  },
  reload() {
    return task(this, () => this.load())
  },
  call(action, payload = {}) {
    if (!demo) throw Error('履约记录目前只在本地演示中开放')
    return this.sandbox
      ? this.sandbox(this.data.review, action, payload)
      : request(action, payload, { orgId: this.orgId })
  },
  async load() {
    try {
      const { items, reviews, admin, orgName } = await this.call('record.list')
      this.mine = items.map((x) => decorate(x, this.orgId))
      this.reviews = reviews.map((x) => decorate(x, this.orgId))
      const review = admin && this.data.review
      const options = ['全部类别', ...new Set(items.map((r) => r.category))]
      const target = (review ? this.reviews : this.mine).find((x) => x.key === this.focus)
      const update = {
        ready: true,
        admin,
        review,
        options,
        orgName,
        total: items.length,
        waiting: this.reviews.filter((x) => x.pending).length,
      }
      if (this.focus) {
        Object.assign(update, reset, {
          expanded: target ? target.key : '',
          filter: review && target && !target.pending ? 1 : 0,
        })
        if (!target) wx.showToast({ title: '未找到对应记录', icon: 'none' })
        this.focus = ''
      } else {
        const selected = (this.data.options || [])[this.data.category]
        update.category = Math.max(0, options.indexOf(selected))
      }
      this.setData(update)
      this.renderRows()
    } catch (e) {
      this.mine = this.reviews = []
      this.setData({ ...reset, ready: false, rows: [] })
      throw e
    }
  },
  renderRows() {
    const { review, filter, category, options, expanded } = this.data
    let rows,
      stats = null
    if (review) rows = this.reviews.filter((r) => r.pending === (filter === 0))
    else {
      const scope = this.mine.filter((r) => !category || r.category === options[category])
      rows = scope.filter((r) => [true, r.role === 'member', r.role === 'host', !!r.appeal][filter])
      // 只算参与者的核验结果，发起人结案和申诉中的记录分别展示。
      const count = (result) => scope.filter((r) => !r.pending && r.result === result).length
      const present = count('present'),
        absent = count('absent')
      stats = {
        present,
        absent,
        closed: count('closed'),
        pending: scope.filter((r) => r.pending).length,
        rate: present + absent ? Math.round((100 * present) / (present + absent)) + '%' : '—',
      }
    }
    if (expanded) rows.sort((a, b) => Number(b.key === expanded) - Number(a.key === expanded))
    this.setData({ rows, stats })
  },
  change(e) {
    if (this.data.busy || !this.data.ready) return
    const { filter, mode } = e.currentTarget.dataset
    if (mode && this.sandbox) {
      this.setData({ ...reset, review: mode === 'review' })
      return this.reload()
    }
    if (mode) this.setData({ ...reset, review: mode === 'review' })
    else if (filter !== undefined)
      this.setData({ ...reset, category: this.data.category, filter: Number(filter) })
    else this.setData({ ...reset, category: Number(e.detail.value), filter: this.data.filter })
    this.renderRows()
  },
  exercise() {
    if (this.data.busy) return
    this.sandbox = this.sandbox ? null : practice()
    this.setData({ ...reset, practice: !!this.sandbox, review: false, ready: false, rows: [] })
    return this.reload()
  },
  expand(e) {
    const key = e.currentTarget.dataset.key
    if (this.data.busy) return
    this.setData({
      expanded: this.data.expanded === key ? '' : key,
      editing: '',
      reason: '',
      proof: null,
    })
  },
  edit(e) {
    if (this.data.busy) return
    const editing = e.currentTarget.dataset.key || ''
    const reason =
      this.sandbox && editing
        ? this.data.review
          ? '已核对现场签到表。'
          : '我按时到场，签到表上有我的名字。'
        : ''
    this.setData({ editing, reason, proof: null })
  },
  input(e) {
    this.setData({ reason: e.detail.value })
  },
  choose() {
    return task(this, async () => this.setData({ proof: await files.choose() }))
  },
  remove() {
    if (!this.data.busy) this.setData({ proof: null })
  },
  preview(e) {
    const path = e.currentTarget.dataset.path
    wx.previewImage({ urls: [path], current: path })
  },
  submit(e) {
    return task(this, async () => {
      const { editing, rows, review, reason, proof } = this.data
      const row = rows.find((r) => r.key === editing)
      if (!row || (review ? !row.pending : !row.canAppeal)) throw Error('记录已更新，请刷新')
      if (!reason.trim() || reason.length > 300) throw Error('请填写说明，最多 300 字')
      const decision = e.currentTarget.dataset.decision
      const title = review
        ? decision === 'correct'
          ? '更正为' + row.opposite + '？'
          : '维持原记录？'
        : '提交申诉？'
      if (
        !(await confirm(
          title,
          '《' +
            row.title +
            '》' +
            (review ? '复核后将通知申诉人。' : '每条记录可申诉一次，复核期间不计入到场率。')
        ))
      )
        return
      let saved
      try {
        if (review) {
          await this.call('appeal.decide', { id: row.appeal.id, decision, reason })
        } else {
          const payload = { eventId: row.id, reason }
          if (proof && !this.sandbox) {
            const { fileId } = await this.call('file.prepare', {
              purpose: 'appeal',
              bytes: proof.bytes,
              mime: proof.ext === 'png' ? 'image/png' : 'image/jpeg',
            })
            saved = files.save(proof.path, proof.ext, fileId, 'appeal')
            await this.call('file.complete', { fileId, storageId: saved })
            payload.fileId = fileId
          }
          await this.call('appeal.create', payload)
        }
      } catch (error) {
        if (saved) files.removeImages([saved], 'appeal')
        if (['STALE', 'DENIED', 'ORG_REQUIRED', 'NOT_FOUND'].includes(error.code)) {
          this.setData({ ...reset })
          await this.load()
        }
        throw error
      }
      this.focus = row.key
      await this.load()
      wx.showToast({ title: review ? '已完成复核' : '申诉已提交', icon: 'none' })
    })
  },
})
