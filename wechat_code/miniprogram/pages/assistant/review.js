const { assistantPage, matches, visitOriginal } = require('./common')
const { isCurrent } = require('../identity/navigation')
const { confirm } = require('../notice/common')

const modes = [
  { id: 'formal', name: '只接受正式报名', hint: '名额不足时停止，不转候补' },
  { id: 'waiting', name: '只登记候补', hint: '有正式名额时也不直接报名' },
  { id: 'either', name: '正式或候补均可', hint: '按核对时的名额办理，有变化先停下' },
]
function active(page, e) {
  const { order, busy, scope } = page.data
  const { id, version } = e.currentTarget.dataset
  if (busy || !order || page.confirming || !isCurrent(page)) return
  if (order.id === id && order.version === Number(version) && matches(scope)) return { id, version: order.version }
  page.reload()
}
Page(assistantPage({
  readAction: 'review',
  data: { choices: {}, info: null, modes, submitText: '', sourceVersion: 0, lastTurn: null },
  project({ order, choices }) {
    let submitText = '确认' + order.label
    if (order.op === 'join') {
      submitText = { formal: '确认正式报名', waiting: '确认登记候补', either: '确认按名额办理' }[choices.expected] || '请选择报名方式'
    }
    return { submitText }
  },
  change(e) {
    const ref = active(this, e)
    const { order, choices, info } = this.data
    if (!ref || order.status !== 'ready' || order.op !== 'join') return
    const { expected = '', role = '', qualified = false } = choices
    const patch = { ...ref, expected, role, qualified }
    const { field, value } = e.currentTarget.dataset
    if (field === 'expected' && !choices.fixed && modes.some(m => m.id === value)) patch.expected = value
    else if (field === 'role' && !choices.fixedRole && info.roles.includes(value)) patch.role = value
    else if (field === 'qualified' && info.needsSkill) patch.qualified = !qualified
    else return
    return this.act('configure', patch)
  },
  async submit(e) {
    const ref = active(this, e)
    if (!ref || this.data.order.status !== 'ready' || this.data.info.block) return
    await this.act('commit', { ...ref, confirmed: true })
    if (isCurrent(this)) wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },
  async dismiss(e) {
    const ref = active(this, e)
    if (!ref) return
    const pending = this.data.order.status === 'pending'
    if (pending) {
      this.confirming = true
      let ok
      try {
        ok = await confirm('已在原页面核对结果？', '关闭后不会再次执行。已提交的操作不会撤销，对应发布草稿将归档。')
      } finally { this.confirming = false }
      if (!ok || !active(this, e)) return
    }
    const done = await this.act('dismiss', { ...ref, checked: pending })
    if (done && isCurrent(this) && getCurrentPages().length > 1) wx.navigateBack()
  },
  visit(e) {
    if (!active(this, e)) return
    const link = this.data.info.links[e.currentTarget.dataset.index]
    if (link) visitOriginal(this, link.url)
  },
  back() {
    if (!isCurrent(this) || this.data.busy) return
    if (getCurrentPages().length > 1) wx.navigateBack()
    else this.open('chat')
  },
}))
