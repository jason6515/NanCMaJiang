/**
 * 流水压缩后的展示一致性回归。
 *
 * 背景：单房 500 局时旧流水（huItems / jingRows / gangRows / bonusRows）约 1MB，
 * 会撞云函数 1MB 返回上限被静默截断。现在只存 input / deltas / hu / jc / g / txt。
 *
 * 这里用同一个引擎结果分别构造「旧结构」与「新结构」的流水，
 * 要求 presenter 与 stats 对两者的输出**逐格相同**，防止压缩丢信息。
 */
const assert = require('assert')
const scoring = require('../miniprogram/utils/scoring.js')
const ops = require('../miniprogram/utils/roomOps.js')
const presenter = require('../miniprogram/utils/presenter.js')
const stats = require('../miniprogram/utils/stats.js')

const seats = [
  { openid: 'o1', nick: '钟小言' },
  { openid: 'o2', nick: '阿彪' },
  { openid: 'o3', nick: '老王' },
  { openid: 'o4', nick: '小李' }
]

/** 覆盖点炮 / 自摸 / 各牌型 / 精钓 / 德国 / 抢杠 / 带杠 */
const CASES = [
  { name: '平胡自摸', round: { pattern: 'ping', winType: 'self', winner: 0 } },
  { name: '平胡点炮', round: { pattern: 'ping', winType: 'ron', winner: 2, discarder: 1 } },
  { name: '德国自摸', round: { pattern: 'ping', winType: 'self', winner: 1, deGuo: true } },
  { name: '德中德点炮', round: { pattern: 'ping', winType: 'ron', winner: 3, discarder: 0, deZhongDe: true } },
  { name: '小七对自摸', round: { pattern: 'xiaoQiDui', winType: 'self', winner: 2 } },
  { name: '大七对德国', round: { pattern: 'daQiDui', winType: 'ron', winner: 0, discarder: 3, deGuo: true } },
  { name: '十三烂', round: { pattern: 'shiSanLan', winType: 'ron', winner: 1, discarder: 2 } },
  { name: '七星德中德', round: { pattern: 'qiXing', winType: 'self', winner: 3, deZhongDe: true } },
  { name: '精钓德国', round: { pattern: 'ping', winType: 'self', winner: 2, jingDiao: true, deGuo: true } },
  { name: '抢杠胡', round: { pattern: 'ping', winType: 'ron', winner: 0, discarder: 1, robKong: true } },
  {
    name: '带精带杠',
    round: {
      pattern: 'ping', winType: 'self', winner: 1,
      counters: [{ zheng: 2, fu: 1 }, { ming: 1, gangJing: 1 }, { an: 1 }, { zheng: 1 }]
    }
  }
]

/** 旧结构：与压缩前的 scoreMove 完全一致 */
function legacyMove(room, input, result, roundNo) {
  return {
    id: 'm' + roundNo,
    type: 'score',
    roundNo: roundNo,
    at: Date.now(),
    operator: { openid: 'o1', nick: '钟小言' },
    input: input,
    deltas: result.deltas,
    nicks: seats.map(function (s) { return s.nick }),
    huItems: result.huItems,
    jingRows: result.jingRows,
    gangRows: result.gangRows,
    bonusRows: result.bonusRows,
    sum: result.sum,
    undone: false
  }
}

let passed = 0
async function ok(name, fn) {
  await fn()
  passed++
  console.log('  ok ' + name)
}

/** 旧结构下 presenter 期望的文案（与压缩前实现逐字相同） */
function legacyTexts(move) {
  const n = move.nicks
  const pick = function (seat) { return n[seat] === undefined ? '空位' : n[seat] }
  return {
    detail: (move.huItems || [])
      .map(function (h) { return n[h.seat] + ' 付 ' + h.amount + '（' + h.formula + '）' })
      .join('；'),
    jingDetail: (move.jingRows || [])
      .filter(function (r) { return r.each > 0 })
      .map(function (r) {
        const t = scoring.describeJingRow(r)
        return t ? n[r.seat] + ' ' + t : ''
      })
      .filter(Boolean)
      .join('；'),
    gangDetail: (move.gangRows || [])
      .filter(function (r) { return r.each > 0 })
      .map(function (r) {
        const t = scoring.describeGangRow(r)
        return t ? n[r.seat] + ' ' + t : ''
      })
      .filter(Boolean)
      .join('；')
  }
}

;(async function () {
  console.log('\n[1] 单局：新旧结构的展示与统计逐格一致')
  const room = (function () {
    const r = { seats: seats.slice(), totals: [0, 0, 0, 0], roundNo: 1, moves: [] }
    return r
  })()

  for (let i = 0; i < CASES.length; i++) {
    const c = CASES[i]
    const input = scoring.sanitizeRound(Object.assign({ dealerSeat: 0 }, c.round))
    const result = scoring.calcRound(input, scoring.mergeRules({}))
    assert.ok(result.ok, c.name + ' 结算失败：' + result.error)

    const oldMove = legacyMove(room, input, result, i + 1)
    const applied = ops.scoreMove(room, input, result, { openid: 'o1', nick: '钟小言' })
    assert.ok(applied.ok, c.name + ' 压缩写入失败')
    const newMove = applied.move

    // 1) 胡牌 / 精分拆分一致
    assert.deepStrictEqual(
      presenter.splitMove(newMove), presenter.splitMove(oldMove),
      c.name + ' 胡牌/精分拆分不一致')
    // 2) 胡牌 + 精分 = 总分
    const split = presenter.splitMove(newMove)
    for (let s = 0; s < 4; s++) {
      assert.strictEqual(
        split.hu[s] + split.jing[s], Number(newMove.deltas[s]) || 0,
        c.name + ' 座位' + s + ' 胡牌+精分≠总分')
    }
    // 3) 展示文案逐字一致
    const oldItem = presenter.moveItem(room, oldMove)
    const newItem = presenter.moveItem(room, newMove)
    assert.strictEqual(newItem.detail, oldItem.detail, c.name + ' 胡牌明细文案不一致')
    assert.strictEqual(newItem.jingDetail, oldItem.jingDetail, c.name + ' 精分明细文案不一致')
    assert.strictEqual(newItem.gangDetail, oldItem.gangDetail, c.name + ' 杠分明细文案不一致')
    assert.deepStrictEqual(newItem.rows, oldItem.rows, c.name + ' 三行分数不一致')
    // 4) 文案确实是旧结构拼出来的那份（防止两边都空导致的假通过）
    const expectTexts = legacyTexts(oldMove)
    assert.strictEqual(newItem.detail, expectTexts.detail, c.name + ' 胡牌明细非预期')
    assert.strictEqual(newItem.jingDetail, expectTexts.jingDetail, c.name + ' 精分明细非预期')
    assert.strictEqual(newItem.gangDetail, expectTexts.gangDetail, c.name + ' 杠分明细非预期')
    // 5) 有明细的局，压缩后必然有内容（信息没丢）
    if (expectTexts.detail) assert.ok(newMove.txt.d, c.name + ' 胡牌文案丢失')
    if (expectTexts.jingDetail) assert.ok(newMove.txt.j, c.name + ' 精分文案丢失')
    if (expectTexts.gangDetail) assert.ok(newMove.txt.g, c.name + ' 杠分文案丢失')

    // 推进房间，让下一局拿到真实 roundNo
    Object.assign(room, applied.patch)
    console.log('    · ' + c.name.padEnd(10) + ' 胡' + JSON.stringify(split.hu) + ' 精' + JSON.stringify(split.jing))
  }

  console.log('\n[2] 整房：新旧结构混排时总数据一致')
  await ok('10 局混排（奇数局压缩 / 偶数局旧结构）统计完全相同', function () {
    const mixed = { seats: seats.slice(), totals: [0, 0, 0, 0], roundNo: 1, moves: [] }
    const allNew = { seats: seats.slice(), totals: [0, 0, 0, 0], roundNo: 1, moves: [] }

    for (let i = 0; i < 20; i++) {
      const c = CASES[i % CASES.length]
      const input = scoring.sanitizeRound(Object.assign({ dealerSeat: 0 }, c.round))
      const result = scoring.calcRound(input, scoring.mergeRules({}))
      const useNew = i % 2 === 0
      if (useNew) {
        const a = ops.scoreMove(mixed, input, result, { openid: 'o1', nick: '钟小言' })
        Object.assign(mixed, a.patch)
      } else {
        const m = legacyMove(mixed, input, result, mixed.roundNo)
        const totals = mixed.totals.slice()
        for (let s = 0; s < 4; s++) totals[s] += result.deltas[s]
        mixed.totals = totals
        mixed.roundNo += 1
        mixed.moves.push(m)
      }
      const a2 = ops.scoreMove(allNew, input, result, { openid: 'o1', nick: '钟小言' })
      Object.assign(allNew, a2.patch)
    }
    assert.deepStrictEqual(mixed.totals, allNew.totals, '混排总分不一致')
    const s1 = stats.roomStats(mixed)
    const s2 = stats.roomStats(allNew)
    assert.strictEqual(s1.rounds, s2.rounds, '局数不一致')
    s1.rows.forEach(function (row, i) {
      const other = s2.rows[i]
      assert.strictEqual(row.seat, other.seat)
      assert.strictEqual(row.hu, other.hu, '座位' + row.seat + ' 胡次数不一致')
      assert.strictEqual(row.selfDraw, other.selfDraw, '座位' + row.seat + ' 自摸不一致')
      assert.strictEqual(row.deal, other.deal, '座位' + row.seat + ' 点炮不一致')
      assert.strictEqual(row.jing, other.jing, '座位' + row.seat + ' 精杠不一致')
      assert.strictEqual(row.huScore, other.huScore, '座位' + row.seat + ' 胡牌分不一致')
      assert.strictEqual(row.jingScore, other.jingScore, '座位' + row.seat + ' 精分不一致')
      assert.strictEqual(row.totalText, other.totalText, '座位' + row.seat + ' 总分不一致')
    })
  })

  console.log('\n[3] 撤销后统计仍与总分一致')
  await ok('撤销最后两局后，总数据总分回到 totals', function () {
    const room = { seats: seats.slice(), totals: [0, 0, 0, 0], roundNo: 1, moves: [] }
    for (let i = 0; i < 5; i++) {
      const c = CASES[i % CASES.length]
      const input = scoring.sanitizeRound(Object.assign({ dealerSeat: 0 }, c.round))
      const result = scoring.calcRound(input, scoring.mergeRules({}))
      const a = ops.scoreMove(room, input, result, { openid: 'o1', nick: '钟小言' })
      Object.assign(room, a.patch)
    }
    for (let i = 0; i < 2; i++) {
      const u = ops.undoPatch(room, { openid: 'o1', nick: '钟小言' })
      assert.ok(u.ok, '撤销失败')
      Object.assign(room, u.patch)
    }
    const s = stats.roomStats(room)
    assert.strictEqual(s.rounds, 3, '有效局数应为 3')
    const fmt = require('../miniprogram/utils/format.js')
    s.rows.forEach(function (r) {
      assert.strictEqual(r.totalText, fmt.signed(room.totals[r.seat]), '总分文本应取自 room.totals')
      const net = Number(room.totals[r.seat]) || 0
      assert.strictEqual(r.huScore + r.jingScore, net, '座位' + r.seat + ' 胡牌+精分≠总分')
    })
    const sum = room.totals.reduce(function (a, b) { return a + b }, 0)
    assert.strictEqual(sum, 0, '四人合计应为 0')
  })

  console.log('\n[4] 体积：500 局不超过云函数返回上限的一半')
  await ok('最重牌型 500 局 < 500KB，且第 501 局被拦', function () {
    const big = { seats: seats.slice(), totals: [0, 0, 0, 0], roundNo: 1, moves: [] }
    const heavy = {
      pattern: 'qiXing', winType: 'self', winner: 0, deZhongDe: true,
      counters: [
        { zheng: 3, fu: 2, ming: 2, an: 1, gangJing: 1 },
        { jing: 3 }, { jing: 2 }, { jing: 1 }
      ]
    }
    const input = scoring.sanitizeRound(Object.assign({ dealerSeat: 0 }, heavy))
    const result = scoring.calcRound(input, scoring.mergeRules({}))
    let maxMove = 0
    for (let i = 0; i < ops.MAX_ROUNDS; i++) {
      const a = ops.scoreMove(big, input, result, { openid: 'o1', nick: '钟小言' })
      if (!a.ok) throw new Error('第 ' + (i + 1) + ' 局被误拦：' + a.msg)
      maxMove = Math.max(maxMove, Buffer.byteLength(JSON.stringify(a.move), 'utf8'))
      Object.assign(big, a.patch)
    }
    const doc = {
      code: '677795', name: '12月7日牌局', seats: seats, totals: big.totals,
      roundNo: big.roundNo, moves: big.moves, viewOpenids: ['o1']
    }
    const kb = Buffer.byteLength(JSON.stringify(doc), 'utf8') / 1024
    console.log('    单局最大 ' + maxMove + ' B，整房 ' + kb.toFixed(0) + ' KB')
    assert.strictEqual(big.moves.length, ops.MAX_ROUNDS, '应正好 500 条')
    assert.ok(kb < 500, '整房应小于 500KB，实际 ' + kb.toFixed(0) + ' KB')
    const over = ops.scoreMove(big, input, result, { openid: 'o1', nick: '钟小言' })
    assert.strictEqual(over.ok, false, '第 501 局应被拦')
    assert.ok(/500/.test(over.msg), '提示应包含 500')
  })

  console.log('\n通过 ' + passed + ' 项')
})().catch(function (e) {
  console.error('\nFAIL ' + (e && e.message))
  console.error(e && e.stack)
  process.exit(1)
})
