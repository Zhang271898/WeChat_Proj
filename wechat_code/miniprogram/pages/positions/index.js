const { demo, request, task, date } = require('../../services/api')
const { split, stamp, span } = require('../event/common')
const { confirm, schedule, stop } = require('../notice/common')
const { openService } = require('../identity/navigation')
const empty = {
  ready: false, windows: [], version: 0, orgName: '', item: null, draft: null,
  choices: [], fallback: 0, needFallback: false, required: false,
}
function describeChanges(item, roles, required) {
  const lines = []
  for (const old of item.roles) {
    const next = roles.find((r) => r.previous === old.name)
    if (!next) {
      lines.push('取消「' + old.name + '」')
      continue
    }
    if (old.name !== next.name) lines.push('「' + old.name + '」改名为「' + next.name + '」')
    if (old.minimum !== next.minimum)
      lines.push(next.name + '最低人数由 ' + old.minimum + ' 人改为 ' + next.minimum + ' 人')
    if (old.skill !== next.skill)
      lines.push(next.name + '技能由「' + (old.skill || '未指定') + '」改为「' + (next.skill || '未指定') + '」')
  }
  for (const r of roles) {
    if (!r.previous) lines.push('新增「' + r.name + '」，至少 ' + r.minimum + ' 人' + (r.skill ? '，' + r.skill : ''))
  }
  if (!!item.requireQualification !== !!required)
    lines.push(required ? '报名改为需本人确认资格' : '报名改为无需确认资格')
  return lines.join('。\n')
}
Page({
  openService,
  data: { ...empty, labels: ['开始', '结束'] },
  onLoad(q) {
    this.orgId = q.orgId || getApp().globalData.orgId
    this.id = q.noticeId
    const suffix = '?orgId=' + encodeURIComponent(this.orgId)
    this.setData({
      profileUrl: '../positions/index' + suffix,
      activityUrl: '../notice/detail' + suffix + '&id=' + encodeURIComponent(this.id || ''),
    })
  },
  onShow() {
    this.hidden = false
    return this.reload()
  },
  onHide: stop,
  onUnload: stop,
  onPullDownRefresh() { return this.reload() },
  reload() { return task(this, () => this.load()) },
  async call(action, payload) {
    if (!demo) throw Error('岗位与可用时段仅支持本地演示')
    try {
      if (this.user !== demo.who()) throw Error('演示身份已切换，请重新读取')
      const value = await request(action, payload, { orgId: this.orgId })
      if (this.user !== demo.who()) throw Error('演示身份已切换，请重新读取')
      return value
    } catch (e) {
      if (this.user !== demo.who() || ['DENIED', 'ORG_REQUIRED', 'NOT_FOUND'].includes(e.code))
        this.setData(empty)
      if (e.code === 'STALE') await this.load()
      throw e
    }
  },
  async load() {
    clearTimeout(this.timer)
    if (!demo || this.user !== demo.who()) this.setData(empty)
    this.user = demo && demo.who()
    if (!this.id) {
      const { windows, version, orgName } = await this.call('position.get', {})
      this.setData({
        version, orgName, ready: true,
        windows: windows.map((w) => [split(w.start), split(w.end)]),
      })
      return
    }
    const item = await this.call('position.detail', { id: this.id })
    item.when = span(item)
    if (item.roleChange) item.changed = date(item.roleChange.at)
    this.setData({ ...empty, ready: true, item })
    schedule(this, [item.start, item.deadline])
  },
  add() {
    const windows = this.data.windows.slice()
    const start = windows.length ? stamp(windows[windows.length - 1][1])
      : Math.ceil(Date.now() / 3600000) * 3600000
    windows.push([split(start), split(start + 7200000)])
    this.setData({ windows })
  },
  remove(e) {
    const i = Number(e.currentTarget.dataset.i)
    this.setData({ windows: this.data.windows.filter((_, index) => index !== i) })
  },
  pick(e) {
    const { i, k, field } = e.currentTarget.dataset
    const windows = this.data.windows.map((w) => w.slice())
    const index = k === 'start' ? 0 : 1
    windows[i][index] = { ...windows[i][index], [field]: e.detail.value }
    this.setData({ windows })
  },
  save() {
    return task(this, async () => {
      const windows = this.data.windows.map(([a, b]) => ({ start: stamp(a), end: stamp(b) }))
      if (windows.some((w) => w.start >= w.end)) throw Error('结束时间须晚于开始时间')
      if (!await confirm(windows.length ? '保存本圈可用时段？' : '恢复不限时段？',
        '不符合新时段的候补邀请将顺延，已报名活动仍需本人处理。')) return
      await this.call('position.save', { windows, version: this.data.version })
      await this.load()
      wx.showToast({ title: '已保存' })
    })
  },
  async update(action, values, title) {
    const { id, version } = this.data.item
    await this.call(action, { id, version, ...values })
    await this.load()
    wx.showToast({ title, icon: 'none' })
  },
  qualify(e) {
    return task(this, async () => {
      const r = this.data.item.roles[Number(e.currentTarget.dataset.i)]
      if (!await confirm('确认岗位资格？',
        '我已核对「' + r.name + '」的要求' + (r.skill ? '（' + r.skill + '）' : '') +
        '，确认本人能够承担。还需在活动详情报名或确认参加。')) return
      await this.update('position.qualify', { role: r.name }, '已确认本场岗位资格')
    })
  },
  switchRole(e) {
    return task(this, async () => {
      const { item } = this.data
      const role = item.roles[Number(e.currentTarget.dataset.i)].name
      if (!await confirm('改报「' + role + '」？', item.waiting
        ? '将撤回当前补位邀请，改报后按新时间重新排队。'
        : '保留本场名额，改报后请重新确认参加。')) return
      await this.update('position.switch', { role }, '已改报岗位')
    })
  },
  respond(e) {
    return task(this, async () => {
      const leave = e.currentTarget.dataset.op === 'leave'
      if (!await confirm(leave ? '无责退出本场？' : '重新确认参加？',
        leave ? '将释放当前名额，不产生缺席记录。' : this.data.item.when)) return
      const { id, version } = this.data.item
      await this.call(leave ? 'event.leave' : 'event.confirm', { id, version })
      if (leave) {
        this.setData(empty)
        wx.navigateBack()
      } else await this.load()
      wx.showToast({ title: leave ? '已退出' : '已确认' })
    })
  },
  edit() {
    const { item } = this.data
    const draft = item.roles.map(({ name, minimum, skill }) => ({ name, minimum, skill, previous: name }))
    this.setData({ required: item.requireQualification })
    this.setDraft(draft)
  },
  setDraft(draft) {
    const removed = this.data.item.roles.some((r) => r.enrolled && !draft.some((x) => x.previous === r.name))
    this.setData({
      draft, choices: ['选择转入岗位', ...draft.map((r) => r.name || '待命名')],
      fallback: 0, needFallback: !!draft.length && (removed || this.data.item.unassigned > 0),
      required: !!draft.length && this.data.required,
    })
  },
  field(e) {
    const { i, key } = e.currentTarget.dataset
    const value = e.detail.value
    if (key === 'required') return this.setData({ required: value })
    if (key === 'fallback') return this.setData({ fallback: Number(value) })
    const draft = this.data.draft.slice()
    draft[i] = { ...draft[i], [key]: value }
    if (key === 'name') this.setDraft(draft)
    else this.setData({ draft })
  },
  role(e) {
    const { i } = e.currentTarget.dataset
    const draft = this.data.draft.slice()
    if (i === undefined) draft.push({ name: '', minimum: 1, skill: '', previous: '' })
    else draft.splice(Number(i), 1)
    this.setDraft(draft)
  },
  cancel() { this.setData({ draft: null }) },
  publish() {
    return task(this, async () => {
      const { item, draft, required, needFallback, fallback } = this.data
      const roles = draft.map((r) => ({ ...r, name: r.name.trim(), skill: r.skill.trim(), minimum: Number(r.minimum) }))
      if (needFallback && !fallback) throw Error('请选择原报名者要转入的岗位')
      const transfer = needFallback ? roles[fallback - 1].name : ''
      const changes = describeChanges(item, roles, required)
      if (!changes && !transfer) throw Error('岗位安排没有变化')
      if (!await confirm('确认岗位变更？', changes +
        (transfer ? '。失去原岗位的报名者转入「' + transfer + '」' : '') +
        '。\n受影响的正式成员需重新确认，候补按新安排重新匹配。')) return
      await this.update('position.change', {
        roles, requireQualification: required, fallback: transfer,
      }, '已保存并通知相关成员')
    })
  },
})
