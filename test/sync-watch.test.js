/**
 * 房间同步：确保「任何人记完分，所有人都能立刻看到」。
 * 运行：node test/sync-watch.test.js
 *
 * 背景：开发者工具里实时通道常常建不起来（
 * `[realtime] Jo: current state (CLOSED) != expected from state`），
 * 此时 watch 既不给快照、也不回调 onError，页面会停在首帧；
 * 真机上还有一种更隐蔽的：watch 曾经好用，中途连接被回收，
 * 不报错也不再推送——只能靠心跳发现。
 */
const assert = require('assert')
const Module = require('module')

const realSetTimeout = global.setTimeout

/* 定时器手动驱动：0 延迟仍走真实定时器（Promise 调度要用） */
let timers = {}
let timerSeq = 0
let tickFn = null
let slots = [] // setInterval 槽位，clearInterval 后置 null

global.setTimeout = function (fn, ms) {
  if (!ms) return realSetTimeout(fn, 0)
  const id = ++timerSeq
  timers[id] = fn
  return id
}
global.clearTimeout = function (id) { delete timers[id] }
global.setInterval = function (fn, ms) {
  slots.push({ fn: fn, ms: ms })
  tickFn = fn
  return slots.length
}
global.clearInterval = function (id) { if (id) slots[id - 1] = null }

function live() {
  return slots.filter(function (s) { return s && s.fn })
}
/** 当前生效的定时器周期；0 表示没有定时器 */
function liveMs() {
  const a = live()
  return a.length ? a[a.length - 1].ms : 0
}
function fireTick() {
  const a = live()
  if (a.length) a[a.length - 1].fn()
  else if (tickFn) tickFn()
}

function fireTimers() {
  const ids = Object.keys(timers)
  ids.forEach(function (id) {
    const fn = timers[id]
    delete timers[id]
    fn()
  })
  return ids.length
}

/* watch 的行为由用例决定 */
let watchMode = 'silent' // silent | error | empty | doc | throw
let watchClosed = 0
let watchCreate = 0
let watchHandlers = null

/* 版本探测是否失败（模拟弱网） */
let verFail = false

/* 网络状态回调（模拟断网恢复） */
let netHandler = null

let platform = 'ios'
global.wx = {
  getSystemInfoSync: function () { return { platform: platform } },
  onNetworkStatusChange: function (fn) { netHandler = fn },
  offNetworkStatusChange: function (fn) { if (netHandler === fn) netHandler = null },
  cloud: {
    database: function () {
      return {
        collection: function () {
          return {
            where: function () {
              return {
                watch: function (handlers) {
                  watchHandlers = handlers
                  if (watchMode === 'throw') throw new Error('realtime not supported')
                  watchCreate++
                  return { close: function () { watchClosed++ } }
                }
              }
            }
          }
        }
      }
    }
  }
}

let fullCalls = 0
let verCalls = 0
const pushes = []
let room = { code: '110213', updatedAt: 1000, roundNo: 1, status: 'playing', seats: [], moves: [] }

const fakeApi = {
  cloudMode: function () { return true },
  isCloudRoom: function () { return true },
  decorate: function (doc) { return doc },
  getRoom: function () {
    fullCalls++
    return Promise.resolve(Object.assign({}, room))
  },
  roomVersion: function () {
    verCalls++
    if (verFail) return Promise.reject(new Error('probe timeout'))
    return Promise.resolve({ updatedAt: room.updatedAt, roundNo: room.roundNo, status: room.status })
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
  return new Promise(function (r) { realSetTimeout(r, 0) })
}

function reset() {
  fullCalls = 0
  verCalls = 0
  pushes.length = 0
  watchClosed = 0
  watchCreate = 0
  watchHandlers = null
  verFail = false
  netHandler = null
  timers = {}
  tickFn = null
  slots = []
  room = { code: '110213', updatedAt: 1000, roundNo: 1, status: 'playing', seats: [], moves: [] }
}

async function run() {
  console.log('\n【房间同步：确保全员立即看到最新数据】')

  // 1) 最常见的一种：watch 挂上但一直没动静（实时通道没建起来）
  reset()
  watchMode = 'silent'
  let syncer = sync.watchRoom('110213', function (r) { pushes.push(r) })
  ok('watch 挂上后不立刻轮询', fullCalls === 0)
  ok('watch 在线时只有心跳（5 秒）', liveMs() === 5000, { ms: liveMs() })
  ok('宽限计时已挂起', Object.keys(timers).length === 1)

  fireTimers()
  ok('宽限期到 → 关掉 watch 并转轮询', watchClosed === 1 && liveMs() === 2000, {
    watchClosed,
    ms: liveMs()
  })

  fireTick()
  await flush()
  ok('转轮询后能拿到房间', fullCalls === 1 && pushes.length === 1 && pushes[0].code === '110213', {
    fullCalls,
    pushes: pushes.length
  })

  // 2) watch 明确报错：立刻轮询，不用等宽限
  reset()
  watchMode = 'error'
  syncer = sync.watchRoom('110213', function (r) { pushes.push(r) })
  watchHandlers.onError(new Error('socket closed'))
  ok('onError 立即转轮询', liveMs() === 2000 && watchClosed === 1, {
    ms: liveMs(),
    watchClosed
  })

  // 3) 权限不足：watch 只给空快照，不报错
  reset()
  watchMode = 'empty'
  syncer = sync.watchRoom('110213', function (r) { pushes.push(r) })
  watchHandlers.onChange({ docs: [] })
  ok('空快照也转轮询', liveMs() === 2000 && live().length === 1)
  syncer.stop()
  ok('stop 后定时器全停', live().length === 0, { live: live().length })

  // 4) watch 正常：直接推送，不轮询
  reset()
  watchMode = 'doc'
  syncer = sync.watchRoom('110213', function (r) { pushes.push(r) })
  watchHandlers.onChange({ docs: [Object.assign({}, room)] })
  ok('watch 可用时直接推送', pushes.length === 1)
  fireTimers()
  ok('watch 可用时不退化成轮询', liveMs() === 5000, { ms: liveMs() })

  room = Object.assign({}, room, { updatedAt: 2000, roundNo: 2 })
  watchHandlers.onChange({ docs: [Object.assign({}, room)] })
  ok('watch 后续变更照常推送', pushes.length === 2)

  // 5) 看门狗已开轮询，watch 又活过来：收掉轮询，避免双份请求
  reset()
  watchMode = 'silent'
  syncer = sync.watchRoom('110213', function (r) { pushes.push(r) })
  fireTimers()
  ok('先由看门狗开轮询（2 秒）', liveMs() === 2000)
  watchHandlers.onChange({ docs: [Object.assign({}, room)] })
  ok('watch 恢复后回到心跳（5 秒）', liveMs() === 5000 && live().length === 1, { ms: liveMs() })

  // 6) 构造函数就抛错：直接轮询
  reset()
  watchMode = 'throw'
  syncer = sync.watchRoom('110213', function (r) { pushes.push(r) })
  ok('watch 构造抛错也走轮询', liveMs() === 2000 && watchCreate === 0)

  // 7) 开发者工具：实时通道不支持，直接轮询，不碰 watch
  reset()
  platform = 'devtools'
  syncer = sync.watchRoom('110213', function (r) { pushes.push(r) })
  ok('开发工具里直接轮询、不建 watch', liveMs() === 2000 && watchHandlers === null, {
    ms: liveMs(),
    watch: watchHandlers ? 'created' : 'none'
  })
  fireTick()
  await flush()
  ok('开发工具轮询能拿到房间', fullCalls === 1 && pushes.length === 1)
  syncer.stop()
  platform = 'ios'

  // 8) stop 之后一切静默
  reset()
  watchMode = 'silent'
  syncer = sync.watchRoom('110213', function (r) { pushes.push(r) })
  syncer.stop()
  ok('stop 关闭 watch', watchClosed === 1)
  fireTimers()
  ok('stop 后看门狗不再开轮询', live().length === 0, { live: live().length })

  // 9) 核心：watch 静默失效（不报错、不推送），心跳必须把新数据补上来
  reset()
  watchMode = 'doc'
  syncer = sync.watchRoom('110213', function (r) { pushes.push(r) })
  watchHandlers.onChange({ docs: [Object.assign({}, room)] })
  ok('先确认 watch 可用', pushes.length === 1 && watchCreate === 1)

  room = Object.assign({}, room, { updatedAt: 5000, roundNo: 3 })
  fireTick() // 他人记分了，但 watch 一声不响
  await flush()
  ok('心跳发现版本变了 → 立刻补拉整房', fullCalls === 1, { fullCalls })
  ok('补拉的数据立即上屏', pushes.length === 2 && pushes[1].roundNo === 3, {
    pushes: pushes.length
  })
  fireTick()
  await flush()
  ok('版本没再变就不重复拉整房', fullCalls === 1, { fullCalls })

  // 10) 乱序保护：迟到的旧快照不能把分数打回去
  const newer = Object.assign({}, room, { updatedAt: 6000, roundNo: 4 })
  watchHandlers.onChange({ docs: [newer] })
  ok('新快照正常上屏', pushes.length === 3)
  watchHandlers.onChange({ docs: [Object.assign({}, room, { updatedAt: 4500, roundNo: 2 })] })
  ok('更旧的快照被丢弃（不会看到分数倒退）', pushes.length === 3, { pushes: pushes.length })

  // 11) 同版本重复推送只上屏一次
  watchHandlers.onChange({ docs: [Object.assign({}, newer)] })
  ok('同版本重复推送去重', pushes.length === 3, { pushes: pushes.length })

  // 12) 连续漏推 3 次：判定连接已死，重建 watch
  reset()
  watchMode = 'doc'
  syncer = sync.watchRoom('110213', function (r) { pushes.push(r) })
  watchHandlers.onChange({ docs: [Object.assign({}, room)] })
  for (let i = 1; i <= 3; i++) {
    room = Object.assign({}, room, { updatedAt: 1000 + i * 1000 })
    fireTick()
    await flush()
  }
  ok('连续漏推 3 次后重建 watch', watchCreate === 2, { watchCreate })
  ok('重建期间数据照旧补齐', pushes.length === 4, { pushes: pushes.length })

  // 13) 网络恢复：不等心跳，立刻拉一次最新
  reset()
  watchMode = 'doc'
  syncer = sync.watchRoom('110213', function (r) { pushes.push(r) })
  watchHandlers.onChange({ docs: [Object.assign({}, room)] })
  fullCalls = 0
  ok('网络回调已注册', typeof netHandler === 'function')
  netHandler({ isConnected: false })
  await flush()
  ok('断网事件不触发拉取', fullCalls === 0, { fullCalls })
  netHandler({ isConnected: true })
  await flush()
  ok('恢复联网立刻拉最新数据', fullCalls === 1, { fullCalls })
  ok('恢复联网后重建 watch', watchCreate === 2, { watchCreate })

  // 14) 弱网：探测连续失败仍补拉，但超过上限就停手，别把弱网打死
  reset()
  platform = 'devtools'
  verFail = true
  syncer = sync.watchRoom('110213', function (r) { pushes.push(r) })
  for (let i = 0; i < 5; i++) {
    fireTick()
    await flush()
  }
  ok('弱网前几次仍拉整房兜底', fullCalls === 3, { fullCalls })
  ok('连续失败超上限后不再拉整房', fullCalls <= 3 && verCalls === 5, { verCalls })
  syncer.stop()
  verFail = false
  platform = 'ios'

  // 15) 非云房间 / 未上云：不建任何监听
  reset()
  const localApi = Object.assign({}, fakeApi, { cloudMode: function () { return false } })
  Module._load = function (request) {
    if (request === './api.js') return localApi
    return load.apply(this, arguments)
  }
  delete require.cache[require.resolve('../miniprogram/utils/sync.js')]
  const syncLocal = require('../miniprogram/utils/sync.js')
  const s2 = syncLocal.watchRoom('110213', function () { pushes.push(1) })
  ok('本地房间不建 watch、不轮询', watchHandlers === null && live().length === 0)
  s2.stop()

  console.log('\n———————————————')
  console.log('通过 ' + passed + ' 项')
}

run().catch(function (e) {
  console.error('同步测试失败：', e)
  process.exitCode = 1
})
