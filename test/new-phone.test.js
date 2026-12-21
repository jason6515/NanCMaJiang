/*
 * 换手机：新手机上本机什么都没有，只要登录同一个微信，云端该账号下的房间必须全部回来。
 * 锁住「数据只在本地，换手机就没了」这个坑。
 * 运行：node test/new-phone.test.js
 */
const assert = require('assert')

const store = {} // 全新手机：Storage 是空的
const myOpenid = 'u0'
const cloudRooms = {}

function fakeRoom(code, name, owner, members) {
  return {
    code: code,
    name: name,
    ownerOpenid: owner,
    permission: 'all',
    seats: members.map(function (id, i) {
      return id ? { openid: id, nick: '玩家' + (i + 1), avatar: '', joinedAt: 1 } : null
    }),
    memberOpenids: members.filter(Boolean),
    bankerSeat: 0,
    roundNo: 3,
    totals: [10, -4, 0, -6],
    moves: [],
    ruleConfig: {},
    status: 'playing',
    endedAt: 0,
    endedBy: '',
    createdAt: 1,
    updatedAt: Date.now()
  }
}

cloudRooms['700001'] = fakeRoom('700001', '自己开的桌', myOpenid, [myOpenid, 'u1', 'u2', 'u3'])
cloudRooms['700002'] = fakeRoom('700002', '别人开的桌', 'u9', ['u9', myOpenid, null, null])
cloudRooms['700003'] = fakeRoom('700003', '跟我无关', 'u7', ['u7', 'u8', null, null])

const app = { globalData: { env: 'test-env', cloudReady: true } }

global.wx = {
  getStorageSync: function (k) { return store[k] === undefined ? '' : store[k] },
  setStorageSync: function (k, v) { store[k] = v },
  cloud: {
    callFunction: function (opt) {
      const data = (opt && opt.data) || {}
      if (opt.name === 'login') return Promise.resolve({ result: { ok: true, openid: myOpenid } })
      if (data.action === 'list') {
        // 云函数按 memberOpenids / ownerOpenid 查「我参与过的房间」
        const mine = Object.keys(cloudRooms)
          .map(function (c) { return cloudRooms[c] })
          .filter(function (r) {
            return r.ownerOpenid === myOpenid || r.memberOpenids.indexOf(myOpenid) >= 0
          })
        return Promise.resolve({ result: { ok: true, ver: 'v5', data: mine } })
      }
      if (data.action === 'get') {
        const room = cloudRooms[data.code]
        if (!room) return Promise.resolve({ result: { ok: false, msg: '房间不存在' } })
        return Promise.resolve({ result: { ok: true, ver: 'v5', data: room } })
      }
      return Promise.resolve({ result: { ok: true, ver: 'v5', data: null } })
    }
  },
  showLoading: function () {},
  hideLoading: function () {},
  showToast: function () {},
  showModal: function () {},
  setClipboardData: function () {}
}
global.getApp = function () { return app }
global.getCurrentPages = function () { return [] }

const api = require('../miniprogram/utils/api.js')

async function run() {
  console.log('\n【换手机登录】')

  // 1. 新手机：登录 → 探测，openid 落到本机存储
  const me = await api.login()
  assert.strictEqual(me.openid, myOpenid, '登录应拿到真实 openid')
  assert.strictEqual(await api.probeCloud(), true, '探测应通过')

  // 2. 列表把「我的」全部拉回来，与我无关的不出现
  const list = await api.listRooms()
  const codes = list.map(function (r) { return r.code }).sort()
  assert.deepStrictEqual(codes, ['700001', '700002'], '只拉我参与的房间')
  assert.strictEqual(list.filter(function (r) { return r._local }).length, 0, '不应有任何房间被当成「本机」')

  // 3. 我的分数与房主身份都认得出（不依赖本机缓存）
  const own = list.filter(function (r) { return r.code === '700001' })[0]
  assert.strictEqual(own._you.seat, 0)
  assert.strictEqual(own._you.isOwner, true)
  const other = list.filter(function (r) { return r.code === '700002' })[0]
  assert.strictEqual(other._you.seat, 1)
  assert.strictEqual(other._you.isOwner, false)

  // 4. 本机没快照也能直接记分（走云端）
  assert.strictEqual((await api.getRoom('700001')).code, '700001', '新手机能直接打开云端房间')

  console.log('通过：登录即拉回账号下全部房间，不依赖本机缓存')
}

run().catch(function (e) {
  console.error('换手机测试失败：', e)
  process.exitCode = 1
})
