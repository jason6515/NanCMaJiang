/*
 * 本地 + 云端自动双写：
 *   1. 云端成功时，本机必须同时有一份镜像（换手机前也能看）
 *   2. 云端暂时不可用时，记的分先落本机并标 pending，不能丢
 *   3. 网络恢复后自动把本机多出来的局补到云端，不需要手动点任何东西
 *
 * 运行：node test/cloud-sync.test.js
 */
const assert = require('assert')

const store = {}
const app = { globalData: { env: 'test-env', cloudReady: true, openid: '', loginReady: false } }
const cloudRooms = {}
let online = true
let seq = 0

function fakeRoom(code, name) {
  return {
    code: code,
    name: name || '',
    ownerOpenid: 'u0',
    permission: 'all',
    seats: [
      { openid: 'u0', nick: '甲', avatar: '', joinedAt: 1 },
      { openid: 'u1', nick: '乙', avatar: '', joinedAt: 1 },
      { openid: 'u2', nick: '丙', avatar: '', joinedAt: 1 },
      { openid: 'u3', nick: '丁', avatar: '', joinedAt: 1 }
    ],
    memberOpenids: ['u0', 'u1', 'u2', 'u3'],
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
      if (opt.name === 'login') return Promise.resolve({ result: { ok: true, openid: 'u0' } })
      if (!online) return Promise.reject(new Error('request:fail -2:net::ERR_NETWORK'))
      const action = data.action
      if (action === 'list') {
        return Promise.resolve({
          result: { ok: true, ver: 'v5', data: Object.keys(cloudRooms).map(function (c) { return cloudRooms[c] }) }
        })
      }
      if (action === 'create') {
        const room = fakeRoom('800001', data.name)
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
      const room = cloudRooms[data.code]
      if (!room) return Promise.resolve({ result: { ok: false, msg: '房间不存在' } })
      if (action === 'get') return Promise.resolve({ result: { ok: true, ver: 'v5', data: room } })
      if (action === 'setBanker') {
        room.bankerSeat = data.seat
        return Promise.resolve({ result: { ok: true, ver: 'v5', data: room } })
      }
      if (action === 'end') {
        room.status = 'ended'
        return Promise.resolve({ result: { ok: true, ver: 'v5', data: room } })
      }
      if (action === 'submitRound') {
        seq++
        room.moves = room.moves.concat([
          { id: 'c' + seq, type: 'score', roundNo: room.roundNo, input: data.round, undone: false, deltas: [1, -1, 0, 0] }
        ])
        room.roundNo = room.roundNo + 1
        room.updatedAt = Date.now()
        return Promise.resolve({ result: { ok: true, ver: 'v5', data: room, result: { deltas: [1, -1, 0, 0] }, move: room.moves[room.moves.length - 1] } })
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

function round(winner) {
  return {
    pattern: 'ping',
    winType: 'self',
    winner: winner,
    discarder: -1,
    jingDiao: false,
    deGuo: false,
    deZhongDe: false,
    counters: scoring.emptyCounters()
  }
}

function snapshot(code) {
  const list = store['nc_rooms_v2'] || []
  return list.filter(function (r) { return r.code === code })[0] || null
}

async function run() {
  console.log('\n【本地 + 云端自动双写】')

  // 1. 云端建桌：云端有，本机也留了一份镜像
  const room = await api.createRoom(null, '同步牌局')
  assert.strictEqual(room.code, '800001', '建桌应走云端')
  const snap0 = snapshot('800001')
  assert.ok(snap0 && snap0._mirror === true, '云端建房后本机应有镜像')
  assert.strictEqual(snap0._pending, undefined, '正常情况不该有待补传标记')

  // 2. 云端记一局：两边都有
  await api.submitRound('800001', round(0))
  assert.strictEqual(cloudRooms['800001'].moves.length, 1, '云端应记到 1 局')
  assert.strictEqual(snapshot('800001').moves.length, 1, '本机镜像也应同步到 1 局')

  // 3. 断网：记的分先落本机，标 pending，云端仍是 1 局
  online = false
  await api.submitRound('800001', round(1))
  assert.strictEqual(cloudRooms['800001'].moves.length, 1, '断网时云端不会动')
  const snap1 = snapshot('800001')
  assert.strictEqual(snap1.moves.length, 2, '断网时本机必须记上这局，不能丢')
  assert.strictEqual(snap1._pending, true, '断网写入应标记待补传')
  assert.strictEqual(api.pendingCount(), 1, '应有一桌待补传')

  // 4. 网络恢复：探测通过后自动补传（markCloudUp 会顺手推一次）
  online = true
  const ok = await api.probeCloud()
  assert.strictEqual(ok, true, '网络恢复后探测应通过')
  await api.flushPending()
  await new Promise(function (r) { setTimeout(r, 400) })
  await api.flushPending()
  assert.strictEqual(cloudRooms['800001'].moves.length, 2, '补传后云端应有 2 局')
  assert.strictEqual(snapshot('800001').moves.length, 2, '本机镜像应与云端一致')
  assert.strictEqual(api.pendingCount(), 0, '补传完成后不应再有待上云')

  console.log('通过：成功时双写、断网时先存本机、恢复后自动补传')
}

run().catch(function (e) {
  console.error('双写测试失败：', e)
  process.exitCode = 1
})
