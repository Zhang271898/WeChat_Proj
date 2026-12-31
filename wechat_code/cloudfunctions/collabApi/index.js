const cloud = require('wx-server-sdk')
const crypto = require('crypto')
const { createState } = require('./modules/identity/seed')
const { run, fail, failure } = require('./modules/identity/identity')
const extensions = require('./extensions')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const randomId = () => crypto.randomBytes(16).toString('hex')
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex')

// 小团队联调环境。预先建立仅服务端可读写的集合 circle_identity，新增 _id 为 team 的空文档。
// 先用 session.open 读取自己的 userId，再设置 ADMIN_USER_ID。未设置时只开放会话。
// 设置 INVITE_ORG01、INVITE_ORG02、INVITE_ORG03 分圈发码。缺省时只允许人工审核。
// 如需材料上传，设置 STORAGE_PREFIX 为当前存储空间的 cloud://环境.桶名/ 前缀。
// incoming 仅允许创建，不允许小程序读、覆盖和删除。verified 仅允许服务端操作。
async function verify(file, storageId) {
  const prefix = process.env.STORAGE_PREFIX
  if (!prefix || !prefix.endsWith('/')) fail('NOT_READY')
  if (storageId !== prefix + file.uploadPath) fail('INVALID', 'storageId')
  const { fileContent: buf } = await cloud.downloadFile({ fileID: storageId })
  const png = file.mime === 'image/png'
  if (
    !Buffer.isBuffer(buf) ||
    buf.length !== file.bytes ||
    (png
      ? buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
      : buf.subarray(0, 3).toString('hex') !== 'ffd8ff')
  ) {
    fail('INVALID', 'fileIds')
  }
  const saved = await cloud.uploadFile({
    cloudPath: 'verified/' + file.fileId + (png ? '.png' : '.jpg'),
    fileContent: buf,
  })
  return saved.fileID
}
async function view(fileID) {
  const res = await cloud.getTempFileURL({ fileList: [{ fileID, maxAge: 300 }] })
  const item = res.fileList[0]
  if (!item || !item.tempFileURL) fail('TEMPORARY')
  return item.tempFileURL
}
exports.main = async (event) => {
  const traceId = randomId(),
    now = Date.now()
  try {
    const { OPENID, APPID } = cloud.getWXContext()
    if (!OPENID || !APPID || APPID !== 'wxf6e25fe852fade76') fail('LOGIN_REQUIRED')
    const userId = 'u' + hash(APPID + '|' + OPENID).slice(0, 30)
    const ctx = {
      userId,
      traceId,
      now,
      id: randomId,
      fingerprint: hash,
      invite: (org, code) => !!code && process.env['INVITE_' + org.toUpperCase()] === code,
      verify,
      view,
    }
    const admin = process.env.ADMIN_USER_ID
    if (!admin) {
      if (event.action !== 'session.open') fail('NOT_READY')
      return (await run(createState(null, now), event, ctx)).result
    }
    if (!/^u[0-9a-f]{30}$/.test(admin)) fail('NOT_READY')
    // 首次写入后管理员已固化在成员表，后续更改环境变量不会授予新账号权限。
    return await db.runTransaction(async (tx) => {
      const ref = tx.collection('circle_identity').doc('team')
      const { data } = await ref.get()
      if (!data) fail('NOT_READY')
      const state = data.stateJson ? JSON.parse(data.stateJson) : createState(admin, now)
      const result = await run(state, event, ctx, extensions)
      if (result.changed || !data.stateJson) {
        const stateJson = JSON.stringify(result.state)
        // 首版仅用于小组联调，正式上线前需分集合存储，并接入事件消费、过期文件清理。
        if (Buffer.byteLength(stateJson) > 750000) fail('LIMIT')
        await ref.set({ data: { stateJson } })
      }
      return result.result
    })
  } catch (error) {
    return failure(error, traceId, now)
  }
}
