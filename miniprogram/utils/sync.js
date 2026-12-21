/**
 * 房间实时同步：优先云数据库 watch，失效时自动退化为轮询。
 *
 * 「任何人记完分，所有人立刻看到」由三层保证：
 *   1. watch 推送（真机正常路径）：其他成员亚秒级收到
 *   2. 心跳探测（watch 静默失效）：每 5 秒探一次版本，变了立刻补拉整房
 *   3. 轮询（watch 建不起来）：每 2 秒探一次版本，变了才拉整房
 *
 * watch 有四种「不工作」的表现：
 *   1. 直接报错（断网、无权限）        → onError
 *   2. 只给空快照、不报错（读权限不足）→ onChange 里 docs 为空
 *   3. 连实时通道都建不起来，既不给快照也不回调（开发者工具常见：
 *      `[realtime] Jo: current state (CLOSED) != expected from state`）
 *      → 靠宽限期看门狗兜住
 *   4. 曾经好用，中途连接被回收，却既不报错也不再推送
 *      → 靠心跳兜住；连续漏推 3 次直接重建 watch
 *
 * 乱序保护：网络抖动时 watch 推送与整房拉取可能乱序到达，旧快照会让
 * 分数「倒退」，比已上屏数据更旧的一律丢弃。
 */
const api = require('./api.js')

/* watch 不可用时的轮询周期：2 秒探一次版本 */
const POLL_MS = 2000
/* watch 可用时的心跳周期：只探版本，兜住静默失效 */
const HEARTBEAT_MS = 5000
/* watch 首次快照的宽限：超时仍无动静就当它连不上 */
const WATCH_GRACE_MS = 2500
/* 连续漏推多少次判定 watch 连接已死，需要重建 */
const REBUILD_AFTER_MISS = 3
/* 探测连续失败多少次后暂缓整房拉取（弱网下别把自己打死），等网络恢复再补 */
const MAX_PROBE_FAIL = 3

/**
 * 开发者工具的实时通道不可用（控制台会打
 * `[realtime] ... current state (CLOSED)` / `reportRealtimeAction:fail not support`），
 * 那里直接轮询：省掉每次进房都白跑一遍实时登录，也免掉这串报错。
 * 真机不受影响，仍优先 watch。
 */
function realtimeAvailable() {
  try {
    const info = wx.getSystemInfoSync ? wx.getSystemInfoSync() : null
    return !info || info.platform !== 'devtools'
  } catch (e) {
    return true
  }
}

function watchRoom(code, onChange) {
  let watcher = null
  let timer = null
  let grace = null
  let netHandler = null
  let alive = true
  let busy = false
  let mode = 'idle' // idle | watch | poll
  /* watch 是否真的推到过快照（推过才算「可用」） */
  let watchUp = false
  /* watch 在线却漏推的次数 */
  let silentMiss = 0
  /* 版本探测连续失败次数 */
  let probeFail = 0
  /* 已上屏的最新 updatedAt：小于它的快照一律丢弃 */
  let lastVer = 0
  let hasPushed = false

  function versionOf(doc) {
    return Number((doc && doc.updatedAt) || 0)
  }

  /** 统一出口：去重 + 单调性保护，保证页面只会拿到更新的一份 */
  function apply(doc) {
    if (!alive || !doc) return
    const v = versionOf(doc)
    if (v && lastVer && v < lastVer) return // 乱序旧包
    if (v && hasPushed && v === lastVer) return // 同版本重复推送
    if (v) {
      lastVer = v
      hasPushed = true
    }
    onChange(api.decorate(doc))
  }

  /** 整房含 moves（500 局约 350KB），确认有变化才拉 */
  function full() {
    return api.getRoom(code).then(function (room) {
      apply(room)
    })
  }

  function startTimer(ms) {
    if (timer) clearInterval(timer)
    timer = setInterval(tick, ms)
  }

  function stopTimer() {
    if (!timer) return
    clearInterval(timer)
    timer = null
  }

  function stopWatch() {
    if (!watcher) return
    try {
      watcher.close()
    } catch (e) {}
    watcher = null
  }

  function stopGrace() {
    if (!grace) return
    clearTimeout(grace)
    grace = null
  }

  /**
   * 探一次版本：变了才拉整房。
   * 探测失败时退回整房——宁可多传一次，也不能漏掉更新。
   */
  function tick() {
    if (busy || !alive) return Promise.resolve()
    busy = true
    let missed = false
    return api
      .roomVersion(code)
      .then(function (v) {
        probeFail = 0
        const nv = Number((v && v.updatedAt) || 0)
        if (!nv) return full() // 版本拿不到（云端异常 / 降级）：直接整房核对
        if (lastVer && nv <= lastVer) return null
        missed = true
        return full()
      })
      .catch(function () {
        probeFail++
        // 连续失败说明网络已经不行了，别再每轮拉 350KB 加重负担
        if (probeFail > MAX_PROBE_FAIL) return null
        return full().catch(function () {})
      })
      .then(
        function () {
          busy = false
          if (missed) noteMissed()
          else silentMiss = 0
        },
        function () {
          busy = false
        }
      )
  }

  /** watch 在线却要等心跳补数据 = 漏推；连续多次就当连接已死，重建 */
  function noteMissed() {
    if (!alive || mode !== 'watch' || !watchUp) return
    silentMiss++
    if (silentMiss < REBUILD_AFTER_MISS) return
    silentMiss = 0
    openWatch()
  }

  function usePoll() {
    mode = 'poll'
    watchUp = false
    stopGrace()
    startTimer(POLL_MS)
  }

  function openWatch() {
    if (!alive) return
    stopWatch()
    stopGrace()
    mode = 'watch'
    watchUp = false
    try {
      watcher = wx.cloud
        .database()
        .collection('rooms')
        .where({ code: code })
        .watch({
          onChange: function (snap) {
            const docs = (snap && snap.docs) || []
            if (!docs.length) {
              // 权限不足时 watch 只给空快照、不报错，改用轮询
              stopWatch()
              usePoll()
              return
            }
            watchUp = true
            silentMiss = 0
            stopGrace()
            if (mode === 'poll') {
              // 看门狗判定过早：通道其实还活着，切回心跳，别再每 2 秒探测
              mode = 'watch'
              startTimer(HEARTBEAT_MS)
            }
            apply(docs[0])
          },
          onError: function () {
            stopWatch()
            usePoll()
          }
        })
    } catch (e) {
      usePoll()
      return
    }
    // 推送路径在，定时器只做心跳，兜住「连接被回收但不报错」
    startTimer(HEARTBEAT_MS)
    grace = setTimeout(function () {
      grace = null
      if (!alive || !watcher) return
      // 宽限期内一份快照都没来：实时通道不可用，改轮询
      stopWatch()
      usePoll()
    }, WATCH_GRACE_MS)
  }

  /** 网络恢复：断网期间 watch 多半已被回收，重建并立刻补一次最新数据 */
  function onNet(res) {
    if (!alive || !res || !res.isConnected) return
    probeFail = 0
    silentMiss = 0
    // 之前可能因断网降级成轮询，恢复后重新争取回到推送通道（失败会自动退回轮询）
    if (realtimeAvailable()) openWatch()
    full().catch(function () {})
  }

  function stop() {
    alive = false
    stopWatch()
    stopTimer()
    stopGrace()
    if (netHandler) {
      try {
        wx.offNetworkStatusChange(netHandler)
      } catch (e) {}
      netHandler = null
    }
  }

  // 还没上云的房间云端查不到，watch 只会给空快照，页面自身刷新即可
  if (!api.cloudMode() || !api.isCloudRoom(code)) return { stop: stop }

  try {
    if (wx.onNetworkStatusChange) {
      netHandler = onNet
      wx.onNetworkStatusChange(netHandler)
    }
  } catch (e) {
    netHandler = null
  }

  if (!realtimeAvailable()) {
    usePoll()
    return { stop: stop, mode: function () { return mode } }
  }

  openWatch()
  return { stop: stop, mode: function () { return mode } }
}

module.exports = { watchRoom: watchRoom }
