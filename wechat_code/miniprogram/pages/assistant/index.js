const { assistantPage } = require('./common')
const { confirm } = require('../notice/common')

// 只提供固定样例。自由输入仅保存原话，不根据关键词选择意图或填入活动参数。
const examples = {
  find: '帮我找周六下午的篮球活动，只看不报名。',
  publish: '帮我组织周六下午的篮球活动，至少 10 人，最多 14 人。',
  host: '帮我留意周六篮球活动的人数变化。',
  report: '我想看看周六篮球活动结束后的复盘。',
}

function conversation(thread) {
  const can = {}
  if (thread) for (const op of thread.actions) can[op] = true
  return { thread: thread || null, can }
}
function top() {
  if (wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 0 })
}

Page(assistantPage({
  data: {
    draft: '', hasGoal: false, quick: null, choices: [], recent: [],
    thread: null, can: {}, opened: false,
  },
  project(snapshot, query, changedId) {
    const { tasks, intents, repeats = [] } = snapshot
    const active = repeats.filter(t => t.status === 'active')
    const { opened, thread } = this.data
    const id = changedId || (opened ? thread && thread.id : query.id)
    const choices = intents.map(item => ({
      ...item,
      stageLabel: '阶段' + '〇一二三四五六七八'[item.stage],
    }))
    return {
      opened: true, choices, recent: tasks.slice(0, 3),
      running: active.length,
      alertTask: active.filter(t => t.attention).sort((a, b) => b.attentionAt - a.attentionAt)[0] || null,
      ...conversation(tasks.find(item => item.id === id)),
    }
  },
  inputGoal(e) {
    const draft = e.detail.value
    this.setData({ draft, hasGoal: !!draft.trim() })
  },
  pickQuick(e) {
    const id = e.currentTarget.dataset.intent
    const quick = this.data.choices.find(item => item.id === id)
    this.setData({ quick: this.data.quick && this.data.quick.id === id ? null : quick || null })
  },
  saveGoal() {
    const { draft, quick } = this.data
    return this.start(draft.trim(), quick ? quick.id : '', true)
  },
  sample() {
    const intent = this.data.quick ? this.data.quick.id : 'publish'
    return this.start(examples[intent], intent, false)
  },
  async start(goal, intent, clear) {
    if (!goal || this.data.busy || this.data.thread || !this.data.ready || !this.data.scope.active) return
    const id = await this.act('create', { goal, intent })
    if (id) {
      this.setData({ quick: null, ...(clear ? { draft: '', hasGoal: false } : {}) })
      top()
    }
  },
  home() {
    this.setData({ ...conversation(null), quick: null })
    top()
  },
  async continueTask(e) {
    if (this.data.busy) return
    const { id } = e.currentTarget.dataset
    // 首页停留期间任务或授权可能已过期，先读取最新会话再展示可用按钮。
    await this.reload()
    const task = this.data.tasks.find(item => item.id === id)
    if (!task) return
    this.setData(conversation(task))
    top()
  },
  async command(e) {
    const { op, id, version, intent } = e.currentTarget.dataset
    const { thread, can, busy, scope } = this.data
    if (busy || this.confirming) return
    // 保留卡片自身的标识和版本。延迟点击不得套用刚刷新的授权或另一项任务。
    if (!thread || id !== thread.id || Number(version) !== thread.version || !can[op]) {
      wx.showToast({ title: '卡片已更新，请重新核对', icon: 'none' })
      return this.reload()
    }
    const payload = { id, version: Number(version) }
    if (op === 'choose') payload.intent = intent
    if (op === 'cancel') {
      this.confirming = true
      try {
        const accepted = await confirm('取消这项任务？',
          thread.goal + '\n\n将停止后续模拟并保留执行记录。取消后不能恢复，不影响已有活动。')
        if (!accepted || this.data.scope !== scope || this.data.thread !== thread) return
      } finally {
        this.confirming = false
      }
    }
    return this.act(op, payload)
  },
}))
