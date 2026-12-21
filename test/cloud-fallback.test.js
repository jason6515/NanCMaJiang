/* 云函数不可用时，必须整体降级到本机：建表 / 列表 / 进房 / 读取 / 记局 / 结束都要可用 */
const assert = require('assert')

const store = {}
const app = { globalData: { cloudReady: true, cloud: null, openid: '', loginReady: false } }
let cloudCalls = 0

global.wx = {
  getStorageSync: function (k) { return store[k] === undefined ? '' : store[k] },
  setStorageSync: function (k, v) { store[k] = v },
  cloud: {
    callFunction: function () {
      cloudCalls++
      return Promise.reject(new Error('request:fail FunctionName not found'))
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
  console.log('\n【云函数不可用降级】')

  // 模拟 App.onLaunch 里的探测；探测未结束前发起的请求也会等它
  const firstJoin = api.joinRoom('000000').catch(function (e) { return e.message })
  const probed = await api.probeCloud()
  assert.strictEqual(probed, false, '探测应判定云函数不可用')
  assert.strictEqual(api.cloudMode(), false, '探测后应全局切到本机')
  const early = await firstJoin
  assert.ok(String(early).indexOf('房间不存在') >= 0, '探测前的请求应走本机并返回业务错误，不是云服务错误')

  const room = await api.createRoom(null, '断云牌局')
  assert.ok(room && room.code, '建表应成功')

  const list = await api.listRooms()
  assert.strictEqual(list.length, 1, '列表应能读到本机房间')

  const joined = await api.joinRoom(room.code)
  assert.strictEqual(joined.code, room.code, '进房应成功')

  const got = await api.getRoom(room.code)
  assert.strictEqual(got.code, room.code, '读取应成功')

  const ended = await api.endRoom(room.code)
  assert.strictEqual(ended.code, room.code, '结束记分应成功')

  const deleted = await api.deleteRoom(room.code)
  assert.strictEqual(deleted.deleted, true, '删除应成功')
  assert.strictEqual((await api.listRooms()).length, 0, '删除后列表应清空')
  assert.ok(cloudCalls >= 1, '确实尝试过云函数')

  console.log('通过：建表 / 列表 / 进房 / 读取 / 结束 / 删除全部可用，共尝试云调用 ' + cloudCalls + ' 次')
}

run().catch(function (e) {
  console.error('云降级测试失败：', e)
  process.exitCode = 1
})
