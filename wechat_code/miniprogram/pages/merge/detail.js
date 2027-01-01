const { request, task, date } = require('../../services/api')
const { split, stamp, span, confirm } = require('../event/common')
const { schedule, stop } = require('../notice/common')
const { openService } = require('../identity/navigation')
const { reasons } = require('../../services/domain/feedback')
const reasonCodes = Object.keys(reasons)
Page({
  data: {
    m: null, busy: false, labels: ['开始时间', '结束时间'], times: [],
    reasons: Object.values(reasons), reasonIndex: 0, place: '',
  },
  onLoad(query) {
    this.mid = query.id
    this.orgId = query.orgId || getApp().globalData.orgId
  },
  onShow() {
    this.hidden = false
    return this.reload()
  },
  onPullDownRefresh() {
    return this.reload()
  },
  onHide: stop,
  onUnload: stop,
  reload() {
    return task(this, () => this.load())
  },
  call(op, fields = {}) {
    return request('merge.' + op, { id: this.mid, ...fields }, { orgId: this.orgId })
  },
  async load() {
    let m
    try {
      m = await this.call('detail')
    } catch (e) {
      this.setData({ m: null, reasonIndex: 0, place: '' })
      this.drafting = false
      throw e
    }
    const patch = {
      reasonIndex: 0,
      reasonLabel: m.myReason ? reasons[m.myReason] : '',
      place: m.canConfirm && this.drafting ? this.data.place : '',
      m: {
        ...m,
        when: span(m),
        matchedWhen: m.recommendation ? span(m.recommendation) : '',
        sources: m.sources.map((s) => ({ ...s, when: span(s) })),
        deadline: m.active ? date(m.expiresAt) : m.endedAt ? date(m.endedAt) : '',
        required: m.requires.join('、'),
        provided: m.provides.join('、'),
      },
      link: m.newId ? '../notice/detail?id=' + m.newId + '&orgId=' + this.orgId : '',
    }
    if (m.canConfirm && !this.drafting) {
      Object.assign(patch, {
        title: m.sources
          .map((x) => x.title)
          .join(' + ')
          .slice(0, 40),
        minimum: String(m.minimum),
        capacity: String(m.benefit.suggestedCapacity),
        venueLimit: m.venueLimit ? String(m.venueLimit) : '',
        hostId: m.consents.find((c) => c.mine).userId,
        times: [split(m.start), split(m.end)],
      })
    }
    this.drafting = m.canConfirm
    this.setData(patch)
    schedule(this, m.active ? [m.expiresAt] : [])
  },
  input(e) {
    this.setData({ [e.currentTarget.dataset.key]: e.detail.value })
  },
  pick(e) {
    const { i, field } = e.currentTarget.dataset
    const times = this.data.times.slice()
    times[i] = { ...times[i], [field]: e.detail.value }
    this.setData({ times })
  },
  pickHost(e) {
    if (!this.data.busy) this.setData({ hostId: e.currentTarget.dataset.id })
  },
  send(op, fields, prompt, description) {
    return task(this, async () => {
      if (prompt && !(await confirm(prompt, description))) return
      try {
        await this.call(op, fields)
      } catch (e) {
        if (op !== 'confirm' || e.code !== 'INVALID') await this.load()
        throw e
      }
      await this.load()
      wx.showToast({ title: this.data.m.stateLabel, icon: 'none' })
    })
  },
  pickReason(e) {
    this.setData({ reasonIndex: Number(e.detail.value) })
  },
  response(decision) {
    const reason = reasonCodes[this.data.reasonIndex]
    return decision === 'reject' && reason ? { decision, reason } : { decision }
  },
  reply(e) {
    const decision = e.currentTarget.dataset.decision
    return this.send(
      'reply',
      this.response(decision),
      decision === 'reject' ? '拒绝合办？' : '',
      '这条建议将关闭，原场不变。'
    )
  },
  confirm() {
    const d = this.data
    return this.send(
      'confirm',
      {
        title: d.title,
        ...(d.m.flex ? { place: d.place } : {}),
        hostId: d.hostId,
        minimum: Number(d.minimum),
        capacity: Number(d.capacity),
        venueLimit: Number(d.venueLimit),
        start: stamp(d.times[0]),
        end: stamp(d.times[1]),
      },
      '提交最终方案？',
      '请确认场地容量和资源已核实。提交即代表你同意这版安排，其他发起人也要逐一确认。'
    )
  },
  review(e) {
    const decision = e.currentTarget.dataset.decision
    return this.send(
      'review',
      { ...this.response(decision), planId: this.data.m.config.planId },
      decision === 'agree' ? '确认这版方案？' : '拒绝方案？',
      decision === 'agree'
        ? '请核对时间、地点、人数、资源、主办人和规则。所有发起人确认后才会征集成员意愿。'
        : '将关闭此次建议并保留原场。'
    )
  },
  transfer(e) {
    return this.send('transfer', {
      decision: e.currentTarget.dataset.decision === 'yes',
      ticket: this.data.m.my.ticket,
      planId: this.data.m.config.planId,
    })
  },
  activate() {
    return this.send(
      'activate',
      { planId: this.data.m.config.planId },
      '开始转场确认？',
      '将暂留原名额。成员须在新场逐一确认，人数和岗位达标后才会正式转场。'
    )
  },
  withdraw() {
    return this.send('withdraw', {}, '撤回合办意向？', '本次协商将对所有人关闭，原场报名不变。')
  },
  cancel() {
    return this.send('cancel', {}, '取消此次合办？', '将关闭建议并按原场规则保留或恢复原报名。')
  },
  openService,
  openNew(e) {
    const stack = getCurrentPages(),
      prev = stack[stack.length - 2]
    if (
      prev &&
      prev.route === 'pages/notice/detail' &&
      prev.id === this.data.m.newId &&
      prev.orgId === this.orgId
    )
      return wx.navigateBack()
    this.openService(e)
  },
})
