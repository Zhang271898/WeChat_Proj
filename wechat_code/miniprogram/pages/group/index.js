const { demo, request, date, task } = require('../../services/api')
const { categories, confirm, schedule, stop } = require('../notice/common')
const { split, stamp } = require('../event/common')
const { isCurrent, openService } = require('../identity/navigation')

const empty = { item: null, rows: null, tab: 0, draft: null, text: '', announcement: false }
Page({
  openService,
  data: {
    ...empty,
    tabs: ['讨论', '场次', '成员'],
    labels: ['报名截止', '开始时间', '结束时间'],
    categories,
    areas: [],
  },
  onLoad(query) {
    this.orgId = query.orgId || getApp().globalData.orgId
    this.groupId = query.groupId
    this.noticeId = query.noticeId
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
      if (!demo) throw Error('活动群仅支持本地演示')
      if (this.user !== demo.who()) this.setData(empty)
      this.user = demo.who()
      await this.load()
    })
  },
  async call(action, payload = {}) {
    try {
      if (!demo || demo.who() !== this.user) throw Error('演示身份已切换，请刷新页面')
      const value = await request(action, payload, { orgId: this.orgId })
      if (demo.who() !== this.user) throw Error('演示身份已切换，请刷新页面')
      return value
    } catch (e) {
      if (!demo || demo.who() !== this.user || ['DENIED', 'ORG_REQUIRED', 'NOT_FOUND'].includes(e.code)) {
        clearTimeout(this.timer)
        this.setData(empty)
      }
      throw e
    }
  },
  async load() {
    const query = '?orgId=' + encodeURIComponent(this.orgId)
    if (!this.groupId && this.noticeId) {
      const entry = await this.call('group.open', { noticeId: this.noticeId })
      this.groupId = entry.groupId
    }
    if (!this.groupId) {
      const { items, refreshAt } = await this.call('group.list')
      schedule(this, [refreshAt])
      const rows = items.map((g) => ({
        ...g, url: '../group/index' + query + '&groupId=' + encodeURIComponent(g.groupId),
      }))
      this.setData({ ...empty, rows })
      return
    }
    const item = await this.call('group.detail', { groupId: this.groupId })
    schedule(this, [item.refreshAt])
    const url = (id) => '../notice/detail' + query + '&id=' + encodeURIComponent(id)
    item.events = item.events.map((n) => ({ ...n, when: date(n.start), url: url(n.id) }))
    item.messages = item.messages.reverse().map((m) => ({
      ...m, time: date(m.at), url: m.noticeId ? url(m.noticeId) : '',
      text: !m.noticeId && (m.kind === 'repeat' || m.kind === 'recruit')
        ? '该场次已不可用，无法通过此消息报名。' : m.text,
    }))
    const draft = this.data.draft
    const retain = draft && item.events.some((n) => n.id === this.source && n.canRepeat)
    this.setData({ item, draft: retain ? draft : null })
    if (!this.data.tab) await this.read()
  },
  async read() {
    const { item } = this.data
    if (!item || !item.unread) return
    await this.call('group.read', { groupId: this.groupId, messageId: item.messages[0].id })
    this.setData({ item: { ...item, unread: 0 } })
  },
  tab(e) {
    if (this.data.busy) return
    const tab = Number(e.currentTarget.dataset.i)
    this.setData({ tab })
    if (!tab && this.data.item.unread) return task(this, () => this.read())
  },
  input(e) {
    this.setData({ [e.currentTarget.dataset.key]: e.detail.value })
  },
  send() {
    return task(this, async () => {
      const { text, announcement } = this.data
      await this.call('group.send', { groupId: this.groupId, text, announcement })
      this.setData({ text: '', announcement: false })
      await this.load()
    })
  },
  leave() {
    return task(this, async () => {
      if (!await confirm('退出活动群？', '退出后无法再加入本群或查看消息。已报名的场次仍可在日程中处理。')) return
      await this.call('group.leave', { groupId: this.groupId })
      this.groupId = this.noticeId = ''
      this.setData(empty)
      await this.load()
      const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
      const previous = pages[pages.length - 2]
      const notify = () => wx.showToast({ title: '已退出活动群' })
      // 列表进群时返回已有列表，场次或消息直达时沿用当前列表。
      if (previous && previous.route === 'pages/group/index' && previous.orgId === this.orgId &&
          previous.data && Array.isArray(previous.data.rows) && isCurrent(this, pages)) {
        wx.navigateBack({ complete: notify })
      } else if (!this.hidden) notify()
    })
  },
  recruit(e) {
    return task(this, async () => {
      const noticeId = e.currentTarget.dataset.id
      const n = this.data.item.events.find((x) => x.id === noticeId)
      const person = n.candidates[Number(e.detail.value)]
      if (!person || !await confirm('发送补招邀请？',
        '邀请' + person.name + '参加《' + n.title + '》。对方需自行报名，本次邀请不占名额。')) return
      await this.call('group.recruit', { groupId: this.groupId, noticeId, userId: person.userId })
      await this.load()
      wx.showToast({ title: '补招邀请已发送' })
    })
  },
  edit(e) {
    return task(this, async () => {
      const noticeId = e.currentTarget.dataset.id
      const { draft } = await this.call('group.draft', { groupId: this.groupId, noticeId })
      const { areas } = await this.call('notice.form')
      const source = this.data.item.events.find((n) => n.id === noticeId)
      const next = new Date(Math.max(source.start, Date.now()))
      next.setDate(next.getDate() + 1)
      next.setHours(15, 0, 0, 0)
      this.source = noticeId
      draft.times = [+next - 3600000, +next, +next + 7200000].map(split)
      this.setData({ draft, areas, today: split(Date.now()).date })
    })
  },
  field(e) {
    const { key, i, field } = e.currentTarget.dataset
    const draft = { ...this.data.draft }
    let value = e.detail.value
    if (key === 'area') value = this.data.areas[value]
    if (key === 'category') value = categories[value]
    if (key === 'roles' || key === 'times') {
      const entries = draft[key].slice()
      entries[i] = { ...entries[i], [field]: value }
      draft[key] = entries
    } else draft[key] = value
    this.setData({ draft })
  },
  role(e) {
    const { draft } = this.data
    const { i } = e.currentTarget.dataset
    const roles = i === undefined
      ? draft.roles.concat({ name: '', minimum: 1, skill: '' })
      : draft.roles.filter((r, index) => index !== Number(i))
    this.setData({ draft: { ...draft, roles, requireQualification: !!roles.length && draft.requireQualification } })
  },
  cancel() {
    this.setData({ draft: null })
  },
  publish() {
    if (!this.data.draft) return
    return task(this, async () => {
      const { times, ...draft } = this.data.draft
      const [deadline, start, end] = times.map(stamp)
      const roles = draft.roles.map((r) => ({ ...r, minimum: Number(r.minimum) }))
      await this.call('group.repeat', {
        groupId: this.groupId, noticeId: this.source,
        draft: {
          ...draft, roles, deadline, start, end,
          minimum: Number(draft.minimum), capacity: Number(draft.capacity),
        },
      })
      this.setData({ draft: null, tab: 1 })
      await this.load()
      wx.showToast({ title: '复办成功' })
    })
  },
})
