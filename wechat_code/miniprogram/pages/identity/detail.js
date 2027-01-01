const { request, demo, task, states, types, uploadImage } = require('../../services/api')
const { openService } = require('./navigation')
Page({
  openService,
  data: {
    demo: !!demo,
    method: 'invite',
    inviteCode: '',
    statement: '',
    files: [],
    org: null,
    m: null,
  },
  onLoad(query) {
    if (query.orgId) getApp().globalData.orgId = decodeURIComponent(query.orgId)
  },
  onShow() {
    return task(this, () => this.load())
  },
  onPullDownRefresh() {
    this.onShow()
  },
  async load() {
    const { org, membership: m } = await request('org.detail')
    let pendingReports = 0
    if (demo && m && m.status === 'active' && m.role === 'admin') {
      const reports = await request('report.list', {}, { orgId: org.orgId })
      pendingReports = reports.items.filter((r) => r.status === 'pending').length
    }
    this.setData({
      org,
      pendingReports,
      m: m || null,
      status: m ? states[m.status] : '未加入',
      type: types[org.type],
      area: org.areas.map((x) => x.name).join('、'),
      method: org.methods.includes(this.data.method) ? this.data.method : org.methods[0],
    })
  },
  method(e) {
    this.setData({ method: e.currentTarget.dataset.method })
  },
  input(e) {
    this.setData({ [e.currentTarget.dataset.key]: e.detail.value })
  },
  add() {
    task(this, async () => {
      if (this.data.files.length < 3)
        this.setData({ files: this.data.files.concat(await uploadImage()) })
    })
  },
  remove(e) {
    this.setData({ files: this.data.files.filter((x) => x.fileId !== e.currentTarget.dataset.id) })
  },
  apply() {
    task(this, async () => {
      const { method, statement, inviteCode, files } = this.data
      const payload =
        method === 'invite'
          ? { method, inviteCode: inviteCode.trim() }
          : { method, statement: statement.trim(), fileIds: files.map((x) => x.fileId) }
      if (!(payload.inviteCode || payload.statement)) throw Error('请填写邀请码或申请说明')
      await request('org.apply', payload)
      this.setData({ inviteCode: '', statement: '', files: [] })
      await this.load()
      wx.showToast({ title: this.data.m.status === 'active' ? '已成功加入' : '申请已提交' })
    })
  },
})
