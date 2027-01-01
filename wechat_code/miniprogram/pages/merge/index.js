const { request, task, date } = require('../../services/api')

const { schedule, stop } = require('../notice/common')
const { openService } = require('../identity/navigation')
function fmt(n) {
  return {
    ...n,
    when: date(n.start) + ' – ' + date(n.end),
    due: date(n.deadline),
  }
}

Page({
  openService,
  data: {
    ready: false,
    mine: [],
    base: null,
    candidates: [],
    picked: 0,
    rows: [],
    pending: [],
    busy: false,
  },
  onLoad(query) {
    this.orgId = query.orgId || getApp().globalData.orgId
    this.setData({ supportLink: '../support/index?orgId=' + encodeURIComponent(this.orgId) })
    this.auto = query.noticeId || ''
  },
  onHide: stop,
  onUnload: stop,
  onShow() {
    this.hidden = false
    return this.reload()
  },
  onPullDownRefresh() {
    return this.reload()
  },
  reload() {
    return task(this, async () => {
      try {
        await this.load()
      } catch (e) {
        this.setData({
          ready: false,
          mine: [],
          rows: [],
          pending: [],
          base: null,
          candidates: [],
          picked: 0,
        })
        throw e
      }
    })
  },
  async load() {
    const res = await request('merge.list', {}, { orgId: this.orgId })
    const waiting = (x) => x.recommendation && x.state === 'pending' && x.myConsent === 'pending'
    this.setData({
      ready: true,
      allowed: res.allowed,
      orderHint: res.orderHint,
      base: null,
      candidates: [],
      picked: 0,
      pending: res.rows.filter(waiting).map((x) => ({ ...x, due: date(x.expiresAt) })),
      rows: res.rows
        .filter((x) => !waiting(x))
        .map((x) => ({
          ...x,
          when: date(x.start) + ' – ' + date(x.end),
          deadline: x.active
            ? '有效期至 ' + date(x.expiresAt)
            : x.endedAt
              ? x.stateLabel + ' · ' + date(x.endedAt)
              : x.stateLabel,
        })),
      mine: res.mine.map(fmt),
    })
    this.times = res.mine
      .map((n) => n.deadline)
      .concat(res.rows.filter((r) => r.active).map((r) => r.expiresAt))
    schedule(this, this.times)
    if (this.auto) {
      const id = this.auto
      const base = res.mine.find((x) => x.id === id)
      if (base) await this.openBase(base)
      else this.auto = ''
    }
  },
  async openBase(base) {
    const res = await request('merge.candidates', { noticeId: base.id }, { orgId: this.orgId })
    this.auto = base.id
    schedule(this, this.times.concat(res.candidates.map((n) => n.deadline)))
    this.setData({
      base: fmt(res.notice),
      flexLink: '../flex/index?orgId=' + encodeURIComponent(this.orgId) + '&id=' + encodeURIComponent(base.id),
      candidates: res.candidates.map((c) => ({
        ...c,
        picked: false,
        when: date(c.start) + ' – ' + date(c.end),
      })),
      picked: 0,
    })
  },
  select(e) {
    if (this.data.busy) return
    const base = this.data.mine.find((x) => x.id === e.currentTarget.dataset.id)
    if (base) return task(this, () => this.openBase(base))
  },
  closeBase() {
    if (this.data.busy) return
    this.auto = ''
    this.setData({ base: null, candidates: [], picked: 0 })
  },
  pick(e) {
    if (this.data.busy) return
    const i = Number(e.currentTarget.dataset.i)
    const candidates = this.data.candidates.slice()
    if (!candidates[i]) return
    if (!candidates[i].picked && this.data.picked >= 4)
      return wx.showToast({ title: '最多选择 4 条', icon: 'none' })
    candidates[i] = { ...candidates[i], picked: !candidates[i].picked }
    this.setData({ candidates, picked: candidates.filter((c) => c.picked).length })
  },
  submit() {
    return task(this, async () => {
      const ids = this.data.candidates.filter((c) => c.picked).map((c) => c.noticeId)
      if (!ids.length) throw Error('请先选择要合办的需求')
      const res = await request(
        'merge.suggest',
        {
          noticeId: this.data.base.id,
          noticeIds: ids,
        },
        { orgId: this.orgId }
      )
      this.auto = ''
      this.setData({ base: null, candidates: [], picked: 0 })
      if (!res.already) wx.showToast({ title: '合办建议已发出', icon: 'none' })
      wx.navigateTo({ url: 'detail?id=' + res.id + '&orgId=' + this.orgId })
    })
  },
  openDetail(e) {
    wx.navigateTo({ url: 'detail?id=' + e.currentTarget.dataset.id + '&orgId=' + this.orgId })
  },
})
