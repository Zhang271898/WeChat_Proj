const { task } = require('../../services/api')
const { openService } = require('../identity/navigation')
const { call, categories, decorate, stop } = require('./common')
const { split, stamp, format, refreshAt } = require('../event/common')
const weekdays = '日一二三四五六'
const initial = { day: '', word: '', category: 0, area: 0, period: 0, status: 0, sort: 0 }
const filters = [
  ['category', ['全部分类', ...categories]],
  ['area', ['全部区域']],
  ['period', ['全部时间', '今天', '明天', '未来七天', '时间可约']],
  [
    'status',
    [
      '全部状态',
      '招募中',
      '求助中',
      '可候补',
      '已满员',
      '已截止',
      '已取消',
      '已解决',
      '已转活动',
      '已下架',
      '可开展',
      '未达标',
      '进行中',
      '待结案',
      '已结案',
    ],
  ],
]
function matchesTime(n, period, now) {
  if (!period) return true
  if (!n.start) return period === 4
  const begin = new Date(now)
  begin.setHours(0, 0, 0, 0)
  if (period === 2) begin.setDate(begin.getDate() + 1)
  const end = new Date(begin)
  end.setDate(end.getDate() + (period === 3 ? 7 : 1))
  return period !== 4 && n.start >= (period === 3 ? now : +begin) && n.start < +end
}
function overlaps(n, key) {
  return n.kind === 'event' && n.day <= key && split(n.end - 1).date >= key
}
function calendar(entries, day) {
  const today = split(Date.now()).date
  const anchor = new Date(stamp({ date: today, time: '00:00' }))
  const last = new Date(+anchor)
  last.setDate(last.getDate() + 6)
  if (day && (day < today || day > split(+last).date)) {
    anchor.setTime(stamp({ date: day, time: '00:00' }))
    anchor.setDate(anchor.getDate() - anchor.getDay())
  }
  const days = []
  for (let i = 0; i < 7; i++) {
    const key = split(+anchor).date
    days.push({
      key,
      num: anchor.getDate(),
      label: key === today ? '今' : weekdays[anchor.getDay()],
      has: entries.some((n) => overlaps(n, key)),
    })
    anchor.setDate(anchor.getDate() + 1)
  }

  return { days, today, dayLabel: day ? day.replace(/-/g, '.') : '所有日期' }
}
function inSection(n, tab, scope) {
  switch (tab) {
    case 1:
      return n.mine || n.viaMe
    case 2:
      if (scope === 2) return n.kind === 'help' && n.entry
      return n.kind === 'event' && (n.entry || (!scope && n.mine))
    case 3:
      return n.starred
    case 4:
      return n.needsAttention
    default:
      return n.status !== '已下架'
  }
}
function card(n) {
  const { session, ...notice } = n
  const base = decorate(notice)
  if (!session) return { ...base, label: n.entry ? '已响应' : '' }
  const info = format(session)
  return {
    ...base,
    day: info.day,
    end: info.end,
    when: info.when,
    label: info.label,
    phase: info.phase,
    host: info.host,
    confirmed: info.confirmed,
    conflict: info.conflict,
    brief: info.brief,
    archived: info.archived,
    needsAttention: info.needsAttention,
    nextInvite: info.nextInvite,
  }
}
Page({
  openService,
  data: {
    ...initial,
    tabs: ['广场', '我的发布', '我的日程', '收藏', '待处理'],
    scopes: ['全部日程', '我报名的', '互助响应'],
    scope: 0,
    days: [],
    calendar: false,
    empty: [
      '本圈还没有活动或求助',
      '你还没有发布内容',
      '还没有相关日程',
      '点击星标即可收藏',
      '暂无待处理事项',
    ],
    tab: 0,
    sorts: ['最新发布', '即将截止'],
    rows: [],
    filters: [],
    loaded: false,
  },
  onLoad(query) {
    this.orgId = getApp().globalData.orgId
    const tab = { mine: 1, schedule: 2, pending: 4 }[query.tab] || 0
    this.setData({ tab, calendar: tab === 2 || query.view === 'calendar' })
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
    return task(this, async () => {
      this.all = []
      try {
        const res = await call('list', {}, this.orgId)
        this.all = res.items.map(card)
        this.areas = ['全部区域', ...res.areas]
        this.setData({
          loaded: true,
          orgName: res.orgName,
          pending: this.all.filter((n) => n.needsAttention).length,
        })
        this.filter()
        refreshAt(this, this.all)
      } catch (e) {
        this.setData({ rows: [], loaded: false })
        throw e
      }
    })
  },
  filter() {
    if (!this.areas) return
    const { word, tab, scope, category, area, period, status, sort, day } = this.data
    const keyword = word.trim().toLowerCase()
    const now = Date.now()
    const dated = this.data.calendar
    const schedule = (tab === 2 && scope !== 2) || tab === 4 || dated
    const filtersShown = filters.filter(([key]) => key !== 'period' || !schedule)
    const entries = this.all.filter((n) => {
      if (!inSection(n, tab, scope) || (dated && n.kind !== 'event')) return false
      const selected = filters[3][1][status]
      return (
        (!category || n.category === categories[category - 1]) &&
        (!area || n.area === this.areas[area]) &&
        matchesTime(n, period, now) &&
        (!status || n.status === selected || (selected !== '招募中' && n.phase === selected)) &&
        [n.title, n.author, n.area, n.venue, n.place, n.category, n.excerpt]
          .join(' ')
          .toLowerCase()
          .includes(keyword)
      )
    })
    const rows = entries.filter((n) => !day || overlaps(n, day))
    if (schedule) {
      const priority = (n) => (n.archived ? 2 : n.end <= now ? 1 : 0)
      rows.sort(
        (a, b) => priority(a) - priority(b) || (priority(a) ? b.start - a.start : a.start - b.start)
      )
    } else if (sort) rows.sort((a, b) => Number(b.open) - Number(a.open) || a.deadline - b.deadline)
    this.setData({
      rows,
      schedule,
      filtered: !!(keyword || category || area || period || status || day),
      ...calendar(entries, day),
      filters: filtersShown.map(([key, list]) => {
        const options = key === 'area' ? this.areas : list
        return { key, options, index: this.data[key], label: options[this.data[key]] }
      }),
    })
  },
  search(e) {
    this.setData({ word: e.detail.value })
    this.filter()
  },
  clear() {
    wx.hideKeyboard()
    this.setData({ word: '' })
    this.filter()
  },
  reset() {
    wx.hideKeyboard()
    this.setData(initial)
    this.filter()
  },
  switchTab(e) {
    wx.hideKeyboard()
    const tab = Number(e.currentTarget.dataset.i)
    if (tab === this.data.tab) return
    this.setData({ tab, day: '', period: 0, scope: 0, calendar: tab === 2 })
    this.filter()
  },
  scope(e) {
    const scope = Number(e.currentTarget.dataset.i)
    this.setData({ scope, day: '', period: 0, calendar: scope !== 2 })
    this.filter()
  },
  calendar() {
    wx.hideKeyboard()
    this.setData({ calendar: !this.data.calendar, day: '', period: 0 })
    this.filter()
  },
  selectDay(e) {
    const value = e.currentTarget.dataset.day
    this.setData({ day: this.data.day === value ? '' : value })
    this.filter()
  },
  pickDay(e) {
    this.setData({ day: e.detail.value })
    this.filter()
  },
  pick(e) {
    wx.hideKeyboard()
    this.setData({ [e.currentTarget.dataset.key]: Number(e.detail.value) })
    this.filter()
  },
  star(e) {
    const item = this.all.find((n) => n.id === e.currentTarget.dataset.id)
    if (!item) return
    return task(this, async () => {
      const res = await call('star', { id: item.id, enabled: !item.starred }, this.orgId)
      item.starred = res.starred
      this.filter()
      wx.showToast({ title: res.starred ? '已收藏' : '已取消收藏', icon: 'none' })
    })
  },
})
