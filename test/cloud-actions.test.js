/**
 * room 云函数端到端校验（内存版数据库，不连云开发）。
 * 运行：node test/cloud-actions.test.js
 *
 * 覆盖：建房 → 入座 → 记分 → 撤销 → 500 局上限 → 并发记分 / 并发撤销
 *      → 结束只读 → 操作权限 → 邀请码 → 我的汇总。
 */
const assert = require('assert')
const Module = require('module')
const scoring = require('../miniprogram/utils/scoring.js')

/* ------------------------- 内存数据库 ------------------------- */
const tables = {}
let seq = 0
let openid = 'u0'

function cmd(op) {
  return function (v) { return { $op: op, v: v } }
}
const _ = {
  neq: cmd('neq'),
  lt: cmd('lt'),
  gt: cmd('gt'),
  inc: cmd('inc'),
  push: cmd('push'),
  exists: cmd('exists'),
  or: cmd('or'),
  and: cmd('and')
}

function getPath(doc, path) {
  const parts = path.split('.')
  let cur = doc
  for (let i = 0; i < parts.length; i++) {
    if (cur === null || cur === undefined) return undefined
    cur = cur[parts[i]]
  }
  return cur
}

function setPath(doc, path, value) {
  const parts = path.split('.')
  let cur = doc
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {}
    cur = cur[parts[i]]
  }
  cur[parts[parts.length - 1]] = value
}

function matchOne(doc, cond) {
  if (!cond) return true
  if (cond.$op === 'or') return cond.v.some(function (c) { return matchOne(doc, c) })
  if (cond.$op === 'and') return cond.v.every(function (c) { return matchOne(doc, c) })
  if (cond.$op === 'neq') return getPath(doc, cond.path) !== cond.v
  if (cond.$op === 'lt') return (getPath(doc, cond.path) || 0) < cond.v
  if (cond.$op === 'gt') return (getPath(doc, cond.path) || 0) > cond.v
  if (cond.$op === 'exists') {
    const has = getPath(doc, cond.path) !== undefined
    return has === !!cond.v
  }
  return Object.keys(cond).every(function (key) {
    const raw = cond[key]
    const val = getPath(doc, key)
    // 数组字段等值匹配 = 包含该值（对应 viewOpenids: openid）
    if (raw && raw.$op) return matchOne(doc, Object.assign({ path: key }, raw))
    if (Array.isArray(val) && typeof raw !== 'object') return val.indexOf(raw) >= 0
    return JSON.stringify(val) === JSON.stringify(raw)
  })
}

function applyPatch(doc, data) {
  Object.keys(data || {}).forEach(function (key) {
    const v = data[key]
    if (v && v.$op === 'inc') return setPath(doc, key, Number(getPath(doc, key) || 0) + v.v)
    if (v && v.$op === 'push') return setPath(doc, key, (getPath(doc, key) || []).concat(v.v))
    setPath(doc, key, v)
  })
}

function table(name) {
  if (!tables[name]) throw new Error('collection not exists: ' + name)
  return tables[name]
}

function buildQuery(name, cond) {
  let limitN = 100
  let fields = null
  let order = []
  const api = {
    limit: function (n) { limitN = n; return api },
    field: function (f) { fields = f; return api },
    orderBy: function (f, dir) { order.push({ f: f, dir: dir }); return api },
    get: async function () {
      let rows = Object.keys(table(name)).map(function (id) { return table(name)[id] })
      rows = rows.filter(function (d) { return matchOne(d, cond) })
      order.forEach(function (o) {
        rows.sort(function (a, b) {
          const x = getPath(a, o.f)
          const y = getPath(b, o.f)
          if (x === y) return 0
          return (x > y ? 1 : -1) * (o.dir === 'desc' ? -1 : 1)
        })
      })
      rows = rows.slice(0, limitN).map(function (d) { return JSON.parse(JSON.stringify(d)) })
      if (fields) {
        rows = rows.map(function (d) {
          const out = {}
          Object.keys(fields).forEach(function (k) { if (fields[k] && d[k] !== undefined) out[k] = d[k] })
          return out
        })
      }
      return { data: rows }
    },
    count: async function () {
      return { total: Object.keys(table(name)).filter(function (id) { return matchOne(table(name)[id], cond) }).length }
    },
    update: async function (o) {
      let n = 0
      Object.keys(table(name)).forEach(function (id) {
        if (!matchOne(table(name)[id], cond)) return
        applyPatch(table(name)[id], o.data)
        n++
      })
      return { stats: { updated: n } }
    }
  }
  return api
}

const db = {
  command: _,
  createCollection: async function (name) { if (!tables[name]) tables[name] = {} },
  collection: function (name) {
    return {
      where: function (cond) { return buildQuery(name, cond) },
      add: async function (o) {
        const id = o.data._id || 'id' + ++seq
        if (table(name)[id]) throw new Error('duplicate key')
        const doc = JSON.parse(JSON.stringify(o.data))
        doc._id = id
        table(name)[id] = doc
        return { _id: id }
      },
      doc: function (id) {
        return {
          get: async function () {
            const d = table(name)[id]
            if (!d) throw new Error('document not exists')
            return { data: JSON.parse(JSON.stringify(d)) }
          },
          update: async function (o) {
            const d = table(name)[id]
            if (!d) throw new Error('document not exists')
            applyPatch(d, o.data)
            return { stats: { updated: 1 } }
          },
          set: async function (o) {
            const d = Object.assign({}, o.data, { _id: id })
            table(name)[id] = d
            return { stats: { updated: 1 } }
          },
          remove: async function () {
            delete table(name)[id]
            return { stats: { removed: 1 } }
          }
        }
      }
    }
  }
}

/* 小程序码接口的可替换实现：默认成功，用例里可改成「必须带 page」或「全部失败」 */
/* 小程序码接口的可替换实现：默认成功，用例里可改成「全部失败」 */
let wxacodeImpl = async function () { return { buffer: Buffer.from('png') } }
let wxacodeCalls = []

/* 内容安全接口：默认为通过，用例里可切成「违规」 */
let msgCalls = []
let msgImpl = async function () { return { errCode: 0, result: { suggest: 'pass', label: 100 } } }

const fakeSdk = {
  DYNAMIC_CURRENT_ENV: 'dyn',
  init: function () {},
  database: function () { return db },
  getWXContext: function () { return { OPENID: openid, APPID: 'wx', ENV: 'test' } },
  openapi: {
    wxacode: {
      getUnlimited: async function (args) {
        wxacodeCalls.push(Object.assign({}, args))
        return wxacodeImpl(args)
      }
    },
    security: {
      msgSecCheck: async function (args) {
        msgCalls.push(Object.assign({}, args))
        return msgImpl(args)
      }
    }
  },
  uploadFile: async function (o) { return { fileID: 'cloud://' + o.cloudPath } }
}

/* 云函数 require('wx-server-sdk') 时换成上面的假实现 */
const load = Module._load
Module._load = function (request) {
  if (request === 'wx-server-sdk') return fakeSdk
  return load.apply(this, arguments)
}

const roomFn = require('../cloudfunctions/room/index.js')

/* ------------------------- 工具 ------------------------- */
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

function call(data) {
  return roomFn.main(Object.assign({}, data))
}

function round(winner, discarder) {
  return {
    pattern: 'ping',
    winType: discarder === undefined ? 'self' : 'ron',
    winner: winner,
    discarder: discarder === undefined ? -1 : discarder,
    jingDiao: false,
    deGuo: false,
    deZhongDe: false,
    counters: scoring.emptyCounters()
  }
}

function docOf(code) {
  return Object.keys(tables.rooms).map(function (id) { return tables.rooms[id] })
    .filter(function (r) { return r.code === code })[0]
}

function sum(a) {
  return (a || []).reduce(function (x, y) { return x + y }, 0)
}

async function run() {
  console.log('\n【云函数动作】')
  tables.rooms = {}
  tables.meta = {}
  tables.stats = {}

  // 建房
  openid = 'u0'
  const created = await call({ action: 'create', name: '云函数测试', nick: '甲' })
  ok('建房返回房号与房主座位', created.ok && created.data.code && created.data._you.isOwner === true, created)
  const code = created.data.code

  // 入座
  openid = 'u1'
  const joined = await call({ action: 'join', code: code, nick: '乙' })
  ok('第二人入座拿到 1 号位', joined.ok && joined.seat === 1, joined)
  const again = await call({ action: 'join', code: code, nick: '乙' })
  ok('重复入座不再占位', again.ok && again.seat === 1)

  // 座位：房主手动加人 → 满员拦截 → 移出后新人能坐进来
  openid = 'u0'
  const addOff = await call({ action: 'addSeat', code: code, seat: 2, nick: '丙' })
  ok('房主给空位填名字即占位（openid 留空 = 不上线的牌友）',
    addOff.ok && docOf(code).seats[2].nick === '丙' && docOf(code).seats[2].openid === '', addOff)

  openid = 'u1'
  const addByOther = await call({ action: 'addSeat', code: code, seat: 3, nick: '丁' })
  ok('非房主不能加人', !addByOther.ok && /房主/.test(addByOther.msg), addByOther)

  openid = 'u2'
  const joined3 = await call({ action: 'join', code: code, nick: '丁' })
  ok('有空位就能直接进：跳过手动加人的 2 号位', joined3.ok && joined3.seat === 3, joined3)

  openid = 'u3'
  const overflow = await call({ action: 'join', code: code, nick: '戊' })
  ok('满员时提示让房主移出一位', !overflow.ok && /已满/.test(overflow.msg), overflow)

  openid = 'u0'
  const selfKick = await call({ action: 'kick', code: code, seat: 0 })
  ok('房主不能把自己移出', !selfKick.ok && /自己/.test(selfKick.msg), selfKick)

  const kicked = await call({ action: 'kick', code: code, seat: 2 })
  ok('房主移出离线玩家', kicked.ok && docOf(code).seats[2] === null, kicked)

  openid = 'u3'
  const kickedView = await call({ action: 'get', code: code })
  ok('没座位的人进房是观战身份', kickedView.ok && kickedView.data._you.seat === -1, kickedView.data._you)

  const rejoin = await call({ action: 'join', code: code, nick: '戊' })
  ok('移出后新人立刻能坐进来', rejoin.ok && rejoin.seat === 2, rejoin)

  openid = 'u0'

  // 记分
  const r1 = await call({ action: 'submitRound', code: code, round: round(1) })
  ok('记分返回局号与四家增减', r1.ok && r1.move.roundNo === 1 && sum(r1.result.deltas) === 0, r1)
  let doc = docOf(code)
  ok('总分落库与结算一致', JSON.stringify(doc.totals) === JSON.stringify(r1.data.totals), { db: doc.totals, api: r1.data.totals })
  ok('局号自增到 2', doc.roundNo === 2)

  // 列表
  openid = 'u0'
  const listed = await call({ action: 'list', withCount: true })
  ok('列表能查到这桌且带条数', listed.ok && listed.data.length === 1 && listed.counts && listed.counts.all === 1, listed)

  // 撤销
  const undone = await call({ action: 'undo', code: code })
  doc = docOf(code)
  ok('撤销后总分归零', undone.ok && sum(doc.totals) === 0 && doc.totals.every(function (v) { return v === 0 }), doc.totals)
  ok('撤销回收局号，可立刻重记', doc.roundNo === 1, doc.roundNo)
  const redo = await call({ action: 'submitRound', code: code, round: round(0, 1) })
  ok('撤销后可重新记一局', redo.ok && redo.move.roundNo === 1)

  // 并发记分：两人同时记，不能互相吃掉
  const before = docOf(code).totals.slice()
  const both = await Promise.all([
    call({ action: 'submitRound', code: code, round: round(0) }),
    call({ action: 'submitRound', code: code, round: round(1) })
  ])
  doc = docOf(code)
  const expect = [0, 1, 2, 3].map(function (i) {
    return before[i] + both.reduce(function (a, r) { return a + r.result.deltas[i] }, 0)
  })
  ok('并发记分两局都生效（总分不丢）', both.every(function (r) { return r.ok }) && JSON.stringify(doc.totals) === JSON.stringify(expect), {
    db: doc.totals,
    expect: expect
  })
  ok('并发记分流水都在', doc.moves.filter(function (m) { return m.type === 'score' && !m.undone }).length === 3, doc.moves.length)

  // 并发撤销：只回滚一次
  const beforeUndo = docOf(code).totals.slice()
  const undoPair = await Promise.all([
    call({ action: 'undo', code: code }),
    call({ action: 'undo', code: code })
  ])
  doc = docOf(code)
  const aliveDeltas = doc.moves
    .filter(function (m) { return m.type === 'score' && !m.undone })
    .reduce(function (a, m) {
      return [0, 1, 2, 3].map(function (i) { return a[i] + Number(m.deltas[i] || 0) })
    }, [0, 0, 0, 0])
  ok('并发撤销只生效一次（总分仍等于有效局之和）',
    undoPair.filter(function (r) { return r.ok }).length === 1 &&
    JSON.stringify(doc.totals) === JSON.stringify(aliveDeltas), {
      totals: doc.totals,
      alive: aliveDeltas,
      results: undoPair.map(function (r) { return r.ok ? 'ok' : r.msg })
    })
  ok('并发撤销失败方给出重试提示', undoPair.some(function (r) { return !r.ok && /重试/.test(r.msg || '') }), undoPair)

  // 500 局上限
  docOf(code).roundNo = 501
  const full = await call({ action: 'submitRound', code: code, round: round(0) })
  ok('超过 500 局被拦下', !full.ok && /500/.test(full.msg), full)
  docOf(code).roundNo = 3

  // 结束只读
  openid = 'u0'
  const ended = await call({ action: 'end', code: code })
  ok('房主结束记分', ended.ok && ended.data.status === 'ended', ended)
  const afterEnd = await call({ action: 'submitRound', code: code, round: round(0) })
  ok('结束后不能再记分', !afterEnd.ok && /已结束/.test(afterEnd.msg), afterEnd)
  const afterEnd2 = await call({ action: 'undo', code: code })
  ok('结束后不能撤销', !afterEnd2.ok && /已结束/.test(afterEnd2.msg), afterEnd2)

  // 操作权限
  const resumed = await call({ action: 'resume', code: code })
  ok('房主恢复记分', resumed.ok && resumed.data.status === 'playing')
  const perm = await call({ action: 'setPermission', code: code, permission: 'owner' })
  ok('房主改为仅本人可操作', perm.ok && perm.data.permission === 'owner')
  openid = 'u1'
  const blocked = await call({ action: 'submitRound', code: code, round: round(1) })
  ok('非房主被权限拦下', !blocked.ok && /仅本人/.test(blocked.msg), blocked)
  openid = 'u0'
  await call({ action: 'setPermission', code: code, permission: 'all' })

  // 同一次提交的重试（前端 5 秒超时后重发）：带同一个 clientId 只记一局
  const dup1 = await call({ action: 'submitRound', code: code, clientId: 'cid-dup', round: round(1) })
  const dup2 = await call({ action: 'submitRound', code: code, clientId: 'cid-dup', round: round(1) })
  ok('同一 clientId 重试不会记两局',
    dup1.ok && dup2.ok && dup2.duplicate === true && dup2.data.roundNo === dup1.data.roundNo,
    {
      one: dup1.data && dup1.data.roundNo,
      two: dup2.data && dup2.data.roundNo,
      dup: dup2.duplicate
    })
  // 换了 clientId 就是新的一局，必须照常记
  const dup3 = await call({ action: 'submitRound', code: code, clientId: 'cid-next', round: round(1) })
  ok('换 clientId 视为新的一局',
    dup3.ok && dup3.data.roundNo === dup1.data.roundNo + 1, dup3.data && dup3.data.roundNo)

  // 邀请码
  const qr1 = await call({ action: 'wxacode', code: code })
  const qr2 = await call({ action: 'wxacode', code: code })
  ok('生成小程序码并复用已有 fileID', qr1.ok && qr1.data.fileID && qr2.ok && qr2.data.cached === true, { one: qr1.data, two: qr2.data })
  ok('生成参数固定指向首页并关闭页面校验',
    wxacodeCalls.length === 1 && wxacodeCalls[0].page === 'pages/index/index' &&
    wxacodeCalls[0].checkPath === false && wxacodeCalls[0].scene === 'c=' + code, wxacodeCalls)


  // 我的汇总
  const stats = await call({ action: 'myStats' })
  ok('我的汇总读得到', stats.ok && stats.data.all === 1 && stats.data.playing === 1, stats)

  // 删除
  await call({ action: 'end', code: code })
  const removed = await call({ action: 'delete', code: code })
  ok('房主删除已结束房间', removed.ok && removed.data.deleted === true, removed)
  ok('删除后列表为空', (await call({ action: 'list' })).data.length === 0)

  // 权限：别人不能删
  openid = 'u1'
  const denied = await call({ action: 'delete', code: '000000' })
  ok('房间不存在时给出明确提示', !denied.ok && /不存在/.test(denied.msg), denied)

  // 邀请码接口失败：三个环境逐个试过仍失败，要把原因带回（放在最后：会额外建房）
  openid = 'u0'
  wxacodeCalls = []
  wxacodeImpl = async function () { throw new Error('openapi permission denied') }
  const created3 = await call({ action: 'create', nick: 'C', name: '失败码' })
  const qr4 = await call({ action: 'wxacode', code: created3.data.code })
  ok('三个环境都失败时带回具体原因',
    !qr4.ok && /permission denied/.test(qr4.msg) && wxacodeCalls.length === 3,
    { msg: qr4.msg, calls: wxacodeCalls.length })

  wxacodeImpl = async function () { return { buffer: Buffer.from('png') } }

  // 前端带上当前小程序版本：直接命中，只调一次（不再从 release 盲试）
  wxacodeCalls = []
  const created4 = await call({ action: 'create', nick: 'V', name: '版本码' })
  const qr5 = await call({ action: 'wxacode', code: created4.data.code, env: 'develop' })
  ok('前端带上版本时只调一次且命中 develop',
    qr5.ok && wxacodeCalls.length === 1 && wxacodeCalls[0].envVersion === 'develop',
    wxacodeCalls)
  ok('码图以 base64 一起返回，前端不用再走云存储下载',
    qr5.ok && qr5.data.b64 === Buffer.from('png').toString('base64'),
    { b64: qr5.data && qr5.data.b64 })

  // 房号枚举限流：10 秒内探测第 13 个「不同房号」就被拦
  openid = 'u-scan'
  let blockedAt = 0
  for (let i = 0; i < 20; i++) {
    const r = await call({ action: 'get', code: String(900000 + i) })
    if (!r.ok && /太频繁/.test(r.msg)) { blockedAt = i + 1; break }
  }
  ok('枚举不同房号会被限流', blockedAt === 13, { blockedAt })

  // 同一个房号反复读不算探测：房间内轮询、多人同看不该被误伤
  let sameRoomOk = true
  for (let i = 0; i < 20; i++) {
    const r = await call({ action: 'get', code: '900000' })
    if (!r.ok && /太频繁/.test(r.msg)) { sameRoomOk = false; break }
  }
  ok('同一房号反复读不触发限流', sameRoomOk)

  // 内容安全检测：房间名 / 座位昵称走微信 msgSecCheck v2，违规不落库
  openid = 'u-sec'
  msgCalls = []
  msgImpl = async function () { return { errCode: 0, result: { suggest: 'risky', label: 20001 } } }
  const badName = await call({ action: 'create', name: '违规房名', nick: '正常昵称' })
  ok('违规房间名被内容安全检测拦下', !badName.ok && /涉嫌违规/.test(badName.msg), badName)
  ok('文本检测带上 openid / scene / version 2',
    msgCalls.some(function (c) { return c.content === '违规房名' && c.version === 2 && c.scene === 1 && c.openid === 'u-sec' }), msgCalls)

  msgImpl = async function (args) {
    if (args.content === '坏名字') return { errCode: 0, result: { suggest: 'risky', label: 20001 } }
    return { errCode: 0, result: { suggest: 'pass', label: 100 } }
  }
  const secRoom = await call({ action: 'create', name: '合规房名', nick: '甲' })
  ok('正常内容建房通过', secRoom.ok, secRoom)
  const secCode = secRoom.data.code
  const badRename = await call({ action: 'rename', code: secCode, seat: 0, nick: '坏名字' })
  ok('改昵称违规被拒且不落库', !badRename.ok && /涉嫌违规/.test(badRename.msg) && docOf(secCode).seats[0].nick === '甲', badRename)
  const badAdd = await call({ action: 'addSeat', code: secCode, seat: 1, nick: '坏名字' })
  ok('添加玩家昵称违规被拒且不落库', !badAdd.ok && docOf(secCode).seats[1] === null, badAdd)
  openid = 'u-sec2'
  const badJoin = await call({ action: 'join', code: secCode, nick: '坏名字' })
  ok('入座昵称违规被拒且不占座', !badJoin.ok && docOf(secCode).seats[1] === null, badJoin)
  const goodJoin = await call({ action: 'join', code: secCode, nick: '乙' })
  ok('正常昵称入座通过', goodJoin.ok && docOf(secCode).seats[1].nick === '乙', goodJoin)

  // 前端异常上报：能落库；空内容跳过；任何情况都不能反过来报错
  const logOk = await call({ action: 'log', kind: 'error', msg: 'test boom', page: 'pages/room/room', ver: '1.0.0' })
  ok('异常上报能落库', logOk.ok && logOk.data.logged === true, logOk)
  const logEmpty = await call({ action: 'log', msg: '' })
  ok('空内容直接跳过', logEmpty.ok && logEmpty.data.skipped === true, logEmpty.data)

  console.log('\n———————————————')
  console.log('通过 ' + passed + ' 项')
}

run().catch(function (e) {
  console.error('云函数测试失败：', e)
  process.exitCode = 1
})
