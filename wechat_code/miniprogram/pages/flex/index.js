const { request, demo, date, task } = require('../../services/api')
const { sameTerms } = require('../../services/domain/flex')
const { split, stamp, span } = require('../event/common')
const { confirm, stop, schedule } = require('../notice/common')
const blank = {
  item: null, editing: false, enabled: false, support: false, windows: [], venues: [],
  options: [], total: 0, weightText: '', mode: 'score',
}
const windowRow = (start, end) => ({ start: split(start), end: split(end) })
const newVenue = (item) => ({ area: item.area, index: item.areas.indexOf(item.area), venue: '', distance: '' })
const distanceOf = (row) => row.distance == null ? Infinity : row.distance

Page({
  data: { ...blank, busy: false },
  onLoad(q) {
    this.id = q.id
    this.orgId = q.orgId || getApp().globalData.orgId
    this.nextKey = 0
  },
  onShow() {
    this.hidden = false
    return this.reload()
  },
  onHide: stop,
  onUnload: stop,
  onPullDownRefresh() { return this.reload() },
  reload() { return task(this, () => this.load()) },
  clear() {
    this.rows = []
    this.setData(blank)
  },
  async call(action, extra = {}) {
    if (!demo) throw Error('灵活协作仅在本地演示开放')
    try {
      if (this.user !== demo.who()) throw Error('请重新核对演示账号')
      const data = await request('flex.' + action, { noticeId: this.id, ...extra }, { orgId: this.orgId })
      if (this.user !== demo.who()) throw Error('请重新核对演示账号')
      return data
    } catch (e) {
      if (this.user !== demo.who() || ['ORG_REQUIRED', 'NOT_FOUND', 'DENIED'].includes(e.code))
        this.clear()
      if (e.code === 'STALE' && ['save', 'propose'].includes(action)) await this.load()
      throw e
    }
  },
  async load() {
    clearTimeout(this.timer)
    this.clear()
    this.user = demo && demo.who()
    const item = await this.call('get')
    const { options, weights } = await this.call('options')
    item.when = span(item)
    item.due = date(item.deadline)
    const windows = item.enabled ? item.windows.map((w) => windowRow(w.start, w.end))
      : [windowRow(item.start, item.end)]
    const venues = item.enabled ? item.venues.map((v) => ({
      ...v, index: item.areas.indexOf(v.area), distance: v.distance == null ? '' : String(v.distance),
    })) : [{ ...newVenue(item), venue: item.venue }]
    for (const row of [...windows, ...venues]) row.key = ++this.nextKey
    const names = { time: '时间', place: '距离', resource: '资源', topic: '主题' }
    const weightText = Object.keys(names).map((key) => names[key] + ' ×' + weights[key]).join('　')
    const peers = new Map()
    this.rows = options.map((r) => {
      if (!peers.has(r.peerId)) peers.set(r.peerId, peers.size + 1)
      return { ...r, number: peers.get(r.peerId), when: span(r), sharing: r.resources.join('、'),
        distanceLabel: r.distance == null ? '距离未填' : '约 ' + r.distance + ' 公里' }
    })
    this.setData({ item, enabled: item.enabled, support: item.support, editing: !item.enabled,
      weightText, windows, venues, total: this.rows.length, options: this.rows.slice(0, 10) })
    schedule(this, [item.deadline])
  },
  edit() {
    if (!this.data.busy) this.setData({ editing: true })
  },
  toggle(e) {
    if (!this.data.busy) this.setData({ [e.currentTarget.dataset.field]: e.detail.value })
  },
  add(e) {
    const field = e.currentTarget.dataset.field
    const list = this.data[field].slice()
    if (this.data.busy || list.length >= 4) return
    const { item } = this.data
    if (field === 'windows') {
      const start = list.length ? stamp(list[list.length - 1].end) : item.start
      list.push(windowRow(start, start + item.end - item.start))
    } else list.push(newVenue(item))
    list[list.length - 1].key = ++this.nextKey
    this.setData({ [field]: list })
  },
  remove(e) {
    const { field, i } = e.currentTarget.dataset
    if (this.data.busy || this.data[field].length <= 1) return
    this.setData({ [field]: this.data[field].filter((_, index) => index !== Number(i)) })
  },
  time(e) {
    if (this.data.busy) return
    const { i, key, field } = e.currentTarget.dataset
    const windows = this.data.windows.slice()
    const old = windows[i]
    windows[i] = { ...old, [key]: { ...old[key], [field]: e.detail.value } }
    this.setData({ windows })
  },
  location(e) {
    if (this.data.busy) return
    const { i, field } = e.currentTarget.dataset
    const venues = this.data.venues.slice()
    const value = e.detail.value
    const data = field === 'area'
      ? { area: this.data.item.areas[value], index: Number(value) }
      : { [field]: value }
    venues[i] = { ...venues[i], ...data }
    this.setData({ venues })
  },
  save() {
    return task(this, async () => {
      const { item, enabled, support, windows, venues } = this.data
      const values = { enabled, version: item.version, noticeVersion: item.noticeVersion }
      if (enabled) {
        values.support = support
        values.windows = windows.map((w) => ({ start: stamp(w.start), end: stamp(w.end) }))
        values.venues = venues.map(({ area, venue, distance }) => ({
          area, venue, distance: distance === '' ? null : Number(distance),
        }))
      }
      const hint = !item.enabled ? '双方设置一致后可查看共同场馆、时间和互补资源。你的距离仅供自己排序。'
        : sameTerms(item, values) ? '本场协作条件未变。个人距离仅用于自己的排序，原有协作保持有效。'
          : '保存会使本场正在协商的灵活合办和未结束的资源协作失效。'
      if (!await confirm(enabled ? '保存本场协作设置？' : '关闭本场灵活协作？', hint)) return
      await this.call('save', values)
      await this.load()
      wx.showToast({ title: '设置已保存', icon: 'none' })
    })
  },
  sort(e) {
    const mode = e.currentTarget.dataset.mode
    if (mode === this.data.mode || this.data.busy) return
    this.rows.sort((a, b) => (mode === 'distance' && distanceOf(a) - distanceOf(b)) ||
      b.score - a.score || a.start - b.start || a.optionId.localeCompare(b.optionId))
    this.setData({ mode, options: this.rows.slice(0, 10) })
  },
  more() {
    if (!this.data.busy) this.setData({ options: this.rows.slice(0, this.data.options.length + 10) })
  },
  propose(e) {
    return task(this, async () => {
      const row = this.data.options[Number(e.currentTarget.dataset.i)]
      if (!row || this.data.editing || !this.data.enabled) return
      const support = row.kind === 'support'
      const hint = support ? '只约定资源协作，各自保留原名单。'
        : '双方均同意后再拟定方案，原报名者需自主选择转场。'
      if (!await confirm(support ? '发起资源协作？' : '发起合办建议？',
        row.when + '\n' + row.area + ' · ' + row.venue + '\n' + hint)) return
      const { id, kind } = await this.call('propose', { peerId: row.peerId, optionId: row.optionId })
      const path = kind === 'support' ? '../support/index' : '../merge/detail'
      await this.load()
      wx.navigateTo({ url: path + '?id=' + encodeURIComponent(id) + '&orgId=' + encodeURIComponent(this.orgId) })
    })
  },
})
