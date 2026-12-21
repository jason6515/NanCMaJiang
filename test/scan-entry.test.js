/**
 * 扫小程序码进房：scene 解析
 *
 * 微信在不同启动路径给的东西不一样：
 *   - 冷启动 / 热启动：房号在 options.query.scene（"c%3D839201"）
 *   - App.onShow 的 options.scene 是「场景值」整数（1047），不是房号
 * 这里锁住三种形态都能拿到房号，且不会把场景值当房号。
 */
const assert = require('assert')

global.wx = {
  getStorageSync: function () { return '' },
  setStorageSync: function () {},
  removeStorageSync: function () {},
  cloud: { callFunction: function () { return Promise.resolve({ result: {} }) } },
  onNetworkStatusChange: function () {}
}
global.getApp = function () { return null }
global.getCurrentPages = function () { return [] }

let cfg = null
global.App = function (c) { cfg = c }

require('../miniprogram/app.js')

let pass = 0
const fails = []
function t(name, fn) {
  try {
    fn()
    pass++
    console.log('  OK  ' + name)
  } catch (e) {
    fails.push(name + ' :: ' + e.message)
    console.log('  FAIL ' + name + ' :: ' + e.message)
  }
}

function parse(options) {
  cfg.globalData.pendingCode = ''
  cfg.captureScene(options)
  return cfg.globalData.pendingCode
}

t('冷启动：query.scene = c%3D839201', function () {
  assert.strictEqual(parse({ query: { scene: 'c%3D839201' } }), '839201')
})

t('热启动：query.scene = c=623027', function () {
  assert.strictEqual(parse({ query: { scene: 'c=623027' } }), '623027')
})

t('分享卡片：query.code = 623027', function () {
  assert.strictEqual(parse({ query: { code: '623027' } }), '623027')
})

t('场景值 1047 不能被当成房号', function () {
  assert.strictEqual(parse({ scene: 1047, query: {} }), '')
})

t('只有 path 时也能认出房号', function () {
  assert.strictEqual(parse({ path: 'pages/index/index?code=839201', query: {} }), '839201')
})

t('没有房号时保持空，不乱跳房', function () {
  assert.strictEqual(parse({ query: { foo: 'bar' } }), '')
})

console.log('\n通过 ' + pass + ' / ' + (pass + fails.length))
if (fails.length) {
  fails.forEach(function (f) { console.log('  · ' + f) })
  process.exit(1)
}
