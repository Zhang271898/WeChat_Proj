const { request, demo, task, states, types, date } = require('../../services/api')
const { isCurrent, openService } = require('./navigation')
const decorate = (org, session) => {
  const m = session.memberships.find((x) => x.orgId === org.orgId)
  return {
    ...org,
    typeLabel: types[org.type],
    area: org.areas.map((a) => a.name).join('、'),
    state: m ? states[m.status] : '',
    admin: !!m && m.role === 'admin' && m.status === 'active',
    active: !!m && m.status === 'active',
    blocked: !!m && m.status === 'blocked',
  }
}
Page({
  data: {
    demo: !!demo,
    users: demo ? demo.users.map((x) => x.label + ' / ' + x.name) : [],
    userIndex: 0,
    nav: [
      { name: '圈子', icon: 'circles' },
      { name: '消息', icon: 'mail' },
      { name: '我的', icon: 'me' },
    ],
    mode: 0,
    filters: ['全部', '校园', '社区', '乡村'],
    filter: 0,
    word: '',
    all: [],
    visible: [],
    messages: [],
    prefs: [],
    unread: 0,
    unreadOnly: false,
    session: null,
    org: null,
  },
  onShow() {
    if (this.data.org && this.data.org.orgId !== getApp().globalData.orgId) {
      this.setData({ org: null, messages: [], prefs: [], unread: 0, unreadOnly: false })
    }
    return this.reload()
  },
  onPullDownRefresh() {
    this.reload()
  },
  reload() {
    return task(this, () => this.load())
  },
  async load() {
    const session = await request('session.open')
    // 云端首次配置时，管理员需要先复制本人编号，才能初始化测试圈子。
    const userIndex = demo ? demo.users.findIndex((u) => u.userId === session.userId) : 0
    this.setData({ session, userIndex: Math.max(0, userIndex) })
    const app = getApp()
    const all = []
    let cursor
    do {
      const res = await request('org.list', cursor ? { cursor } : {})
      all.push(...res.items.map((x) => decorate(x, session)))
      cursor = res.nextCursor
    } while (cursor)
    const info = await request('org.detail', {}, { orgId: app.globalData.orgId })
    const org = decorate(info.org, { memberships: info.membership ? [info.membership] : [] })
    this.setData({ session, all, org })
    this.filterList()
    await this.mail(false)
  },
  async mail(append) {
    const payload = { unreadOnly: this.data.unreadOnly }
    if (append && this.data.cursor) payload.cursor = this.data.cursor
    const data = await request('inbox.list', payload)
    const links = new Map()
    if (
      demo &&
      this.data.org &&
      this.data.org.active &&
      data.items.some((x) => x.kind === 'merge' && x.expiresAt)
    ) {
      const { rows } = await request('merge.list')
      for (const row of rows)
        if (row.recommendation)
          links.set(
            'merge:' + row.id,
            row.state === 'pending'
              ? row.myConsent === 'pending'
                ? '待我回复'
                : row.sourceCount > 2
                  ? '等待各方'
                  : '等待对方'
              : row.stateLabel
          )
    }
    const prefs = ['event', 'invite', 'appeal'].map((kind, i) => ({
      kind,
      name: ['活动变更', '候补邀请', '申诉进度'][i],
      enabled: data.preferences.some((x) => x.kind === kind && x.enabled),
    }))
    const list = data.items.map((x) => ({
      ...x,
      time: date(x.createdAt),
      eventId: x.targetId && x.targetId.startsWith('event:') ? x.targetId.slice(6) : '',
      positionLink: x.targetId && x.targetId.startsWith('position:')
        ? '../positions/index?orgId=' + encodeURIComponent(this.data.org.orgId) +
          '&noticeId=' + encodeURIComponent(x.targetId.slice(9))
        : '',
      verificationLink: x.targetId && x.targetId.startsWith('verification:')
        ? '../verification/index?orgId=' + encodeURIComponent(this.data.org.orgId) +
          '&caseId=' + encodeURIComponent(x.targetId.slice(13))
        : '',
      groupLink: x.targetId && x.targetId.startsWith('group:')
        ? '../group/index?orgId=' + encodeURIComponent(this.data.org.orgId) +
          '&groupId=' + encodeURIComponent(x.targetId.slice(6))
        : '',
      helpLink: x.targetId && x.targetId.startsWith('help:')
        ? '../help/index?orgId=' + encodeURIComponent(this.data.org.orgId) +
          '&noticeId=' + encodeURIComponent(x.targetId.slice(5))
        : '',
      mergeId: x.targetId && x.targetId.startsWith('merge:') ? x.targetId.slice(6) : '',
      supportLink: x.targetId && x.targetId.startsWith('support:')
        ? '../support/index?orgId=' + encodeURIComponent(this.data.org.orgId) +
          '&id=' + encodeURIComponent(x.targetId.slice(8))
        : '',
      reportLink:
        x.kind === 'report' && /^(report|result):/.test(x.targetId)
          ? '../report/index?reportId=' + encodeURIComponent(x.targetId.slice(7)) +
            '&orgId=' + encodeURIComponent(this.data.org.orgId) +
            (x.targetId.startsWith('result:') ? '&mine=1' : '')
          : '',
      recommendation: (x.expiresAt && links.get(x.targetId)) || '',
      recordLink:
        x.kind === 'appeal' && x.targetId && /^(review|record):/.test(x.targetId)
          ? '../record/index?' + x.targetId.replace(':', '=')
          : '',
    }))
    this.setData({
      prefs,
      unread: data.unreadCount,
      cursor: data.nextCursor,
      messages: append ? this.data.messages.concat(list) : list,
    })
  },
  filterList() {
    const { all, filter, word, filters } = this.data
    this.setData({
      visible: all.filter(
        (x) => (!filter || x.typeLabel === filters[filter]) && x.name.includes(word.trim())
      ),
    })
  },
  search(e) {
    this.setData({ word: e.detail.value })
    this.filterList()
  },
  filterBy(e) {
    this.setData({ filter: Number(e.currentTarget.dataset.i) })
    this.filterList()
  },
  navigate(e) {
    const mode = Number(e.currentTarget.dataset.i)
    if (mode === this.data.mode || !isCurrent(this)) return
    // 三栏共用同一个页面。切换后从新栏顶部展示，避免沿用上一栏的滚动位置。
    this.setData({ mode }, () => {
      if (this.data.mode === mode && isCurrent(this))
        wx.pageScrollTo({ scrollTop: 0, duration: 0 })
    })
  },
  openService,
  openReport(e) {
    if (!isCurrent(this) || this.data.busy || this.opening) return
    const { id } = e.currentTarget.dataset
    const message = this.data.messages.find((x) => x.messageId === id)
    if (!message || !message.reportLink) return
    return task(this, async () => {
      if (!message.readAt) await request('inbox.read', { messageId: id })
      this.openService({ currentTarget: { dataset: { url: message.reportLink } } })
    })
  },
  openMerge(e) {
    if (!isCurrent(this) || this.data.busy || this.opening) return
    const { id } = e.currentTarget.dataset
    const message = this.data.messages.find((x) => x.messageId === id)
    if (!message || !message.mergeId) return
    const url =
      '../merge/detail?id=' +
      encodeURIComponent(message.mergeId) +
      '&orgId=' +
      encodeURIComponent(this.data.org.orgId)
    return task(this, async () => {
      if (!message.readAt) await request('inbox.read', { messageId: id })
      this.openService({ currentTarget: { dataset: { url } } })
    })
  },
  select(e) {
    if (!isCurrent(this) || this.data.busy) return
    const id = e.currentTarget.dataset.id
    getApp().globalData.orgId = id
    this.setData({ mode: 0 })
    wx.navigateTo({ url: 'detail?orgId=' + encodeURIComponent(id) })
  },
  changeUser(e) {
    if (this.data.busy) return
    demo.switchUser(Number(e.detail.value))
    this.setData({
      session: null,
      org: null,
      mode: 0,
      messages: [],
      word: '',
      filter: 0,
      unreadOnly: false,
    })
    this.reload()
  },
  reset() {
    wx.showModal({
      title: '重置演示数据？',
      content: '将清除本机所有演示账号的成员、消息、设置、需求、图片、报名记录、举报记录、履约记录、申诉凭证，以及助手任务、授权和执行记录。',
      success: (r) => {
        if (r.confirm && !this.data.busy) {
          demo.reset()
          getApp().globalData.orgId = 'org01'
          this.setData({ mode: 0, unreadOnly: false })
          this.reload()
        }
      },
    })
  },
  toggle() {
    task(this, async () => {
      this.setData({ unreadOnly: !this.data.unreadOnly })
      await this.mail(false)
    })
  },
  next() {
    task(this, () => this.mail(true))
  },
  read(e) {
    const messageId = e.currentTarget.dataset.id
    task(this, async () => {
      await request('inbox.read', { messageId })
      await this.mail(false)
    })
  },
  preference(e) {
    if (!this.data.org || this.data.org.blocked) return
    const kind = e.currentTarget.dataset.kind,
      enabled = e.detail.value
    task(this, async () => {
      try {
        await request('inbox.preference', { kind, enabled })
      } finally {
        await this.mail(false)
      }
    })
  },
  copy() {
    wx.setClipboardData({ data: this.data.session.userId })
  },
})
