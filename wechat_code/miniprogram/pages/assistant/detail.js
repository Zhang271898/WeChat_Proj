const { assistantPage } = require('./common')
const { confirm } = require('../notice/common')

function editor(task, editing) {
  return {
    editing,
    editGoal: editing ? task.goal : '',
    editIntent: editing ? task.intent : '',
  }
}

Page(assistantPage({
  data: { task: null, history: [], can: {}, ...editor(null, false) },
  project({ tasks, logs }, query) {
    const task = tasks.find((item) => item.id === query.id) || null
    const history = task ? logs.filter((l) => l.taskId === task.id).reverse() : []
    const can = {}
    if (task) for (const op of task.actions) can[op] = true
    const previous = this.data.task
    // 刷新同一版本保留未提交的输入，版本变化时重新展示当前任务的内容。
    const keep = task && previous && task.id === previous.id && task.version === previous.version
    return { task, history, can, ...(keep ? {} : editor(task, !!task && task.status === 'missing')) }
  },
  edit() {
    const { task, can, editing, busy } = this.data
    if (!busy && can.choose) this.setData(editor(task, !editing))
  },
  inputGoal(e) {
    if (this.data.editing) this.setData({ editGoal: e.detail.value })
  },
  pickIntent(e) {
    if (this.data.editing) this.setData({ editIntent: e.currentTarget.dataset.intent })
  },
  currentCard(e, op) {
    const { task, can } = this.data
    const { id, version } = e.currentTarget.dataset
    return task && id === task.id && Number(version) === task.version && can[op]
  },
  saveGoal(e) {
    const { editGoal, editIntent, task, busy, editing } = this.data
    if (busy || !editing) return
    if (!this.currentCard(e, 'choose')) return this.reload()
    const goal = editGoal.trim()
    if (!goal || !editIntent) return wx.showToast({ title: '请填写目标并选择意图', icon: 'none' })
    if (goal === task.goal && editIntent === task.intent) return this.edit()
    return this.act('choose', { id: task.id, version: task.version, goal, intent: editIntent })
  },
  async perform(e) {
    const { task, busy, scope, editing } = this.data
    const { op } = e.currentTarget.dataset
    if (busy || this.confirming) return
    if (!this.currentCard(e, op) || (editing && op === 'confirm')) {
      wx.showToast({ title: '卡片已更新，请重新核对', icon: 'none' })
      return this.reload()
    }
    if (op === 'cancel') {
      this.confirming = true
      try {
        const accepted = await confirm('取消这项任务？',
          task.goal + '\n\n将停止后续模拟并保留执行记录。取消后不能恢复，不影响已有活动。')
        if (!accepted || this.data.scope !== scope) return
      } finally {
        this.confirming = false
      }
    }
    return this.act(op, { id: task.id, version: task.version })
  },
}))
