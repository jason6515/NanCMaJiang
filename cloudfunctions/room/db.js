/**
 * 数据库访问层（room 云函数专用）。
 *
 * 三件事：集合 / 字段常量、增删改的统一写法、单次调用内复用同一条房间文档。
 * 业务判断不在这里，全部在 roomOps.js，保证前后端同一套规则。
 */
const cloud = require('wx-server-sdk')
const ops = require('./roomOps.js')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const _ = db.command

const COLL = 'rooms'
const META = 'meta'

/** 建集合只在容器里试一次，已存在会抛错，忽略即可 */
const ensured = {}

async function ensureCollection(name) {
  const coll = name || COLL
  if (ensured[coll]) return
  try {
    await db.createCollection(coll)
  } catch (e) {}
  ensured[coll] = true
}

async function findByCode(code) {
  const res = await db.collection(COLL).where({ code: String(code) }).limit(1).get()
  return res.data[0] || null
}

/**
 * 写回房间。
 * opts.guard 传条件字段（如 { roundNo }），只有条件仍成立才写，返回 null 表示被别人改过；
 * 这样「连点两次撤销」「两人同时记分」不会各算一遍。
 */
async function patchRoom(room, patch, opts) {
  const o = opts || {}
  if (!room) throw new Error('房间不存在')
  const data = Object.assign({}, patch, { updatedAt: Date.now() })
  if (!o.guard) {
    await db.collection(COLL).doc(room._id).update({ data })
    return Object.assign({}, room, patch)
  }
  const res = await db
    .collection(COLL)
    .where(Object.assign({ _id: room._id }, o.guard))
    .update({ data })
  const updated = res && res.stats ? res.stats.updated : 0
  if (!updated) return null
  return Object.assign({}, room, patch)
}

/**
 * 记一局：只 push 新流水、总分按差值累加、局号加一。
 * 不用「整份 totals 覆盖」，两人同时记分也不会互相吃掉对方那一局。
 */
async function addMove(room, move, deltas, clientId) {
  const data = {
    moves: _.push([move]),
    roundNo: _.inc(1),
    updatedAt: Date.now()
  }
  // 幂等键留最近一个：前端超时重试时带同一个 id，下次读房就能认出「这局已经记过了」
  if (clientId) data.lastCid = String(clientId).slice(0, 40)
  for (let i = 0; i < 4; i++) {
    const v = Number((deltas || [])[i]) || 0
    if (v) data['totals.' + i] = _.inc(v)
  }
  await db.collection(COLL).doc(room._id).update({ data })
}

/** 删房间（文档 id 来自读出来的那条） */
async function removeRoom(room) {
  await db.collection(COLL).doc(room._id).remove()
}

/* ------------------------- 老数据迁移 ------------------------- */
/**
 * 所有房间补齐 viewOpenids 之后，把 meta/schema.viewOpenids 置 true，
 * 列表查询才切到单字段。判断结果在容器内缓存 60 秒，避免每次列表多读一次库。
 */
let viewReady = null
let viewReadyAt = 0

async function migrationDone() {
  if (viewReady !== null && Date.now() - viewReadyAt < 60 * 1000) return viewReady
  try {
    const res = await db.collection(META).doc('schema').get()
    viewReady = !!(res.data && res.data.viewOpenids)
  } catch (e) {
    viewReady = false
  }
  viewReadyAt = Date.now()
  return viewReady
}

/** 老房间顺手补上可见用户数组；失败不影响主流程，cron 还会再扫一遍 */
async function backfillView(room) {
  if (!room) return room
  const views = ops.viewList(room)
  const has = Array.isArray(room.viewOpenids) && room.viewOpenids.length
  const same = has && views.length === room.viewOpenids.length && views.every(function (id, i) {
    return room.viewOpenids[i] === id
  })
  if (same) return room
  db.collection(COLL)
    .doc(room._id)
    .update({ data: { viewOpenids: views } })
    .catch(function () {})
  return Object.assign({}, room, { viewOpenids: views })
}

/* ------------------------- 单次调用内复用 ------------------------- */
let loadedOnce = null

/** 每次调用开始清掉，避免容器复用时读到上一轮的快照 */
function resetCache() {
  loadedOnce = null
}

async function loadRoom(code, after) {
  if (loadedOnce && loadedOnce.code === String(code)) return loadedOnce
  let room = await findByCode(code)
  if (!room) return null
  room = await backfillView(room)
  if (after) room = (await after(room)) || room
  loadedOnce = room
  return room
}

module.exports = {
  cloud: cloud,
  db: db,
  _: _,
  COLL: COLL,
  META: META,
  ensureCollection: ensureCollection,
  findByCode: findByCode,
  patchRoom: patchRoom,
  addMove: addMove,
  removeRoom: removeRoom,
  migrationDone: migrationDone,
  backfillView: backfillView,
  loadRoom: loadRoom,
  resetCache: resetCache,
  markViewReady: function (ready, at) {
    viewReady = !!ready
    viewReadyAt = at || Date.now()
  }
}
