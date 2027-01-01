const { task, key } = require('../../services/api')
const { call, categories, preview } = require('./common')
const files = require('../../services/noticeImages')
const draftEditor = require('./assistantDraft')
const pad = (n) => ('0' + n).slice(-2)
function parts(value) {
  const t = new Date(value)
  return {
    date: [t.getFullYear(), pad(t.getMonth() + 1), pad(t.getDate())].join('-'),
    time: pad(t.getHours()) + ':' + pad(t.getMinutes()),
  }
}
function stamp({ date, time }) {
  const [year, month, day] = date.split('-').map(Number)
  const [h, m] = time.split(':').map(Number)
  return +new Date(year, month - 1, day, h, m)
}
Page({
  preview,
  data: {
    kinds: ['定时活动', '临时求助'],
    kind: 0,
    categories,
    category: 0,
    area: 0,
    areas: [],
    grant: 0,
    title: '',
    description: '',
    venue: '',
    place: '',
    reward: '',
    minimum: '2',
    capacity: '6',
    images: [],
    roles: [],
    requireQualification: false,
    waitlist: true,
    merge: false,
    venueLimit: '',
    minMinutes: '30',
    requires: '',
    provides: '',
    publicSummary: false,
    durations: Array.from({ length: 15 }, (_, i) => i + 1 + ' 天'),
    duration: 0,
    labels: ['报名截止', '开始时间', '结束时间'],
    times: [],
    ready: false,
  },
  onLoad(query) {
    if (query.assistant !== undefined || query.draftId !== undefined) {
      this.assistant = draftEditor.bind(query)
      wx.setNavigationBarTitle({ title: '编辑助手草稿' })
      return this.reload()
    }
    this.orgId = query.orgId || getApp().globalData.orgId
    this.id = query.id || ''
    this.ext = {}
    if (this.id) wx.setNavigationBarTitle({ title: '编辑需求' })
    return this.reload()
  },
  onShow() {
    if (this.assistant) draftEditor.valid(this)
  },
  onUnload() {
    this.unloaded = true
  },
  reload() {
    if (this.assistant) return draftEditor.load(this)
    return task(this, async () => {
      const res = await call('form', this.id ? { id: this.id } : {}, this.orgId)
      const { item: n, areas, orgName, allowMerge } = res
      this.original = n
      this.grants = res.grants
      const t = new Date()
      t.setDate(t.getDate() + 1)
      t.setHours(15, 0, 0, 0)
      const times = [t.getTime() - 3600000, +t, t.getTime() + 7200000].map(parts)
      const edit = n
        ? {
            kind: n.kind === 'event' ? 0 : 1,
            category: categories.indexOf(n.category),
            area: areas.indexOf(n.area),
            title: n.title,
            description: n.description,
            venue: n.venue || '',
            place: n.place,
            reward: n.reward,
            roles: n.roles.map(({ name, minimum, skill }) => ({ name, minimum, skill })),
            minimum: n.minimum || 2,
            capacity: n.capacity || 6,
            images: n.images,
            waitlist: n.waitlist,
            requireQualification: !!n.requireQualification,
            merge: n.merge,
            venueLimit: n.venueLimit || '',
            minMinutes: n.minMinutes || '1',
            requires: n.requires || '',
            provides: n.provides || '',
            publicSummary: n.publicSummary,
            groupOnly: n.groupOnly,
            kindLocked: n.kindLocked,
            linked: n.groupOnly || n.fromHelp,
            duration: n.days - 1,
            locked: n.entries.length > 0,
            times: n.start ? [n.deadline, n.start, n.end].map(parts) : times,
          }
        : {}
      this.setData({
        ready: true,
        editing: !!n,
        orgName,
        areas,
        allowMerge,
        merged: !!(n && n.mergedFrom),
        times,
        today: parts(Date.now()).date,
        agents: ['本人发布', ...res.grants.map((g) => g.label)],
        ...edit,
      })
    })
  },
  input(e) {
    const { key, i, field } = e.currentTarget.dataset
    const value = e.detail.value
    if (key === 'roles' || key === 'times') {
      const rows = this.data[key].slice()
      rows[i] = { ...rows[i], [field]: value }
      if (this.assistant && key === 'times' && field === 'date')
        rows[i].dateLabel = draftEditor.dateLabel(value)
      this.setData({ [key]: rows })
    } else this.setData({ [key]: value })
  },
  pick(e) {
    if (e.currentTarget.dataset.key === 'grant') {
      if (this.assistant) return
      const grant = Number(e.detail.value)
      const g = this.grants[grant - 1]
      const { title, category, kind, scoped } = this.data
      if (!scoped) this.personal = { title, category, kind }
      const fields = g && g.kind
        ? { title: g.title, kind: g.kind === 'help' ? 1 : 0,
            category: this.choseCategory ? category : g.kind === 'help' ? 3 : 0 }
        : this.personal
      this.setData({ ...fields, grant, scoped: !!(g && g.kind) })
      return
    }
    if (e.currentTarget.dataset.key === 'category') this.choseCategory = true
    this.setData({ [e.currentTarget.dataset.key]: Number(e.detail.value) })
  },
  kind(e) {
    if (this.assistant || this.data.locked || this.data.linked || this.data.scoped || this.data.kindLocked) return
    wx.hideKeyboard()
    const kind = Number(e.currentTarget.dataset.i)
    this.setData({
      kind,
      category: this.choseCategory || this.original ? this.data.category : kind ? 3 : 0,
    })
  },
  addRole() {
    const { roles, locked } = this.data
    if (!locked && roles.length < 5)
      this.setData({ roles: roles.concat({ name: '', minimum: this.assistant ? '' : '1', skill: '' }) })
  },
  removeRole(e) {
    if (this.data.locked) return
    const roles = this.data.roles.filter((_, i) => i !== Number(e.currentTarget.dataset.i))
    this.setData({ roles, requireQualification: !!roles.length && this.data.requireQualification })
  },
  addImage() {
    if (this.assistant) return
    return task(this, async () => {
      if (this.data.images.length >= 3) return
      const { path, ext } = await files.choose()
      this.ext[path] = ext
      this.setData({ images: this.data.images.concat(path) })
    })
  },
  removeImage(e) {
    if (!this.data.busy)
      this.setData({
        images: this.data.images.filter((_, i) => i !== Number(e.currentTarget.dataset.i)),
      })
  },
  submit() {
    if (!this.data.ready || this.saved) return
    if (this.assistant) return draftEditor.save(this)
    return task(this, async () => {
      wx.hideKeyboard()
      const d = this.data
      const copied = []
      const old = this.original
      let result
      try {
        const [deadline, start, end] = d.times.map(stamp)
        const images = d.images.map((path) => {
          if (old && old.images.includes(path)) return path
          const saved = files.save(path, this.ext[path], key())
          copied.push(saved)
          return saved
        })
        const draft = {
          kind: d.kind ? 'help' : 'event',
          category: categories[d.category],
          area: d.areas[d.area],
          title: d.title,
          description: d.description,
          venue: d.venue,
          place: d.place,
          reward: d.reward,
          minimum: Number(d.minimum),
          capacity: Number(d.capacity),
          waitlist: d.waitlist,
          requireQualification: !!(!d.kind && d.roles.length && d.requireQualification),
          merge: !d.kind && d.merge && d.allowMerge,
          venueLimit: Number(d.venueLimit),
          minMinutes: Number(d.minMinutes),
          requires: d.requires,
          provides: d.provides,
          publicSummary: d.publicSummary,
          deadline,
          start,
          end,
          days: d.duration + 1,
          roles: d.roles.map((r) => ({ ...r, minimum: Number(r.minimum) })),
          images,
        }
        result = old
          ? await call('update', { id: old.id, version: old.version, draft }, this.orgId)
          : await call(
              'create',
              { draft, grantId: d.grant ? this.grants[d.grant - 1].grantId : '' },
              this.orgId
            )
        if (old) files.removeImages(old.images.filter((path) => !images.includes(path)))
      } catch (e) {
        files.removeImages(copied)
        throw e
      }
      this.saved = true
      wx.showToast({ title: old ? '已保存' : '发布成功' })
      if (old) wx.navigateBack()
      else wx.redirectTo({ url: 'detail?id=' + result.id, fail: () => wx.navigateBack() })
    })
  },
})
