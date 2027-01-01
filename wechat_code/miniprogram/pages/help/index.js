const { request, demo, task, date } = require('../../services/api')
const { call, confirm, schedule, stop } = require('../notice/common')
const { openService } = require('../identity/navigation')
const { split, stamp, span } = require('../event/common')

const empty = {
  item: null, eventUrl: '', areas: [], area: 0, role: 0, times: [],
  venue: '', place: '', minimum: '1', capacity: '2', waitlist: true,
}

Page({
  openService,
  data: { ...empty, labels: ['报名截止', '开始时间', '结束时间'] },
  onLoad(query) {
    this.orgId = query.orgId || getApp().globalData.orgId
    this.id = query.noticeId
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
  help(action, fields = {}) {
    if (!demo) throw Error('求助转活动仅支持本地演示')
    return request('help.' + action, { id: this.id, ...fields }, { orgId: this.orgId })
  },
  async load() {
    clearTimeout(this.timer)
    try {
      const item = await this.help('detail')
      const { event, deadline, expiresAt } = item
      item.until = date(deadline)
      if (item.canConvert) {
        const { areas } = await call('form', {}, this.orgId)
        const start = new Date(Date.now())
        start.setDate(start.getDate() + 1)
        start.setHours(10, 0, 0, 0)
        // 同一发起人下拉更新响应人数时，保留已填的场次安排。
        const keep = this.data.item && this.data.item.canConvert
        const initial = keep ? {} : {
          ...empty,
          area: Math.max(0, areas.indexOf(item.area)),
          capacity: String(Math.min(999, Math.max(2, item.count))),
          times: [+start - 3600000, +start, +start + 7200000].map(split),
        }
        this.setData({ ...initial, item, areas, today: split(Date.now()).date })
      } else {
        let eventUrl = ''
        if (event) {
          eventUrl = '../notice/detail?orgId=' + this.orgId + '&id=' + item.eventId
          item.when = span(event)
          item.replyBy = expiresAt ? date(expiresAt) : ''
          item.close = date(event.deadline)
        }
        this.setData({ ...empty, item, eventUrl })
      }
      schedule(this, [deadline, expiresAt, event && event.deadline])
    } catch (e) {
      this.setData(empty)
      throw e
    }
  },
  input(e) {
    const { key, i, field } = e.currentTarget.dataset
    const value = e.detail.value
    if (key === 'times') {
      const times = this.data.times.slice()
      times[i] = { ...times[i], [field]: value }
      this.setData({ times })
    } else this.setData({ [key]: ['area', 'role'].includes(key) ? Number(value) : value })
  },
  submit() {
    return task(this, async () => {
      const { item, times, areas, area, venue, place, minimum, capacity, waitlist } = this.data
      if (!item || !item.canConvert) return
      const [deadline, start, end] = times.map(stamp)
      const draft = {
        area: areas[area], venue, place, deadline, start, end,
        minimum: Number(minimum), capacity: Number(capacity), waitlist,
      }
      if (!place.trim()) throw Error('请填写具体集合点')
      if (!await confirm('发布定时活动', '原求助将停止接收响应，现有响应者收到邀请后自行决定是否报名。')) return
      try {
        await this.help('convert', { version: item.version, draft })
      } catch (e) {
        if (e.code !== 'INVALID') await this.load()
        throw e
      }
      await this.load()
    })
  },
  reply(e) {
    const { decision } = e.currentTarget.dataset
    return task(this, async () => {
      const { item, role } = this.data
      if (!item || !item.canReply) return
      const accept = decision === 'accept'
      const ok = accept
        ? await confirm('接受并报名', '将占用一个正式名额，报名后请前往活动详情确认参加。')
        : await confirm('拒绝邀请', '拒绝后这份邀请不能再次使用，原求助响应仍然保留。')
      if (!ok) return
      try {
        await this.help('reply', { decision, version: item.event.version, role: item.event.roles[role] || '' })
      } finally {
        await this.load()
      }
    })
  },
})
