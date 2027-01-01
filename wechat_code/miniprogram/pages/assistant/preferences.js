const { assistantPage, matches } = require('./common')
const { isCurrent } = require('../identity/navigation')
const { confirm } = require('../notice/common')

function current(page, e) {
  const { ready, busy, scope, revision, rows } = page.data
  if (!ready || busy || page.confirming || !isCurrent(page) || !scope.active) return
  const data = e.currentTarget.dataset
  if (!matches(scope) || Number(data.revision) !== revision) {
    page.reload()
    return
  }
  return rows.find(row => row.key === data.key)
}
Page(assistantPage({
  readAction: 'preferences',
  data: { rows: [], duration: '', editing: '', activeCount: 0, lastTurn: null },
  project({ rows }) {
    return { editing: '', activeCount: rows.filter(r => r.enabled).length }
  },
  edit(e) {
    const row = current(this, e)
    if (row) this.setData({ editing: this.data.editing === row.key ? '' : row.key })
  },
  async change(e) {
    const row = current(this, e)
    if (!row) return
    const { command, index } = e.currentTarget.dataset
    const { revision, scope, duration, editing } = this.data
    const remove = command === 'delete'
    const replace = command === 'choose'
    if (replace ? editing !== row.key : !row.saved || (!remove && command !== 'toggle')) return
    const opt = row.options[replace ? Number(index) : row.index]
    if (!remove && !opt) return
    if (replace && row.enabled && row.index === Number(index)) return
    const enabled = replace || !row.enabled
    const label = replace ? row.name + ' · ' + opt.text : row.label
    const title = remove ? '删除这项偏好？' : !enabled ? '停用这项偏好？' :
      !replace ? '启用这项偏好？' : row.saved ? '更新并启用？' : '记住这项偏好？'
    const lines = [scope.orgName + ' · ' + scope.userName, label]
    if (remove) lines.push('从本机删除，今后不再用于推荐。')
    else {
      lines.push(enabled ? row.hint : '停止使用，仍可在这里重新启用。')
      lines.push(duration + '。')
    }
    if (row.enabled) lines.push('依赖原偏好的任务将暂停，已独立确认的条件不变。')
    const turn = this.turn
    this.confirming = true
    try {
      if (!await confirm(title, lines.join('\n'))) return
    } catch (error) {
      if (isCurrent(this)) wx.showToast({ title: '未能确认，操作已中止', icon: 'none' })
      return
    } finally { this.confirming = false }
    if (turn !== this.turn || !current(this, e)) return
    const payload = { revision, key: row.key, confirmed: true }
    if (!remove) Object.assign(payload, { value: opt.value, enabled })
    const id = await this.act(remove ? 'prefDelete' : 'prefSave', payload)
    if (id && matches(scope) && isCurrent(this)) wx.showToast({
      title: remove ? '已删除偏好' : enabled ? '已启用偏好' : '已停用偏好', icon: 'success',
    })
  },
}))
