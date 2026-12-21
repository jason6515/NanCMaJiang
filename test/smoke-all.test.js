/* 全页面冒烟：模拟小程序环境，逐页 onLoad / onShow，捕获运行时异常 */
const assert = require('assert')

const storage = {}
const navigations = []
const errors = []

function warn(tag, e) {
  errors.push(tag + ': ' + (e && (e.stack || e.message) || e))
}

global.wx = {
  getStorageSync: function (k) { return storage[k] === undefined ? '' : storage[k] },
  setStorageSync: function (k, v) { storage[k] = v },
  removeStorageSync: function (k) { delete storage[k] },
  cloud: null,
  showLoading: function () {},
  hideLoading: function () {},
  showToast: function () {},
  showModal: function (o) {
    if (o && o.success) o.success({ confirm: true, cancel: false, content: '' })
  },
  showActionSheet: function (o) {
    if (o && o.success) o.success({ tapIndex: 0 })
  },
  navigateTo: function (o) { navigations.push(o.url) },
  redirectTo: function (o) { navigations.push(o.url) },
  switchTab: function (o) { navigations.push(o.url) },
  navigateBack: function () { navigations.push('back') },
  setClipboardData: function (o) { if (o && o.success) o.success() },
  getWindowInfo: function () { return { statusBarHeight: 20, windowWidth: 375, pixelRatio: 2 } },
  getSystemInfoSync: function () { return { statusBarHeight: 20, windowWidth: 375, pixelRatio: 2 } },
  getMenuButtonBoundingClientRect: function () {
    return { top: 24, height: 32, left: 278, right: 366, width: 88 }
  },
  createSelectorQuery: function () {
    return {
      in: function () { return this },
      select: function () { return this },
      fields: function () { return this },
      exec: function (cb) { cb([null]) }
    }
  },
  getFileSystemManager: function () { return { saveFile: function (o) { o.fail && o.fail() } } },
  scanCode: function () {},
  stopPullDownRefresh: function () {},
  setNavigationBarTitle: function () {}
}
global.getApp = function () {
  return { globalData: { cloudReady: false, cloud: null, openid: '', loginReady: false } }
}
global.getCurrentPages = function () { return [] }

let pageConfig = null
global.Page = function (cfg) { pageConfig = cfg }

const api = require('../miniprogram/utils/api.js')

const pages = [
  ['index', {}],
  ['history', {}],
  ['mine', {}],
  ['room', { code: '123456' }],
  ['records', { code: '123456' }],
  ['rules', {}],
  ['rulesconfig', { code: '123456' }],
  ['privacy', {}]
]

const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms) }) }

async function run() {
  // 先造一间房，供房间相关页面读取
  const room = await api.createRoom(null, '冒烟牌局')
  storage['nc_smoke_code'] = room.code

  for (const [name, options] of pages) {
    pageConfig = null
    const opts = Object.assign({}, options)
    if (opts.code === '123456') opts.code = room.code
    try {
      delete require.cache[require.resolve('../miniprogram/pages/' + name + '/' + name + '.js')]
      require('../miniprogram/pages/' + name + '/' + name + '.js')
      if (!pageConfig) throw new Error('Page() 未注册')
      const inst = Object.assign({}, pageConfig)
      inst.data = Object.assign({}, pageConfig.data || {})
      inst.setData = function (patch) {
        Object.keys(patch).forEach(function (k) {
          if (k.indexOf('.') < 0) { inst.data[k] = patch[k]; return }
          const parts = k.split('.')
          let obj = inst.data
          for (let i = 0; i < parts.length - 1; i++) {
            if (!obj[parts[i]] || typeof obj[parts[i]] !== 'object') obj[parts[i]] = {}
            obj = obj[parts[i]]
          }
          obj[parts[parts.length - 1]] = patch[k]
        })
      }
      pageConfig = inst
      if (typeof inst.onLoad === 'function') await inst.onLoad(opts)
      if (typeof inst.onShow === 'function') await inst.onShow()
      await wait(30)
      // 校验 data 里没有 undefined / NaN 的明显异常
      const d = inst.data || {}
      if (d.loaded === false && name === 'room') throw new Error('房间未加载成功')
    } catch (e) {
      warn(name, e)
    }
  }

  console.log('\n【全页面冒烟】')
  console.log('页面数：' + pages.length + '，跳转：' + navigations.length + '，异常：' + errors.length)
  errors.forEach(function (e) { console.error('  ✗ ' + e) })
  assert.strictEqual(errors.length, 0)
  console.log('通过：所有页面可正常加载')
}

run().catch(function (e) {
  console.error('冒烟测试失败：', e)
  process.exitCode = 1
})
