const { assistantPage, matches, visitOriginal } = require('./common')
const { isCurrent } = require('../identity/navigation')
const { confirm } = require('../notice/common')

const samples = [
  ['找活动', '周末想打羽球，先看看'],
  ['写草稿', '帮我发布篮球活动，周日下午3点到5点，至少十人，最多十四人'],
  ['临时求助', '帮我借辆推车，两天内都行'],
  ['问规则', '我的候补还有多久失效'],
  ['查日程', '看看我这周的日程'],
  ['报名', '找能报名的羽球活动'],
  ['合办', '帮我分析合办机会'],
  ['托管', '帮我托管活动'],
  ['周期任务', '以后每周六下午帮我留意东区篮球活动'],
  ['复盘', '我的活动复盘'],
]
const intents = { publish: '我来组织', find: '我想参加', help: '临时求助', rules: '查询规则', schedule: '我的日程' }
function top() { wx.pageScrollTo({ scrollTop: 0, duration: 0 }) }
function valid(page, event) {
  const { scope, busy, revision } = page.data
  if (!isCurrent(page) || busy || page.confirming || !scope || !scope.active) return false
  if (matches(scope) && Number(event.currentTarget.dataset.revision) === revision) return true
  wx.showToast({ title: '内容已更新，请重新核对', icon: 'none' })
  page.reload()
  return false
}
function destination(page, url) {
  if (page.opening) return
  page.opening = true
  wx.navigateTo({ url, complete: () => { page.opening = false } })
}

Page(assistantPage({
  readAction: 'conversation',
  data: {
    input: '', hasInput: false, fresh: false, history: [], expanded: false, message: '',
    outside: false, view: null, draft: null, taskCount: 0, lastTurn: null, choices: [],
    samples: samples.map(([label, text]) => ({ label, text })),
  },
  project({ session, revision }, query, changed) {
    const turns = session ? session.turns : []
    const preview = session && session.preview
    const reset = changed || revision !== this.data.revision
    const outside = !reset && !!preview && this.data.outside
    return {
      message: turns[turns.length - 1] || '', history: turns.slice(0, -1),
      expanded: !reset && this.data.expanded, outside,
      view: preview ? (outside ? preview.outside : preview.member) : null,
      choices: session && session.intent === 'clarify' ?
        Object.keys(intents).slice(0, /组织/.test(session.questions[0]) ? 2 : 5)
          .map(id => ({ id, label: intents[id] })) : [],
      ...(changed ? { input: '', hasInput: false, fresh: false } : {}),
    }
  },
  inputText(e) {
    const input = e.detail.value
    this.setData({ input, hasInput: !!input.trim() })
  },
  fill(e) {
    if (!valid(this, e)) return
    const sample = samples[e.currentTarget.dataset.index]
    if (sample) this.setData({ input: sample[1], hasInput: true })
  },
  newTopic(e) {
    if (!valid(this, e)) return
    this.setData({ fresh: !this.data.fresh })
    top()
  },
  toggleHistory() { this.setData({ expanded: !this.data.expanded }) },
  send(e) {
    if (!valid(this, e)) return
    const { input, revision, fresh } = this.data
    const intent = e.currentTarget.dataset.intent
    if (intent && !this.data.choices.some(choice => choice.id === intent)) return
    const text = intent ? intents[intent] : input.trim()
    if (!text) return
    return this.commit('ask', { text, revision, fresh, intent: intent || '', zone: 'Asia/Shanghai' })
  },
  async commit(op, payload) {
    const id = await this.act(op, payload)
    if (id) top()
    return id
  },
  choose(e) {
    if (!valid(this, e)) return
    const targetId = e.currentTarget.dataset.id
    const { session, revision } = this.data
    if (session && session.items.some(it => it.selectable && it.id === targetId))
      return this.commit('select', { targetId, revision })
  },
  visit(e) {
    if (!valid(this, e)) return
    const { session } = this.data
    const { list, index } = e.currentTarget.dataset
    if (!session || !['items', 'links'].includes(list)) return
    const entry = session[list][index]
    if (entry) return visitOriginal(this, entry.url)
  },
  async prepare(e) {
    if (!valid(this, e)) return
    const { session, revision } = this.data
    const { op, id: targetId = '' } = e.currentTarget.dataset
    if (!session || (op === 'publish' ? !session.canPublish :
      !session.items.some(it => it.id === targetId && it.operations.some(a => a.op === op)))) return
    const id = await this.act('prepare', { op, targetId, revision })
    if (id && this.data.order && this.data.order.id === id) return this.open('review', id)
  },
  startDraft(e) {
    if (!valid(this, e) || !this.data.session.canDraft) return
    const { session } = this.data
    const input = '帮我组织' + (session.keyword || '一场') + '活动'
    this.setData({ fresh: true, input, hasInput: true })
    top()
  },
  changeView(e) {
    if (!valid(this, e)) return
    const { session } = this.data
    if (!session || !session.preview) return
    const outside = e.currentTarget.dataset.view === 'outside'
    this.setData({ outside, view: outside ? session.preview.outside : session.preview.member })
  },
  async draftAction(e) {
    if (!valid(this, e)) return
    const { draft, scope } = this.data
    const { op, id, version } = e.currentTarget.dataset
    if (!draft || draft.id !== id || draft.version !== Number(version)) return this.reload()
    const ref = { id, version: draft.version }
    if (op === 'edit') {
      return destination(this, '../notice/edit?assistant=1&draftId=' + encodeURIComponent(id) +
        '&version=' + ref.version + '&orgId=' + encodeURIComponent(scope.orgId))
    }
    if (op === 'discard') {
      this.confirming = true
      let accepted
      try {
        accepted = await confirm('放弃这份草稿？', draft.label + '将从本机删除，无法恢复。已有活动、报名和任务不受影响。')
      } finally { this.confirming = false }
      if (!accepted || !valid(this, e) || this.data.draft !== draft) return
    } else if (op !== 'resumeDraft') return
    return this.commit(op, ref)
  },
}))
