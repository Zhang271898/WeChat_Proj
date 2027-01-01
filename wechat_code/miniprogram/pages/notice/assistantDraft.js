// 助手模式只使用助手接口。普通发布表单的日期、名额等初值不带入草稿。
const { demo, key, request, task } = require('../../services/api')
const { categories } = require('./common')
const { isCurrent } = require('../identity/navigation')

const times = ['deadline', 'start', 'end']
const textFields = ['title', 'description', 'venue', 'place', 'reward']
const hour = 3600000
const present = value => value !== undefined && value !== null && value !== ''
const asInput = value => present(value) ? String(value) : ''
function dateLabel(date) {
  if (!date) return '选择日期'
  const weekday = new Date(date + 'T00:00:00Z').getUTCDay()
  return date + ' 周' + '日一二三四五六'[weekday]
}
function split(value, suggested) {
  const iso = value || suggested ? new Date((value || suggested) + 8 * hour).toISOString() : ''
  const date = iso.slice(0, 10)
  return { date, dateLabel: dateLabel(date), time: value ? iso.slice(11, 16) : '' }
}

function display({ fields: f = {}, areas = [], dates = [], allowMerge = false, orgName = '' } = {}) {
  const suggested = dates.length === 1 ? dates[0] : null
  const data = {
    assistantMode: true, orgName, allowMerge, areas, area: areas.indexOf(f.area),
    category: categories.indexOf(f.category), kind: f.kind === 'help' ? 1 : 0,
    times: times.map(k => split(f[k], k !== 'deadline' && suggested)),
    today: split(Date.now()).date, duration: f.days >= 1 && f.days <= 15 ? f.days - 1 : -1,
    minimum: asInput(f.minimum), capacity: asInput(f.capacity), minMinutes: asInput(f.minMinutes),
    venueLimit: asInput(f.venueLimit), requires: f.requires || '', provides: f.provides || '',
    roles: (f.roles || []).map(r => ({
      name: r.name || '', minimum: asInput(r.minimum), skill: r.skill || '',
    })),
    requireQualification: f.requireQualification === true, waitlist: f.waitlist === true,
    publicSummary: f.publicSummary === true, merge: f.merge === true,
    images: [], grant: 0, agents: [],
  }
  for (const k of textFields) data[k] = f[k] || ''
  return data
}
function collect(d, original) {
  const fields = { kind: d.kind ? 'help' : 'event' }
  for (const k of textFields) fields[k] = d[k].trim()
  if (d.area >= 0) fields.area = d.areas[d.area]
  if (d.category >= 0) fields.category = categories[d.category]
  if (d.publicSummary || present(original.publicSummary)) fields.publicSummary = d.publicSummary
  if (d.kind) {
    if (d.duration >= 0) fields.days = d.duration + 1
    return fields
  }
  for (const k of ['minimum', 'capacity']) if (present(d[k])) fields[k] = Number(d[k])
  for (const k of ['waitlist', 'merge', 'requireQualification'])
    if (d[k] || present(original[k])) fields[k] = d[k]
  fields.roles = d.roles.map(r => ({
    name: r.name.trim(), skill: r.skill.trim(), minimum: present(r.minimum) ? Number(r.minimum) : null,
  }))
  if (d.merge) {
    if (present(d.minMinutes)) fields.minMinutes = Number(d.minMinutes)
    if (present(d.venueLimit)) fields.venueLimit = Number(d.venueLimit)
    fields.requires = d.requires.trim()
    fields.provides = d.provides.trim()
  }
  d.times.forEach(({ date, time }, index) => {
    if (date && time) fields[times[index]] = Date.parse(date + 'T' + time + ':00+08:00')
  })
  return fields
}

function bind(query) {
  return { actor: demo && demo.who(), orgId: query.orgId, id: query.draftId, version: Number(query.version) }
}
function invalidate(page, error) {
  page.draftFields = null
  page.setData({ ...display(), ready: false, draftError: error })
}
function valid(page) {
  if (page.unloaded) return false
  const { actor, orgId, id, version } = page.assistant
  if (demo && actor === demo.who() && orgId && orgId === getApp().globalData.orgId &&
      id && Number.isSafeInteger(version) && version > 0) return true
  invalidate(page, '草稿链接不完整，或身份、圈子已变更。请返回助手重新打开。')
  return false
}
function load(page) {
  if (!valid(page)) return
  return task(page, async () => {
    const { orgId, ...params } = page.assistant
    try {
      const form = await request('assistant.form', params, { orgId })
      if (!valid(page)) return
      page.draftFields = form.fields
      page.setData({ ...display(form), ready: true, draftError: '' })
    } catch (e) {
      if (valid(page)) invalidate(page, e.message + '。请返回助手重新核对。')
    }
  })
}
function save(page) {
  if (!valid(page) || !page.draftFields || !isCurrent(page)) return
  return task(page, async () => {
    const { orgId, ...params } = page.assistant
    const fields = collect(page.data, page.draftFields)
    const requestId = key()
    try {
      await request('assistant.editDraft', { ...params, fields }, { orgId, requestId })
    } catch (e) {
      if (!valid(page)) return
      if (['STALE', 'DENIED', 'NOT_FOUND'].includes(e.code))
        return invalidate(page, '草稿或成员权限已变更。请返回助手重新核对。')
      if (e.code) throw e
      // 存储可能已成功提交。只核对本次请求，不按同名草稿判断，也不重复写入。
      const { lastTurn } = await request('assistant.conversation', { actor: params.actor }, { orgId })
      if (!lastTurn || lastTurn.requestId !== requestId || lastTurn.action !== 'editDraft' ||
          lastTurn.id !== params.id) throw e
    }
    if (!valid(page) || !isCurrent(page)) return
    page.saved = true
    wx.showToast({ title: '草稿已保存' })
    wx.navigateBack()
  })
}
module.exports = { bind, valid, load, save, dateLabel }
