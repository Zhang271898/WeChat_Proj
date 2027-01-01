const { assistantPage, matches, visitOriginal } = require('./common')
const { isCurrent } = require('../identity/navigation')
const { confirm } = require('../notice/common')
const dates = require('../../services/assistant/repeatDates')
const { when } = require('../../services/assistant/draft')

const operations = [
  { id: 'watch', name: '只查找', hint: '在任务里查看符合条件的活动，不自动收藏或报名。' },
  { id: 'star', name: '自动收藏', hint: '每轮最多收藏一个符合条件的活动，不代为报名。' },
  { id: 'join', name: '报名或候补', hint: '只办理明确免费、没有额外承诺且日程不冲突的活动。确认参加和接受补位仍需本人操作。' },
  { id: 'publish', name: '模板发布', hint: '仅使用本人核准的定时活动草稿。下方核对固定内容，预览时再确认每轮日期。' },
]
const expectations = [
  { id: 'formal', name: '只正式报名' }, { id: 'waiting', name: '只登记候补' }, { id: 'either', name: '两者均可' },
]
const commands = {
  skip: ['跳过本次', '跳过下一轮，后续计划保留。'],
  pause: ['暂停', '暂停后不再检查，直到本人主动恢复。'],
  resume: ['恢复', '按当前条件重新安排下一轮，仍有效的授权将继续生效。错过的操作不会补做。'],
  revoke: ['撤销授权', '永久停止本任务的自动写入，不撤销已完成的操作。'],
  cancel: ['永久停止', '停止后续所有轮次，已完成的收藏、报名、候补和发布均保留。'],
  checked: ['已人工核对', '请先在原页面核实结果。确认后关闭任务，不会重试或撤回已完成的业务。'],
}
const week = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const limits = [1, 2, 3, 4, 5]
const options = {
  op: operations.map(o => o.id), frequency: ['weekly', 'daily'], expected: expectations.map(o => o.id),
  conflict: ['exclude', 'show'], notify: ['task', 'silent'],
}
const top = () => wx.pageScrollTo({ scrollTop: 0, duration: 0 })
const day = dates.date
const tomorrow = date => dates.ymd(day(date) + dates.DAY)
const isTime = value => Number.isFinite(dates.minutes(value))
function current(page, e) {
  const { scope, busy, ready, revision } = page.data
  if (!ready || busy || page.confirming || !scope || !scope.active || !isCurrent(page)) return false
  if (!matches(scope) || revision !== Number(e.currentTarget.dataset.revision)) {
    page.reload()
    return false
  }
  return true
}
async function approve(page, title, content) {
  page.confirming = true
  try { return await confirm(title, content) }
  catch (e) {
    if (isCurrent(page)) wx.showToast({ title: '操作未确认', icon: 'none' })
    return false
  } finally { page.confirming = false }
}
function initial(defaults) {
  return { ...defaults, op: 'watch', bind: [], allowMerge: false }
}
function fields(form, { preferences, areas, categories, template, now }, manual) {
  const bound = {}
  for (const key of form.bind) bound[key] = true
  const preferred = bound.time && preferences.find(p => p.key === 'time')
  const times = form.op === 'publish' ? template : preferred && preferred.value
  const schedule = times ? { ...form, from: times.from, to: times.to } : form
  const at = dates.after(schedule, now || Date.now())
  const target = dates.round(schedule, at).target
  if (!manual) {
    form.writeFrom = dates.ymd(target)
    form.writeTo = dates.ymd(target + dates.DAY * 6)
  }
  const timing = dates.describe(schedule, at)
  if (bound.time && !times) timing.target = dates.ymd(target) + ' · 使用已选时段偏好'
  return {
    timing, manual,
    form, bound, writing: form.op !== 'watch', publishing: form.op === 'publish',
    hint: operations.find(o => o.id === form.op).hint,
    areaIndex: areas.indexOf(form.area) + 1, categoryIndex: categories.indexOf(form.category) + 1,
    choices: preferences.map(p => ({ ...p, on: !!bound[p.key] })),
  }
}
// 隐藏字段不参与核准。绑定偏好仅交出键名，固定发布只使用当前草稿。
function normalize({ form, template, bound, writing, publishing, monitorMore }) {
  const f = { ...form, keyword: form.keyword.trim(), role: form.role.trim(), min: Number(form.min), max: Number(form.max) }
  if (writing) f.bind = []
  if (f.op === 'join') f.conflict = 'exclude'
  if (!publishing) f.allowMerge = false
  if (publishing && template) Object.assign(f, {
    category: template.category, area: template.area, from: template.from, to: template.to,
    keyword: '', role: '', min: 0, max: 0, allowMerge: template.merge && form.allowMerge,
  })
  if (!writing) {
    if (bound.keyword) f.keyword = ''
    if (bound.area) f.area = ''
    if (bound.size) f.min = f.max = 0
  }
  if (writing && (!monitorMore || publishing)) f.until = f.writeTo
  return f
}
function validate(data, f) {
  const { template, writing, publishing, bound } = data
  if (publishing && !template) return '请先在智能对话中准备一份定时活动草稿。'
  if (publishing && template.merge && !f.allowMerge) return '模板启用了合办，请单独确认合办通知授权。'
  if (!publishing && !f.category && !f.keyword && !bound.keyword) return '请选择活动类别或填写关键词。'
  if (f.op === 'join' && (!f.category || !f.area)) return '自动报名需要指定活动类别和公开区域。'
  if (!bound.time && f.from >= f.to) return '目标活动的结束时间须晚于开始时间。'
  if (!bound.time && (f.frequency === 'daily' || f.checkDay === f.targetDay) &&
      f.checkTime >= (publishing ? f.from : f.to)) return '请提前检查时间，避免错过当天的目标活动。'
  if (f.min > 999 || f.max > 999) return '名额上限可填写 1 至 999 人，留空表示不限。'
  if (f.min && f.max && f.min > f.max) return '请核对活动规模的上下限。'
  if (writing) {
    const diff = (day(f.writeTo) - day(f.writeFrom)) / dates.DAY
    if (!Number.isInteger(diff) || diff < 0 || diff >= 7) return '请核对自动操作的日期范围，最多连续 7 天。'
    if (f.until && f.until < f.writeTo) return '监测结束日期不能早于授权结束日期。'
  }
  if (f.quietStart === f.quietEnd) return '静默时段的开始和结束不能相同。'
  return ''
}
function reviewText({ preview, scope, form }) {
  const lines = [scope.orgName + ' · ' + preview.title, '下次检查 ' + preview.next, '目标活动 ' + preview.target,
    '仅限 ' + form.writeFrom + ' 至 ' + form.writeTo + ' 的活动，最多自动操作 ' + form.limit + ' 次。']
  if (preview.op === 'star') lines.push('自动收藏每轮首个匹配活动。')
  if (preview.op === 'join') lines.push(form.area + ' · ' + form.category + ' · ' + (form.role || '仅无岗位活动') + '。' +
    expectations.find(o => o.id === form.expected).name + '，不会替你确认参加或接受补位。')
  if (preview.op === 'publish') lines.push(form.allowMerge ? '按核准模板发布，可能向合办各方发信。' : '按核准模板发布，圈内成员可见。')
  lines.push('停止任务不会撤销已完成的操作。')
  return lines.join('\n')
}

Page(assistantPage({
  readAction: 'repeat',
  data: {
    mode: 'list', task: null, repeats: [], preview: null, lastTurn: null, preferences: [], template: null,
    today: '', todayUsed: 0, tomorrow: '', now: 0, timing: null, manual: false, restricted: '', silent: false, excluded: '',
    defaults: null, areas: [], categories: [], areaList: [], categoryList: [],
    operations, expectations, week, limits, tabs: ['计划与授权', '逐轮记录'], tab: 0,
    form: null, bound: {}, choices: [], hint: '', areaIndex: 0, categoryIndex: 0, writing: false,
    publishing: false, monitorMore: false, problem: '', controls: [], canPause: false, pendingId: '',
  },
  project(snapshot, query, changed) {
    const { repeats, preview, today, defaults, preferences, areas, categories } = snapshot
    const old = this.data
    if (changed) query.id = changed
    const selected = repeats.find(row => row.id === query.id)
    const task = selected && { ...selected, logs: selected.logs.map(entry => ({
      ...entry, scheduled: entry.roundAt ? when(entry.roundAt) : '',
    })) }
    const pending = repeats.find(row => row.status === 'pending')
    // 预览仅由本页的刚才一次操作进入，深链不能直接批准其他页面留下的预览。
    const reviewing = preview && preview.id === query.id && (changed || old.mode === 'preview') && !!old.form
    const editing = !task && (query.id === 'new' || reviewing || old.mode === 'preview')
    const available = task ? task.actions.filter(k => Object.prototype.hasOwnProperty.call(commands, k)) : []
    const view = {
      mode: task ? 'detail' : reviewing ? 'preview' : editing ? 'edit' : 'list',
      task: task || null, tab: task && old.task && old.task.id === task.id ? old.tab : 0,
      controls: available.map(id => ({ id, name: commands[id][0] })), canPause: available.includes('pause'),
      pendingId: pending ? pending.id : '',
      tomorrow: tomorrow(today), areaList: ['不限区域', ...areas], categoryList: ['不限类别', ...categories],
      form: null, bound: {}, choices: [], writing: false, publishing: false, monitorMore: false, problem: '',
      manual: false, timing: null,
    }
    if (!editing) return view
    if (!reviewing) query.id = 'new'
    const keep = old.form && old.scope && matches(old.scope)
    const form = keep ? { ...old.form } : initial(defaults)
    let problem = old.mode === 'preview' && !reviewing ? '预览已失效，请重新核对条件。' : ''
    if (keep) {
      if (snapshot.silent) form.notify = 'silent'
      const removed = form.bind.some(key => !preferences.some(p => p.key === key &&
        old.preferences.some(prev => prev.key === key && prev.version === p.version)))
      if (removed) {
        form.bind = []
        problem = '已选偏好发生变化，请重新选择。'
      }
      if (form.op === 'publish' && JSON.stringify(old.template) !== JSON.stringify(snapshot.template)) {
        form.allowMerge = false
        problem = '模板发生变化，请重新核对。'
      }
      if (form.op !== 'watch' && snapshot.restricted) {
        Object.assign(form, initial(defaults))
        problem = snapshot.restricted
      }
    }
    if (problem) { query.id = 'new'; view.mode = 'edit' }
    const manual = !!keep && old.manual
    return { ...view, ...fields(form, snapshot, manual || !!reviewing), manual,
      monitorMore: keep ? old.monitorMore : false, problem }
  },
  change(e) {
    if (!current(this, e) || this.data.mode !== 'edit') return
    const { form, preferences, areas, categories, template, writing } = this.data
    const { key, value } = e.currentTarget.dataset
    const input = e.detail && e.detail.value
    const next = { ...form }
    let { monitorMore, manual } = this.data
    if (Object.prototype.hasOwnProperty.call(options, key) && options[key].includes(value)) {
      if (key === 'op' && value !== 'watch' && this.data.restricted) return
      if (key === 'notify' && this.data.silent && value !== 'silent') return
      next[key] = value
      if (key === 'op' && value !== form.op) {
        next.allowMerge = false
        next.bind = []
        monitorMore = false
        if (value === 'join') next.conflict = 'exclude'
      }
    } else if (key === 'bind') {
      if (writing || !preferences.some(p => p.key === value)) return
      next.bind = form.bind.includes(value) ? form.bind.filter(k => k !== value) : form.bind.concat(value)
    } else if (['checkDay', 'targetDay', 'limit', 'area', 'category'].includes(key)) {
      const index = Number(input)
      if (!Number.isInteger(index) || index < 0) return
      if (key === 'area' || key === 'category') {
        const list = key === 'area' ? areas : categories
        if (index > list.length) return
        next[key] = index ? list[index - 1] : ''
      } else {
        if (index >= (key === 'limit' ? limits : week).length) return
        next[key] = index + 1
      }
    } else if (['checkTime', 'from', 'to', 'quietStart', 'quietEnd'].includes(key) && isTime(input)) {
      next[key] = input
    } else if (['writeFrom', 'writeTo', 'until'].includes(key) && Number.isFinite(day(input))) {
      if (key !== 'until') manual = true
      next[key] = input
    } else if (['keyword', 'role', 'min', 'max'].includes(key) && typeof input === 'string') {
      if ((key === 'min' || key === 'max') && !/^\d*$/.test(input)) return
      next[key] = input
    } else if (key === 'forever') next.until = ''
    else if (key === 'monitorMore' && writing && form.op !== 'publish') {
      monitorMore = !monitorMore
      next.until = ''
    } else if (key === 'allowMerge' && form.op === 'publish' && template && template.merge)
      next.allowMerge = !form.allowMerge
    else return
    this.setData({ ...fields(next, this.data, manual), monitorMore, problem: '' })
  },
  async review(e) {
    if (!current(this, e) || this.data.mode !== 'edit' || this.data.halted) return
    if (this.data.writing && this.data.restricted) return
    const form = normalize(this.data)
    const problem = validate(this.data, form)
    if (problem) return this.setData({ problem })
    const id = await this.act('repeatPreview', { form, revision: this.data.revision })
    if (id && isCurrent(this)) top()
  },
  edit(e) {
    if (!current(this, e) || this.data.mode !== 'preview') return
    this.query.id = 'new'
    this.setData({ mode: 'edit', problem: '' })
    top()
  },
  async create(e) {
    if (!current(this, e) || this.data.mode !== 'preview' || this.data.halted) return
    const { preview } = this.data
    if (!preview || preview.id !== e.currentTarget.dataset.id) return
    if (preview.op !== 'watch') {
      if (this.data.restricted || this.data.pendingId) return
      const ok = await approve(this, '确认授权自动操作？', reviewText(this.data))
      if (!ok || !current(this, e) || preview !== this.data.preview) return
    }
    const id = await this.act('repeatCreate', { id: preview.id, confirmed: true })
    if (id && isCurrent(this)) top()
  },
  async control(e) {
    if (!current(this, e)) return
    const { task, controls, halted } = this.data
    const { command, id, version, timed } = e.currentTarget.dataset
    if (!task || task.id !== id || task.version !== Number(version) || !controls.some(c => c.id === command)) return
    if (halted && command === 'resume') return
    const until = timed && command === 'pause' ? e.detail.value : ''
    if (timed && (!Number.isFinite(day(until)) || until < this.data.tomorrow)) return
    const [name, text] = commands[command]
    if (command !== 'pause' || until) {
      const body = until ? '暂停至 ' + until + ' 00:00（北京时间），届时重新安排检查。' :
        command === 'skip' ? task.next + '\n' + text : text
      const ok = await approve(this, name + '？', '《' + task.title + '》\n' + body)
      if (!ok || !current(this, e) || task !== this.data.task) return
    }
    const done = await this.act('repeatControl', { id, version: task.version, command, until })
    if (done && isCurrent(this)) top()
  },
  switchTab(e) {
    if (!current(this, e) || !this.data.task) return
    const tab = Number(e.currentTarget.dataset.index)
    if (Number.isInteger(tab) && this.data.tabs[tab]) this.setData({ tab })
  },
  visit(e) {
    if (!current(this, e)) return
    const { mode, preview, task } = this.data
    const source = mode === 'preview' ? preview : task
    const item = source && source.items.find(row => row.id === e.currentTarget.dataset.id)
    if (item && item.url) visitOriginal(this, item.url)
  },
  original(e) {
    if (!current(this, e) || !this.data.task) return
    const { task, scope } = this.data
    const record = task.logs.find(item => item.id === e.currentTarget.dataset.id)
    if (record && record.receiptId) {
      const url = '../notice/detail?id=' + encodeURIComponent(record.receiptId) + '&orgId=' + encodeURIComponent(scope.orgId)
      return visitOriginal(this, url)
    }
    const tab = { join: '?tab=schedule', publish: '?tab=mine' }[task.op] || ''
    visitOriginal(this, '../notice/index' + tab)
  },
  all(e) {
    if (!current(this, e)) return
    this.query = {}
    this.setData({ mode: 'list' })
    top()
    return this.reload()
  },
}))
