const { assistantPage, matches, visitOriginal } = require('./common')
const { isCurrent } = require('../identity/navigation')
const { confirm } = require('../notice/common')

const permissions = [
  ['self', '只提醒我', '在任务内提示我，不向他人发信。'],
  ['remind', '允许提醒未确认成员', '只向本场尚未确认的正式报名者发送站内信。每个选定时点至多一次。'],
  ['search', '允许查找伙伴', '只读查询本圈合办机会，不发送意向。'],
  ['suggest', '允许发出合办意向', '仅向下方选定的伙伴发起一次意向。方案和转场仍由各方确认。'],
]
const controls = {
  pause: ['暂停托管'],
  resume: ['恢复托管', '恢复后按原有授权继续检查，可能触发已授权的对外动作。错过的时点不补发。'],
  revoke: ['撤销外发授权', '本任务将永久停止所有对外动作，保留只读监测。已发出的消息不会撤回。'],
  cancel: ['取消托管', '停止本任务的后续检查和提醒。原活动、报名、合办和已有消息均保留。'],
  checked: ['已人工核对', '请先到原页面核实业务结果。确认后不再重发，后续自动写入也将停止。'],
}
const limits = [1, 2, 3, 4, 5]
const tabs = ['托管概况', '执行记录', '活动复盘']
const top = () => wx.pageScrollTo({ scrollTop: 0, duration: 0 })
const same = (item, ref) => item && item.id === ref.id && item.version === Number(ref.version)

function current(page, e) {
  const { scope, busy, activity, host } = page.data
  if (busy || page.confirming || !scope || !scope.active || !isCurrent(page)) return false
  if (!matches(scope) || !same(activity || host, e.currentTarget.dataset)) {
    page.reload()
    return false
  }
  return true
}
function initial(activity) {
  return {
    options: { self: false, remind: false, search: false, suggest: false },
    partnerId: '', partnerVersion: 0,
    points: activity.points.filter(p => p.available).map(p => p.id),
    stop: activity.stopChoices[0].id,
    limit: 1, quietStart: '22:00', quietEnd: '08:00',
  }
}
function changed(a, b) {
  // 换场、改期、可选对象或能力变化后，旧的选择不能带进下一次授权。
  if (!same(a, b) || a.approval !== b.approval) return true
  const stamp = row => JSON.stringify([row.canRemind, row.canSuggest, row.stopChoices,
    row.points.map(p => [p.id, p.available, p.remindable]), row.candidates.map(c => [c.id, c.version])])
  return stamp(a) !== stamp(b)
}
function settings(activity, form) {
  const { options, partnerId, points, quietStart, quietEnd } = form
  const external = options.remind || options.suggest
  const optionsView = permissions.map(([key, name, hint]) => {
    let disabled = ''
    if (key === 'self' && external) disabled = '请先关闭对外动作。'
    if (key === 'remind' || key === 'suggest') {
      if (options.self) disabled = '已选择只提醒我。'
      else if (key === 'remind' && (!activity.canRemind || !activity.points.some(p => p.remindable)))
        disabled = '当前无可用提醒时点或不满足提醒条件。'
      else if (key === 'suggest' && (!activity.canSuggest || !activity.candidates.length))
        disabled = '当前没有可发意向的合办对象。'
    }
    return { key, name, hint: disabled || hint, disabled: !!disabled, on: options[key] }
  })
  const checks = activity.points.map(p => ({ ...p, on: points.includes(p.id) }))
  const selected = optionsView.filter(p => p.on).map(p => p.name)
  const partner = activity.candidates.find(c => c.id === partnerId && c.version === form.partnerVersion)
  let problem = ''
  if (options.remind && !checks.some(p => p.on && p.remindable))
    problem = '请至少选择一个 7 天内且早于报名截止的提醒时点。'
  else if (options.suggest && !partner) problem = '请选择唯一的合办对象。'
  else if (quietStart === quietEnd) problem = '静默开始和结束时间不能相同。'
  return { form, optionsView, checks, external, problem,
    selection: selected.length ? selected.join('、') : '仅监测活动变化，不执行额外动作',
    partner: partner || null }
}
function prompt(activity, data) {
  const { form, partner, checks } = data
  const lines = ['《' + activity.title + '》']
  if (form.options.remind) lines.push('仅提醒本场未确认的正式成员，每个时点至多一次（' +
    checks.filter(p => p.on && p.remindable).map(p => p.label).join('、') + '）。')
  if (form.options.suggest) {
    const number = activity.candidates.findIndex(c => c.id === partner.id) + 1
    lines.push('仅向候选 ' + number + '《' + partner.title + '》发一次合办意向，创建后可能立即发送。')
  }
  lines.push('外发授权限 7 天内、报名截止前。')
  lines.push('本任务最多外发 ' + form.limit + ' 次，' + form.quietStart + ' 至 ' + form.quietEnd +
    ' 静默。发出的站内信无法撤回。')
  return lines.join('\n')
}
async function approve(page, title, content) {
  page.confirming = true
  try { return await confirm(title, content) }
  catch (e) {
    if (isCurrent(page)) wx.showToast({ title: '未能确认，操作已中止', icon: 'none' })
    return false
  } finally { page.confirming = false }
}

Page(assistantPage({
  readAction: 'hosting',
  data: {
    hosts: [], activities: [], todayUsed: 0, now: 0, lastTurn: null, pendingId: '',
    activity: null, host: null, facts: [], form: null, optionsView: [], checks: [], partner: null,
    selection: '', problem: '', external: false, resetHint: '', controls: [], tabs, tab: 0, limits,
  },
  project({ hosts, activities }, query, id) {
    if (id) query.id = id
    const selected = query.id
    const byId = selected && hosts.find(h => h.id === selected)
    const activity = !byId && selected && activities.find(a => a.id === selected)
    const host = byId || (!activity && selected && hosts.find(h => h.noticeId === selected))
    const source = activity || host
    const facts = source ? source.lines.filter(line => line !== source.summary) : []
    const pending = hosts.find(h => h.status === 'pending')
    const pendingId = pending ? pending.id : ''
    if (activity) {
      const before = this.data.activity
      const reset = changed(before, activity)
      return {
        host: null, controls: [], activity, facts, pendingId,
        resetHint: before && reset ? '成员权限、活动、伙伴或检查时点已变化，请重新核对本次授权。' : '',
        ...settings(activity, reset ? initial(activity) : this.data.form),
      }
    }
    const commands = host ? host.actions.filter(k => Object.prototype.hasOwnProperty.call(controls, k)) : []
    const keepTab = host && this.data.host && host.id === this.data.host.id
    return {
      host: host || null, activity: null, facts, pendingId, form: null, optionsView: [], checks: [], partner: null,
      resetHint: '', problem: '', external: false, selection: '',
      controls: commands.map(k => ({ id: k, name: controls[k][0] })),
      tab: keepTab ? this.data.tab : host && host.report && host.report.closed ? 2 : 0,
    }
  },
  choose(e) {
    const { id, list, version } = e.currentTarget.dataset
    if (!['hosts', 'activities'].includes(list) || this.data.busy) return
    if (this.data[list].some(item => same(item, { id, version }))) return this.open('hosting', id)
    return this.reload()
  },
  change(e) {
    if (!current(this, e)) return
    const { activity, form, optionsView } = this.data
    if (!activity) return
    const next = { ...form }
    const { type, key } = e.currentTarget.dataset
    if (type === 'permission') {
      const option = optionsView.find(p => p.key === key)
      if (!option || option.disabled) return
      next.options = { ...form.options, [key]: !option.on }
      if (!next.options.suggest) Object.assign(next, { partnerId: '', partnerVersion: 0 })
      if (!next.options.self && !next.options.remind && !next.options.suggest && next.quietStart === next.quietEnd)
        Object.assign(next, { quietStart: '22:00', quietEnd: '08:00' })
    } else if (type === 'partner') {
      const partner = activity.candidates.find(c => c.id === key)
      if (!partner || !form.options.suggest) return
      Object.assign(next, { partnerId: key, partnerVersion: partner.version })
    } else if (type === 'point') {
      if (!activity.points.some(p => p.id === key && p.available)) return
      const toggle = form.points.includes(key) ? form.points.filter(id => id !== key) : form.points.concat(key)
      next.points = activity.points.filter(p => toggle.includes(p.id)).map(p => p.id)
    } else if (type === 'stop') {
      if (!activity.stopChoices.some(item => item.id === key)) return
      next.stop = key
    } else if (type === 'limit') {
      if (!this.data.external) return
      const n = limits[Number(e.detail.value)]
      if (!n) return
      next.limit = n
    } else if (type === 'quietStart' || type === 'quietEnd') {
      if (!this.data.external && !form.options.self) return
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(e.detail.value)) return
      next[type] = e.detail.value
    } else return
    this.setData({ ...settings(activity, next), resetHint: '' })
  },
  async create(e) {
    if (!current(this, e)) return
    const { activity, form, problem, external, halted } = this.data
    if (!activity || problem || halted || this.data.pendingId) return
    if (external) {
      const ok = await approve(this, '确认授权对外动作？', prompt(activity, this.data))
      if (!ok || !current(this, e) || activity !== this.data.activity || form !== this.data.form) return
    }
    const id = await this.act('hostCreate', {
      noticeId: activity.id, version: activity.version, approval: activity.approval, ...form,
    })
    if (id && isCurrent(this)) top()
  },
  async control(e) {
    if (!current(this, e)) return
    const { host } = this.data
    const { command } = e.currentTarget.dataset
    if (!host || !this.data.controls.some(c => c.id === command) || (command === 'resume' && this.data.halted)) return
    const [name, content] = controls[command]
    if (content) {
      const ok = await approve(this, name + '？', '《' + host.title + '》\n' + content)
      if (!ok || !current(this, e) || host !== this.data.host) return
    }
    const id = await this.act('hostControl', { id: host.id, version: host.version, command })
    if (id && isCurrent(this)) top()
  },
  showTab(e) {
    if (!current(this, e)) return
    const tab = Number(e.currentTarget.dataset.index)
    if (Number.isInteger(tab) && tabs[tab]) this.setData({ tab })
  },
  visit(e) {
    if (!current(this, e)) return
    const source = this.data.host || this.data.activity
    const link = source.links[e.currentTarget.dataset.index]
    if (link) visitOriginal(this, link.url)
  },
  schedule() { visitOriginal(this, '../notice/index?tab=schedule') },
  all() {
    if (this.data.busy || this.confirming || !isCurrent(this)) return
    this.query = {}
    top()
    return this.reload()
  },
}))
