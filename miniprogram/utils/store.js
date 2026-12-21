/**
 * 本机存储层：房间快照 + 用户档案 + 本机身份。
 * 只读写 wx.storage，不碰网络，断网时也能出界面。
 */
const scoring = require('./scoring.js')
const ops = require('./roomOps.js')
const cloud = require('./cloud.js')
const C = require('./constants.js')

const KEY = C.KEY

/* ------------------------- 身份 ------------------------- */
function getOpenid() {
  return wx.getStorageSync(KEY.OPENID) || ''
}

/**
 * 本机身份单独存：登录 openid 会覆盖 nc_openid，混用会认不出自己。
 */
function localOpenid() {
  let id = wx.getStorageSync(KEY.LOCAL_ID)
  if (!id) {
    const legacy = wx.getStorageSync(KEY.OPENID)
    id =
      legacy && String(legacy).indexOf('local-') === 0
        ? legacy
        : 'local-' + Date.now() + '-' + Math.floor(Math.random() * 1000)
    wx.setStorageSync(KEY.LOCAL_ID, id)
  }
  return id
}

/** 当前身份：云端房间认登录 openid，本机房间认本机 id */
function identity() {
  const cloudId = getOpenid()
  if (cloud.mode() && cloudId) return cloudId
  return localOpenid()
}

/* ------------------------- 用户档案 ------------------------- */
function readProfile(key) {
  const p = wx.getStorageSync(key || KEY.PROFILE)
  const base = p && typeof p === 'object' ? p : {}
  return {
    nick: base.nick || (key ? '' : (wx.getStorageSync(KEY.NICK) || '')),
    avatar: base.avatar || '',
    avatarCloud: base.avatarCloud || '',
    profileSet: !!base.profileSet
  }
}

function writeProfile(p) {
  wx.setStorageSync(KEY.PROFILE, {
    nick: p.nick || '',
    avatar: p.avatar || '',
    avatarCloud: p.avatarCloud || '',
    profileSet: !!p.profileSet
  })
}

/** 退出登录前留的那份：重新登录先拿它铺屏 */
function readBackup() {
  return readProfile(KEY.PROFILE_BAK)
}

function getNick() {
  const p = readProfile()
  if (p.nick) return p.nick
  let nick = wx.getStorageSync(KEY.NICK)
  if (!nick) {
    // 用 openid 尾号兜底：换设备、清缓存后也是同一个名字，不再随机
    nick = '玩家' + String(getOpenid() || localOpenid()).slice(-4)
    wx.setStorageSync(KEY.NICK, nick)
  }
  return nick
}

function getProfile() {
  const p = readProfile()
  return {
    nick: p.nick || getNick(),
    avatar: p.avatar || p.avatarCloud || '',
    avatarCloud: p.avatarCloud || '',
    profileSet: p.profileSet
  }
}

function setProfile(patch) {
  const p = getProfile()
  const next = {
    nick: patch && patch.nick !== undefined ? String(patch.nick).trim().slice(0, 12) : p.nick,
    avatar: patch && patch.avatar !== undefined ? patch.avatar : p.avatar,
    avatarCloud: patch && patch.avatarCloud !== undefined ? patch.avatarCloud : p.avatarCloud,
    profileSet: patch && patch.profileSet !== undefined ? !!patch.profileSet : p.profileSet
  }
  if (!next.nick) next.nick = p.nick
  writeProfile(next)
  wx.setStorageSync(KEY.NICK, next.nick)
  return getProfile()
}

/* ------------------------- 默认房规 ------------------------- */
function defaultRules() {
  return scoring.mergeRules(wx.getStorageSync(KEY.RULES) || {})
}

function setDefaultRules(ruleConfig) {
  const rules = scoring.sanitizeRules(ruleConfig)
  wx.setStorageSync(KEY.RULES, rules)
  return rules
}

/* ------------------------- 房间快照 ------------------------- */
function readRooms() {
  const list = wx.getStorageSync(KEY.ROOMS)
  return Array.isArray(list) ? list : []
}

function writeRooms(list) {
  wx.setStorageSync(KEY.ROOMS, list.slice(0, 20))
}

function findLocalRoom(list, code) {
  const target = String(code)
  for (let i = 0; i < list.length; i++) {
    if (list[i].code === target) return list[i]
  }
  return null
}

/**
 * 还没上云的房间：读写先留本机，联网后由 flushPending 推上去。
 */
function localAuthRoom(code) {
  const r = findLocalRoom(readRooms(), code)
  if (!r) return null
  return !r._mirror || r._pending ? r : null
}

function decorateLocal(room) {
  if (!room) return room
  // 云端房间认登录 openid，本机专属房间认本机 id：两个都试
  const ids = [identity(), localOpenid()]
  let seat = -1
  for (let i = 0; i < ids.length && seat < 0; i++) seat = ops.seatOf(room, ids[i])
  const you = room._you || {
    seat: seat,
    isOwner: room.ownerOpenid === ids[0] || room.ownerOpenid === ids[1]
  }
  return Object.assign({}, room, {
    _you: you,
    status: ops.statusOf(room),
    ruleConfig: scoring.mergeRules(room.ruleConfig)
  })
}

/** 实时推送 / 列表拿到的原始云文档，补上「我是谁」再交给页面 */
function decorate(room) {
  if (!room) return room
  return decorateLocal(Object.assign({}, room, { _mirror: true }))
}

function saveLocalRoom(room) {
  const list = readRooms()
  const idx = list.findIndex(function (r) { return r.code === room.code })
  room.updatedAt = Date.now()
  const snapshot = Object.assign({}, room, { _mirror: !!room._mirror })
  if (idx >= 0) list[idx] = snapshot
  else list.unshift(snapshot)
  writeRooms(list)
  return decorateLocal(snapshot)
}

/** 从本机缓存里抹掉一桌（云端删除后同步清理快照） */
function removeLocalRoom(code) {
  writeRooms(readRooms().filter(function (r) { return r.code !== String(code) }))
}

/** 云端房间在本机留一份快照，断网 / 云函数异常时首页仍能看到 */
function mirrorRoom(room) {
  if (!room || !room.code) return room
  try {
    const list = readRooms()
    const idx = list.findIndex(function (r) { return r.code === room.code })
    const snapshot = Object.assign({}, room, { _mirror: true })
    if (idx >= 0) list[idx] = snapshot
    else list.unshift(snapshot)
    writeRooms(list)
  } catch (e) {}
  return room
}

/** 云端写失败、但已经写进本机的那一桌，打上待上云标记 */
function markPending(code) {
  if (!code) return
  try {
    const list = readRooms()
    const idx = list.findIndex(function (r) { return r.code === String(code) })
    // 本来就没上过云的本机房间，入列条件已经满足，不必再标
    if (idx < 0 || !list[idx]._mirror) return
    list[idx] = Object.assign({}, list[idx], { _pending: true, updatedAt: Date.now() })
    writeRooms(list)
  } catch (e) {}
}

function clearPending(code) {
  try {
    const list = readRooms()
    const idx = list.findIndex(function (r) { return r.code === String(code) })
    if (idx < 0) return
    if (!list[idx]._pending) return
    list[idx] = Object.assign({}, list[idx], { _pending: false })
    writeRooms(list)
  } catch (e) {}
}

/** 待上云 = 云端还没有副本（离线建的）或云端落后了（断网期间记的） */
function pendingRooms() {
  return readRooms().filter(function (r) {
    return r && r.code && (!r._mirror || r._pending)
  })
}

/** 清掉老版本遗留的键（只删确实不再使用的，不碰现行数据） */
function purgeLegacy() {
  C.LEGACY_KEYS.forEach(function (k) {
    try { wx.removeStorageSync(k) } catch (e) {}
  })
}

module.exports = {
  getOpenid: getOpenid,
  localOpenid: localOpenid,
  readProfile: readProfile,
  writeProfile: writeProfile,
  readBackup: readBackup,
  getNick: getNick,
  getProfile: getProfile,
  setProfile: setProfile,
  defaultRules: defaultRules,
  setDefaultRules: setDefaultRules,
  readRooms: readRooms,
  findLocalRoom: findLocalRoom,
  localAuthRoom: localAuthRoom,
  decorateLocal: decorateLocal,
  decorate: decorate,
  saveLocalRoom: saveLocalRoom,
  removeLocalRoom: removeLocalRoom,
  mirrorRoom: mirrorRoom,
  markPending: markPending,
  clearPending: clearPending,
  pendingRooms: pendingRooms,
  purgeLegacy: purgeLegacy
}
