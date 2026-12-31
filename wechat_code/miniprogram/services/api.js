const config = require('../config')
const { spec } = require('./domain/contract')
const demo = config.mode === 'demo' ? require('./demo') : null
const key = () =>
  Date.now() + '-' + Math.random().toString(36).slice(2) + '-' + Math.random().toString(36).slice(2)
// 公共请求工具。其他模块可用 request('event.join', payload, {orgId, write:true})。
// 写入遇到网络异常时，自动重试一次，沿用相同 requestId。
async function request(action, payload = {}, options = {}) {
  const meta = spec[action] || (demo && demo.extensions[action]) || options
  const input = { apiVersion: 'v1', action, payload }
  if (!meta.global) input.orgId = options.orgId || getApp().globalData.orgId
  if (meta.write) input.requestId = options.requestId || key()
  if (!demo && (!wx.cloud || !config.env)) throw Error('请配置云环境或切回演示模式')
  let result
  for (let i = 0; i < 2; i++) {
    try {
      result = demo
        ? await demo.call(input)
        : (await wx.cloud.callFunction({ name: 'collabApi', data: input })).result
      break
    } catch (error) {
      if (i === 1 || demo)
        throw Error(demo ? '本地数据读写失败，请检查存储空间' : '连接失败，请检查云环境和云函数')
    }
  }
  if (!result || result.code !== 'OK') {
    const e = Error((result && result.message) || '请求失败')
    Object.assign(e, result || {}, { requestId: input.requestId })
    if (demo && result && result.error && result.error.hint) e.message = result.error.hint
    throw e
  }
  return result.data
}
function showError(e) {
  const suffix = e.traceId && !(demo && e.error && e.error.hint) ? '\n追踪号 ' + e.traceId : ''
  wx.showModal({
    title: '操作未完成',
    content: (e.message || '请刷新后重试') + suffix,
    showCancel: false,
  })
}
async function uploadImage(purpose = 'org') {
  const res = await wx.chooseMedia({ count: 1, mediaType: ['image'], sizeType: ['compressed'] })
  const { tempFilePath: path, size: bytes } = res.tempFiles[0]
  const info = await wx.getImageInfo({ src: path })
  const mime =
    info.type === 'png'
      ? 'image/png'
      : info.type === 'jpeg' || info.type === 'jpg'
        ? 'image/jpeg'
        : ''
  if (!mime || bytes > 5242880) throw Error('请选用 5 MB 以内的 JPG 或 PNG 图片')
  const { fileId, uploadPath } = await request('file.prepare', { purpose, mime, bytes })
  const storageId = demo
    ? path
    : (await wx.cloud.uploadFile({ cloudPath: uploadPath, filePath: path })).fileID
  await request('file.complete', { fileId, storageId })
  return { fileId, path }
}
// 所有页面统一防重复点击、提示错误并停止下拉刷新。
async function task(page, work) {
  if (page.data.busy) {
    wx.stopPullDownRefresh()
    return
  }
  page.setData({ busy: true })
  try {
    await work()
  } catch (e) {
    if (!String(e.errMsg || '').includes('cancel')) showError(e)
  } finally {
    page.setData({ busy: false })
    wx.stopPullDownRefresh()
  }
}
const date = (value) => {
  const d = new Date(value)
  const pad = (n) => ('0' + n).slice(-2)
  return (
    d.getMonth() + 1 + '月' + d.getDate() + '日 ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
  )
}
const states = { pending: '审核中', active: '已加入', blocked: '已暂停', rejected: '待补充' }
const types = { school: '校园', community: '社区', village: '乡村' }
module.exports = { request, demo, task, uploadImage, showError, key, date, states, types }
