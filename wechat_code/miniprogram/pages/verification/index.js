const { request, demo, date, task } = require('../../services/api')
const { confirm, schedule, stop } = require('../notice/common')
const { span } = require('../event/common')
const empty = { ready: false, eligible: [], items: [], reviews: [], checks: [], form: null, reason: '' }
const attendance = { present: '已到场', absent: '未到场' }
const labels = {
  pending: '待复核', reject: '已驳回', withdrawn: '已撤回',
  acknowledge: '移除有误，未恢复', invalid: '申请已失效',
}
function decorate(r) {
  const removal = r.kind === 'removal'
  return {
    ...r, when: span(r), removal, kindLabel: removal ? '移除复核' : '补签',
    mark: attendance[r.attendance || r.original] || '尚未核验',
    label: r.status === 'approve'
      ? removal ? r.waiting ? '已恢复候补' : '已恢复报名' : '已补签'
      : labels[r.status] || '',
    submitted: r.at ? date(r.at) : '',
    decided: r.decidedAt ? date(r.decidedAt) : '',
    removed: r.removedAt ? date(r.removedAt) : '',
  }
}
Page({
  data: empty,
  onLoad(query) {
    this.orgId = query.orgId || getApp().globalData.orgId
    this.filters = {}
    if (query.caseId) this.filters.caseId = query.caseId
    else if (query.noticeId) this.filters.noticeId = query.noticeId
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
  async load() {
    if (!demo) throw Error('核验与复核仅支持本地演示')
    const user = demo.who()
    if (this.user !== user) this.setData(empty)
    try {
      const data = await request('verification.list', this.filters, { orgId: this.orgId })
      if (demo.who() !== user) throw Error('演示身份已切换，请刷新')
      const rows = {}
      for (const field of ['eligible', 'items', 'reviews', 'checks']) rows[field] = data[field].map(decorate)
      const form = this.data.form
      const keep = form && (form.kind === 'apply' ? rows.eligible : rows.reviews).some((r) =>
        r.noticeId === form.noticeId && r.version === form.version && r.caseId === form.caseId &&
        r.removalId === form.removalId && (form.kind === 'apply' ? r.canApply : r.status === 'pending'))
      this.user = user
      this.setData({ ...rows, ready: true, ...(keep ? {} : { form: null, reason: '' }) })
      schedule(this, [data.refreshAt])
    } catch (e) {
      clearTimeout(this.timer)
      this.setData(empty)
      throw e
    }
  },
  async write(action, payload) {
    if (demo.who() !== this.user) {
      this.setData(empty)
      throw Error('演示身份已切换，请刷新后重新核对')
    }
    try {
      await request('verification.' + action, payload, { orgId: this.orgId })
    } finally {
      await this.load()
    }
    wx.showToast({ title: '已提交', icon: 'success' })
  },
  choose(e) {
    if (this.data.busy) return
    const { kind, i, decision } = e.currentTarget.dataset
    const applying = kind === 'apply'
    const row = (applying ? this.data.eligible : this.data.reviews)[i]
    if (!row || (applying ? !row.canApply : row.status !== 'pending')) return
    let label, hint
    if (applying) {
      label = row.removal ? '申请移除复核' : '申请补签'
      hint = '每条记录只能申请一次。说明仅限本人和独立复核管理员查看。'
    } else if (decision === 'approve') {
      label = row.removal ? row.waiting ? '恢复候补' : '恢复报名' : '通过补签'
      hint = row.removal ? '恢复前会重新核对名额、岗位和时间，不能替换其他成员。' : '通过后计为到场，结案时只记录一次。'
    } else if (decision === 'acknowledge') {
      label = '认定移除有误'
      hint = '记录移除有误，不恢复报名或候补。请在说明中给出原因。'
    } else {
      label = '驳回申请'
      hint = '保留原记录并通知申请人。'
    }
    this.setData({ form: { ...row, kind, decision: decision || '', label, hint }, reason: '' })
  },
  input(e) {
    this.setData({ reason: e.detail.value })
  },
  cancel() {
    if (!this.data.busy) this.setData({ form: null, reason: '' })
  },
  submit() {
    return task(this, async () => {
      const { form, reason } = this.data
      if (!form) return
      if (!reason.trim() || reason.length > 300) throw Error('请填写说明，最多 300 字')
      if (!await confirm(form.label + '？', form.hint)) return
      const payload = { version: form.version, reason: reason.trim() }
      if (form.kind === 'apply') {
        payload.noticeId = form.noticeId
        if (form.removalId) payload.removalId = form.removalId
      } else Object.assign(payload, { caseId: form.caseId, decision: form.decision })
      await this.write(form.kind, payload)
    })
  },
  withdraw(e) {
    return task(this, async () => {
      const { id } = e.currentTarget.dataset
      if (await confirm('撤回申请？', '撤回后保留原记录，本次申请不能再次提交。'))
        await this.write('withdraw', { caseId: id })
    })
  },
  mark(e) {
    return task(this, async () => {
      const { i, attendance: value } = e.currentTarget.dataset
      const c = this.data.checks[i]
      if (!c || !await confirm('记录为' + attendance[value] + '？', c.title + ' · ' + c.participant)) return
      await this.write('check', {
        noticeId: c.noticeId, userId: c.userId, attendance: value, version: c.version,
      })
    })
  },
})
