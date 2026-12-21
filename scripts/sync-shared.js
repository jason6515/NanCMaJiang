/**
 * 把前后端共用 / 两个云函数共用的文件同步到云函数目录。
 * 云函数在独立容器运行，不能跨目录 require，必须物理拷贝；
 * test/shared.test.js 会校验各份内容一致。
 *
 * 用法：node scripts/sync-shared.js
 */
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
const files = ['scoring.js', 'roomOps.js']
const from = path.join(root, 'miniprogram', 'utils')
const to = path.join(root, 'cloudfunctions', 'room')

files.forEach(function (f) {
  fs.copyFileSync(path.join(from, f), path.join(to, f))
  console.log('synced  ' + f)
})

// 内容安全检测模块：scripts/shared/security.js → room / login 两个云函数
const secFrom = path.join(root, 'scripts', 'shared', 'security.js')
;['room', 'login'].forEach(function (fn) {
  fs.copyFileSync(secFrom, path.join(root, 'cloudfunctions', fn, 'security.js'))
  console.log('synced  security.js → ' + fn)
})
