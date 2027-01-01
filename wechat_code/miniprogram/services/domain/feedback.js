// 拒绝按活动对生效，原因只影响本圈本人的候选排序，不影响合办门槛或报名资格。
const { check } = require('./mergeMatch')
const reasons = {
  '': '暂不填写', time: '时间不合适', place: '场地或距离不合适', resource: '资源不匹配',
  topic: '活动主题不合适', other: '其他',
}

function blocked(s, list) {
  if (list.length < 2) return false
  const ids = new Set(list.map((n) => n.id))
  const overlaps = (m) => m.orgId === list[0].orgId && m.state === 'rejected' &&
    (m.sources || []).filter((x) => ids.has(x.noticeId)).length >= 2
  return (s.merges || []).some(overlaps) || (s.supports || []).some(overlaps)
}

function record(ctx, m, code) {
  if (code == null || code === '') return
  check(typeof code === 'string' && Object.prototype.hasOwnProperty.call(reasons, code),
    '请选择有效的拒绝原因')
  m.feedback = { userId: ctx.userId, code }
}

function weights(s, orgId, userId) {
  const w = { time: 1, place: 1, resource: 1, topic: 1 }
  // 一条反馈增加 0.25 倍权重，单项最多两倍。未选原因和“其他”不改变权重。
  for (const rows of [s.merges || [], s.supports || []]) {
    for (const m of rows) {
      const f = m.feedback
      if (m.orgId !== orgId || m.state !== 'rejected' || !f || f.userId !== userId) continue
      if (Object.prototype.hasOwnProperty.call(w, f.code))
        w[f.code] = Math.min(2, w[f.code] + 0.25)
    }
  }
  return w
}

// 精确匹配的地点、类别得分相同，只对其余三项增权。保留原始匹配分和其他记录的顺序。
function orderPending(rows, w) {
  const labels = { time: '时间', resource: '资源', topic: '主题' }
  const focus = Object.keys(labels).filter((key) => w[key] > 1)
  if (!focus.length) return { rows, orderHint: '' }
  const pending = (r) => r.state === 'pending' && r.myConsent === 'pending' &&
    r.recommendation && r.recommendation.parts
  const priority = ({ recommendation: r }) => r.score + (w.time - 1) * r.parts.time +
    (w.resource - 1) * r.parts.complement + (w.topic - 1) * r.parts.content
  const sorted = rows.filter(pending).sort((a, b) => priority(b) - priority(a))
  let index = 0
  return {
    rows: rows.map((r) => pending(r) ? sorted[index++] : r),
    orderHint: '根据你的反馈，排序更看重' + focus.map((k) => labels[k]).join('、') + '。匹配分保持不变。',
  }
}

module.exports = { blocked, record, weights, orderPending, reasons }
