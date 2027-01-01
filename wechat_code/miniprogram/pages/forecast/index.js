const { demo, request, task, date } = require('../../services/api')
const { categories, schedule, stop } = require('../notice/common')
const filters = { category: 0, start: '', end: '' }
const empty = { stats: null, detail: null, cards: [], metrics: [] }
const phases = {
  tracking: '到达记录时点后保存当时的预测。下次打开小程序时会自动核对。',
  frozen: '已保存提前预测。结案后可对照最终到场情况。',
  missed: '没有该时点的可靠记录，本场不计入效果复验。',
  cancelled: '本场已取消，不计入效果复验。',
  locked: '转场确认期间暂不预测，预留名额不计为确认。',
  pending: '本场有履约申诉待复核，暂不计算误报或漏报。',
  incomplete: '结案记录不全，无法复验。',
  closed: '已按核实后的到场记录复验。',
}
const groups = {
  overall: '综合缺员', people: '人数不足', positions: '必要岗位不足', history: '人数不足 · 有历史估算的场次',
}
const percent = (value) => value === null ? '暂无数据' : value + '%'
const verdict = (predicted, actual) => predicted === actual
  ? '判断正确' : predicted ? '误报' : '漏报'
function display(d) {
  const { actual, snapshot, live } = d
  const cards = []
  if (live) cards.push({ ...live, label: '当前预估' })
  if (snapshot) cards.push({ ...snapshot, label: '提前预测 · 已冻结' })
  if (actual) cards.push({ ...actual, label: '结案到场', actual: true })
  const summary = actual && snapshot ? [
    '综合' + verdict(snapshot.risk, actual.risk),
    '人数' + verdict(snapshot.short, actual.short),
    ...(snapshot.roles.length ? ['岗位' + verdict(!!snapshot.roleGap, !!actual.roleGap)] : []),
  ].join(' · ') : ''
  return {
    cards,
    detail: { ...d, when: date(d.start), checkpoint: date(d.at), status: phases[d.phase], summary },
  }
}
function day(text, next = 0) {
  const [year, month, date] = text.split('-').map(Number)
  return new Date(year, month - 1, date + next).getTime()
}
function today() {
  const d = new Date(Date.now())
  const pad = (v) => ('0' + v).slice(-2)
  return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-')
}
Page({
  data: { ...filters, ...empty, options: ['全部类别', ...categories] },
  onLoad(q) {
    this.orgId = q.orgId || getApp().globalData.orgId
    this.id = q.id
  },
  onShow() {
    this.hidden = false
    return this.reload()
  },
  onPullDownRefresh() { return this.reload() },
  onHide: stop,
  onUnload: stop,
  reload() { return task(this, () => this.load()) },
  async load() {
    try {
      if (!demo) throw Error('缺员预测目前仅支持本地演示')
      const user = demo.who()
      if (this.user !== user) this.setData({ ...empty, ...filters })
      const { category, start, end } = this.data
      const query = { category: categories[category - 1] || '' }
      if (start) query.from = day(start)
      if (end) query.to = day(end, 1)
      const result = this.id
        ? await request('forecast.detail', { id: this.id }, { orgId: this.orgId })
        : await request('forecast.summary', query, { orgId: this.orgId })
      if (user !== demo.who()) throw Error('演示身份已切换，请刷新')
      this.user = user
      if (this.id) {
        this.setData(display(result))
        schedule(this, [result.at, result.start])
      } else {
        const metrics = Object.keys(groups).map((key) => {
          const m = result[key]
          return {
            ...m, label: groups[key], fp: percent(m.falsePositiveRate), fn: percent(m.falseNegativeRate),
          }
        })
        this.setData({ stats: result, metrics, today: today() })
      }
    } catch (e) {
      this.setData({ ...filters, ...empty })
      clearTimeout(this.timer)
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
})
