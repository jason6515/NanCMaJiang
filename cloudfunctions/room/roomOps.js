/**
 * 房间状态变更（纯函数，本地模式与云函数共用）。
 * 只返回 patch，不碰存储。
 */
const scoring = require('./scoring.js')

/**
 * 单房最大局数：500 局。
 * 一局只存「输入 + 四家增减 + 展示文案」，约 0.5KB，500 局约 250KB，
 * 离云函数 1MB 返回上限还有余量；再往上单次读整房就会超出上限被截断。
 */
const MAX_ROUNDS = 500
const MAX_MOVES = MAX_ROUNDS

/** 12 小时没有任何记分 / 改名等变动，视为打完散场，自动归档 */
const AUTO_END_MS = 12 * 60 * 60 * 1000

/** 昵称 / 房名长度上限：入库、改名、整桌导入都按这个裁 */
const MAX_NICK = 12
const MAX_NAME = 16

/** 房间状态与操作权限的唯一取值，别再到处写字符串字面量 */
const STATUS = { PLAYING: 'playing', ENDED: 'ended' }
const PERM = { OWNER: 'owner', ALL: 'all' }

/**
 * 已结束的房间只读：改分 / 座位 / 房规的动作一律拒掉。
 * 前端本机模式与云函数共用这一份，避免两边各写一行漏掉某个动作。
 */
const READONLY_ACTIONS = [
  'setBanker', 'rename', 'addSeat', 'kick', 'setPermission', 'setRules', 'leave', 'undo', 'submitRound'
]

/** 房主把权限设成「仅本人」后，其他人只能看 */
function canEdit(room, openid) {
  return !(room && room.permission === PERM.OWNER && room.ownerOpenid !== openid)
}

/** 流水里记录的操作人：能对到座位就用座位昵称，否则记「房主」 */
function operatorOf(room, openid) {
  const seat = seatOf(room, openid)
  const nick = seat >= 0 && room.seats && room.seats[seat] ? room.seats[seat].nick : '房主'
  return { openid: openid, nick: nick }
}

function emptySeats() {
  return [null, null, null, null]
}

/**
 * 可见用户列表：列表查询只用这一个字段，不必 $or 两个字段。
 * 老数据没有该字段时按 房主 + 成员 + 座位 兜底推出来。
 */
function viewList(room) {
  const raw = room && room.viewOpenids
  if (Array.isArray(raw) && raw.length) return raw.slice()
  const ids = []
  const push = function (id) {
    if (id && ids.indexOf(id) < 0) ids.push(id)
  }
  push(room && room.ownerOpenid)
  ;((room && room.memberOpenids) || []).forEach(push)
  ;((room && room.seats) || []).forEach(function (s) {
    if (s) push(s.openid)
  })
  return ids
}

function seatOf(room, openid) {
  const seats = (room && room.seats) || []
  for (let i = 0; i < 4; i++) {
    if (seats[i] && seats[i].openid === openid) return i
  }
  return -1
}

/** 老数据没有 status 字段，一律视作进行中 */
function statusOf(room) {
  return room && room.status === STATUS.ENDED ? STATUS.ENDED : STATUS.PLAYING
}

/** 最后一次变动时间：记分、改名、进出房都会刷新 updatedAt */
function lastActiveAt(room) {
  return Number((room && (room.updatedAt || room.createdAt)) || 0)
}

/** 进行中且超过 12 小时没有变动 */
function isStale(room, now) {
  if (!room || statusOf(room) === STATUS.ENDED) return false
  const at = lastActiveAt(room)
  return at > 0 && (now || Date.now()) - at >= AUTO_END_MS
}

/**
 * 自动归档：与手动结束同一套字段，endedBy 标 auto 便于以后区分。
 * 刻意不动 updatedAt —— 历史排序仍按最后真正打牌的时间，不会突然跳到最前。
 */
function autoEndPatch(now) {
  return { status: STATUS.ENDED, endedAt: now || Date.now(), endedBy: 'auto' }
}

function makeRoom(options) {
  const o = options || {}
  const now = Date.now()
  const seats = emptySeats()
  const ruleConfig = scoring.mergeRules(o.ruleConfig)

  if (o.fillFour) {
    // 本机模式一个人代记四家：先铺满座位，昵称可再改
    for (let i = 0; i < 4; i++) {
      seats[i] = {
        openid: i === 0 ? o.openid : '',
        nick: i === 0 ? (o.nick || '玩家1') : '玩家' + (i + 1),
        avatar: i === 0 ? o.avatar || '' : '',
        joinedAt: now
      }
    }
  } else {
    seats[0] = {
      openid: o.openid,
      nick: o.nick || '玩家1',
      avatar: o.avatar || '',
      joinedAt: now
    }
  }

  return {
    code: String(o.code),
    name: o.name ? String(o.name).trim().slice(0, MAX_NAME) : '',
    ownerOpenid: o.openid,
    permission: PERM.ALL,
    seats: seats,
    memberOpenids: o.fillFour ? [] : [o.openid],
    // 列表查询唯一入口：成员 + 房主合成一个数组，一个索引全覆盖
    viewOpenids: [o.openid],
    bankerSeat: 0,
    roundNo: 1,
    totals: [0, 0, 0, 0],
    moves: [],
    ruleConfig: ruleConfig,
    status: STATUS.PLAYING,
    endedAt: 0,
    endedBy: '',
    createdAt: now,
    updatedAt: now
  }
}

/** 入座：已在座直接返回，否则补第一个空位 */
function joinPatch(room, openid, nick, avatar) {
  const seats = ((room && room.seats) || emptySeats()).slice()
  const views = viewList(room)
  const inView = views.indexOf(openid) >= 0
  if (!inView) views.push(openid)

  const mine = seatOf(room, openid)
  if (mine >= 0) {
    const cur = seats[mine] || {}
    const next = Object.assign({}, cur, {
      nick: nick ? String(nick).slice(0, MAX_NICK) : cur.nick,
      avatar: avatar || cur.avatar || ''
    })
    const changed = next.nick !== cur.nick || next.avatar !== cur.avatar
    const patch = {}
    if (changed) patch.seats = seats.map(function (s, i) { return i === mine ? next : s })
    if (!inView) patch.viewOpenids = views
    return {
      ok: true,
      already: true,
      seat: mine,
      patch: Object.keys(patch).length ? patch : null
    }
  }
  let free = -1
  for (let i = 0; i < 4; i++) if (!seats[i]) { free = i; break }
  if (free < 0) return { ok: false, msg: '房间已满（4 人），请让房主移出一位后再进' }

  seats[free] = {
    openid: openid,
    nick: (nick || '玩家' + (free + 1)).slice(0, MAX_NICK),
    avatar: avatar || '',
    joinedAt: Date.now()
  }
  const members = (room.memberOpenids || []).slice()
  if (members.indexOf(openid) < 0) members.push(openid)
  return {
    ok: true,
    seat: free,
    patch: { seats: seats, memberOpenids: members, viewOpenids: views }
  }
}

function leavePatch(room, openid) {
  const seats = ((room && room.seats) || emptySeats()).slice()
  for (let i = 0; i < 4; i++) {
    if (seats[i] && seats[i].openid === openid) seats[i] = null
  }
  const members = (room.memberOpenids || []).filter(function (id) { return id !== openid })
  // 退出后这桌不该再出现在自己的列表里（房主退出时保留，房主永远可见）
  const views = viewList(room).filter(function (id) {
    return id !== openid || id === room.ownerOpenid
  })
  return { seats: seats, memberOpenids: members, viewOpenids: views }
}

function renamePatch(room, seat, nick, openid, isOwner) {
  const seats = ((room && room.seats) || emptySeats()).slice()
  const s = seats[seat]
  if (!s) return { ok: false, msg: '该座位还没有人' }
  if (s.openid !== openid && !isOwner) return { ok: false, msg: '只有本人或房主可以改名' }
  const name = String(nick || '').trim().slice(0, MAX_NICK)
  if (!name) return { ok: false, msg: '昵称不能为空' }
  seats[seat] = Object.assign({}, s, { nick: name })
  return { ok: true, patch: { seats: seats } }
}

/**
 * 房主手动加人：给空位填一个名字，就是「不上线的牌友」。
 * openid 留空 → 谁也认不了这一席，等真有好友进来时房主再移出即可。
 */
function addSeatPatch(room, seat, nick, openid) {
  if (!room) return { ok: false, msg: '房间不存在' }
  if (room.ownerOpenid !== openid) return { ok: false, msg: '只有房主可以添加玩家' }
  const idx = parseInt(seat, 10)
  if (isNaN(idx) || idx < 0 || idx > 3) return { ok: false, msg: '座位无效' }
  const seats = ((room.seats || emptySeats())).slice()
  if (seats[idx]) return { ok: false, msg: '这个位置已经有人了' }
  const name = String(nick || '').trim().slice(0, MAX_NICK)
  if (!name) return { ok: false, msg: '请填写玩家昵称' }
  seats[idx] = {
    openid: '',
    nick: name,
    avatar: '',
    offline: true,
    joinedAt: Date.now()
  }
  return { ok: true, patch: { seats: seats } }
}

/** 房主把人移出座位：腾出空位给真好友，分数与流水都不动 */
function kickPatch(room, seat, openid) {
  if (!room) return { ok: false, msg: '房间不存在' }
  if (room.ownerOpenid !== openid) return { ok: false, msg: '只有房主可以移出玩家' }
  const idx = parseInt(seat, 10)
  if (isNaN(idx) || idx < 0 || idx > 3) return { ok: false, msg: '座位无效' }
  const seats = ((room.seats || emptySeats())).slice()
  const s = seats[idx]
  if (!s) return { ok: false, msg: '这个位置本来就没有人' }
  if (s.openid && s.openid === room.ownerOpenid) return { ok: false, msg: '房主不能移出自己' }

  seats[idx] = null
  const gone = s.openid || ''
  const members = (room.memberOpenids || []).filter(function (id) { return id !== gone })
  // 被移出的人不再出现在这桌的列表里；房主永远可见
  const views = viewList(room).filter(function (id) {
    return id !== gone || id === room.ownerOpenid
  })
  const patch = { seats: seats, memberOpenids: members, viewOpenids: views }
  // 庄家被移走：庄位回到房主，别停在一个空座位上
  if ((room.bankerSeat || 0) === idx) {
    const ownerSeat = seatOf(room, room.ownerOpenid)
    patch.bankerSeat = ownerSeat >= 0 ? ownerSeat : 0
  }
  return { ok: true, patch: patch, kicked: gone }
}

/** 结束记分：状态归档，分数与流水保留 */
function endPatch(room, openid) {
  if (!room) return { ok: false, msg: '房间不存在' }
  if (room.ownerOpenid !== openid) return { ok: false, msg: '只有房主可以结束记分' }
  if (statusOf(room) === STATUS.ENDED) return { ok: false, msg: '本房已经结束记分' }
  return {
    ok: true,
    patch: { status: STATUS.ENDED, endedAt: Date.now(), endedBy: openid, roundNo: room.roundNo || 1 }
  }
}

/** 重新开始：已结束的房间恢复进行中，分数与流水全部保留 */
function resumePatch(room, openid) {
  if (!room) return { ok: false, msg: '房间不存在' }
  if (room.ownerOpenid !== openid) return { ok: false, msg: '只有房主可以恢复记分' }
  if (statusOf(room) === STATUS.PLAYING) return { ok: false, msg: '本房正在进行中' }
  return { ok: true, patch: { status: STATUS.PLAYING, endedAt: 0, endedBy: '' } }
}

/**
 * 流水里写死的短名：与前端 format.shortNick 同一口径（5 字上限、空位）。
 * 这份是云函数也要用的纯函数，不能 require 前端模块，所以两边各留一份，改口径要同时改。
 */
function shortName(nick) {
  const n = String(nick || '').trim()
  if (!n) return '空位'
  return n.length > 5 ? n.slice(0, 5) : n
}

/**
 * 把一局的结算明细压成四段文案。
 *
 * 原来的做法是把 huItems / jingRows / gangRows / bonusRows 整套对象存进流水，
 * 单局约 2KB，500 局就是 1MB —— 正好压到云函数 1MB 返回上限，会被静默截断。
 * 明细只用于展示，存成文案后单局不到 0.5KB，且内容与当时完全一致，
 * 以后改房规也不会影响历史流水的说明。
 */
function moveTexts(seats, input, result) {
  const n = (seats || []).map(function (s) { return shortName(s && s.nick) })
  const pick = function (seat) {
    return n[seat] === undefined ? '空位' : n[seat]
  }

  const hu = (result.huItems || [])
    .map(function (h) { return pick(h.seat) + ' 付 ' + h.amount + '（' + h.formula + '）' })
    .join('；')

  const jing = (result.jingRows || [])
    .filter(function (r) { return r.each > 0 })
    .map(function (r) {
      const t = scoring.describeJingRow(r)
      return t ? pick(r.seat) + ' ' + t : ''
    })
    .filter(Boolean)
    .join('；')

  const gang = (result.gangRows || [])
    .filter(function (r) { return r.each > 0 })
    .map(function (r) {
      const t = scoring.describeGangRow(r)
      return t ? pick(r.seat) + ' ' + t : ''
    })
    .filter(Boolean)
    .join('；')

  // 胡牌净分：胡家进、点炮/其余家出，用于总数据里「胡牌 / 精分」两栏拆分
  const huNet = [0, 0, 0, 0]
  const winner = Number((input && input.winner) || 0)
  ;(result.huItems || []).forEach(function (h) {
    const seat = Number(h.seat)
    const amount = Number(h.amount) || 0
    if (seat >= 0 && seat < 4) huNet[seat] -= amount
  })
  if (winner >= 0 && winner < 4) {
    huNet[winner] += (result.huItems || []).reduce(function (a, h) { return a + Number(h.amount || 0) }, 0)
  }

  // 精列：本局有精进账的座位记 1（老流水里的杠进账也算在内）
  const jc = [0, 0, 0, 0]
  ;(result.bonusRows || []).forEach(function (b) {
    const seat = Number(b.seat)
    if (seat >= 0 && seat < 4) jc[seat] = 1
  })

  const gangFlag = (result.gangRows || []).some(function (r) { return Number(r.net) }) ? 1 : 0

  // 只留胡 / 精 / 杠三段文案：旧数据的 bonus 段与精分段重复，不再存
  return { hu: huNet, jc: jc, g: gangFlag, txt: { d: hu, j: jing, g: gang } }
}

function scoreMove(room, input, result, operator) {
  const played = Math.max(0, (Number(room.roundNo) || 1) - 1)
  if (played >= MAX_ROUNDS) {
    return { ok: false, msg: '本房已记满 ' + MAX_ROUNDS + ' 局，请重新创建新房间' }
  }

  const totals = (room.totals || [0, 0, 0, 0]).slice()
  for (let i = 0; i < 4; i++) totals[i] = totals[i] + result.deltas[i]

  const moves = (room.moves || []).slice()
  const extra = moveTexts(room.seats, input, result)
  const move = {
    id: 'm' + Date.now() + Math.floor(Math.random() * 1000),
    type: 'score',
    roundNo: room.roundNo || 1,
    at: Date.now(),
    operator: operator || { openid: '', nick: '房主' },
    input: input,
    deltas: result.deltas,
    nicks: (room.seats || []).map(function (s) {
      return s && s.nick ? String(s.nick).slice(0, MAX_NICK) : ''
    }),
    hu: extra.hu,
    jc: extra.jc,
    g: extra.g,
    txt: extra.txt,
    sum: result.sum,
    undone: false
  }
  moves.push(move)

  return {
    ok: true,
    move: move,
    patch: { totals: totals, moves: moves, roundNo: (room.roundNo || 1) + 1 }
  }
}

/** 撤销记录最多留 20 条：反复撤销 / 重记不会把房间文档越撑越大 */
const MAX_UNDO_LOGS = 20

/**
 * 撤销最后一局：回滚分数、局号回收（撤销后可以立刻重记，不会撞 500 局上限）。
 * 被撤销那一局保留并打 undone 标记，流水页仍能看到「已撤销」。
 */
function undoPatch(room, operator) {
  const moves = (room.moves || []).slice()
  let idx = -1
  for (let i = moves.length - 1; i >= 0; i--) {
    if (moves[i].type === 'score' && !moves[i].undone) { idx = i; break }
  }
  if (idx < 0) return { ok: false, msg: '没有可以撤销的局' }

  const target = moves[idx]
  const totals = (room.totals || [0, 0, 0, 0]).slice()
  for (let i = 0; i < 4; i++) totals[i] = totals[i] - target.deltas[i]

  const at = Date.now()
  moves[idx] = Object.assign({}, target, {
    undone: true,
    undoneAt: at,
    undoneBy: operator || { openid: '', nick: '房主' }
  })
  moves.push({
    id: 'u' + at,
    type: 'undo',
    roundNo: target.roundNo,
    at: at,
    operator: operator || { openid: '', nick: '房主' },
    targetId: target.id,
    deltas: target.deltas.map(function (v) { return -v })
  })

  // 只留最近 20 条撤销日志，从前往后清
  let undoLogs = 0
  for (let i = moves.length - 1; i >= 0; i--) {
    if (moves[i].type !== 'undo') continue
    undoLogs++
    if (undoLogs > MAX_UNDO_LOGS) moves.splice(i, 1)
  }

  // 局号 = 有效局数 + 1：撤销过的局号会被下一局重新用上
  const alive = moves.filter(function (m) {
    return m.type === 'score' && !m.undone
  }).length

  return { ok: true, patch: { totals: totals, moves: moves, roundNo: alive + 1 } }
}

/**
 * 整桌上云的落库文档：房号、座位、总分、流水原样带走。
 * 房主那一席强制落成导入者 openid（补局时才有记分权），本机随机 id 换成占位 id。
 */
function importDoc(src, openid) {
  const source = src || {}
  const code = String(source.code || '').trim()

  const seats = emptySeats()
  const rawSeats = source.seats || []
  for (let i = 0; i < 4; i++) {
    const s = rawSeats[i]
    if (!s) continue
    const id = String(s.openid || '')
    seats[i] = {
      openid: i === 0 ? openid : (id === openid ? id : 'seat-' + code + '-' + i),
      nick: String(s.nick || '玩家' + (i + 1)).slice(0, MAX_NICK),
      avatar: '',
      joinedAt: Number(s.joinedAt) || Date.now()
    }
  }

  const totals = (source.totals || []).slice(0, 4)
  for (let i = 0; i < 4; i++) totals[i] = Number(totals[i]) || 0

  const moves = []
  const rawMoves = (source.moves || []).slice(-MAX_MOVES)
  rawMoves.forEach(function (m, i) {
    if (!m) return
    const deltas = [0, 0, 0, 0]
    for (let k = 0; k < 4; k++) deltas[k] = Number((m.deltas || [])[k]) || 0
    moves.push({
      id: 'i' + code + '-' + i,
      type: m.type === 'undo' ? 'undo' : 'score',
      roundNo: Number(m.roundNo) || i + 1,
      at: Number(m.at) || Date.now(),
      operator: { openid: openid, nick: m.operator && m.operator.nick ? String(m.operator.nick).slice(0, MAX_NICK) : '房主' },
      input: m.input ? scoring.sanitizeRound(m.input) : undefined,
      deltas: deltas,
      nicks: Array.isArray(m.nicks)
        ? m.nicks.slice(0, 4).map(function (x) { return x ? String(x).slice(0, MAX_NICK) : '' })
        : [],
      huItems: Array.isArray(m.huItems) ? m.huItems : [],
      jingRows: Array.isArray(m.jingRows) ? m.jingRows : [],
      gangRows: Array.isArray(m.gangRows) ? m.gangRows : [],
      bonusRows: Array.isArray(m.bonusRows) ? m.bonusRows : [],
      hu: Array.isArray(m.hu) ? m.hu.slice(0, 4) : undefined,
      jc: Array.isArray(m.jc) ? m.jc.slice(0, 4) : undefined,
      g: m.g ? 1 : 0,
      txt: m.txt && typeof m.txt === 'object' ? m.txt : undefined,
      sum: Number(m.sum) || 0,
      undone: !!m.undone
    })
  })

  const seat = parseInt(source.bankerSeat, 10)
  return {
    code: code,
    name: String(source.name || '').trim().slice(0, MAX_NAME),
    ownerOpenid: openid,
    permission: PERM.ALL,
    seats: seats,
    memberOpenids: [openid],
    viewOpenids: [openid],
    bankerSeat: seat >= 0 && seat <= 3 ? seat : 0,
    roundNo: Math.max(1, Number(source.roundNo) || 1),
    totals: totals,
    moves: moves,
    ruleConfig: scoring.sanitizeRules(source.ruleConfig),
    status: source.status === STATUS.ENDED ? STATUS.ENDED : STATUS.PLAYING,
    endedAt: Number(source.endedAt) || 0,
    endedBy: source.endedBy === openid ? openid : '',
    createdAt: Number(source.createdAt) || Date.now(),
    updatedAt: Date.now()
  }
}

module.exports = {
  MAX_ROUNDS: MAX_ROUNDS,
  MAX_NICK: MAX_NICK,
  STATUS: STATUS,
  PERM: PERM,
  AUTO_END_MS: AUTO_END_MS,
  READONLY_ACTIONS: READONLY_ACTIONS,
  viewList: viewList,
  seatOf: seatOf,
  statusOf: statusOf,
  canEdit: canEdit,
  operatorOf: operatorOf,
  isStale: isStale,
  autoEndPatch: autoEndPatch,
  makeRoom: makeRoom,
  importDoc: importDoc,
  joinPatch: joinPatch,
  leavePatch: leavePatch,
  renamePatch: renamePatch,
  addSeatPatch: addSeatPatch,
  kickPatch: kickPatch,
  endPatch: endPatch,
  resumePatch: resumePatch,
  scoreMove: scoreMove,
  undoPatch: undoPatch
}
