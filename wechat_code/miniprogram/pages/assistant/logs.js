const { assistantPage } = require('./common')

function filter(logs, choices, selected) {
  const filterId = choices[selected].id
  const visibleCount = filterId ? logs.filter((log) => log.taskId === filterId).length : logs.length
  return { selected, filterId, visibleCount }
}

Page(assistantPage({
  data: { choices: [], selected: 0, filterId: '', visibleCount: 0 },
  project({ tasks, logs }, query) {
    const choices = [{ id: '', label: '全部任务' }]
    for (const t of tasks) {
      choices.push({ id: t.id, label: t.goal + ' · ' + t.statusLabel + ' · ' + t.id.slice(-4) })
    }
    // 更新后任务顺序可能变化，恢复筛选时只核对本人当前圈子的任务编号。
    const id = this.data.choices.length ? this.data.filterId : query.id
    const selected = Math.max(0, choices.findIndex((c) => c.id === id))
    return { choices, ...filter(logs, choices, selected) }
  },
  selectTask(e) {
    const { choices, logs, busy, scope } = this.data
    const selected = Number(e.detail.value)
    if (!busy && scope && scope.active && choices[selected]) this.setData(filter(logs, choices, selected))
  },
}))
