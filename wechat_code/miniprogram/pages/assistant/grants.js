const { assistantPage } = require('./common')
const { confirm } = require('../notice/common')

Page(assistantPage({
  data: { activeCount: 0 },
  project({ grants, hosts = [], repeats = [] }, query) {
    // 从任务详情进入时先展示对应授权，其余有效授权排在历史记录前。
    const rank = (g) => g.taskId === query.id ? 0 : g.status === 'active' ? 1 : 2
    return {
      activeCount: grants.filter((g) => g.status === 'active').length + hosts.concat(repeats).filter(t => t.authorized).length,
      grants: grants.map(g => ({ ...g, shortId: g.taskId.slice(-4) })).sort((a, b) => rank(a) - rank(b)),
    }
  },
  async confirmAction(title, message, op, payload) {
    const { scope, busy } = this.data
    if (busy || this.confirming || !scope || !scope.active) return
    this.confirming = true
    try {
      // 确认框打开期间发生刷新或身份切换时，放弃原页面上的确认。
      if (await confirm(title, message) && this.data.scope === scope) {
        await this.act(op, payload)
      }
    } finally {
      this.confirming = false
    }
  },
  revoke(e) {
    const { id, version } = e.currentTarget.dataset
    const grant = this.data.grants.find((g) => g.id === id && g.version === Number(version))
    if (!grant || grant.status !== 'active') return this.reload()
    return this.confirmAction('撤销这项授权？',
      '受影响任务（1 项）\n' + grant.goal + ' · ' + grant.shortId + '\n\n将停止“' + grant.actionLabel +
      '”的后续步骤。已完成的模拟记录会保留，继续此任务需重新授权。',
      'revoke', { grantId: id, version: grant.version })
  },
  toggleHalt() {
    const { scope, halted, revision } = this.data
    if (!scope) return
    return this.confirmAction(halted ? '解除全部暂停？' : '暂停全部自动执行？',
      scope.userName + ' · ' + scope.orgName + '\n' + (halted
        ? '仅解除本圈的统一暂停。已暂停的任务仍需在详情中逐项恢复。'
        : '暂停你在本圈的所有自动执行，保留原有授权和记录。其他圈子不受影响。'),
      halted ? 'unhalt' : 'halt', { revision })
  },
}))
