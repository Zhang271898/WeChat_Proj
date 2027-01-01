const { request, task, demo } = require('../../services/api')
const { categories, confirm } = require('../notice/common')

const options = ['全部类别', ...categories]
const filters = { category: 0, start: '', end: '' }
const empty = { stats: null, stages: [], reasons: [], sampleCategory: 0, observed: '', minutes: '' }
const failureLabels = {
  regrouped: '系统重新组合', rejected: '用户拒绝', cancelled: '主动撤回或取消',
  expired: '协商超时', invalid: '其他条件失效', failed: '转场失败',
}
function today() {
  const date = new Date(Date.now())
  const pad = (n) => ('0' + n).slice(-2)
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-')
}
// 按本地自然日算上下界，避免日期字符串被当成 UTC 零点。
function startOfDay(text, offset = 0) {
  const [year, month, day] = text.split('-').map(Number)
  return new Date(year, month - 1, day + offset).getTime()
}
function stages(stats) {
  if (!stats.suggestions) return []
  return [
    ['建议数', stats.suggestions], ['全体同意', stats.agreed],
    ['已启用', stats.activated], ['实际开展', stats.held],
  ].map(([label, value]) => ({
    label, value: value === null ? '暂无数据' : value,
    percent: value === null ? 0 : Math.round(100 * value / stats.suggestions),
  }))
}

Page({
  data: { ...filters, ...empty, options, sampleOptions: ['请选择', ...categories], today: '' },
  onLoad(q) {
    this.orgId = q.orgId || getApp().globalData.orgId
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
    try {
      if (!demo) throw Error('协作效益目前仅支持本地演示')
      const user = demo.who()
      if (this.user !== user) this.setData({ ...empty, ...filters })
      const { category, start, end, observed } = this.data
      const query = { category: categories[category - 1] || '' }
      if (start) query.from = startOfDay(start)
      if (end) query.to = startOfDay(end, 1)
      const stats = await request('statistics.summary', query, { orgId: this.orgId })
      if (user !== demo.who()) throw Error('演示身份已切换，请刷新')
      this.user = user
      this.setData({
        stats, stages: stages(stats), today: today(), observed: observed || today(),
        reasons: Object.keys(failureLabels)
          .filter((key) => stats.failures[key])
          .map((key) => ({ label: failureLabels[key], value: stats.failures[key] })),
      })
    } catch (e) {
      this.setData({ ...empty, ...filters })
      throw e
    }
  },
  filter(e) {
    const { key } = e.currentTarget.dataset
    const value = e.detail.value
    return task(this, async () => {
      const next = { [key]: key === 'category' ? Number(value) : value }
      const { start, end } = { ...this.data, ...next }
      if (start && end && start > end) throw Error('开始日期不能晚于结束日期')
      this.setData(next)
      await this.load()
    })
  },
  resetFilters() {
    if (this.data.busy) return
    this.setData(filters)
    return this.reload()
  },
  edit(e) {
    if (this.data.busy) return
    const { key } = e.currentTarget.dataset
    this.setData({ [key]: key === 'sampleCategory' ? Number(e.detail.value) : e.detail.value })
  },
  submit() {
    if (!demo || !this.data.stats) return
    return task(this, async () => {
      const { sampleCategory, observed, minutes, start, end, category } = this.data
      const selected = categories[sampleCategory - 1]
      if (!selected) throw Error('请选择观察类别')
      if (!/^\d{1,4}$/.test(minutes) || Number(minutes) < 1 || Number(minutes) > 1440)
        throw Error('请填写 1 至 1440 的整数分钟')
      const outside = (category && category !== sampleCategory) ||
        (start && start > observed) || (end && end < observed)
      const summary = observed + ' · ' + selected + ' · ' + minutes + ' 分钟。'
      if (!(await confirm('保存本次协调记录？', summary +
          (outside ? '保存后将显示这一天该类别的汇总。' : '请勿重复记录同一次协调。')))) return
      try {
        if (demo.who() !== this.user) throw Error('演示身份已切换，请重新核对')
        await request('statistics.record', {
          category: selected, observedAt: startOfDay(observed), minutes: Number(minutes),
        }, { orgId: this.orgId })
      } catch (e) {
        await this.load()
        throw e
      }
      this.setData({
        minutes: '',
        ...(outside ? { start: observed, end: observed, category: sampleCategory } : {}),
      })
      wx.showToast({ title: '已保存', icon: 'success' })
      await this.load()
    })
  },
})
