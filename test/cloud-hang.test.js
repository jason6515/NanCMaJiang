/* 回归：云函数「永不回调」时不能让所有操作卡死（这就是用户反馈的「所有位置点不动」根因） */
const assert = require('assert')

const store = {}
const app = { globalData: { cloudReady: true, cloud: null, openid: '', loginReady: false, cloudTimeout: 120 } }
let cloudCalls = 0

// 关键：callFunction 返回一个永远 pending 的 Promise，模拟云函数没部署 / 环境不通时的挂起
global.wx = {
  getStorageSync: function (k) { return store[k] === undefined ? '' : store[k] },
  setStorageSync: function (k, v) { store[k] = v },
  cloud: {
    callFunction: function () {
      cloudCalls++
      return new Promise(function () {}) // 永不 resolve / reject
    }
  },
  showLoading: function () {},
  hideLoading: function () {},
  showToast: function () {},
  showModal: function (o) { if (o && o.success) o.success({ confirm: true }) },
  setClipboardData: function () {}
}
global.getApp = function () { return app }
global.getCurrentPages = function () { return [] }

const api = require('../miniprogram/utils/api.js')

async function run() {
  console.log('\n【云函数挂起（永不回调） defenses】')

  const started = Date.now()
  // 探测本身必须在超时后结束，不能永远挂住
  const probed = await api.probeCloud()
  assert.strictEqual(probed, false, '挂起超时后探测应判定失败')
  assert.strictEqual(api.cloudMode(), false, '挂起超时后应切到本机')
  const elapsed = Date.now() - started
  assert.ok(elapsed < 8000, '探测必须靠超时结束，不能无限等待（实际 ' + elapsed + 'ms）')

  // 之后所有操作都应走本机、即时可用
  const room = await api.createRoom(null, '挂起测试')
  assert.ok(room && room.code, '云挂起后建表应可用')
  const joined = await api.joinRoom(room.code)
  assert.strictEqual(joined.code, room.code, '云挂起后进房应可用')
  const got = await api.getRoom(room.code)
  assert.strictEqual(got.code, room.code, '云挂起后读取应可用')
  assert.ok(cloudCalls >= 1, '确实尝试过云函数')
  console.log('通过：探测 ' + elapsed + 'ms 超时降级，建表 / 进房 / 读取全部可用')
}

run().catch(function (e) {
  console.error('云挂起测试失败：', e)
  process.exitCode = 1
})
