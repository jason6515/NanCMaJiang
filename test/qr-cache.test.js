/**
 * 邀请码缓存与本地图测试
 * 运行：node test/qr-cache.test.js
 *
 * 覆盖邀请码提速的关键路径：
 *   1. 云端整房带回来的 qrFileID 直接写本机缓存（换设备不用重新生成）
 *   2. 码图预下载后，弹窗直接用本地临时文件，不等云存储
 *   3. 本地文件被系统清掉时退回云端 fileID，而不是报「生成失败」
 *   4. 云函数带回 base64 时，弹窗直接画 data URI，既不下载也不再请求
 *   5. 前端把当前小程序版本带给云函数，避免从 release 盲试三个环境
 */
const assert = require('assert')

const store = {}
let downloadCalls = 0
let failAccess = false
let callRoomCount = 0
let lastRoomPayload = null
let envVersion = 'develop'

global.wx = {
  getStorageSync: function (k) { return store[k] === undefined ? '' : store[k] },
  setStorageSync: function (k, v) { store[k] = v },
  removeStorageSync: function (k) { delete store[k] },
  getStorageInfoSync: function () { return { keys: Object.keys(store) } },
  getWindowInfo: function () { return { statusBarHeight: 20, pixelRatio: 2, windowWidth: 375 } },
  getAccountInfoSync: function () { return { miniProgram: { envVersion: envVersion } } },
  showToast: function () {},
  showModal: function () {},
  getFileSystemManager: function () {
    return {
      accessSync: function (p) { if (failAccess) throw new Error('no such file') }
    }
  },
  cloud: {
    downloadFile: function (o) {
      downloadCalls++
      setTimeout(function () { o.success({ tempFilePath: 'wxfile://tmp/qr.png' }) }, 0)
    },
    callFunction: function (o) {
      callRoomCount++
      lastRoomPayload = (o.data && o.data.action === 'wxacode') ? o.data : null
      return Promise.resolve({
        result: { ok: true, data: { fileID: 'cloud://qr/999999.png', b64: 'iVBORw0KGgo=' } }
      })
    }
  }
}

const appGlobal = { globalData: { cloudReady: true } }
global.getApp = function () { return appGlobal }
global.getCurrentPages = function () { return [] }

const api = require('../miniprogram/utils/api.js')
const qr = require('../miniprogram/utils/qr.js')
const qrdraw = require('../miniprogram/utils/qrdraw.js')

function wait(ms) {
  return new Promise(function (r) { setTimeout(r, ms || 20) })
}

function makePage() {
  return {
    data: { invite: { show: true, fileID: '', src: '', qrFail: false } },
    setData: function (patch, cb) {
      const that = this
      Object.keys(patch || {}).forEach(function (k) {
        const parts = k.split('.')
        let obj = that.data
        for (let i = 0; i < parts.length - 1; i++) obj = obj[parts[i]]
        obj[parts[parts.length - 1]] = patch[k]
      })
      if (cb) cb()
    },
    inviteCode: function () { return '839201' }
  }
}

;(async function () {
  // 1. 整房里的 qrFileID 直接进缓存，并把图预下载到本地
  api.seedQrcode('839201', 'cloud://qr/839201.png')
  await wait(40)
  assert.strictEqual(downloadCalls, 1, '种子写入后应预下载一次码图')
  assert.strictEqual(qr.localPath('839201'), 'wxfile://tmp/qr.png', '本地图应可读')

  // 2. 邀请弹窗直接用本地图
  const page = makePage()
  await qrdraw.loadInvite(page, '839201')
  assert.strictEqual(page.data.invite.fileID, 'cloud://qr/839201.png')
  assert.strictEqual(page.data.invite.src, 'wxfile://tmp/qr.png')
  assert.strictEqual(page.data.invite.qrFail, false)

  // 3. 本地文件被清：先退回云端地址，不打扰用户
  failAccess = true
  assert.strictEqual(qr.localPath('839201'), '', '文件没了就不要返回旧路径')
  qrdraw.onError.call(page)
  assert.strictEqual(page.data.invite.src, 'cloud://qr/839201.png', '应退回云端地址')
  assert.strictEqual(page.data.invite.qrFail, false, '不该直接判定失败')

  // 4. 云端地址也挂了才算失败
  qrdraw.onError.call(page)
  assert.strictEqual(page.data.invite.qrFail, true)

  // 5. 重复 seed 同一 fileID 不再重复下载
  const before = downloadCalls
  failAccess = false
  api.seedQrcode('839201', 'cloud://qr/839201.png')
  assert.strictEqual(downloadCalls, before, '同一张图不该重复下载')

  // 6. 云函数带回 base64：前端直接画 data URI，且不再触发云存储下载
  const dl = downloadCalls
  const res = await api.roomQrcode('999999')
  assert.strictEqual(res.b64, 'iVBORw0KGgo=', '应带回 base64')
  assert.strictEqual(
    api.qrSrc('999999'),
    'data:image/png;base64,iVBORw0KGgo=',
    'src 应优先给 data URI'
  )
  assert.strictEqual(downloadCalls, dl, '已有 base64 就不该再下载码图')

  const page2 = makePage()
  await qrdraw.loadInvite(page2, '999999')
  assert.strictEqual(page2.data.invite.src, 'data:image/png;base64,iVBORw0KGgo=')
  assert.strictEqual(page2.data.invite.qrFail, false)

  // 7. 第二次打开邀请弹窗：缓存命中，一次云函数都不发
  const calls = callRoomCount
  await api.roomQrcode('999999')
  assert.strictEqual(callRoomCount, calls, '缓存命中不该再请求云函数')

  // 8. 前端把当前版本带给云函数（开发者工具 = develop，不必从 release 盲试）
  assert.ok(lastRoomPayload, '应发出 wxacode 调用')
  assert.strictEqual(lastRoomPayload.env, 'develop', '应带上当前小程序版本')
  assert.strictEqual(qr.miniEnv(), 'develop')

  // 9. seed 只有 fileID 时，不能把已存的 base64 抹掉
  api.seedQrcode('999999', 'cloud://qr/999999.png')
  assert.strictEqual(
    api.qrSrc('999999'),
    'data:image/png;base64,iVBORw0KGgo=',
    '补 fileID 时 base64 应保留'
  )

  // 10. 环境认不出时退回 release，不猜
  envVersion = 'weird'
  assert.strictEqual(qr.miniEnv(), 'release')

  console.log('\n【邀请码缓存】')
  console.log('  OK  整房 qrFileID 直接入缓存并预下载')
  console.log('  OK  弹窗优先用本地图，失败退回云端 fileID')
  console.log('  OK  同一张图不重复下载')
  console.log('  OK  base64 直达：不下载、二次打开零请求')
  console.log('  OK  当前版本随请求带上，云函数不再盲试环境')
  console.log('\n全部通过')
})().catch(function (e) {
  console.error('FAIL', (e && e.stack) || e)
  process.exit(1)
})
