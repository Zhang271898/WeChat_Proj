// 让演示端和云函数执行相同的业务判断。只同步不含密钥的纯函数。
const fs = require('node:fs')
const path = require('node:path')
const target = path.resolve(__dirname, '../miniprogram/services/domain')
fs.mkdirSync(target, { recursive: true })
for (const name of ['seed', 'contract', 'identity']) {
  fs.copyFileSync(
    path.resolve(__dirname, '../cloudfunctions/collabApi/modules/identity', name + '.js'),
    path.join(target, name + '.js'),
  )
}
