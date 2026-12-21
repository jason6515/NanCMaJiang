/*
 * 身份归属：云端房间认登录 openid，本机专属房间认本机 id。
 * 锁住「实时推送来的房间认不出自己」这个坑：watch 给的是数据库原始文档，
 * 没有 _you，只能靠座位里的 openid 反查。
 */
const assert = require('assert')

const storage = {
  nc_openid: 'real-openid',
  nc_local_id: 'local-abc'
}

global.wx = {
  getStorageSync: function (k) { return storage[k] === undefined ? '' : storage[k] },
  setStorageSync: function (k, v) { storage[k] = v }
}

let cloudReady = true
global.getApp = function () { return { globalData: { cloudReady: cloudReady } } }

const api = require('../miniprogram/utils/api.js')

function room(seatOpenid, ownerOpenid) {
  return {
    code: '839201',
    ownerOpenid: ownerOpenid,
    seats: [{ openid: seatOpenid, nick: '甲' }, null, null, null],
    totals: [0, 0, 0, 0],
    moves: []
  }
}

function run() {
  let passed = 0
  function ok(name, fn) {
    fn()
    passed++
    console.log('  OK  ' + name)
  }

  console.log('\n【身份归属】')

  ok('云端房间：登录 openid 在座 → 座位与房主都认得出', function () {
    const r = api.decorate(room('real-openid', 'real-openid'))
    assert.strictEqual(r._you.seat, 0)
    assert.strictEqual(r._you.isOwner, true)
  })

  ok('云端房间里不是自己：座位为 -1，不误判成房主', function () {
    const r = api.decorate(room('someone-else', 'someone-else'))
    assert.strictEqual(r._you.seat, -1)
    assert.strictEqual(r._you.isOwner, false)
  })

  ok('本机专属房间：座位里是本机 id 也认得出', function () {
    cloudReady = true // 已切云，但本机房间的座位里存的是本机 id
    const r = api.decorate(room('local-abc', 'local-abc'))
    assert.strictEqual(r._you.seat, 0)
    assert.strictEqual(r._you.isOwner, true)
  })

  ok('本机模式下没有登录 openid 也不影响', function () {
    cloudReady = false
    const r = api.decorate(room('local-abc', 'local-abc'))
    assert.strictEqual(r._you.seat, 0)
  })

  ok('decorate 补齐 status 与合并后的房规', function () {
    const r = api.decorate(room('real-openid', 'real-openid'))
    assert.strictEqual(r.status, 'playing')
    assert.ok(r.ruleConfig && typeof r.ruleConfig.deGuoMul === 'number')
  })

  console.log('\n———————————————')
  console.log('通过 ' + passed + ' 项')
}

run()
