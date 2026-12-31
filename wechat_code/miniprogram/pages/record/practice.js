// 独立练习使用实际业务接口，仅在本页内存中运行，不读写演示用户的存档和消息。
const { createState } = require('../../services/domain/seed')
const { run } = require('../../services/domain/identity')
const { extensions } = require('../../services/domain/records')
const { key } = require('../../services/api')
function practice() {
  const orgId = 'org01',
    now = Date.now()
  let state = createState('reviewer', now)
  state.members.push({ orgId, userId: 'student', status: 'active', role: 'member' })
  state.profiles = [{ userId: 'student', name: '小禾' }]
  state.notices = []
  state.fulfillments = []
  const examples = [
    ['图书馆整理志愿活动', '活动招募', 'absent'],
    ['校园开放日引导', '活动招募', 'present'],
    ['英语口语练习', '学习组队', 'present'],
  ]
  examples.forEach(([title, category, result], i) => {
    const eventId = 'practice-' + i
    const closedAt = now - (i + 1) * 86400000
    state.fulfillments.push({
      orgId,
      userId: 'student',
      role: 'member',
      eventId,
      category,
      title,
      result,
      closedAt,
    })
    state.notices.push({
      id: eventId,
      orgId,
      title,
      ownerId: 'host',
      authorId: 'host',
      ruleVersion: 1,
      start: closedAt - 3600000,
      closedAt,
      version: 1,
      place: i === 2 ? '自习室' : '图书馆',
      entries: [{ userId: 'student', attendance: result, checkedAt: closedAt - 60000 }],
    })
  })
  return async (review, action, payload) => {
    const out = await run(
      state,
      { apiVersion: 'v1', orgId, action, payload, requestId: key() },
      {
        userId: review ? 'reviewer' : 'student',
        now: Date.now(),
        id: key,
        traceId: key(),
        fingerprint: (x) => x,
      },
      extensions
    )
    if (out.result.code !== 'OK') throw Error(out.result.error.hint || out.result.message)
    state = out.state
    return out.result.data
  }
}
module.exports = { practice }
