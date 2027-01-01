const { assistantPage } = require('./common')

const groups = ['待我处理', '执行或监测中', '已暂停', '已结束']

Page(assistantPage({
  data: { groups, selected: -1, counts: [0, 0, 0, 0] },
  project({ tasks }) {
    const counts = groups.map(() => 0)
    for (const task of tasks) counts[task.group]++
    // 从详情返回时跟随刚处理的那一项，让用户看到它进入了哪个分类。
    const recent = tasks.find((task) => task.id === this.openedId)
    this.openedId = ''
    let selected = recent ? recent.group : this.data.selected
    if (selected < 0) selected = tasks.length ? tasks[0].group : 0
    return { counts, selected }
  },
  filter(e) {
    const selected = Number(e.currentTarget.dataset.group)
    if (!this.data.busy && groups[selected]) this.setData({ selected })
  },
  openTask(e) {
    if (this.data.busy) return
    this.openedId = e.currentTarget.dataset.id
    return this.open('detail', this.openedId)
  },
}))
