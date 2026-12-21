/**
 * 隐私弹窗已整体移除：既不注册自定义回调，也关闭基础库隐私校验。
 *
 * 原因：微信要求 resolve({event:'agree'}) 必须有用户点击行为，静默同意不生效，
 * 会让 setClipboardData 一直挂起 —— 表现为「复制房号按钮没用」。用户也不要那个
 * 自定义「隐私保护说明」弹窗。这里锁住：不再有任何隐私弹窗挡住复制 / 换头像。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const root = path.join(__dirname, '..')

let privacyRegistered = false
let modal = null

global.wx = {
  onNeedPrivacyAuthorization: function () { privacyRegistered = true },
  getUpdateManager: undefined,
  getAccountInfoSync: function () { return { miniProgram: { version: 'test' } } },
  getStorageInfoSync: function () { return { currentSize: 1 } },
  getStorageSync: function () { return '' },
  setStorageSync: function () {},
  removeStorageSync: function () {},
  showToast: function () {},
  showModal: function (o) { modal = o }
}
let cfg = null
global.App = function (c) { cfg = c }
global.getApp = function () { return null }
global.getCurrentPages = function () { return [] }

require('../miniprogram/app.js')
cfg.onLaunch()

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

t('app.js 不注册自定义隐私回调', function () {
  assert.strictEqual(privacyRegistered, false, '不应注册 onNeedPrivacyAuthorization')
})

t('app.json 关闭基础库隐私校验', function () {
  const json = JSON.parse(fs.readFileSync(path.join(root, 'miniprogram/app.json'), 'utf8'))
  assert.strictEqual(json.__usePrivacyCheck__, false, '__usePrivacyCheck__ 应为 false')
})

t('源码里没有隐私保护说明弹窗', function () {
  const src = fs.readFileSync(path.join(root, 'miniprogram/app.js'), 'utf8')
  assert.ok(src.indexOf('隐私保护说明') < 0, '不应再有自定义隐私弹窗文案')
  assert.ok(src.indexOf('onNeedPrivacyAuthorization') < 0, '不应再注册隐私回调')
})

t('复制房号直接调 setClipboardData，不经过任何弹窗', function () {
  let copied = null
  const ui = require('../miniprogram/utils/ui.js')
  const orig = wx.setClipboardData
  wx.setClipboardData = function (o) { copied = o.data; if (o.success) o.success({}) }
  ui.copy('282151', '房号已复制')
  wx.setClipboardData = orig
  assert.strictEqual(copied, '282151')
  assert.strictEqual(modal, null, '复制不应弹任何窗')
})

console.log('\n通过 ' + pass + ' / ' + (pass + fails.length))
if (fails.length) {
  fails.forEach(function (f) { console.log('  · ' + f) })
  process.exit(1)
}
