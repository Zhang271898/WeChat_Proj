// 选图时保留临时路径，提交时才复制到本机用户目录。不要删除其他模块的文件。
function removeImages(paths, purpose = 'notice') {
  for (const path of paths) {
    if (!path.startsWith(wx.env.USER_DATA_PATH + '/jl-' + purpose + '-')) continue
    try {
      wx.getFileSystemManager().unlinkSync(path)
    } catch (_) {}
  }
}
async function choose() {
  const result = await wx.chooseMedia({ count: 1, mediaType: ['image'], sizeType: ['compressed'] })
  const file = result.tempFiles[0]
  if (!file || file.size > 5242880) throw Error('请选择不超过 5 MB 的图片')
  const info = await wx.getImageInfo({ src: file.tempFilePath })
  const ext = info.type === 'jpeg' ? 'jpg' : info.type
  if (ext !== 'jpg' && ext !== 'png') throw Error('请选择 JPG 或 PNG 图片')
  return { path: file.tempFilePath, ext, bytes:file.size }
}
function save(path, ext, key, purpose = 'notice') {
  const dest = wx.env.USER_DATA_PATH + '/jl-' + purpose + '-' + key + '.' + ext
  try {
    wx.getFileSystemManager().copyFileSync(path, dest)
  } catch (_) {
    throw Error('图片保存失败，请重新选择或检查本机空间')
  }
  return dest
}
module.exports = { choose, save, removeImages }
