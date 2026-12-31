// 只在本机验证云函数适配层，使用假的微信调用上下文和事务，不发送网络请求。
const test = require('node:test')
const assert = require('node:assert/strict')
const Module = require('node:module')
const { appid } = require('../project.config.json')

test('云端从微信上下文识别身份，首次配置后可跨账号审核，忽略伪造身份', async () => {
  let openid = 'admin'
  const row = {}
  const doc = {
    get: async () => ({ data: row }),
    set: async ({ data }) => Object.assign(row, data),
  }
  const sdk = {
    init() {},
    getWXContext: () => ({ OPENID: openid, APPID: appid }),
    database: () => ({
      runTransaction: (callback) => callback({ collection: () => ({ doc: () => doc }) }),
    }),
  }
  const original = Module._load
  let main
  try {
    Module._load = function (name, ...args) {
      if (name === 'wx-server-sdk') return sdk
      return original.call(this, name, ...args)
    }
    main = require('../cloudfunctions/collabApi').main
  } finally {
    Module._load = original
  }
  delete process.env.ADMIN_USER_ID
  const session = () => main({ action: 'session.open', apiVersion: 'v1', payload: {} })
  const admin = (await session()).data.userId
  process.env.ADMIN_USER_ID = admin
  assert.equal((await session()).data.memberships[0].role, 'admin')
  openid = 'applicant'
  const invoke = (action, payload) =>
    main({
      action,
      payload,
      apiVersion: 'v1',
      orgId: 'org01',
      requestId: 'a-request-id-00001',
      role: 'admin',
      userId: admin,
      OPENID: 'admin',
    })
  const application = await invoke('org.apply', { method: 'review', statement: '加入校园' })
  const { userId, memberId, version } = application.data.membership
  assert.notEqual(userId, admin)
  // 审核前还不是圈内成员，审核通过后也只有普通成员权限。
  assert.equal((await invoke('org.members', {})).code, 'ORG_REQUIRED')
  openid = 'admin'
  assert.equal((await invoke('org.decide', { memberId, version, decision: 'approve' })).code, 'OK')
  openid = 'applicant'
  assert.equal((await session()).data.memberships[0].status, 'active')
  assert.equal((await invoke('org.members', {})).code, 'DENIED')
  openid = ''
  assert.equal((await session()).code, 'LOGIN_REQUIRED')
})
