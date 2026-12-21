/*
 * 《南麻起手雷胡牌记分表》逐格回归。
 *
 * 表里的数字都是「子」，每个格子对应一种牌型 × 一种胡法下，某一方要付的数额。
 * 这个测试把表原样抄进来，跑一遍引擎，任何一格对不上都会报出来。
 *
 * 表有五个区块（截图从左到右、从上到下）：
 *   庄自摸        —— 三家闲各付同一数额
 *   庄点炮        —— [庄(点炮者), 闲, 闲]
 *   闲点炮闲      —— [庄, 点炮者, 另一个闲]
 *   闲自摸        —— [庄, 闲]
 *   闲点炮庄      —— [点炮的闲, 闲, 闲]
 *
 * 点炮三个区块都是「三份都付，只有点炮者那份带附加子」：
 *   点炮者 ×2（点炮），庄点炮或庄胡时再 ×2；
 *   庄（没点炮也没胡）×2（庄付）；另一个闲 ×1（陪付）。
 *
 * 最新版的表已全部按统一公式对齐（含点炮三块的陪付），213 格逐格断言，
 * 不再有需要修正的格子。引擎与测试都不含任何按格钉死的数值。
 *
 * 运行：node test/rules-table.test.js
 */
const assert = require('assert')
const scoring = require('../miniprogram/utils/scoring.js')

/**
 * 一行的口径，全部取绝对值（付多少）：
 *   sDealer       庄自摸：三个闲家各付多少
 *   sOther        闲自摸：[庄付, 闲付]
 *   ronDealer     庄胡闲点炮：[点炮者, 闲, 闲]
 *   ronOther      闲点炮闲：[庄, 点炮者, 另一个闲]
 *   ronToDealer   闲胡庄点炮：[庄(点炮者), 闲, 闲]
 *
 * 没写就是表上这几格是空的（如精钓只可自摸，点炮区块只有德国行）。
 */
const TABLE = [
  { key: 'ping', flag: '', label: '平胡', sDealer: 4, sOther: [4, 2], ronDealer: [4, 2, 2], ronOther: [2, 2, 1], ronToDealer: [4, 1, 1] },
  { key: 'ping', flag: 'kb', label: '杠开平胡', sDealer: 8, sOther: [8, 4] },
  { key: 'ping', flag: 'jd', label: '精吊/德国', sDealer: 13, sOther: [13, 9], ronDealer: [13, 4, 4], ronOther: [4, 9, 2], ronToDealer: [13, 2, 2] },
  { key: 'ping', flag: 'de', label: '德国', sDealer: 13, sOther: [13, 9], ronDealer: [13, 4, 4], ronOther: [4, 9, 2], ronToDealer: [13, 2, 2] },
  { key: 'ping', flag: 'kbjd', label: '杠开精吊', sDealer: 21, sOther: [21, 13] },
  { key: 'ping', flag: 'kbjddz', label: '杠开精吊德国德中德', sDealer: 69, sOther: [69, 37] },

  { key: 'xiaoQiDui', flag: '', label: '小七对', sDealer: 8, sOther: [8, 4], ronDealer: [8, 4, 4], ronOther: [4, 4, 2], ronToDealer: [8, 2, 2] },
  { key: 'xiaoQiDui', flag: 'jd', label: '精吊小七对', sDealer: 21, sOther: [21, 13] },
  { key: 'xiaoQiDui', flag: 'de', label: '德国小七对', sDealer: 37, sOther: [37, 21], ronDealer: [37, 16, 16], ronOther: [16, 21, 8], ronToDealer: [37, 8, 8] },
  { key: 'xiaoQiDui', flag: 'jdde', label: '精吊七对德国', sDealer: 69, sOther: [69, 37] },
  { key: 'xiaoQiDui', flag: 'jddz', label: '精吊七对德国德中德', sDealer: 133, sOther: [133, 69] },

  { key: 'daQiDui', flag: '', label: '大七对', sDealer: 16, sOther: [16, 8], ronDealer: [16, 8, 8], ronOther: [8, 8, 4], ronToDealer: [16, 4, 4] },
  { key: 'daQiDui', flag: 'jd', label: '精吊大七对', sDealer: 37, sOther: [37, 21] },
  { key: 'daQiDui', flag: 'de', label: '德国大七对', sDealer: 37, sOther: [37, 21], ronDealer: [37, 16, 16], ronOther: [16, 21, 8], ronToDealer: [37, 8, 8] },
  { key: 'daQiDui', flag: 'jdde', label: '精吊大七对德国', sDealer: 69, sOther: [69, 37] },
  { key: 'daQiDui', flag: 'jddz', label: '精吊大七对德国德中德', sDealer: 133, sOther: [133, 69] },

  { key: 'shiSanLan', flag: '', label: '十三烂', sDealer: 8, sOther: [8, 4], ronDealer: [8, 4, 4], ronOther: [4, 4, 2], ronToDealer: [8, 2, 2] },
  { key: 'shiSanLan', flag: 'de', label: '德国十三烂', sDealer: 21, sOther: [21, 13], ronDealer: [21, 8, 8], ronOther: [8, 13, 4], ronToDealer: [21, 4, 4] },

  { key: 'qiXing', flag: '', label: '七星十三烂', sDealer: 16, sOther: [16, 8], ronDealer: [16, 8, 8], ronOther: [8, 8, 4], ronToDealer: [16, 4, 4] },
  { key: 'qiXing', flag: 'de', label: '七星十三烂德国', sDealer: 37, sOther: [37, 21], ronDealer: [37, 16, 16], ronOther: [16, 21, 8], ronToDealer: [37, 8, 8] },
  { key: 'qiXing', flag: 'dz', label: '七星十三烂德国德中德', sDealer: 69, sOther: [69, 37], ronDealer: [69, 32, 32], ronOther: [32, 37, 16], ronToDealer: [69, 16, 16] }
]

function flags(flag) {
  return {
    jingDiao: /jd/.test(flag),
    deGuo: /de/.test(flag),
    deZhongDe: /dz/.test(flag)
  }
}

/** 杠开是自摸类胡法，与点炮互斥；点炮口径一律按点炮算 */
function winType(flag, mode) {
  const selfMode = mode === 'selfDealer' || mode === 'selfOther'
  return selfMode && /kb/.test(flag) ? 'kongBloom' : selfMode ? 'self' : 'ron'
}

/** 跑一局，返回四家的付出（正数） */
function play(row, mode) {
  const f = flags(row.flag)
  const dealerSeat = 0
  // 精钓只可自摸；表里的「精吊/德国」是同一档价，点炮时按德国算
  if (mode !== 'selfDealer' && mode !== 'selfOther' && f.jingDiao) {
    f.jingDiao = false
    f.deGuo = true
  }
  let input
  if (mode === 'selfDealer') {
    input = { winType: winType(row.flag, mode), winner: 0, discarder: -1 }
  } else if (mode === 'selfOther') {
    input = { winType: winType(row.flag, mode), winner: 1, discarder: -1 }
  } else if (mode === 'ronDealer') {
    input = { winType: 'ron', winner: 0, discarder: 1 }
  } else if (mode === 'ronOther') {
    input = { winType: 'ron', winner: 1, discarder: 2 }
  } else {
    input = { winType: 'ron', winner: 1, discarder: 0 }
  }
  const res = scoring.calcRound(
    Object.assign(
      {
        pattern: row.key,
        dealerSeat: dealerSeat,
        counters: scoring.emptyCounters()
      },
      input,
      f
    ),
    {}
  )
  if (!res.ok) throw new Error(row.key + '/' + row.flag + ' 结算失败：' + res.error)
  return res.deltas.map(function (v) { return -v }) // 转成「付出」
}

let pass = 0
const fails = []

/** 逐格断言：引擎输出与表值一一比对，一格都不放过 */
function check(name, actual, expected, mode) {
  expected.forEach(function (want, i) {
    if (actual[i] === want) pass++
    else fails.push(name + ' ' + mode + '.' + i + '  实际 ' + actual[i] + '  表 ' + want)
  })
}

console.log('\n【按记分表逐格核对】')

TABLE.forEach(function (row) {
  const name = row.label || scoring.patternName(row.key)

  const d = play(row, 'selfDealer')
  check(name + ' 庄自摸', [d[1], d[2], d[3]], [row.sDealer, row.sDealer, row.sDealer], 'selfDealer')

  const o = play(row, 'selfOther')
  check(name + ' 闲自摸', [o[0], o[2]], row.sOther, 'selfOther')

  if (row.ronDealer) {
    const r = play(row, 'ronDealer')
    check(name + ' 庄胡闲点炮', [r[1], r[2], r[3]], row.ronDealer, 'ronDealer')
  }
  if (row.ronOther) {
    const r = play(row, 'ronOther')
    check(name + ' 闲点炮闲', [r[0], r[2], r[3]], row.ronOther, 'ronOther')
  }
  if (row.ronToDealer) {
    const r = play(row, 'ronToDealer')
    check(name + ' 闲胡庄点炮', [r[0], r[2], r[3]], row.ronToDealer, 'ronToDealer')
  }
})

console.log('  通过 ' + pass + ' 格' + (fails.length ? '，不符 ' + fails.length + ' 格' : ''))
fails.forEach(function (f) { console.log('  ✗ ' + f) })

/* ---------------- 叠加的取舍：表里只有这两条互斥 ---------------- */
console.log('\n【叠加互斥】')
const MUTEX = [
  {
    name: '德国 + 德中德（同一档，只能选一）',
    round: { pattern: 'ping', winType: 'self', winner: 0, deGuo: true, deZhongDe: true },
    error: '德国与德中德'
  },
  {
    name: '十三烂 + 精钓（烂牌没有精可钓）',
    round: { pattern: 'shiSanLan', winType: 'self', winner: 0, jingDiao: true },
    error: '十三烂不能计精钓'
  },
  {
    name: '七星十三烂 + 精钓',
    round: { pattern: 'qiXing', winType: 'self', winner: 0, jingDiao: true },
    error: '十三烂不能计精钓'
  },
  {
    name: '精钓 + 点炮（精钓只可自摸）',
    round: { pattern: 'ping', winType: 'ron', winner: 1, discarder: 2, jingDiao: true },
    error: '精钓只可自摸'
  }
]
MUTEX.forEach(function (m) {
  const r = scoring.calcHu(Object.assign({ dealerSeat: 0 }, m.round), {})
  assert.strictEqual(r.ok, false, m.name + ' 应被拦下')
  assert.ok(r.error.indexOf(m.error) >= 0, m.name + ' 提示应为「' + m.error + '」，实际「' + r.error + '」')
  console.log('  ✓ ' + m.name + ' → ' + r.error)
})

// 表里确实存在的组合必须都能算（不能因为互斥收得太紧把表内组合也挡了）
const ALLOWED = [
  { pattern: 'ping', jingDiao: true },
  { pattern: 'ping', deGuo: true },
  { pattern: 'ping', deZhongDe: true },
  { pattern: 'ping', jingDiao: true, deZhongDe: true },
  { pattern: 'xiaoQiDui', deGuo: true },
  { pattern: 'xiaoQiDui', jingDiao: true, deGuo: true },
  { pattern: 'daQiDui', jingDiao: true, deZhongDe: true },
  { pattern: 'shiSanLan', deGuo: true },
  { pattern: 'qiXing', deZhongDe: true }
]
ALLOWED.forEach(function (a) {
  const r = scoring.calcHu(Object.assign({ winType: 'self', winner: 0, dealerSeat: 0 }, a), {})
  assert.strictEqual(r.ok, true, JSON.stringify(a) + ' 应可结算')
})
console.log('  ✓ 表内 9 种叠加组合都能结算')

/* ---------------- 点炮三家都付：赔付必须真的落到账上 ---------------- */
console.log('\n【点炮三家分摊】')
const RON_CASES = [
  { name: '庄点炮（闲胡）', round: { pattern: 'ping', winType: 'ron', winner: 1, discarder: 0, deGuo: true }, payers: [0, 2, 3] },
  { name: '闲点炮闲', round: { pattern: 'ping', winType: 'ron', winner: 1, discarder: 2, deGuo: true }, payers: [0, 2, 3] },
  { name: '闲点炮庄（庄胡）', round: { pattern: 'ping', winType: 'ron', winner: 0, discarder: 2, deGuo: true }, payers: [1, 2, 3] }
]
RON_CASES.forEach(function (c) {
  const r = scoring.calcRound(Object.assign({ dealerSeat: 0, counters: scoring.emptyCounters() }, c.round), {})
  assert.strictEqual(r.ok, true, c.name + ' 应可结算')
  for (let s = 0; s < 4; s++) {
    const shouldPay = c.payers.indexOf(s) >= 0
    assert.strictEqual(r.deltas[s] < 0, shouldPay, c.name + ' 座位 ' + s + (shouldPay ? ' 应付却没付' : ' 不该付却付了'))
  }
  assert.strictEqual(r.deltas.reduce(function (a, b) { return a + b }, 0), 0, c.name + ' 四家净额应相加为 0')
})
console.log('  ✓ 三种点炮都是三家付、胡家只收，且合计为 0')

/* ---------------- 倍率改动必须真的改变金额（不能有任何钉死的数） ---------------- */
console.log('\n【倍率改动生效】')
{
  const base = { pattern: 'xiaoQiDui', winType: 'ron', winner: 0, discarder: 2, dealerSeat: 0, deGuo: true, counters: scoring.emptyCounters() }
  const other = function (rules) {
    return scoring.calcRound(base, rules).huItems.filter(function (h) { return h.seat !== 0 && h.seat !== 2 })
  }
  other({}).forEach(function (h) {
    assert.strictEqual(h.amount, 16, '默认德国 ×2：底4 ×2 ×庄胡2 = 16')
    assert.ok(h.formula.indexOf('×2') >= 0, '明细算式应写明倍率：' + h.formula)
  })
  other({ deGuoMul: 3 }).forEach(function (h) {
    assert.strictEqual(h.amount, 24, '德国改 ×3：底4 ×3 ×庄胡2 = 24')
  })
  console.log('  ✓ 金额随房规倍率变化，明细算式同步')
}

// 精分：用户直接填得分，引擎不折算；老数据（只有正/副精颗数）按 正×2 + 副×1 回退
assert.strictEqual(scoring.jingSum({ jing: 35 }), 35, '直接填得分')
assert.strictEqual(scoring.jingSum({ jing: 0, zheng: 2, fu: 1 }), 5, '老数据回退：正精2 + 副精1')
assert.strictEqual(scoring.jingSum({ zheng: 2, fu: 1 }), 5, '老数据回退：正精2 + 副精1')

if (fails.length) process.exitCode = 1
else console.log('\n全部与记分表一致')
