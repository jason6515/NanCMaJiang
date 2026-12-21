/**
 * 房间云函数：所有改动都走这里，前端只展示结果。
 *
 * 结构：
 *   db.js       集合常量、增删改、单次调用内复用（不含业务）
 *   paging.js   列表分页与字段投影
 *   metrics.js  用户汇总文档 stats/<openid>
 *   roomOps.js  房间规则（与前端同一份文件，计分口径不会漂）
 *   scoring.js  计分引擎（同上）
 *   本文件      动作编排：校验 → 调 roomOps/scoring → 落库 → 统一返回体
 *
 * 返回体统一为 { ok, msg, data }：ok=false 时 msg 直接给用户看。
 */
const scoring = require('./scoring.js')
const ops = require('./roomOps.js')
const dbx = require('./db.js')
const paging = require('./paging.js')
const metrics = require('./metrics.js')
const security = require('./security.js')

const db = dbx.db
const _ = dbx._
const COLL = dbx.COLL
const META = dbx.META
const ENGINE = 'v8'

/* 前端异常上报的落点：只用来定位真机问题，7 天后由 sweep 清掉 */
const LOG_COLL = 'logs'
const LOG_KEEP_MS = 7 * 24 * 60 * 60 * 1000

/* ------------------------- 返回体 ------------------------- */
function ok(data) {
  return { ok: true, data: data, ver: ENGINE }
}

function fail(msg) {
  return { ok: false, msg: msg }
}

/* ------------------------- 公共封装 ------------------------- */
/** 给房间补上「我是谁」，列表走投影后没有 ruleConfig 就别塞默认值占体积 */
function withYou(room, openid) {
  if (!room) return room
  return Object.assign({}, room, {
    _you: { seat: ops.seatOf(room, openid), isOwner: room.ownerOpenid === openid },
    status: ops.statusOf(room),
    ruleConfig: room.ruleConfig ? scoring.mergeRules(room.ruleConfig) : undefined
  })
}

/** 统计文档缺失时用真实 count 重建一次，别让角标长期偏差 */
async function bumpUser(openid, delta) {
  if (!openid) return
  await dbx.ensureCollection(metrics.COLL)
  const done = await metrics.bump(db, _, openid, delta)
  if (done) return
  await metrics.recount(db, _, openid, paging.buildWhere, !(await dbx.migrationDone()))
}

/** 给这桌所有可见用户加统计 */
async function bumpAll(room, delta) {
  await Promise.all(ops.viewList(room).map(function (id) { return bumpUser(id, delta) }))
}

/** 公开展示的文本（房间名 / 座位昵称）过内容安全检测，返回空串表示通过 */
async function textBlocked(openid, list) {
  const texts = (list || []).filter(function (t) { return t !== undefined && t !== null && String(t).trim() })
  if (!texts.length) return ''
  const checks = await Promise.all(texts.map(function (t) { return security.checkText(t, openid, 1) }))
  for (let i = 0; i < checks.length; i++) {
    if (!checks[i].ok) return checks[i].msg || '内容涉嫌违规，请修改后再试'
  }
  return ''
}

/**
 * 12 小时无变动 → 归档。用 where 条件更新，并发两次也只生效一次，
 * 汇总文档不会因此被多减一次。
 */
async function endIfStale(room) {
  if (!ops.isStale(room)) return room
  const patch = ops.autoEndPatch()
  const cond = { _id: room._id }
  if (room.updatedAt) cond.updatedAt = room.updatedAt
  let changed = false
  try {
    const res = await db.collection(COLL).where(cond).update({ data: patch })
    changed = !!(res && res.stats && res.stats.updated > 0)
  } catch (e) {}
  if (changed) await bumpAll(room, { playing: -1, ended: 1 })
  return Object.assign({}, room, patch)
}

/** 读房间：结束超时房间 + 补 viewOpenids，只读一次库 */
function loadRoom(code) {
  return dbx.loadRoom(code, endIfStale)
}

/* ------------------------- 定时任务 ------------------------- */
const SWEEP_BATCH = 50

/**
 * 每小时兜底一次（读路径已经懒结束，这里只处理没人再打开的房间）：
 *   1. 超 12 小时无变动的房间归档
 *   2. 老房间补 viewOpenids，全部补完后打开单字段查询开关
 */
async function sweep() {
  const now = Date.now()
  const cutoff = now - ops.AUTO_END_MS
  let ended = 0
  let backfilled = 0

  try {
    const stale = await db
      .collection(COLL)
      .where({ status: _.neq(ops.STATUS.ENDED), updatedAt: _.lt(cutoff) })
      .limit(SWEEP_BATCH)
      .get()

    for (let i = 0; i < stale.data.length; i++) {
      const room = stale.data[i]
      const patch = ops.autoEndPatch(now)
      const cond = { _id: room._id }
      if (room.updatedAt) cond.updatedAt = room.updatedAt
      try {
        const res = await db.collection(COLL).where(cond).update({ data: patch })
        if (res && res.stats && res.stats.updated > 0) {
          ended++
          await bumpAll(room, { playing: -1, ended: 1 })
        }
      } catch (e) {}
    }
  } catch (e) {}

  try {
    const miss = await db
      .collection(COLL)
      .where({ viewOpenids: _.exists(false) })
      .limit(SWEEP_BATCH)
      .get()

    for (let i = 0; i < miss.data.length; i++) {
      const room = miss.data[i]
      try {
        await db.collection(COLL).doc(room._id).update({ data: { viewOpenids: ops.viewList(room) } })
        backfilled++
      } catch (e) {}
    }

    if (miss.data.length < SWEEP_BATCH) {
      await dbx.ensureCollection(META)
      try {
        await db.collection(META).doc('schema').set({ data: { viewOpenids: true, at: now } })
      } catch (e) {}
      dbx.markViewReady(true, now)
    }
  } catch (e) {}

  // 排查日志只留 7 天：它是用来定位问题的，不是用来攒的
  let purged = 0
  try {
    const res = await db
      .collection(LOG_COLL)
      .where({ at: _.lt(now - LOG_KEEP_MS) })
      .limit(SWEEP_BATCH)
      .remove()
    purged = (res && res.stats && res.stats.removed) || 0
  } catch (e) {}

  return { ok: true, swept: true, ended: ended, backfilled: backfilled, purged: purged, at: now }
}

/* ------------------------- 动作 ------------------------- */
/** 列表：游标分页 + 投影。多取一条判断 hasMore，深页不碰 skip */
async function listRooms(event, openid) {
  const limit = paging.normalizeLimit(event.limit)
  const cursor = paging.decodeCursor(event.cursor)
  const status = event.status === ops.STATUS.ENDED || event.status === ops.STATUS.PLAYING ? event.status : ''
  const legacy = !(await dbx.migrationDone())
  const where = paging.buildWhere(_, openid, { status: status, cursor: cursor, legacy: legacy })

  const res = await db
    .collection(COLL)
    .where(where)
    .orderBy('updatedAt', 'desc')
    .orderBy('_id', 'desc')
    .field(paging.SUMMARY_FIELDS)
    .limit(limit + 1)
    .get()

  const meta = paging.pageMeta(res.data, limit)
  // 过渡期：这一页里的老房间顺手补字段，不阻塞返回
  if (legacy) meta.items.forEach(dbx.backfillView)

  let counts
  let total
  if (event.withCount) {
    counts = await metrics.read(db, openid)
    if (!counts) {
      await dbx.ensureCollection(metrics.COLL)
      counts = await metrics.recount(db, _, openid, paging.buildWhere, legacy)
    }
    total = counts[status || 'all']
  }

  return {
    ok: true,
    data: meta.items.map(function (room) { return withYou(room, openid) }),
    next: meta.next,
    hasMore: meta.hasMore,
    total: total,
    counts: counts,
    openid: openid,
    ver: ENGINE
  }
}

/** 我的汇总：我的页 / 历史页角标直接读一条文档 */
async function myStats(event, openid) {
  let counts = await metrics.read(db, openid)
  if (!counts) {
    await dbx.ensureCollection(metrics.COLL)
    counts = await metrics.recount(db, _, openid, paging.buildWhere, !(await dbx.migrationDone()))
  }
  return ok(counts)
}

/** 手动重建：只允许重建自己的，防止刷别人 */
async function recountStats(event, openid) {
  await dbx.ensureCollection(metrics.COLL)
  const counts = await metrics.recount(db, _, openid, paging.buildWhere, !(await dbx.migrationDone()))
  return ok(counts)
}

async function createRoom(event, openid) {
  await dbx.ensureCollection(COLL)
  let code = randomCode()
  for (let i = 0; i < 6; i++) {
    if (!(await dbx.findByCode(code))) break
    code = randomCode()
  }
  const doc = ops.makeRoom({
    code: code,
    name: event.name || '',
    openid: openid,
    nick: (event.nick || '玩家1').slice(0, ops.MAX_NICK),
    avatar: event.avatar || '',
    ruleConfig: event.ruleConfig,
    fillFour: false
  })
  const blocked = await textBlocked(openid, [doc.name, doc.seats[0] && doc.seats[0].nick])
  if (blocked) return fail(blocked)
  const [addRes] = await Promise.all([
    db.collection(COLL).add({ data: doc }),
    bumpUser(openid, { all: 1, playing: 1 })
  ])
  doc._id = addRes._id
  return ok(withYou(doc, openid))
}

/** 本机整桌上云；房号已被占用时返回现状，前端改为补局 */
async function importRoom(event, openid) {
  await dbx.ensureCollection(COLL)
  const src = event.room || {}
  const code = String(src.code || '').trim()
  if (!/^\d{6}$/.test(code)) return fail('房号格式不对')

  const exists = await dbx.findByCode(code)
  if (exists) {
    const views = ops.viewList(exists)
    if (exists.ownerOpenid !== openid && views.indexOf(openid) < 0) return fail('房号已被占用')
    return Object.assign(ok(withYou(exists, openid)), { existed: true })
  }

  const doc = ops.importDoc(src, openid)
  const names = [doc.name]
  doc.seats.forEach(function (s) { if (s && s.nick) names.push(s.nick) })
  const blocked = await textBlocked(openid, names)
  if (blocked) return fail(blocked)
  try {
    // 固定 _id 防两台手机同时导入同一桌写出两条
    await db.collection(COLL).add({ data: Object.assign({ _id: 'r' + code }, doc) })
  } catch (e) {
    const again = await dbx.findByCode(code)
    if (again) return Object.assign(ok(withYou(again, openid)), { existed: true })
    throw e
  }
  const ended = src.status === ops.STATUS.ENDED
  await bumpUser(openid, { all: 1, playing: ended ? 0 : 1, ended: ended ? 1 : 0 })
  return Object.assign(ok(withYou(doc, openid)), { existed: false })
}

async function joinRoom(event, openid) {
  const room = await loadRoom(event.code)
  if (!room) return fail('房间不存在，请核对房号')
  const before = ops.viewList(room).indexOf(openid) >= 0
  const res = ops.joinPatch(room, openid, event.nick, event.avatar)
  if (!res.ok) return fail(res.msg)
  if (res.patch && res.patch.seats) {
    const seat = res.patch.seats[res.seat]
    const blocked = await textBlocked(openid, [seat && seat.nick])
    if (blocked) return fail(blocked)
  }
  const playing = ops.statusOf(room) !== ops.STATUS.ENDED
  // 房间写入与用户统计互不依赖，并行发：进房少等一次往返
  const [updated] = await Promise.all([
    res.patch ? dbx.patchRoom(room, res.patch) : Promise.resolve(room),
    before ? Promise.resolve(null) : bumpUser(openid, { all: 1, playing: playing ? 1 : 0, ended: playing ? 0 : 1 })
  ])
  return Object.assign(ok(withYou(updated, openid)), { seat: res.seat })
}

async function getRoom(event, openid) {
  // 轮询只想知道「有没有变化」：投影出几个小字段，不搬含 moves 的整房（500 局约 350KB）
  if (event.lite) {
    const res = await db
      .collection(COLL)
      .where({ code: String(event.code) })
      .field({ updatedAt: true, roundNo: true, status: true, endedAt: true })
      .limit(1)
      .get()
    const row = res.data && res.data[0]
    if (!row) return fail('房间不存在')
    return ok({
      updatedAt: row.updatedAt || 0,
      roundNo: row.roundNo || 1,
      status: row.status || '',
      endedAt: row.endedAt || 0
    })
  }
  const room = await loadRoom(event.code)
  if (!room) return fail('房间不存在')
  return ok(withYou(room, openid))
}

async function setBanker(event, openid) {
  const seat = parseInt(event.seat, 10)
  if (isNaN(seat) || seat < 0 || seat > 3) return fail('座位无效')
  const room = await loadRoom(event.code)
  if (!room) return fail('房间不存在')
  const updated = await dbx.patchRoom(room, { bankerSeat: seat })
  return ok(withYou(updated, openid))
}

async function rename(event, openid) {
  const room = await loadRoom(event.code)
  if (!room) return fail('房间不存在')
  const idx = parseInt(event.seat, 10)
  const res = ops.renamePatch(room, idx, event.nick, openid, room.ownerOpenid === openid)
  if (!res.ok) return fail(res.msg)
  const blocked = await textBlocked(openid, [res.patch.seats[idx] && res.patch.seats[idx].nick])
  if (blocked) return fail(blocked)
  const updated = await dbx.patchRoom(room, res.patch)
  return ok(withYou(updated, openid))
}

/** 房主手动加人：空位填名字即占位，openid 留空代表「不上线的牌友」 */
async function addSeat(event, openid) {
  const room = await loadRoom(event.code)
  if (!room) return fail('房间不存在')
  const idx = parseInt(event.seat, 10)
  const res = ops.addSeatPatch(room, event.seat, event.nick, openid)
  if (!res.ok) return fail(res.msg)
  const blocked = await textBlocked(openid, [res.patch.seats[idx] && res.patch.seats[idx].nick])
  if (blocked) return fail(blocked)
  const updated = await dbx.patchRoom(room, res.patch)
  return ok(withYou(updated, openid))
}

/** 房主把人移出座位：腾出位置给要进来的好友，分数不动 */
async function kickSeat(event, openid) {
  const room = await loadRoom(event.code)
  if (!room) return fail('房间不存在')
  const res = ops.kickPatch(room, event.seat, openid)
  if (!res.ok) return fail(res.msg)
  const playing = ops.statusOf(room) !== ops.STATUS.ENDED
  const [updated] = await Promise.all([
    dbx.patchRoom(room, res.patch),
    res.kicked
      ? bumpUser(res.kicked, { all: -1, playing: playing ? -1 : 0, ended: playing ? 0 : -1 })
      : Promise.resolve(null)
  ])
  return ok(withYou(updated, openid))
}

async function setPermission(event, openid) {
  const room = await loadRoom(event.code)
  if (!room) return fail('房间不存在')
  if (room.ownerOpenid !== openid) return fail('只有房主可以改权限')
  const updated = await dbx.patchRoom(room, {
    permission: event.permission === ops.PERM.OWNER ? ops.PERM.OWNER : ops.PERM.ALL
  })
  return ok(withYou(updated, openid))
}

async function setRules(event, openid) {
  const room = await loadRoom(event.code)
  if (!room) return fail('房间不存在')
  if (room.ownerOpenid !== openid) return fail('只有房主可以修改房规')
  const updated = await dbx.patchRoom(room, { ruleConfig: scoring.sanitizeRules(event.ruleConfig) })
  return ok(withYou(updated, openid))
}

async function leaveRoom(event, openid) {
  const room = await loadRoom(event.code)
  if (!room) return fail('房间不存在')
  const wasIn = ops.viewList(room).indexOf(openid) >= 0
  const playing = ops.statusOf(room) !== ops.STATUS.ENDED
  const [updated] = await Promise.all([
    dbx.patchRoom(room, ops.leavePatch(room, openid)),
    wasIn && room.ownerOpenid !== openid
      ? bumpUser(openid, { all: -1, playing: playing ? -1 : 0, ended: playing ? 0 : -1 })
      : Promise.resolve(null)
  ])
  return ok(withYou(updated, openid))
}

async function endRoom(event, openid) {
  const room = await loadRoom(event.code)
  if (!room) return fail('房间不存在')
  const res = ops.endPatch(room, openid)
  if (!res.ok) return fail(res.msg)
  const updated = await dbx.patchRoom(room, res.patch)
  await bumpAll(room, { playing: -1, ended: 1 })
  return ok(withYou(updated, openid))
}

async function resumeRoom(event, openid) {
  const room = await loadRoom(event.code)
  if (!room) return fail('房间不存在')
  const res = ops.resumePatch(room, openid)
  if (!res.ok) return fail(res.msg)
  const updated = await dbx.patchRoom(room, res.patch)
  await bumpAll(room, { playing: 1, ended: -1 })
  return ok(withYou(updated, openid))
}

async function submitRound(event, openid) {
  const room = await loadRoom(event.code)
  if (!room) return fail('房间不存在')
  // 「已结束只读」由 main 的 READONLY_ACTIONS 统一拦截，这里只管座位与权限
  // 只进房没坐下的人不能改分
  if (ops.seatOf(room, openid) < 0) return fail('你不在本房座位上，不能记分')
  if (!ops.canEdit(room, openid)) return fail('房主已设置仅本人可操作')

  /*
   * 幂等：前端 5 秒没等到响应会提示失败，但云函数可能第 6 秒才写进去。
   * 用户点了重试，同一个 clientId 就在这里被认出来 —— 直接返回现状，不再记第二局。
   * 只留最近一个 id 就够：重试总是紧跟着原请求，中间不会插进别人的局。
   */
  const cid = String(event.clientId || '').slice(0, 40)
  if (cid && room.lastCid === cid) {
    return Object.assign(ok(withYou(room, openid)), { duplicate: true })
  }

  const round = scoring.sanitizeRound(event.round)
  round.dealerSeat = room.bankerSeat || 0
  const result = scoring.calcRound(round, scoring.mergeRules(room.ruleConfig))
  if (!result.ok) return fail(result.error)

  const applied = ops.scoreMove(room, round, result, ops.operatorOf(room, openid))
  if (!applied.ok) return fail(applied.msg)

  // 只 push 新的一条、总分按差值累加：不再整份重写流水，
  // 500 局的房间单次写入从几百 KB 降到 1KB 级，两人同时记分也不会互相覆盖
  await dbx.addMove(room, applied.move, result.deltas, cid)
  const updated = Object.assign({}, room, {
    totals: applied.patch.totals,
    roundNo: applied.patch.roundNo,
    moves: (room.moves || []).concat([applied.move])
  })
  return Object.assign(ok(withYou(updated, openid)), { result: result, move: applied.move })
}

async function undoRound(event, openid) {
  const room = await loadRoom(event.code)
  if (!room) return fail('房间不存在')
  if (ops.seatOf(room, openid) < 0) return fail('你不在本房座位上，不能撤销')
  if (!ops.canEdit(room, openid)) return fail('房主已设置仅本人可操作')

  const applied = ops.undoPatch(room, ops.operatorOf(room, openid))
  if (!applied.ok) return fail(applied.msg)

  // 局号作为乐观锁：连点两次 / 两人同时撤销，第二次写不进去，不会把分数回滚两遍
  const guard = room.roundNo ? { roundNo: room.roundNo } : null
  const updated = await dbx.patchRoom(room, applied.patch, { guard: guard })
  if (!updated) return fail('房间刚有变动，请重试')
  return ok(withYou(updated, openid))
}

/** 删除：只允许房主删掉「已结束」的房间，进行中的必须先结束 */
async function deleteRoom(event, openid) {
  const room = await loadRoom(event.code)
  if (!room) return fail('房间不存在')
  if (room.ownerOpenid !== openid) return fail('只有房主可以删除房间')
  if (ops.statusOf(room) !== ops.STATUS.ENDED) return fail('请先结束记分再删除')
  await dbx.removeRoom(room)
  await bumpAll(room, { all: -1, ended: -1 })
  return ok({ deleted: true, code: room.code })
}

/**
 * 小程序码：好友扫码直接进房。
 * scene 最多 32 字符，用 c=839201，首页解析后自动进房。
 * 已有 fileID 直接返回（前端还会再缓存一层）；新生成的固定写同一个路径，覆盖不堆垃圾。
 *
 * 两个提速点：
 *   1. 前端把 getAccountInfoSync().miniProgram.envVersion 带上来，直接命中对应环境。
 *      以前固定从 release 试起，开发版 / 体验版下每次都要白等一到两轮失败。
 *   2. 图以 base64 一起返回。前端拿到就能画，不必再走一次云存储下载——
 *      那一段在弱网下往往比生成本身更久。
 */
const QR_ENVS = ['release', 'trial', 'develop']

async function makeQrcode(event, openid) {
  const t0 = Date.now()
  const room = await dbx.findByCode(event.code)
  if (!room) return fail('房间不存在')
  if (room.qrFileID) return ok({ fileID: room.qrFileID, cached: true })

  const scene = String(event.scene || 'c=' + event.code).slice(0, 32)
  const prefer = QR_ENVS.indexOf(event.env) >= 0 ? event.env : 'release'
  const stages = [prefer].concat(QR_ENVS.filter(function (env) { return env !== prefer }))

  const errs = []
  let buffer = null
  let hitEnv = ''
  // 正式版的码扫出来落在首页，checkPath:false 避免「该版本暂无此页面」被拒
  for (let i = 0; i < stages.length && !buffer; i++) {
    try {
      const r = await dbx.cloud.openapi.wxacode.getUnlimited({
        scene: scene,
        page: 'pages/index/index',
        width: 430,
        checkPath: false,
        envVersion: stages[i]
      })
      buffer = r.buffer
      hitEnv = stages[i]
    } catch (e) {
      errs.push(stages[i] + ':' + (e.message || 'fail'))
    }
  }
  // 失败时把各环境的错误摘要带回去，Console 一行就能看出是权限、页面还是环境问题
  if (!buffer) return fail('生成小程序码失败 ' + errs.slice(0, 3).join(' | '))

  // base64 先算好：上传 / 写库只是给「别人和下次」用，不该拖住这一次的显示
  const t1 = Date.now()
  const b64 = buffer.toString('base64')
  let fileID = ''
  try {
    const up = await dbx.cloud.uploadFile({
      cloudPath: 'wxacode/' + room.code + '.png',
      fileContent: buffer
    })
    // 生成二维码不算「房间有变动」，不刷新 updatedAt，否则会推迟自动结束
    await db.collection(COLL).doc(room._id).update({
      data: { qrFileID: up.fileID }
    })
    fileID = up.fileID
  } catch (e) {
    // 云存储偶发失败：这次照样能把码给前端，只是没落盘，下次再生成一遍
    console.warn('[NCMJ] 码图落盘失败，仅返回 base64：' + ((e && e.message) || e))
  }
  // 一行日志看出慢在哪一段：先看「环境」是不是一次命中，再看「生成」和「落盘」谁占大头
  console.log(
    '[NCMJ] 码生成 环境=' + hitEnv +
    ' 生成=' + (t1 - t0) + 'ms' +
    ' 落盘=' + (Date.now() - t1) + 'ms' +
    ' 体积=' + Math.round(buffer.length / 1024) + 'KB' +
    (fileID ? '' : ' 落盘失败')
  )
  return ok({ fileID: fileID, b64: b64, cached: false })
}

function randomCode() {
  return String(Math.floor(100000 + Math.random() * 900000))
}

/**
 * 前端异常上报。
 *
 * 只收「真机上已经抛出来的错」，不做行为埋点、不收业务数据（分数 / 昵称都不带）。
 * 写失败一律返回 ok —— 排查用的东西不能反过来弄坏业务，也不能让前端弹错。
 */
async function logEvent(event, openid) {
  const msg = String(event.msg || '').trim().slice(0, 400)
  if (!msg) return ok({ skipped: true })
  try {
    await dbx.ensureCollection(LOG_COLL)
    await db.collection(LOG_COLL).add({
      data: {
        openid: openid || '',
        kind: String(event.kind || 'error').slice(0, 16),
        msg: msg,
        page: String(event.page || '').slice(0, 80),
        ver: String(event.ver || '').slice(0, 20),
        at: Date.now()
      }
    })
    return ok({ logged: true })
  } catch (e) {
    return ok({ skipped: true })
  }
}

const HANDLERS = {
  list: listRooms,
  myStats: myStats,
  recountStats: recountStats,
  create: createRoom,
  import: importRoom,
  join: joinRoom,
  get: getRoom,
  setBanker: setBanker,
  rename: rename,
  addSeat: addSeat,
  kick: kickSeat,
  setPermission: setPermission,
  setRules: setRules,
  leave: leaveRoom,
  end: endRoom,
  resume: resumeRoom,
  submitRound: submitRound,
  undo: undoRound,
  delete: deleteRoom,
  wxacode: makeQrcode,
  log: logEvent
}

/**
 * 房号探测限流。
 *
 * 房号是 6 位数字（100 万空间），`get` / `join` 又不需要「先被邀请」，
 * 所以脚本可以批量枚举，把别人的昵称和分数抓走。
 *
 * 只数「**不同房号**」的探测：同一个房间反复刷新、房间内轮询、几个人同看，
 * 都不计入，正常用户永远碰不到这条线；枚举脚本到第 13 个房号就被拦住。
 *
 * 模块级变量只在单个容器实例里有效 —— 这已经够用：枚举要打穿就得不停冷启动
 * 新实例，成本比它偷到的东西高得多。
 */
const PROBE_LIMIT = 12
const PROBE_WINDOW = 10 * 1000
const probes = {}

function tooManyProbes(openid, code) {
  const room = String(code || '')
  if (!openid || !room) return false
  const now = Date.now()
  let b = probes[openid]
  if (!b || now - b.at > PROBE_WINDOW) b = probes[openid] = { at: now, codes: {} }
  if (b.codes[room]) return false
  b.codes[room] = 1
  // 容器可能活很久，别让这张表无限长：超量时顺手清过期的
  if (Object.keys(probes).length > 800) {
    Object.keys(probes).forEach(function (k) {
      if (now - probes[k].at > PROBE_WINDOW) delete probes[k]
    })
  }
  return Object.keys(b.codes).length > PROBE_LIMIT
}

/**
 * 慢调用打点：超过阈值的调用留一行，Console 里搜 [slow] 就能看出是哪个动作拖时间。
 * 失败也记（带着原因），很多「偶发失败」其实是先慢后超时。
 */
const SLOW_MS = 300

function logSlow(action, t0, err) {
  const cost = Date.now() - t0
  if (cost < SLOW_MS && !err) return
  console.warn('[slow] ' + action + ' ' + cost + 'ms' + (err ? ' 失败=' + (err.message || '未知') : ''))
}

exports.main = async (event) => {
  event = event || {}
  const t0 = Date.now()
  // 同一次调用内复用房间文档；容器复用时会重置，避免读到上一轮缓存
  dbx.resetCache()

  // 定时触发器：keepalive 保活（不碰库），sweep 每小时归档超时房间 + 迁移老数据
  if (event.Type === 'Timer') {
    const isSweep = event.TriggerName === 'sweep'
    const label = isSweep ? 'timer:sweep' : 'timer:keepalive'
    try {
      const ret = isSweep ? await sweep() : { ok: true, warm: true, at: Date.now(), ver: ENGINE }
      logSlow(label, t0)
      return ret
    } catch (e) {
      logSlow(label, t0, e)
      throw e
    }
  }

  const openid = dbx.cloud.getWXContext().OPENID || ''
  const action = event.action
  const handler = HANDLERS[action]
  if (!handler) return fail('未知操作')

  // 只拦「拿房号进去看」的两个入口；lite 是房间内轮询，同一个房号，不占额度
  const isProbe = action === 'join' || (action === 'get' && !event.lite)
  if (isProbe && tooManyProbes(openid, event.code)) {
    return fail('操作太频繁，稍等一下再试')
  }

  try {
    // 已结束的房间只读：改分 / 座位 / 房规的动作一律拒掉，先查一次状态
    if (ops.READONLY_ACTIONS.indexOf(action) >= 0) {
      const current = await loadRoom(event.code)
      if (current && ops.statusOf(current) === ops.STATUS.ENDED) {
        logSlow(action, t0)
        return fail('本房已结束记分，不能再修改')
      }
    }
    const ret = await handler(event, openid)
    logSlow(action, t0)
    return ret
  } catch (e) {
    logSlow(action, t0, e)
    return fail(e.message || '服务异常')
  }
}
