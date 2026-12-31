// 本地数据和角色切换仅在 demo 模式下启用，不发送至云端。
const { createState } = require('./domain/seed')
const { run } = require('./domain/identity')
const { initialize, extensions: notices } = require('./domain/notices')
const events = require('./domain/events')
const records = require('./domain/records')
const merges = require('./domain/merges')
const extensions = { ...notices, ...events.extensions, ...records.extensions, ...merges.extensions }
// 在本地写请求的事务内匹配。重试命中请求缓存时不会再运行，也不会单独写入半份通知。
const rosterChanges = [
  'notice.join',
  'notice.leave',
  'event.accept',
  'event.confirm',
  'event.leave',
  'event.remove',
]
for (const action of ['notice.create', 'notice.update', 'event.change', ...rosterChanges]) {
  const original = extensions[action]
  extensions[action] = {
    ...original,
    async handle(ctx) {
      const result = await original.handle(ctx)
      merges.recommend(ctx, result.id, rosterChanges.includes(action))
      return result
    },
  }
}
const KEY = 'circle.identity.demo.v1'
const users = [
  { userId: 'u03', name: '张统豪', label: '申请人' },
  { userId: 'u01', name: '管理员', label: '管理员' },
  { userId: 'u02', name: '林小满', label: '发起人' },
  { userId: 'u04', name: '周舟', label: '成员' },
  { userId: 'u05', name: '访客', label: '外圈用户' },
  { userId: 'u06', name: '陈雨', label: '备用管理员' },
]
// 给新旧演示存档提供独立复核人，已有成员身份和历史规则保持不变。
function ensureReviewer(s, now) {
  const backup = users.find((u) => u.userId === 'u06')
  if (s.profiles.some((u) => u.userId === backup.userId)) return false
  s.profiles.push(backup)
  for (const { orgId } of s.orgs) {
    s.members.push({
      orgId,
      memberId: 'backup-' + orgId,
      userId: backup.userId,
      role: 'admin',
      status: 'active',
      version: 1,
      createdAt: now,
    })
  }
  return true
}
function fresh() {
  const now = Date.now()
  const s = createState('u01', now)
  s.profiles = users.filter((u) => u.userId !== 'u06')
  for (const id of ['u02', 'u04'])
    s.members.push({
      orgId: 'org01',
      memberId: 'm' + id,
      userId: id,
      status: 'active',
      role: 'member',
      version: 1,
      createdAt: now,
    })
  return s
}
let queue = Promise.resolve()
let seq = 0
const id = () => Date.now().toString(36) + '-' + ++seq + '-' + Math.random().toString(36).slice(2)
const who = () => wx.getStorageSync(KEY + '.user') || 'u03'
function call(req) {
  const userId = who()
  const work = queue.then(async () => {
    const state = wx.getStorageSync(KEY) || fresh()
    const now = Date.now()
    const migrated = ensureReviewer(state, now)
    const seeded = /^(notice|event|merge)\./.test(req.action) && initialize(state, now)
    const clock = { now, userId, id }
    const progressed = merges.advance(state, clock)
    const advanced = events.advance(state, clock)
    const out = await run(
      state,
      req,
      {
        userId,
        traceId: id(),
        now,
        id,
        fingerprint: (value) => value,
        invite: (org, code) => code === 'JL2026',
        verify: async (f, path) => {
          if (f.purpose === 'appeal') {
            const ext = f.mime === 'image/png' ? 'png' : 'jpg'
            if (path !== wx.env.USER_DATA_PATH + '/jl-appeal-' + f.fileId + '.' + ext)
              throw Error('凭证路径不匹配')
          }
          return path
        },
        view: async (path) => path,
      },
      extensions
    )
    if (out.changed) {
      merges.advance(out.state, clock)
      events.advance(out.state, clock)
    }
    if (out.changed || seeded || advanced || migrated || progressed)
      wx.setStorageSync(KEY, out.state)
    return out.result
  })
  queue = work.catch(() => {})
  return work
}
module.exports = {
  extensions,
  users,
  who,
  call,
  switchUser: (i) => wx.setStorageSync(KEY + '.user', users[i].userId),
  reset: () => {
    const data = wx.getStorageSync(KEY)
    if (data && data.notices) {
      const { removeImages } = require('./noticeImages')
      data.notices.forEach((n) => removeImages(n.images))
    }
    if (data && data.files) {
      const proofs = data.files.filter((f) => f.purpose === 'appeal' && f.storageId)
      require('./noticeImages').removeImages(
        proofs.map((f) => f.storageId),
        'appeal'
      )
    }
    wx.removeStorageSync(KEY)
    wx.removeStorageSync(KEY + '.user')
  },
}
