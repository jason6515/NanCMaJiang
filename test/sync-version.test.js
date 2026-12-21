/**
 * 房间同步：轮询只探版本，确认变了才拉整房。
 * 运行：node test/sync-version.test.js
 *
 * 背景：整房含 moves，500 局约 350KB。每轮全量轮询会持续吃流量，
 * 改成「小包探版本 + 变了才拉全量」，调用次数不变但流量降两个数量级。
 */
const assert = require('assert')
const Module = require('module')

/* 手动驱动定时器，避免测试真的等 3 秒 */
let tick = null
global.setInterval = function (fn) {
  tick = fn
  return 1
}
global.clearInterval = function () {}

/* watch 不可用 → 走轮询分支 */
global.wx = {
  cloud: {
    database: function () {
      throw new Error('watch unavailable')
    }
  }
}

let fullCalls = 0
let verCalls = 0
let version = { updatedAt: 1000, roundNo: 1, status: 'playing' }
let verFails = false
const pushes = []

const fakeApi = {
  cloudMode: function () { return true },
  isCloudRoom: function () { return true },
  decorate: function (doc) { return doc },
  getRoom: function () {
    fullCalls++
    // 整房文档本身就带 updatedAt / roundNo，轮询靠它建基线
    return Promise.resolve({
      code: '110213',
      updatedAt: version.updatedAt,
      roundNo: version.roundNo,
      status: version.status,
      seats: [],
      moves: []
    })
  },
  roomVersion: function () {
    verCalls++
    return Promise.resolve(verFails ? null : Object.assign({}, version))
  }
}

const load = Module._load
Module._load = function (request) {
  if (request === './api.js') return fakeApi
  return load.apply(this, arguments)
}

const sync = require('../miniprogram/utils/sync.js')

let passed = 0
function ok(name, cond, extra) {
  if (cond) {
    passed++
    console.log('  OK  ' + name)
    return
  }
  console.log('  FAIL ' + name + (extra ? '  → ' + JSON.stringify(extra) : ''))
  process.exitCode = 1
}

function flush() {
  return new Promise(function (r) { setTimeout(r, 0) })
}

async function run() {
  console.log('\n【房间同步：版本探测】')

  const syncer = sync.watchRoom('110213', function (room) { pushes.push(room) })
  assert.ok(tick, '应已启动轮询')

  tick()
  await flush()
  ok('首轮探版本并拉整房一次', fullCalls === 1 && pushes.length === 1, { fullCalls, pushes: pushes.length })
  ok('首轮探版本只发一次小包', verCalls === 1, { verCalls })

  tick()
  await flush()
  ok('版本未变不拉整房', fullCalls === 1 && verCalls === 2, { fullCalls, verCalls })
  ok('版本未变不推送', pushes.length === 1, { pushes })

  version = { updatedAt: 2000, roundNo: 2, status: 'playing' }
  tick()
  await flush()
  ok('版本变化才拉整房', fullCalls === 2 && verCalls === 3, { fullCalls, verCalls })
  ok('版本变化后推送新数据', pushes.length === 2, { pushes })

  // 未变化期间探测失败：回退整房，不能漏更新
  verFails = true
  tick()
  await flush()
  ok('探测失败回退整房', fullCalls === 3, { fullCalls })
  verFails = false

  syncer.stop()
  tick()
  await flush()
  ok('stop 后不再请求', fullCalls === 3, { fullCalls })

  console.log('\n———————————————')
  console.log('通过 ' + passed + ' 项')
}

run().catch(function (e) {
  console.error('同步测试失败：', e)
  process.exitCode = 1
})
