const { request, demo, showError, key } = require('../../services/api')
const { isCurrent } = require('../identity/navigation')

function current() {
  return { userId: demo && demo.who(), orgId: getApp().globalData.orgId }
}
function matches(scope) {
  const who = current()
  return !!scope && scope.userId === who.userId && scope.orgId === who.orgId
}
function assistantPage({ data, project, readAction = 'snapshot', ...methods }) {
  const initial = {
    ready: false, busy: false, scope: null, tasks: [], grants: [], logs: [], intents: [],
    halted: false, revision: 0, errorText: '', session: null, orders: [], order: null, hosts: [],
    repeats: [], preferenceCount: 0, ...data,
  }
  return {
    ...methods,
    data: initial,
    onLoad(query) {
      this.query = query || {}
      this.turn = 0
    },
    onShow() { return this.reload() },
    onPullDownRefresh() { return this.reload() },
    onUnload() { this.unloaded = true; this.turn++ },
    reload() { return this.syncPage() },
    act(op, payload) {
      if (this.unloaded || !isCurrent(this) || this.data.busy || !this.data.ready || !this.data.scope.active)
        return Promise.resolve('')
      if (!matches(this.data.scope)) return this.reload()
      return this.syncPage(op, payload)
    },
    async syncPage(op, payload) {
      const turn = ++this.turn
      const { orgId, userId: actor } = current()
      const requestId = op ? key() : undefined
      const call = (method, args) => request('assistant.' + method, { ...args, actor }, { orgId, requestId })
      const stale = () => turn !== this.turn || !matches({ orgId, userId: actor })
      if (this.data.scope && !matches(this.data.scope)) {
        this.query = {}
        this.setData(initial)
      }
      this.setData({ busy: true })
      let changed = '', error
      try {
        if (!demo) throw Error('智能助手仅在本地演示模式开放')
        if (op) {
          try {
            changed = (await call(op, payload)).id
          } catch (e) { error = e }
        }
        if (stale()) return ''
        const snapshot = await call(readAction, readAction === 'review' ? { id: this.query.id || '' } : {})
        if (stale()) return ''
        if (!snapshot.scope.active) {
          this.setData({ ...initial, ...snapshot, ready: true })
          return ''
        }
        // 存储可能已经提交。只认本次请求的操作记录，不能凭同名目标推断成功。
        if (error) {
          const receipt = (snapshot.logs || []).concat(snapshot.lastTurn || [])
            .find(l => l.requestId === requestId && l.action === op)
          if (receipt) {
            changed = receipt.taskId || receipt.id || 'success'
            error = null
          }
        }
        const view = project.call(this, snapshot, this.query, changed)
        this.setData({ ...snapshot, ...view, ready: true, errorText: '' })
        if (error) showError(error)
        return changed
      } catch (e) {
        if (!stale()) this.setData({ ...initial, errorText: e.message || '暂时无法加载，请重新核对' })
        return ''
      } finally {
        if (turn === this.turn) {
          if (stale()) {
            this.query = {}
            this.setData(initial)
          } else this.setData({ busy: false })
          wx.stopPullDownRefresh()
        }
      }
    },
    go(e) {
      const { page, id } = e.currentTarget.dataset
      return this.open(page, id)
    },
    open(page, id) {
      const { scope, busy } = this.data
      if (busy || this.opening || !isCurrent(this)) return
      if (!matches(scope)) return this.reload()
      let url
      if (page === 'join' && !scope.active && !scope.blocked) {
        url = '../identity/detail?orgId=' + encodeURIComponent(scope.orgId)
      } else if (scope.active && ['index', 'chat', 'tasks', 'detail', 'grants', 'logs', 'review', 'hosting',
        'preferences', 'repeat'].includes(page)) {
        url = './' + page + (id ? '?id=' + encodeURIComponent(id) : '')
      } else return
      this.opening = true
      const complete = () => { this.opening = false }
      const pages = getCurrentPages()
      // 从授权或记录回看同一任务时，复用栈内详情，保留原筛选与滚动位置。
      if (page === 'detail') {
        for (let i = pages.length - 2; i >= 0; i--) {
          const prev = pages[i]
          if (prev.route === 'pages/assistant/detail' && prev.query && prev.query.id === id)
            return wx.navigateBack({ delta: pages.length - i - 1, complete })
        }
      }
      const method = pages.length >= 10 ? 'redirectTo' : 'navigateTo'
      wx[method]({ url, complete })
    },
  }
}
function visitOriginal(page, url) {
  if (url === './repeat' || url === './preferences') return page.open(url.slice(2))
  if (url === './repeat?id=new') return page.open('repeat', 'new')
  if (url === './hosting') return page.open('hosting')
  if (page.opening || page.data.busy || !isCurrent(page)) return
  if (!matches(page.data.scope)) return page.reload()
  if (!page.data.scope.active || !/^\.\.\/(notice\/(index|detail)|merge\/(index|detail)|(positions|record)\/index|identity\/(rules|detail))(\?|$)/.test(url)) return
  page.opening = true
  const method = getCurrentPages().length >= 10 ? 'redirectTo' : 'navigateTo'
  wx[method]({ url, complete: () => { page.opening = false } })
}
module.exports = { assistantPage, matches, visitOriginal }
