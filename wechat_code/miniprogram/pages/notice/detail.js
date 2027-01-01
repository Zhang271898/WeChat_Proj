const { task, date } = require('../../services/api')
const { openService } = require('../identity/navigation')
const { refreshAt } = require('../event/common')
const { describe, eventActions } = require('../event/actions')
const { call, decorate, confirm, preview, stop } = require('./common')
const transitions = {
  cancelled: ['取消求助', '将停止接收响应并通知已响应的成员。'],
  solved: ['标记已解决', '将结束求助并通知已响应的成员。'],
  hidden: ['下架需求', '广场不再展示此需求，已报名成员仍可查看记录。下架后不可恢复。'],
}
const clearDetails = {
  item: null,
  changing: false,
  place: '',
  venue: '',
  roleNames: [],
  canShare: false,
}
function roleState(n, role) {
  if (n.kind !== 'event') return { waitOnly: false, mustQualify: false }
  const selected = n.entry ? n.roles.find((r) => r.name === n.entry.role) : n.roles[role]
  return {
    waitOnly: n.status === '可候补' || !!(selected && selected.waitingOnly),
    mustQualify: !!(selected && !selected.qualified && n.requireQualification),
  }
}
Page({
  openService,
  openRecord(e) {
    const stack = getCurrentPages()
    const previous = stack[stack.length - 2]
    if (
      previous &&
      previous.route === 'pages/record/index' &&
      previous.orgId === this.orgId &&
      !previous.data.review
    )
      return wx.navigateBack()
    this.openService(e)
  },
  ...eventActions,
  preview,
  data: {
    item: null,
    summary: null,
    role: 0,
    tab: 0,
    tabs: ['全部', '待确认', '已确认', '候补', '已退出'],
    changing: false,
    labels: ['报名截止', '开始时间', '结束时间'],
  },
  onLoad(query) {
    this.id = query.id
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
  async load(leftGroupEvent = false) {
    clearTimeout(this.timer)
    try {
      const n = await call('detail', { id: this.id }, this.orgId)
      if (n.summary || n.withdrawn) {
        wx.hideShareMenu()
        this.setData({
          ...clearDetails,
          circleLink: '../identity/detail?orgId=' + this.orgId,
          summary: { ...n, when: n.withdrawn ? date(n.at) : n.start ? date(n.start) : '时间可约' },
        })
        return
      }
      const { session, ...notice } = n
      const item = decorate(notice)
      if (item.kind === 'event' && (!session || session.withdrawn) && item.viaMe && item.state === 'hidden') {
        wx.hideShareMenu()
        this.setData({
          ...clearDetails,
          summary: { withdrawn: true, title: item.title, reason: '你代发的活动已下架。', when: '' },
        })
        return
      }
      if (session) {
        // 场次的 mine 表示有日程，需求的 mine 仅表示发布人。编辑权限始终以发布人为准。
        const event = describe(session)
        Object.assign(item, event, { mine: n.mine })
      }
      const changing = !!(
        this.data.changing &&
        this.data.item &&
        item.canChange &&
        this.data.item.version === item.version
      )
      const oldRole = this.data.roleNames && this.data.roleNames[this.data.role]
      const role = Math.max(0, n.roles.findIndex((r) => r.name === oldRole))
      const active = n.state === 'open'
      const target = '?orgId=' + encodeURIComponent(this.orgId) + '&noticeId=' + encodeURIComponent(n.id)
      const eventQuery = '?orgId=' + encodeURIComponent(this.orgId) + '&id=' + encodeURIComponent(n.id)
      const canConvert = n.kind === 'help' && n.mine && !n.converted && active && n.deadline > Date.now()
      const showInvitation = n.convertedEventId && (n.mine || n.invited)
      const canShare = active && n.publicSummary && n.deadline > Date.now()
      if (canShare) wx.showShareMenu({ menus: ['shareAppMessage'] })
      else wx.hideShareMenu()
      item.entries = n.entries.map((e) => ({ ...e, time: date(e.at) }))
      item.recommendations = (n.recommendations || []).map((x) => ({
        ...x,
        link: '../merge/detail?id=' + x.id + '&orgId=' + this.orgId,
        until: date(x.expiresAt),
      }))
      this.setData({
        item,
        changing,
        place: changing ? this.data.place : '',
        venue: changing ? this.data.venue : '',
        summary: null,
        canShare,
        canEdit: active && !n.converted && !n.mergeLock && n.deadline > Date.now(),
        groupLink: n.canOpenGroup ? '../group/index' + target : '',
        positionLink: '../positions/index' + target,
        availabilityLink: '../positions/index?orgId=' + encodeURIComponent(this.orgId),
        verificationLink: '../verification/index' + target,
        helpLink: canConvert || showInvitation ? '../help/index' + target : '',
        convertedLink: n.convertedEventId
          ? 'detail?orgId=' + encodeURIComponent(this.orgId) + '&id=' + encodeURIComponent(n.convertedEventId)
          : '',
        mergeLink: '../merge/index?noticeId=' + n.id + '&orgId=' + this.orgId,
        flexLink: n.canMerge ? '../flex/index' + eventQuery : '',
        forecastLink: n.mine && n.kind === 'event' ? '../forecast/index' + eventQuery : '',
        negotiation: '../merge/detail?id=' + n.mergeLock + '&orgId=' + this.orgId,
        canLeave: session ? session.canLeave : active || (n.kind === 'help' && n.state === 'hidden'),
        role,
        ...roleState(item, role),
        roleNames: n.roles.map((r) => r.name),
        editLink: 'edit?id=' + n.id + '&orgId=' + this.orgId,
        recordLink: '../record/index?orgId=' + this.orgId + '&record=' + n.id,
        reportLink: n.reportId
          ? '../report/index?mine=1&reportId=' + encodeURIComponent(n.reportId) +
            '&orgId=' + encodeURIComponent(this.orgId)
          : '',
      })
      if (session || active)
        refreshAt(this, [item, ...item.recommendations.map((x) => ({ deadline: x.expiresAt }))])
    } catch (e) {
      this.setData({ ...clearDetails, summary: null })
      wx.hideShareMenu()
      // 退群后仍可退出已报的复办场次。退出成功后不再有权读取场次详情。
      if (leftGroupEvent && e.code === 'NOT_FOUND') {
        this.setData({ summary: {
          withdrawn: true, groupOnly: true, title: '已退出本次活动',
          reason: '你已不在活动群中，退出报名后无法再查看该场次。',
        } })
        return
      }
      throw e
    }
  },
  onShareAppMessage() {
    const n = this.data.item
    if (!n || !this.data.canShare || n.deadline <= Date.now())
      return { title: '聚力同圈', path: '/pages/identity/index', imageUrl: '/assets/logo.png' }
    return {
      title: n.shareTitle,
      imageUrl: '/assets/logo.png',
      path:
        '/pages/notice/detail?orgId=' +
        encodeURIComponent(this.orgId) +
        '&id=' +
        encodeURIComponent(n.id),
    }
  },
  copy() {
    const n = this.data.item
    if (this.data.canShare && n.deadline > Date.now()) {
      wx.setClipboardData({ data: [n.shareTitle, n.category, n.area, n.when].join(' · ') })
    }
  },
  pickRole(e) {
    const role = Number(e.detail.value)
    this.setData({ role, ...roleState(this.data.item, role) })
  },
  act(e) {
    const { op } = e.currentTarget.dataset
    const n = this.data.item
    if (!n) return
    if (
      n.kind === 'event' &&
      [
        'confirm',
        'accept',
        'leave',
        'remove',
        'cancel',
        'change',
        'check',
        'remind',
        'finish',
      ].includes(op)
    ) {
      return this.eventAction(e)
    }
    return task(this, async () => {
      const id = this.id,
        version = n.version
      let action = op,
        payload = { id, version },
        title
      if (op === 'star') {
        payload = { id, enabled: !n.starred }
        title = n.starred ? '已取消收藏' : '已收藏'
      } else if (op === 'report') {
        if (n.reported) return
        const reason = await confirm('举报需求', '请填写举报原因，最多 120 字', true)
        if (reason === false) return
        if (!reason.trim() || reason.length > 120) throw Error('举报原因需填写 1 至 120 字')
        payload = { id, reason }
        title = '举报已提交'
      } else if (op === 'join') {
        payload.role = this.data.roleNames[this.data.role] || ''
        const label = this.data.waitOnly ? '登记候补' : n.kind === 'help' ? '响应求助' : '报名'
        if (
          !(await confirm(
            '确认' + label + '？',
            n.title + (payload.role ? ' · ' + payload.role : '')
          ))
        )
          return
        title = label === '报名' ? '报名成功，请确认参加' : label + '成功'
      } else if (op === 'leave') {
        const prompt = n.converted
          ? '取消后不能再用原邀请报名。已有活动报名会保留，如需退出请前往活动详情。'
          : '将通知求助人你已取消本次响应。'
        if (!(await confirm('取消响应？', prompt))) return
        title = '已取消响应'
      } else {
        const [label, message] = transitions[op]
        if (!(await confirm(label + '？', message))) return
        action = 'state'
        payload.state = op
        title = '操作成功'
      }
      try {
        await call(action, payload, this.orgId)
      } catch (e) {
        if (['STALE', 'DENIED', 'NOT_FOUND', 'INVALID'].includes(e.code)) await this.load()
        throw e
      }
      if (op === 'leave' && n.kind === 'help' && n.state === 'hidden' && !n.viaMe) {
        this.setData({
          ...clearDetails,
          summary: { withdrawn: true, title: n.title, reason: '你已取消本次求助响应。', when: '' },
        })
      } else await this.load()
      wx.showToast({ title, icon: 'none' })
    })
  },
})
