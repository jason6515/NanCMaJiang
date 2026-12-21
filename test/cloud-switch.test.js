/*
 * 切到云开发后，本机模式建的旧房间不能消失、也不能变成「打得开但用不了」。
 * 运行：node test/cloud-switch.test.js
 */
const assert = require('assert')

const store = {}
const app = { globalData: { cloudReady: false, openid: '', loginReady: false } }
const calls = []
const cloudRooms = {}

function fakeRoom(code, name) {
  return {
    code: code,
    name: name || '',
    ownerOpenid: 'cloud-openid',
    permission: 'all',
    seats: [{ openid: 'cloud-openid', nick: '云上玩家', avatar: '', joinedAt: 1 }, null, null, null],
    memberOpenids: ['cloud-openid'],
    bankerSeat: 0,
    roundNo: 1,
    totals: [0, 0, 0, 0],
    moves: [],
    ruleConfig: {},
    status: 'playing',
    endedAt: 0,
    endedBy: '',
    createdAt: 1,
    updatedAt: Date.now()
  }
}

global.wx = {
  getStorageSync: function (k) { return store[k] === undefined ? '' : store[k] },
  setStorageSync: function (k, v) { store[k] = v },
  cloud: {
    callFunction: function (opt) {
      const data = (opt && opt.data) || {}
      const action = data.action
      calls.push(action)
      if (opt.name === 'login') return Promise.resolve({ result: { ok: true, openid: 'cloud-openid' } })
      if (action === 'list') {
        return Promise.resolve({ result: { ok: true, ver: 'v5', data: Object.keys(cloudRooms).map(function (c) { return cloudRooms[c] }) } })
      }
      if (action === 'create') {
        const room = fakeRoom('900001', data.name)
        cloudRooms[room.code] = room
        return Promise.resolve({ result: { ok: true, ver: 'v5', data: room } })
      }
      if (action === 'import') {
        const src = data.room || {}
        if (cloudRooms[src.code]) {
          return Promise.resolve({ result: { ok: true, ver: 'v5', existed: true, data: cloudRooms[src.code] } })
        }
        const room = fakeRoom(src.code, src.name)
        room.ownerOpenid = src.seats[0].openid
        room.seats = src.seats
        room.totals = src.totals
        room.moves = src.moves
        room.roundNo = src.roundNo
        room.status = src.status
        cloudRooms[src.code] = room
        return Promise.resolve({ result: { ok: true, ver: 'v5', existed: false, data: room } })
      }
      if (action === 'get') {
        const room = cloudRooms[data.code]
        if (!room) return Promise.resolve({ result: { ok: false, msg: '房间不存在' } })
        return Promise.resolve({ result: { ok: true, ver: 'v5', data: room } })
      }
      if (action === 'submitRound') {
        const room = cloudRooms[data.code]
        if (!room) return Promise.resolve({ result: { ok: false, msg: '房间不存在' } })
        room.moves = room.moves.concat([
          { id: 'c' + room.moves.length, type: 'score', roundNo: room.roundNo, input: data.round, undone: false, deltas: [1, -1, 0, 0] }
        ])
        room.roundNo = (room.roundNo || 1) + 1
        room.updatedAt = Date.now()
        return Promise.resolve({ result: { ok: true, ver: 'v5', data: room } })
      }
      return Promise.resolve({ result: { ok: false, msg: '未知操作' } })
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
const scoring = require('../miniprogram/utils/scoring.js')

async function run() {
  console.log('\n【本机 → 云端切换】')

  // 1. 本机模式建一桌，记一局
  const local = await api.createRoom(null, '本机牌局')
  assert.ok(local.code, '本机建房应成功')
  const counters = scoring.emptyCounters()
  await api.submitRound(local.code, {
    pattern: 'ping', winType: 'self', winner: 0, discarder: -1,
    jingDiao: false, deGuo: false, deZhongDe: false, counters: counters
  })
  assert.strictEqual((await api.getRoom(local.code)).roundNo, 2, '本机应已记一局')

  // 2. 打开云开发：探测成功，全局进入云模式
  app.globalData.cloudReady = true
  assert.strictEqual(await api.probeCloud(), true, '云端可用时探测应通过')
  assert.strictEqual(api.cloudMode(), true)

  // 3. 探测成功后 pending 的房间会整桌推到云端，列表里不再有「本机」一说
  await new Promise(function (r) { setTimeout(r, 400) })
  const list = await api.listRooms()
  const old = list.filter(function (r) { return r.code === local.code })[0]
  assert.ok(old, '切云后旧房间不应从列表消失')
  assert.strictEqual(old._local, undefined, '列表不再区分本机 / 云端')
  assert.ok(cloudRooms[local.code], '旧房间应已整桌同步到云端')
  assert.strictEqual(cloudRooms[local.code].moves.length, 1, '本机记的局应一并带上去')

  // 4. 上云之后读写改走云端；房间数据仍是同一份
  const got = await api.getRoom(local.code)
  assert.strictEqual(got.code, local.code, '旧房间应能打开')
  await api.submitRound(local.code, {
    pattern: 'daQiDui', winType: 'self', winner: 1, discarder: -1,
    jingDiao: false, deGuo: false, deZhongDe: false, counters: counters
  })
  assert.strictEqual((await api.getRoom(local.code)).roundNo, 3, '旧房间应能继续记分')

  // 5. 新房间走云端
  const cloud = await api.createRoom(null, '云上牌局')
  assert.strictEqual(cloud.code, '900001', '新房间应来自云函数')
  assert.ok(calls.indexOf('create') >= 0, '建房应调用云函数')

  const cloudList = await api.listRooms()
  assert.strictEqual(cloudList.filter(function (r) { return r._local }).length, 0, '列表里不应再有本机房间')
  assert.ok(cloudList.some(function (r) { return r.code === '900001' }), '云房间应在列表里')

  // 6. 上云之后小程序码走云端
  assert.strictEqual(await api.roomQrcode(local.code), null, '未部署 wxacode 时退回本地二维码')

  console.log('通过：旧房间自动整桌上云，换手机登录即可拿回')
}

run().catch(function (e) {
  console.error('切换测试失败：', e)
  process.exitCode = 1
})
