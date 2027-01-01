const { task, date } = require('../../services/api')
const { call, format, split, stamp, span, entryLabel, confirm } = require('./common')
function leavePrompt(n) {
  if (n.entry && n.entry.inviteUntil)
    return ['拒绝补位？', '将放弃本次补位邀请并退出本场候补。']
  if (n.entry && n.entry.waiting)
    return ['退出候补？', '将取消本场候补登记，不再保留当前排位。']
  if (n.provisional) return ['退出新场？', '退出新场后，原报名将按原场规则恢复。']
  if (n.entry && n.entry.reconfirm)
    return ['无责退出本场？', '将释放当前名额，不产生缺席记录。']
  return ['退出活动？', '将释放名额，退出记录会保留。']
}
function transferHint(n) {
  if (!n.mergeLock) return ''
  if (n.transferReserved)
    return '你的原名额已预留，请到合办进度查看新场确认情况。未成行时将按原规则恢复报名。'
  if (!n.provisional)
    return '正在等待新场确认，暂时不能新增报名或调整活动。未选择转场的成员可照常确认。'
  if (n.host) return '正在等待成员逐一确认。人数和岗位达标后才会转场，未成行将恢复原报名。'
  if (!n.entry) return '仅已选择转场的成员可以确认参加，暂不接受新报名。'
  if (n.entry.confirmedAt) return '你已确认参加，正在等待其他成员。未成行或退出新场时，将按原规则恢复原报名。'
  return '请在截止前确认新场。未成行或退出新场时，将按原规则恢复原报名。'
}
function describe(n) {
  const item = format(n)
  item.transferHint = transferHint(n)
  item.previous = n.lastChange ? span(n.lastChange) + ' · ' + n.lastChange.place : ''
  item.percent = Math.round((100 * n.confirmed) / n.capacity)
  item.gap = Math.max(0, n.minimum - n.confirmed)
  item.roster = n.roster.map((e) => ({
    ...e,
    label: entryLabel(e),
    time: date(e.at),
    expires: e.inviteUntil ? date(e.inviteUntil) : '',
  }))
  item.history = n.history.map((e) => ({ ...e, time: date(e.at) }))
  item.groups = [
    item.roster,
    item.roster.filter((e) => !e.waiting && !e.confirmedAt),
    item.roster.filter((e) => e.confirmedAt),
    item.roster.filter((e) => e.waiting),
    item.history,
  ]
  return item
}
const eventActions = {
  tab(e) {
    this.setData({ tab: Number(e.currentTarget.dataset.i) })
  },
  toggle() {
    const n = this.data.item
    this.setData({
      changing: !this.data.changing,
      venue: n.venue,
      place: n.place,
      today: split(Date.now()).date,
      times: [n.deadline, n.start, n.end].map(split),
    })
  },
  place(e) {
    this.setData({ place: e.detail.value })
  },
  venue(e) {
    this.setData({ venue: e.detail.value })
  },
  pick(e) {
    const { i, field } = e.currentTarget.dataset
    const times = this.data.times.slice()
    times[i] = { ...times[i], [field]: e.detail.value }
    this.setData({ times })
  },
  eventAction(e) {
    const { op, user, mark } = e.currentTarget.dataset
    const n = this.data.item
    if (!n) return
    return task(this, async () => {
      const payload = { id: n.id, version: n.version }
      const row = n.roster.find((r) => r.userId === user)
      const prompts = {
        confirm: ['确认参加？', n.when + ' · ' + n.location],
        accept: ['接受补位？', '接受后将直接成为已确认成员。'],
        leave: leavePrompt(n),
        cancel: [
          '取消活动？',
          n.provisional
            ? '取消本次转场，恢复原场报名并通知成员。'
            : '将通知所有报名成员，取消后无法恢复。',
        ],
        remind: ['提醒待确认成员？', '将向待确认成员发送站内消息。'],
        change: ['保存新安排？', '时间或地点变化会通知成员，并要求正式成员重新确认。'],
        remove: ['移除 ' + (row && row.name), '请填写原因，成员可见，最多 100 字', true],
        finish: ['确认结案？结案后无法更改', '填写活动结果，最多 120 字', true],
        check: [
          '核验到场情况',
          (row && row.name) + ' · ' + (mark === 'present' ? '已到场' : '未到场'),
        ],
      }
      if (op === 'change') {
        const [deadline, start, end] = this.data.times.map(stamp)
        Object.assign(payload, { deadline, start, end, venue: this.data.venue, place: this.data.place })
      }
      if (op === 'remove' || op === 'check') {
        if (!row) throw Error('请刷新名单')
        payload.userId = row.userId
        if (op === 'check') payload.attendance = mark
      }
      const answer = await confirm(...prompts[op])
      if (answer === false) return
      if (op === 'remove') payload.reason = answer
      if (op === 'finish') payload.outcome = answer
      try {
        await call(op, payload, this.orgId)
      } catch (e) {
        if (['DENIED', 'STALE', 'NOT_FOUND', 'ORG_REQUIRED'].includes(e.code)) await this.load()
        throw e
      }
      await this.load(op === 'leave' && n.groupOnly)
      wx.showToast({
        title: op === 'finish' ? '活动已结案' : op === 'remind' ? '提醒已发送' : '已更新',
        icon: 'none',
      })
    })
  },
}
module.exports = { describe, eventActions }
