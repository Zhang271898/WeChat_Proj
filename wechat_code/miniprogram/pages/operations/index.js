const { demo, request, task, types, date } = require('../../services/api')
const { templates } = require('../../services/domain/operations')
const { confirm } = require('../notice/common')

const summary = (r) => r.name + ' · 候补邀请 ' + r.inviteMinutes + ' 分钟。' +
  (r.confirmRelease ? '报名截止未确认释放名额。' : '未确认名额保留至开场。') +
  (r.allowMerge ? '允许合办建议。' : '不开启合办建议。')
const empty = {
  item: null, name: '', area: '', typeIndex: 0, initial: summary(templates[0]),
  tab: 0, account: '', templateIndex: 0, preview: null, reviewerIds: [], verifierIds: [],
}
const selectedMembers = (members, verifierIds, reviewerIds) => members.map((m) => ({
  ...m, verifier: verifierIds.includes(m.userId), reviewer: reviewerIds.includes(m.userId),
}))
Page({
  data: {
    ...empty, creating: false, tabs: ['规则模板', '名单入圈', '管理员'],
    types: templates.map((t) => types[t.type]),
    choices: ['沿用现有设置', ...templates.map((t) => t.name)],
  },
  onLoad(query) {
    this.orgId = query.orgId || getApp().globalData.orgId
    this.setData({ creating: query.mode === 'create' })
  },
  onShow() {
    return task(this, async () => {
      if (!demo) throw Error('圈子运营仅支持本地演示')
      if (demo.who() !== this.user) this.setData(empty)
      this.user = demo.who()
      if (!this.data.creating) await this.load()
    })
  },
  onPullDownRefresh() {
    return this.onShow()
  },
  async call(action, payload) {
    const checkUser = () => {
      if (!demo || this.user !== demo.who()) {
        this.setData(empty)
        throw Error('演示身份已切换，请刷新后重试')
      }
    }
    checkUser()
    try {
      const result = await request('operations.' + action, payload, { orgId: this.orgId })
      checkUser()
      return result
    } catch (e) {
      if (['DENIED', 'NOT_FOUND', 'ORG_REQUIRED'].includes(e.code)) this.setData(empty)
      if (e.code === 'STALE' && !this.data.creating && action !== 'detail') await this.load()
      throw e
    }
  },
  async load() {
    const item = await this.call('detail')
    if (!item.admin) {
      if (item.invite) item.invite.until = date(item.invite.expiresAt)
      this.setData({ ...empty, item })
      return
    }
    const { members, rule } = item
    const reviewerIds = members.filter((m) => m.role === 'admin' && rule.reviewerIds.includes(m.userId))
      .map((m) => m.userId)
    const verifierIds = members.filter((m) => rule.verifierIds.includes(m.userId)).map((m) => m.userId)
    item.summary = summary(rule)
    item.members = selectedMembers(members, verifierIds, reviewerIds)
    item.candidates = members.filter((m) => m.role !== 'admin')
    item.invites = item.invites.map((x) => ({ ...x, until: date(x.expiresAt) }))
    this.setData({ ...empty, item, tab: this.data.tab, reviewerIds, verifierIds })
  },
  tab(e) {
    if (!this.data.busy) this.setData({ tab: Number(e.currentTarget.dataset.i) })
  },
  input(e) {
    if (this.data.busy) return
    const key = e.currentTarget.dataset.key
    const value = e.detail.value
    if (key === 'typeIndex') {
      this.setData({ typeIndex: Number(value), initial: summary(templates[value]) })
    } else if (key === 'templateIndex') {
      this.setData({ templateIndex: Number(value), preview: null })
    } else if (key === 'verifierIds' || key === 'reviewerIds') {
      const { item, verifierIds, reviewerIds } = { ...this.data, [key]: value }
      const members = selectedMembers(item.members, verifierIds, reviewerIds)
      this.setData({ item: { ...item, members }, verifierIds, reviewerIds, preview: null })
    } else this.setData({ [key]: value })
  },
  create() {
    return task(this, async () => {
      const { name, area, typeIndex, initial } = this.data
      if (!name.trim() || !area.trim()) throw Error('请填写圈名和服务区域')
      if (!await confirm('创建本地演示圈子？', name.trim() + ' · ' + area.trim() + '。' + initial)) return
      const { orgId } = await this.call('create', { name, area, type: templates[typeIndex].type })
      getApp().globalData.orgId = orgId
      wx.redirectTo({ url: '../identity/detail?orgId=' + encodeURIComponent(orgId) })
    })
  },
  preview() {
    return task(this, async () => {
      const { item, templateIndex, reviewerIds, verifierIds } = this.data
      const template = templateIndex ? templates[templateIndex - 1].type : 'current'
      const result = await this.call('preview', { version: item.version, template, reviewerIds, verifierIds })
      const names = (ids) => item.members.filter((m) => ids.includes(m.userId)).map((m) => m.name).join('、')
      this.setData({ preview: {
        id: result.previewId, summary: summary(result.rule), until: date(result.expiresAt),
        reviewers: names(result.rule.reviewerIds), verifiers: names(result.rule.verifierIds),
      } })
    })
  },
  activate() {
    return task(this, async () => {
      const { preview, item } = this.data
      if (!preview || !await confirm('启用新版规则？', '新活动将采用预览设置。已发布的活动继续使用原版本。')) return
      await this.call('activate', { previewId: preview.id, version: item.version })
      await this.load()
      wx.showToast({ title: '已启用新版本' })
    })
  },
  authorize() {
    return task(this, async () => {
      const userId = this.data.account.trim()
      if (!userId) throw Error('请填写账号编号')
      if (!await confirm('授权入圈？', '仅允许账号 ' + userId + ' 在七天内本人确认加入。')) return
      await this.call('authorize', { userId })
      await this.load()
      wx.showToast({ title: '等待本人确认' })
    })
  },
  revoke(e) {
    return task(this, async () => {
      if (!await confirm('撤回授权？', '撤回后对方不能再凭本次授权入圈。')) return
      await this.call('revoke', { id: e.currentTarget.dataset.id })
      await this.load()
    })
  },
  accept() {
    return task(this, async () => {
      const { name, invite } = this.data.item
      if (!invite || !await confirm('确认加入？', '将以当前演示账号加入“' + name + '”。')) return
      await this.call('accept', { id: invite.id })
      await this.load()
      wx.showToast({ title: '已加入圈子' })
    })
  },
  changeAdmin(e) {
    return task(this, async () => {
      const { action, user } = e.currentTarget.dataset
      const { candidates, version } = this.data.item
      const selected = candidates.find((m) => m.userId === user)
      if (!selected || !['handover', 'appoint'].includes(action)) return
      const transfer = action === 'handover'
      if (!await confirm(transfer ? '交接管理员权限？' : '增设管理员？',
        selected.name + '（' + user + '）将获得本圈管理权限。' +
        (transfer ? '你将转为普通成员，你发出的未确认名单授权将撤回，复核配置将生成新版。'
          : '你仍保留管理员权限。'))) return
      await this.call(action, { userId: user, memberVersion: selected.version, version })
      await this.load()
      wx.showToast({ title: transfer ? '已完成交接' : '已增设管理员' })
    })
  },
})
