/**
 * 数据层门面：云端权威、本机留副本。
 * 云端不可用时自动降级到本机（标记待同步），恢复后自动补传，不阻塞记分。
 *
 * 底层分别落在：
 *   store.js   本机存储（房间快照 / 档案 / 身份）
 *   session.js 登录态与用户档案
 *   cloud.js   云调用（超时 / 错误归一）
 *   cache.js   列表缓存；guard.js 并发去重与冷却
 *   qr.js      小程序码与房号解析
 * 这里只做业务编排，页面只跟这一层打交道。
 */
const scoring = require('./scoring.js')
const ops = require('./roomOps.js')
const cache = require('./cache.js')
const guard = require('./guard.js')
const cloud = require('./cloud.js')
const store = require('./store.js')
const session = require('./session.js')
const qr = require('./qr.js')
const C = require('./constants.js')

const KEY = C.KEY

/* 列表缓存：只存摘要（不含 moves），单页 20 条约 8KB */
const LIST_KEY = 'rooms:page:'

/** 启动探测顺带拿到的第一页：10 秒内首页 / 历史直接复用，省掉一次云调用 */
let bootSnapshot = null

/**
 * 列表版本号：任何写操作（记分 / 结束 / 建房 / 退房 / 删除）都 +1。
 * 首页、历史各自记住上次看到的版本，回到页面时发现变了就强制重拉，
 * 不用再靠「1 分钟热启动窗口」猜数据新不新。
 */
let listVer = 0

function invalidateList() {
  listVer++
  bootSnapshot = null
  guard.reset()
  cache.drop(LIST_KEY + 'all')
  cache.drop(LIST_KEY + 'playing')
  cache.drop(LIST_KEY + 'ended')
}

/** 当前列表版本；页面存一份，onShow 时对比 */
function listVersion() {
  return listVer
}

function cloudMode() {
  return cloud.mode()
}

/* ------------------------- 本机后端 ------------------------- */
function listLocal() {
  return store
    .readRooms()
    .map(store.decorateLocal)
    .sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0) })
}

/** 本机模式下的全部动作：与云函数同名同语义，只是数据落本机 */
function localCallRaw(action, payload) {
  const p = payload || {}
  const openid = store.localOpenid()
  const list = store.readRooms()

  if (action === 'create') {
    let code = String(Math.floor(100000 + Math.random() * 900000))
    while (store.findLocalRoom(list, code)) code = String(Math.floor(100000 + Math.random() * 900000))
    const profile = store.getProfile()
    const room = ops.makeRoom({
      code: code,
      name: p.name,
      openid: openid,
      nick: p.nick || profile.nick,
      avatar: profile.avatar,
      ruleConfig: p.ruleConfig || store.defaultRules(),
      fillFour: true
    })
    // 有云端环境就先当「待上云」，联网后整桌推上去，换手机才不会丢
    if (cloud.enabled()) room._pending = true
    return Promise.resolve(store.saveLocalRoom(room))
  }

  if (action === 'list') return Promise.resolve(listLocal())

  const room = store.findLocalRoom(list, p.code)
  if (!room) return Promise.reject(new Error('房间不存在，请核对房号'))

  if (action === 'join') {
    const res = ops.joinPatch(room, openid, p.nick, p.avatar)
    if (!res.ok) return Promise.reject(new Error(res.msg))
    if (res.patch) Object.assign(room, res.patch)
    return Promise.resolve(store.saveLocalRoom(room))
  }

  if (action === 'get') return Promise.resolve(store.decorateLocal(room))

  // 已结束的房间只读；delete / resume / end 属于房间级动作，不受限
  if (ops.statusOf(room) === ops.STATUS.ENDED && ops.READONLY_ACTIONS.indexOf(action) >= 0) {
    return Promise.reject(new Error('本房已结束记分，不能再修改'))
  }

  if (action === 'setBanker') {
    const seat = parseInt(p.seat, 10)
    if (isNaN(seat) || seat < 0 || seat > 3) return Promise.reject(new Error('座位无效'))
    room.bankerSeat = seat
    return Promise.resolve(store.saveLocalRoom(room))
  }

  if (action === 'rename') {
    const res = ops.renamePatch(room, parseInt(p.seat, 10), p.nick, openid, room.ownerOpenid === openid)
    if (!res.ok) return Promise.reject(new Error(res.msg))
    Object.assign(room, res.patch)
    return Promise.resolve(store.saveLocalRoom(room))
  }

  if (action === 'addSeat') {
    const res = ops.addSeatPatch(room, p.seat, p.nick, openid)
    if (!res.ok) return Promise.reject(new Error(res.msg))
    Object.assign(room, res.patch)
    return Promise.resolve(store.saveLocalRoom(room))
  }

  if (action === 'kick') {
    const res = ops.kickPatch(room, p.seat, openid)
    if (!res.ok) return Promise.reject(new Error(res.msg))
    Object.assign(room, res.patch)
    return Promise.resolve(store.saveLocalRoom(room))
  }

  if (action === 'setPermission') {
    if (room.ownerOpenid !== openid) return Promise.reject(new Error('只有房主可以改权限'))
    room.permission = p.permission === ops.PERM.OWNER ? ops.PERM.OWNER : ops.PERM.ALL
    return Promise.resolve(store.saveLocalRoom(room))
  }

  if (action === 'setRules') {
    if (room.ownerOpenid !== openid) return Promise.reject(new Error('只有房主可以修改房规'))
    room.ruleConfig = scoring.sanitizeRules(p.ruleConfig)
    return Promise.resolve(store.saveLocalRoom(room))
  }

  if (action === 'leave') {
    Object.assign(room, ops.leavePatch(room, openid))
    return Promise.resolve(store.saveLocalRoom(room))
  }

  if (action === 'end') {
    const res = ops.endPatch(room, openid)
    if (!res.ok) return Promise.reject(new Error(res.msg))
    Object.assign(room, res.patch)
    return Promise.resolve(store.saveLocalRoom(room))
  }

  if (action === 'resume') {
    const res = ops.resumePatch(room, openid)
    if (!res.ok) return Promise.reject(new Error(res.msg))
    Object.assign(room, res.patch)
    return Promise.resolve(store.saveLocalRoom(room))
  }

  if (action === 'submitRound') {
    if (!ops.canEdit(room, openid)) return Promise.reject(new Error('房主已设置仅本人可操作'))
    const round = scoring.sanitizeRound(p.round)
    round.dealerSeat = room.bankerSeat || 0
    const result = scoring.calcRound(round, scoring.mergeRules(room.ruleConfig))
    if (!result.ok) return Promise.reject(new Error(result.error))

    const applied = ops.scoreMove(room, round, result, ops.operatorOf(room, openid))
    if (!applied.ok) return Promise.reject(new Error(applied.msg))
    Object.assign(room, applied.patch)
    store.saveLocalRoom(room)
    return Promise.resolve({ room: store.decorateLocal(room), result: result, move: applied.move })
  }

  if (action === 'undo') {
    if (!ops.canEdit(room, openid)) return Promise.reject(new Error('房主已设置仅本人可操作'))
    const res = ops.undoPatch(room, ops.operatorOf(room, openid))
    if (!res.ok) return Promise.reject(new Error(res.msg))
    Object.assign(room, res.patch)
    return Promise.resolve(store.saveLocalRoom(room))
  }

  if (action === 'delete') {
    if (room.ownerOpenid !== openid) return Promise.reject(new Error('只有房主可以删除房间'))
    if (ops.statusOf(room) !== ops.STATUS.ENDED) return Promise.reject(new Error('请先结束记分再删除'))
    store.removeLocalRoom(room.code)
    return Promise.resolve({ deleted: true, code: room.code })
  }

  return Promise.reject(new Error('未知操作'))
}

/**
 * 本机分支的写操作同样要让列表版本 +1：
 * 断网时结束房间，回到首页也要立刻从「进行中」里消失，而不是等联网。
 */
function localCall(action, payload) {
  return localCallRaw(action, payload).then(function (res) {
    if (WRITE_ACTIONS[action]) invalidateList()
    return res
  })
}

/* ------------------------- 云端后端 ------------------------- */
/** 会改变列表内容的动作：成功后清掉列表缓存，下次读网络 */
const WRITE_ACTIONS = {
  create: true, import: true, join: true, leave: true,
  addSeat: true, kick: true,
  end: true, resume: true, delete: true, submitRound: true, undo: true
}

/** 补传期间不写本机镜像：中途失败时不会覆盖掉还没补传的局 */
let replaying = false

function cloudCall(action, payload) {
  return cloud.callRoom(action, payload).then(function (r) {
    // 列表带游标信息，不能只留 data 数组
    if (action === 'list') {
      return {
        items: Array.isArray(r.data) ? r.data : [],
        next: r.next || '',
        hasMore: !!r.hasMore,
        total: typeof r.total === 'number' ? r.total : -1,
        counts: r.counts || null
      }
    }
    if (action === 'submitRound') {
      if (!replaying) store.mirrorRoom(r.data)
      invalidateList()
      return { room: r.data, result: r.result, move: r.move }
    }
    // 整桌上云：existed 表示云端已有同房号，前端改为只补尾巴
    if (action === 'import') {
      // 已存在时先别覆盖本机——本机多出来的局还要靠它补
      if (r.data && r.data.code && !r.existed) store.mirrorRoom(r.data)
      invalidateList()
      return { room: r.data, existed: !!r.existed }
    }
    // 删除返回的是被删掉的房号，不能当房间写回本机快照
    if (action !== 'delete' && r.data && r.data.code) store.mirrorRoom(r.data)
    if (WRITE_ACTIONS[action]) invalidateList()
    return r.data
  })
}

/* ------------------------- 云端可用性探测 ------------------------- */
/** 启动探测：room 云函数不可用时立刻全局降级，避免出现「列表能看、进房失败」的半瘫状态 */
let cloudProbePromise = Promise.resolve(true)
/** 探测是否还在路上：进房这类关键动作不必等它，见 call() 的快速通道 */
let probing = false

function probeCloud() {
  if (!cloud.enabled()) {
    cloudProbePromise = Promise.resolve(false)
    return cloudProbePromise
  }
  // 先等登录落定（失败也继续），否则首次打开会拿本机 id 去认「我」
  probing = true
  cloudProbePromise = Promise.resolve(session.inflight())
    .catch(function () { return null })
    .then(probeOnce)
    .then(
      function (v) {
        probing = false
        return v
      },
      function (e) {
        probing = false
        throw e
      }
    )
  return cloudProbePromise
}

function probeOnce() {
  return cloud
    .callFunction('room', { action: 'list' })
    .then(
      function (res) {
        const r = (res && res.result) || {}
        // 返回结构不对说明这个环境里跑的不是本项目的 room 函数，宁可先走本机
        if (!(r.ok && Array.isArray(r.data))) {
          cloud.setReady(false)
          scheduleRecheck()
          return false
        }
        if (r.ver !== 'v8') {
          console.warn('[NCMJ] 云函数 room 版本较旧（' + (r.ver || '未知') + '），建议重新上传部署')
        }
        markCloudUp()
        // 探测的这次 list 结果直接给首页 / 历史用，启动阶段不再多发一次请求
        bootSnapshot = { at: Date.now(), rooms: Array.isArray(r.data) ? r.data : [] }
        if (r.openid) {
          try { wx.setStorageSync(KEY.OPENID, r.openid) } catch (e) {}
        }
        return true
      },
      function () {
        cloud.setReady(false)
        scheduleRecheck()
        return false
      }
    )
}

function markCloudUp() {
  cloud.setReady(true)
  recheckTry = 0
  if (recheckTimer) {
    clearTimeout(recheckTimer)
    recheckTimer = null
  }
  // 云回来了：重新登录一次拿准 openid，再把本机攒着的房间整桌推上去
  session.reset()
  setTimeout(function () { flushPending() }, 300)
}

function markCloudDown() {
  cloud.setReady(false)
  scheduleRecheck()
}

/* ------------------- 断网自动重连（不需要重启小程序） ------------------- */
let recheckTimer = null
let recheckTry = 0

/** 只有真机环境才排重试定时器，测试里没有网络事件，不排 */
function canRecheck() {
  return typeof wx !== 'undefined' && typeof wx.onNetworkStatusChange === 'function'
}

function scheduleRecheck() {
  // 退避重试 5 次（3s→8s→20s→45s→90s）还不通就停手，别在后台无休止地打云函数；
  // 之后回到前台（app.onShow）仍会立刻再试一次。
  if (recheckTimer || !canRecheck() || recheckTry >= C.RECHECK_STEPS.length) return
  recheckTry++
  recheckTimer = setTimeout(function () {
    recheckTimer = null
    if (cloudMode()) {
      recheckTry = 0
      return
    }
    probeCloud()
  }, C.RECHECK_STEPS[recheckTry - 1])
}

/** 回到前台 / 点了刷新时调用：有网就立刻再试一次，不用等定时器 */
function retryCloud() {
  if (!cloud.enabled() || cloudMode()) return Promise.resolve(cloudMode())
  return probeCloud()
}

/* ------------------- 本机攒下的房间 / 局：自动上云 ------------------- */
let flushing = false

/** 本机所有房间推上云：新桌整桌导入，已有的只补落后的局 */
function flushPending() {
  if (flushing || !cloudMode()) return Promise.resolve(0)
  const targets = store.pendingRooms()
  if (!targets.length) return Promise.resolve(0)
  flushing = true
  replaying = true
  let done = 0
  let chain = Promise.resolve()
  targets.forEach(function (local) {
    chain = chain.then(function () {
      return pushRoom(local).then(function (ok) {
        if (ok) done++
      })
    })
  })
  const finish = function () {
    flushing = false
    replaying = false
    return done
  }
  return chain.then(finish, finish)
}

/** 只把服务端认识的字段传上去，本机的 _mirror / _pending / _you 一概不带 */
function exportRoom(r) {
  return {
    code: r.code,
    name: r.name || '',
    seats: r.seats || [],
    bankerSeat: r.bankerSeat || 0,
    roundNo: r.roundNo || 1,
    totals: r.totals || [0, 0, 0, 0],
    moves: r.moves || [],
    ruleConfig: r.ruleConfig || {},
    status: r.status === ops.STATUS.ENDED ? ops.STATUS.ENDED : ops.STATUS.PLAYING,
    endedAt: r.endedAt || 0,
    endedBy: r.endedBy || '',
    createdAt: r.createdAt || Date.now()
  }
}

/**
 * 一桌推上云：云端没有就整份导入，已有就只补落后的局，避免重复记账。
 */
function pushRoom(local) {
  const code = String(local.code)
  return cloudCall('import', { room: exportRoom(local) })
    .then(function (res) {
      if (res && res.existed) return reconcileRoom(local, res.room)
      // 整桌导入成功：云端文档已覆盖本机副本，待同步标记随之消失
      store.clearPending(code)
      return true
    })
    .catch(function () { return false })
}

/**
 * 补局：按「云端已有几局」补尾巴。
 * 不按 move id 比对——云端 id 是服务端生成的，补传中断重试会同一局记两遍。
 */
function reconcileRoom(local, cloudRoom) {
  const code = String(local.code)
  const localScore = (local.moves || []).filter(function (m) {
    return m && m.type === 'score' && !m.undone && m.input
  })
  const known = cloudRoom || {}

  return Promise.resolve(known)
    .then(function (room) {
      if (!room || !room.code) return false
      const cloudScore = (room.moves || []).filter(function (m) {
        return m && m.type === 'score' && !m.undone
      })
      if (cloudScore.length >= localScore.length) {
        store.clearPending(code)
        return true
      }

      // 云端落后，补尾部；这期间别人记的会留在前面，以云端为准
      const missing = localScore.slice(cloudScore.length)
      let p = Promise.resolve()
      missing.forEach(function (m) {
        p = p
          .then(function () {
            return cloudCall('setBanker', { code: code, seat: m.input.dealerSeat || 0 })
          })
          .then(function () {
            return cloudCall('submitRound', { code: code, round: m.input })
          })
      })
      return p.then(function () {
        if (local.status === ops.STATUS.ENDED && room.status !== ops.STATUS.ENDED) {
          return cloudCall('end', { code: code })
        }
        return true
      })
    })
    .then(function (ok) {
      if (!ok) return false
      store.clearPending(code)
      // 补完拉一次云端最新状态写回本机（含这期间别人的记录）
      return cloudCall('get', { code: code })
        .then(function (room) {
          if (room && room.code) store.mirrorRoom(room)
          return true
        })
        .catch(function () { return true })
    })
    .catch(function () { return false })
}

/** 云端列表与本机待上云的房间合并：云端为准，本机只补云端还缺的那几桌 */
function mergeRooms(cloudRooms) {
  const byCode = {}
  const out = []
  ;(cloudRooms || []).forEach(function (r) {
    if (!r || !r.code) return
    byCode[r.code] = true
    out.push(store.decorateLocal(Object.assign({}, r, { _mirror: false })))
  })
  const now = Date.now()
  store.readRooms().forEach(function (r) {
    if (!r || !r.code) return
    if (byCode[r.code]) return
    // 已上云又被云端列表否决（房间被删）：旧镜像留一小时防抖，之后清掉；
    // 还没上云的本机房间必须显示，它们正等着 flushPending 推上去
    if (r._mirror && !r._pending && now - (r.updatedAt || 0) > C.TTL.MIRROR_GRACE) return
    out.push(store.decorateLocal(r))
  })
  return out.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0) })
}

let fallbackNotified = false

/** 云函数不可用时统一降级：所有动作都退到本机，而不是只降级建桌/列表 */
function degrade(err, action, payload) {
  markCloudDown()
  if (!fallbackNotified) {
    fallbackNotified = true
    try { wx.showToast({ title: '离线中，联网后自动同步', icon: 'none' }) } catch (e) {}
  }
  return localCall(action, payload).then(function (res) {
    // 写操作算「本机已生效、云端还欠着」，等网络回来自动补
    if (payload && payload.code && action !== 'get' && action !== 'list' && action !== 'delete') {
      store.markPending(payload.code)
    }
    return res
  })
}

function call(action, payload) {
  const p = payload || {}
  /**
   * 快速通道：登录已经落定、云端环境也在，但启动探测（一次额外的 list）还没回来时，
   * 进房直接发请求，不等那一轮往返——回来后再让探测自己收尾。
   * 失败仍走原来的降级路径，语义不变。
   */
  if (probing && (action === 'get' || action === 'join') && !session.loggedOut() &&
      cloud.enabled() && !(p.code && store.localAuthRoom(p.code))) {
    return cloudCall(action, p).then(
      function (res) {
        cloud.setReady(true)
        return res
      },
      function (err) {
        if (!cloud.isInfra(err)) throw err
        return degrade(err, action, p)
      }
    )
  }
  // 等启动探测结束，避免探测还没回来就先走了一次注定失败的云调用
  return cloudProbePromise.then(function () {
    if (!cloudMode()) return localCall(action, p)
    // 这桌云端还没有有效副本：读写先留在本机，后台推到云端后再改走云端
    if (p.code && store.localAuthRoom(p.code)) {
      scheduleUpload()
      return localCall(action, p)
    }
    return cloudCall(action, p).catch(function (err) {
      if (cloud.isInfra(err)) return degrade(err, action, p)
      throw err
    })
  })
}

/** 在房间页记分时顺手推一次，不必等到下次启动 */
let uploadTimer = null
function scheduleUpload() {
  if (uploadTimer || !cloudMode()) return
  uploadTimer = setTimeout(function () {
    uploadTimer = null
    if (!flushing) flushPending()
  }, 800)
}

/* ------------------------- 对外接口 ------------------------- */
function login(options) {
  return session.login(options)
}

/** 主动退出：清本地登录态与列表缓存 */
function logout() {
  session.logout()
  bootSnapshot = null
  guard.reset()
}

/**
 * 我的汇总：直接读 stats/<openid> 那一条，不再为角标 count 全表。
 * 30 秒内复用，断网 / 未登录时按本机列表兜底。
 */
function userStats(options) {
  const o = options || {}
  return cloudProbePromise.then(function () {
    if (!cloudMode() || session.loggedOut()) return localCounts()
    return guard
      .throttle('userStats', o.force ? 0 : C.TTL.STATS, function () {
        return cloudCall('myStats', {})
      })
      .then(function (r) { return normalizeCounts(r) })
      .catch(function () { return localCounts() })
  })
}

function localCounts() {
  const list = store.readRooms()
  return {
    all: list.length,
    playing: list.filter(function (r) { return ops.statusOf(r) !== ops.STATUS.ENDED }).length,
    ended: list.filter(function (r) { return ops.statusOf(r) === ops.STATUS.ENDED }).length
  }
}

function normalizeCounts(r) {
  const d = r && (r.data !== undefined ? r.data : r)
  if (!d || typeof d.all !== 'number') return localCounts()
  return { all: d.all || 0, playing: d.playing || 0, ended: d.ended || 0 }
}

function createRoom(ruleConfig, name) {
  if (session.loggedOut()) return Promise.reject(new Error('请先微信一键登录'))
  const p = store.getProfile()
  // 头像带云文件 ID（本机路径别人读不到）；没有就留空
  return call('create', {
    nick: p.nick,
    avatar: p.avatarCloud || '',
    name: name || '',
    ruleConfig: ruleConfig || store.defaultRules()
  })
}

function joinRoom(code) {
  if (session.loggedOut()) return Promise.reject(new Error('请先微信一键登录'))
  const p = store.getProfile()
  return call('join', { code: String(code).trim(), nick: p.nick, avatar: p.avatarCloud || '' })
}

function getRoom(code) {
  return call('get', { code: String(code).trim() })
}

/**
 * 只问「房间变没变」：云端投影几个小字段（约 200 字节），
 * 轮询用它代替整房（500 局约 350KB）。
 * @returns {Promise<{updatedAt:number, roundNo:number, status:string}|null>}
 */
function roomVersion(code) {
  return cloudProbePromise.then(function () {
    if (!cloudMode()) return null
    return cloud.callRoom('get', { code: String(code).trim(), lite: true }).then(function (r) {
      return r.data || null
    })
  }).catch(function () {
    return null
  })
}

/** 同步读缓存：页面首帧先用它渲染，不等网络 */
function listCached(status) {
  const hit = cache.read(LIST_KEY + (status || 'all'))
  return hit.has && Array.isArray(hit.value) ? hit.value : []
}

/**
 * 房间快照（本机镜像）：进房首帧先用它把分数、座位、流水画出来，
 * 云端的整房回来再覆盖，省掉一屏空白与转圈。
 * 没有快照就返回 null，页面照常等网络。
 */
function cachedRoom(code) {
  const hit = store.findLocalRoom(store.readRooms(), String(code || '').trim())
  if (!hit) return null
  // 「我」按当前登录身份重算：换号后不会把上一任的座位当成自己
  const copy = Object.assign({}, hit)
  delete copy._you
  return store.decorateLocal(copy)
}

/**
 * 分页拉列表。
 * @param {{cursor?:string, status?:string, limit?:number, withCount?:boolean}} options
 * @returns {Promise<{items:Array, next:string, hasMore:boolean, total:number}>}
 */
function listRoomsPage(options) {
  const o = options || {}
  const status = o.status === 'playing' || o.status === 'ended' ? o.status : ''
  const cursor = o.cursor || ''
  const limit = o.limit || C.PAGE_SIZE
  if (session.loggedOut()) {
    return Promise.resolve({ items: [], next: '', hasMore: false, total: 0 })
  }
  return cloudProbePromise.then(function () {
    if (!cloudMode()) {
      return localCall('list', {}).then(function (rooms) {
        const arr = rooms || []
        return { items: arr, next: '', hasMore: false, total: arr.length }
      })
    }
    // 首屏 1.2 秒内重复调用直接复用；翻页请求、写操作后的强刷只做并发去重
    const ttl = o.force || cursor ? 0 : C.TTL.LIST_THROTTLE
    return guard
      .throttle('list:' + status + ':' + cursor, ttl, function () {
        return cloudCall('list', {
          cursor: cursor,
          status: status,
          limit: limit,
          withCount: !!o.withCount
        })
      })
      .then(function (page) {
        if (!cursor) cache.write(LIST_KEY + (status || 'all'), page.items)
        return page
      })
  })
}

function listRooms(options) {
  const o = options || {}
  if (session.loggedOut()) return Promise.resolve([])
  return cloudProbePromise.then(function () {
    if (!cloudMode()) return localCall('list', {})
    // 刚探测过：直接复用那份列表，启动阶段只留一次云调用
    if (!o.force && bootSnapshot && Date.now() - bootSnapshot.at < C.TTL.BOOT_REUSE) {
      return mergeRooms(bootSnapshot.rooms)
    }
    return listRoomsPage({ status: o.status, force: !!o.force })
      .then(function (page) { return mergeRooms(page.items) })
      .catch(function (err) {
        if (cloud.isInfra(err)) return degrade(err, 'list', {})
        return listLocal()
      })
  })
}

function setBanker(code, seat) {
  return call('setBanker', { code: code, seat: seat })
}

function renameSeat(code, seat, nick) {
  return call('rename', { code: code, seat: seat, nick: nick })
}

/** 房主手动加人：给空位填名字（离线牌友，占一个位置） */
function addSeat(code, seat, nick) {
  return call('addSeat', { code: code, seat: seat, nick: nick })
}

/** 房主把人移出座位：腾位置给要进来的好友 */
function kickSeat(code, seat) {
  return call('kick', { code: code, seat: seat })
}

function setPermission(code, permission) {
  return call('setPermission', { code: code, permission: permission })
}

function setRules(code, ruleConfig) {
  return call('setRules', { code: code, ruleConfig: ruleConfig })
}

function leaveRoom(code) {
  return call('leave', { code: code })
}

function endRoom(code) {
  return call('end', { code: code })
}

function resumeRoom(code) {
  return call('resume', { code: code })
}

function submitRound(code, round, clientId) {
  const body = { code: code, round: round }
  // 幂等键：同一次提交的重试带同一个 id，云端据此判重（超时但实际成功会记两局）
  if (clientId) body.clientId = String(clientId)
  return call('submitRound', body)
}

function undoRound(code) {
  return call('undo', { code: code })
}

/** 删除已结束的房间（仅房主），云端与本机快照一起清掉 */
function deleteRoom(code) {
  return cloudProbePromise
    .then(function () {
      if (!cloudMode()) return localCall('delete', { code: code })
      // 还没上云的房间云端可能没有：先试云端，报「不存在」就只删本机那份
      if (store.localAuthRoom(code)) {
        return cloudCall('delete', { code: code }).catch(function () {
          return localCall('delete', { code: code })
        })
      }
      return call('delete', { code: code })
    })
    .then(function (res) {
      store.removeLocalRoom(code)
      return res || { deleted: true }
    })
}

/** 这桌在云端已有权威副本（可以实时 watch / 走云函数） */
function isCloudRoom(code) {
  const r = store.findLocalRoom(store.readRooms(), code)
  // 本机没有快照时按云端房间处理，交给服务端判断
  return !r || (!!r._mirror && !r._pending)
}

module.exports = {
  /* 环境与探测 */
  cloudMode: cloudMode,
  probeCloud: probeCloud,
  retryCloud: retryCloud,
  flushPending: flushPending,
  pendingCount: function () { return store.pendingRooms().length },
  isCloudRoom: isCloudRoom,
  decorate: store.decorate,
  purgeLegacy: store.purgeLegacy,
  /* 账号 */
  login: login,
  logout: logout,
  needProfile: session.needProfile,
  saveUserProfile: session.saveUserProfile,
  getProfile: store.getProfile,
  setProfile: store.setProfile,
  getOpenid: store.getOpenid,
  loggedOut: session.loggedOut,
  /* 房规 */
  defaultRules: store.defaultRules,
  setDefaultRules: store.setDefaultRules,
  /* 房间 */
  userStats: userStats,
  createRoom: createRoom,
  joinRoom: joinRoom,
  getRoom: getRoom,
  roomVersion: roomVersion,
  listRooms: listRooms,
  listRoomsPage: listRoomsPage,
  listCached: listCached,
  cachedRoom: cachedRoom,
  invalidateList: invalidateList,
  listVersion: listVersion,
  setBanker: setBanker,
  renameSeat: renameSeat,
  addSeat: addSeat,
  kickSeat: kickSeat,
  setPermission: setPermission,
  setRules: setRules,
  leaveRoom: leaveRoom,
  endRoom: endRoom,
  resumeRoom: resumeRoom,
  submitRound: submitRound,
  undoRound: undoRound,
  deleteRoom: deleteRoom,
  /* 邀请码 / 扫码 */
  roomQrcode: qr.roomQrcode,
  prewarmQrcode: qr.prewarm,
  seedQrcode: qr.seed,
  qrSrc: qr.srcOf,
  parseCode: qr.parseCode,
  sceneCode: qr.sceneCode
}
