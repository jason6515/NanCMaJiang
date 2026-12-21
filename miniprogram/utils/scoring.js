/**
 * 南麻起手雷计分引擎（前端与云函数共用同一份文件）。
 * 单位「子」，三条独立账目，各算各的、互不乘倍数，最后相加：
 *   胡牌：P = 底子 × 倍率 + 附加子，没胡的人付给胡家
 *   精分：每家填自己的得分，其余三家各付一份，四人相互抵扣
 *   杠分：明杠 / 暗杠 / 杠精，其余三家各付
 * 精分不吃庄、自摸、德国等倍率；胡牌也不看精数。
 */

/* ----------------------------- 规则默认值 ----------------------------- */
/** 只放当前可调的项：下线过的玩法（如抢杠）不再留空壳字段，老房规里多出来的键合并时直接忽略 */
const DEFAULT_RULES = {
  /* 胡牌 */
  dealerDouble: true,      // 庄家那份 ×2
  kongBloomMul: 2,         // 杠开（在自摸 ×2 之上再乘）
  jingDiaoMul: 2,          // 精钓
  deGuoMul: 2,             // 德国
  deZhongDeMul: 4,         // 德中德（替代德国，不叠加）
  deBonus: 5,              // 精钓 / 德国 / 德中德 附加子数
  /* 杠分 */
  mingGang: 1,             // 明杠 / 补杠 每家付
  anGang: 2,               // 暗杠 每家付
  gangJingPay: 10,         // 杠精 每家付
  /* 精分不参与任何规则折算 */
}

const RULE_LIMITS = {
  kongBloomMul: [1, 8],
  jingDiaoMul: [1, 8],
  deGuoMul: [1, 8],
  deZhongDeMul: [1, 16],
  deBonus: [0, 50],
  mingGang: [0, 20],
  anGang: [0, 30],
  gangJingPay: [0, 50]
}

/** 房规字段白名单：合并默认值与清洗入库都按这两份走，避免两处各写一遍后走形 */
const RULE_NUM_KEYS = [
  'kongBloomMul', 'jingDiaoMul', 'deGuoMul',
  'deZhongDeMul', 'deBonus', 'mingGang', 'anGang', 'gangJingPay'
]
const RULE_BOOL_KEYS = ['dealerDouble']

/* ----------------------------- 牌型 / 胡法 ----------------------------- */
/** base 是「子」的底，与《南麻起手雷胡牌记分表》逐格对齐 */
const PATTERNS = [
  { key: 'ping', name: '平胡', base: 1, note: '四副牌 + 一对将' },
  { key: 'xiaoQiDui', name: '小七对', base: 2, note: '七个对子；遇德国/德中德按大七对底 4' },
  { key: 'daQiDui', name: '大七对', base: 4, note: '碰碰胡' },
  { key: 'shiSanLan', name: '十三烂', base: 2, note: '序数牌不搭、字牌不重复' },
  { key: 'qiXing', name: '七星十三烂', base: 4, note: '十三烂 + 东南西北中发白' }
]

/** 界面可选胡法：抢杠已下线，只留四种 */
const WIN_TYPES = [
  { key: 'self', name: '自摸' },
  { key: 'ron', name: '点炮' },
  { key: 'kongBloom', name: '杠开' },
  { key: 'draw', name: '流局' }
]

/** 已下线的胡法只用于读懂老流水：findWinType 查不到时按这里显示 */
const LEGACY_WIN_NAMES = { robKong: '抢杠' }

function findPattern(key) {
  for (let i = 0; i < PATTERNS.length; i++) if (PATTERNS[i].key === key) return PATTERNS[i]
  return null
}

function findWinType(key) {
  for (let i = 0; i < WIN_TYPES.length; i++) if (WIN_TYPES[i].key === key) return WIN_TYPES[i]
  return null
}

function num(v) {
  const n = parseInt(v, 10)
  return isNaN(n) || n < 0 ? 0 : n
}

function seatOf(v) {
  if (v === null || v === undefined || v === '') return -1
  const n = Number(v)
  return isFinite(n) && n >= 0 && n <= 3 ? n : -1
}

function clampRule(key, val) {
  const range = RULE_LIMITS[key]
  let n = Number(val)
  if (!isFinite(n)) n = DEFAULT_RULES[key]
  if (range) n = Math.max(range[0], Math.min(range[1], Math.round(n)))
  return n
}

/** 合并房规：缺字段、脏数据都回落到默认值 */
function mergeRules(ruleConfig) {
  const r = Object.assign({}, DEFAULT_RULES)
  const src = ruleConfig || {}
  for (let i = 0; i < RULE_NUM_KEYS.length; i++) {
    const k = RULE_NUM_KEYS[i]
    if (src[k] !== undefined && src[k] !== null && src[k] !== '') r[k] = clampRule(k, src[k])
  }
  for (let i = 0; i < RULE_BOOL_KEYS.length; i++) {
    const k = RULE_BOOL_KEYS[i]
    if (src[k] !== undefined) r[k] = !!src[k]
  }
  return r
}

/* ----------------------------- 精分（独立结算） ----------------------------- */
/** 精分就是用户填的得分；老数据只有正 / 副精颗数时按「正×2 + 副×1」折算 */
function jingSum(c) {
  const x = c || {}
  const direct = num(x.jing)
  if (direct > 0) return direct
  return num(x.zheng) * 2 + num(x.fu)
}

function calcJingValue(counters, seat) {
  const c = (counters && counters[seat]) || {}
  const s = jingSum(c)
  return { zheng: num(c.zheng), fu: num(c.fu), s: s, val: s }
}

/** 两两结算：each[i] = 其余三家各付给座位 i 的子数，净额 = 收 − 付 */
function settleEach(each) {
  const list = [0, 1, 2, 3].map(function (i) { return num(each[i]) })
  const total = list.reduce(function (a, b) { return a + b }, 0)
  const deltas = [0, 0, 0, 0]
  const pairs = []
  const rows = []

  for (let to = 0; to < 4; to++) {
    for (let from = 0; from < 4; from++) {
      if (from === to || list[to] <= 0) continue
      deltas[from] -= list[to]
      deltas[to] += list[to]
      pairs.push({ from: from, to: to, amount: list[to] })
    }
  }
  for (let i = 0; i < 4; i++) {
    const receive = list[i] * 3
    const pay = total - list[i]
    rows.push({ seat: i, each: list[i], receive: receive, pay: pay, net: receive - pay })
  }
  return { rows: rows, deltas: deltas, pairs: pairs, total: total }
}

/**
 * 精分：只看四家的精数，输出每人收/付/净。
 * 精分不参与任何规则折算，所以第二个参数只为与 calcGang 保持同一签名，这里不读。
 */
function calcJing(counters) {
  const each = []
  const values = []
  for (let s = 0; s < 4; s++) {
    const v = calcJingValue(counters, s)
    values.push(v)
    each.push(v.val)
  }
  const settled = settleEach(each)
  const rows = settled.rows.map(function (r, i) {
    return {
      seat: i,
      zheng: values[i].zheng,
      fu: values[i].fu,
      s: values[i].s,
      each: r.each,
      receive: r.receive,
      pay: r.pay,
      net: r.net
    }
  })
  return { rows: rows, deltas: settled.deltas, pairs: settled.pairs, total: settled.total }
}

/* ----------------------------- 杠分（独立结算） ----------------------------- */
function calcGang(counters, ruleConfig) {
  const rules = mergeRules(ruleConfig)
  const rows = []
  const each = []
  for (let s = 0; s < 4; s++) {
    const c = (counters && counters[s]) || {}
    const ming = num(c.ming)
    const an = num(c.an)
    const gangJing = num(c.gangJing)

    let gangVal = ming * rules.mingGang + an * rules.anGang
    if (gangJing > 0) gangVal = 0 // 杠精之外不再计普通杠分
    const gangJingVal = gangJing * rules.gangJingPay

    rows.push({ seat: s, ming: ming, an: an, gangJing: gangJing, gangVal: gangVal, gangJingVal: gangJingVal })
    each.push(gangVal + gangJingVal)
  }
  const settled = settleEach(each)
  const out = settled.rows.map(function (r, i) {
    return Object.assign({}, rows[i], { each: r.each, receive: r.receive, pay: r.pay, net: r.net })
  })
  return { rows: out, deltas: settled.deltas, pairs: settled.pairs, total: settled.total }
}

/* ----------------------------- 胡牌（按统一公式） ----------------------------- */
/**
 * 只算胡牌这一笔：P = 底子 × 公共倍率 × 付款方系数 + 附加子。
 *
 * 全表只有这一套公式，不按格子钉死数值；房规倍率一改，金额立即跟着变。
 * 逐格基准见 test/rules-table.test.js（213 格，与最新版记分表全部一致）。
 *
 * 附加子三家都加；点炮时只加在主付方（点炮者）。
 */
function calcHu(input, ruleConfig) {
  const rules = mergeRules(ruleConfig)
  const round = input || {}

  const winType = findWinType(round.winType)
  if (!winType) return { ok: false, error: '请选择胡牌方式' }
  const pattern = findPattern(round.pattern)
  if (!pattern) return { ok: false, error: '请选择牌型' }

  const winner = seatOf(round.winner)
  if (winner < 0) return { ok: false, error: '请选择胡牌人' }

  const dealerSeat = seatOf(round.dealerSeat) >= 0 ? seatOf(round.dealerSeat) : 0
  const isRon = winType.key === 'ron'
  const discarder = isRon ? seatOf(round.discarder) : -1

  if (isRon) {
    if (discarder < 0) return { ok: false, error: '请选择点炮人' }
    if (discarder === winner) return { ok: false, error: '点炮人不能是胡牌人' }
  }
  if (round.jingDiao && isRon) return { ok: false, error: '精钓只可自摸，不能点炮' }
  // 十三烂（含七星）本身不吃精钓：精钓要求手里有精成钓，与烂牌互斥
  if (round.jingDiao && (pattern.key === 'shiSanLan' || pattern.key === 'qiXing')) {
    return { ok: false, error: '十三烂不能计精钓' }
  }
  if (round.deGuo && round.deZhongDe) return { ok: false, error: '德国与德中德不可同时选' }

  const deGuo = !!round.deGuo
  const deZhongDe = !!round.deZhongDe

  // 小七对遇德国 / 德中德时按大七对的底 4 算
  let base = pattern.base
  if (pattern.key === 'xiaoQiDui' && (deGuo || deZhongDe)) base = 4

  const mults = [{ label: '底子', mul: null, fixed: base }]
  let commonM = 1

  if (winType.key === 'self') {
    commonM *= 2
    mults.push({ label: '自摸', mul: 2 })
  } else if (winType.key === 'kongBloom') {
    commonM *= 2
    mults.push({ label: '自摸', mul: 2 })
    commonM *= rules.kongBloomMul
    mults.push({ label: '杠开', mul: rules.kongBloomMul })
  }
  // 点炮：公共倍率不动，×2 只落在点炮者那一份

  if (round.jingDiao) {
    commonM *= rules.jingDiaoMul
    mults.push({ label: '精钓', mul: rules.jingDiaoMul })
  }
  if (deZhongDe) {
    commonM *= rules.deZhongDeMul
    mults.push({ label: '德中德', mul: rules.deZhongDeMul })
  } else if (deGuo) {
    commonM *= rules.deGuoMul
    mults.push({ label: '德国', mul: rules.deGuoMul })
  }

  const winnerIsDealer = winner === dealerSeat
  const hasExtra = !!round.jingDiao || deGuo || deZhongDe

  const deltas = [0, 0, 0, 0]
  const items = []

  for (let payer = 0; payer < 4; payer++) {
    if (payer === winner) continue

    /**
     * 点炮的付款人：三家都付，只是数额不同。
     *   点炮者：×2（点炮），庄点炮或庄胡时再 ×2；
     *   庄（没点炮也没胡）：×2（庄付）；
     *   另一个闲：×1（陪付）。
     * 表上三块点炮区都是这个形状，只有点炮者那一份带附加子。
     */

    const payerMults = []
    let payerFactor = 1
    if (isRon && payer === discarder) {
      payerFactor *= 2
      payerMults.push({ label: '点炮', mul: 2 })
    }
    if (rules.dealerDouble) {
      if (winnerIsDealer) {
        payerFactor *= 2
        payerMults.push({ label: '庄胡', mul: 2 })
      } else if (payer === dealerSeat) {
        payerFactor *= 2
        payerMults.push({ label: '庄付', mul: 2 })
      }
    }

    const bonus = hasExtra && (!isRon || payer === discarder) ? rules.deBonus : 0
    const amount = Math.round(base * commonM * payerFactor + bonus)

    deltas[payer] -= amount
    deltas[winner] += amount

    const all = mults.concat(payerMults)
    items.push({
      seat: payer,
      amount: amount,
      base: base,
      bonus: bonus,
      mults: all,
      /* 存库里只留最短的数字式：1 ×2 ×2 ×4 +5。带倍率名的版本由界面现算（calcMixin.exprOf），
         不然每局文案都要多存几十字节，整房体积白涨 */
      formula: all
        .map(function (m) { return m.mul === null ? String(m.fixed) : '×' + m.mul })
        .join(' ') + (bonus > 0 ? ' +' + bonus : '')
    })
  }

  // 每个位置的进账 / 支出：胡家只进不出，付方只出不进
  const rows = []
  for (let i = 0; i < 4; i++) {
    const isPayer = items.some(function (h) { return h.seat === i })
    const receive = i === winner ? items.reduce(function (a, h) { return a + h.amount }, 0) : 0
    const pay = i === winner ? 0 : (deltas[i] < 0 ? -deltas[i] : 0)
    rows.push({
      seat: i,
      isDealer: i === dealerSeat,
      isWinner: i === winner,
      isDiscarder: i === discarder,
      isPayer: isPayer,
      receive: receive,
      pay: pay,
      net: deltas[i]
    })
  }

  return {
    ok: true,
    base: base,
    items: items,
    rows: rows,
    deltas: deltas,
    mults: mults,
    patternName: pattern.name,
    winTypeName: winType.name,
    winner: winner,
    dealerSeat: dealerSeat,
    discarder: discarder
  }
}

/* ----------------------------- 一局总账 ----------------------------- */
/**
 * 流局：没人胡，只是「胡牌」这一笔不算。
 * 精分照常结（谁手里带几个精就收几个精的子，跟有没有人胡无关）；
 * 杠分同样照常结。牌型、胡家、点炮、叠加一律忽略。
 */
function calcDraw(round, rules) {
  const counters = round.counters || []
  const dealerSeat = seatOf(round.dealerSeat) >= 0 ? seatOf(round.dealerSeat) : 0
  const jing = calcJing(counters, rules)
  const gang = calcGang(counters, rules)

  const deltas = [0, 0, 0, 0]
  for (let i = 0; i < 4; i++) deltas[i] = jing.deltas[i] + gang.deltas[i]

  const sum = deltas.reduce(function (a, b) { return a + b }, 0)
  if (sum !== 0) return { ok: false, error: '结算不平（' + sum + '），请检查输入' }

  const events = jing.pairs.map(function (p) {
    return { kind: 'jing', from: p.from, to: p.to, amount: p.amount }
  })
  gang.pairs.forEach(function (p) {
    events.push({ kind: 'gang', from: p.from, to: p.to, amount: p.amount })
  })

  const bonusRows = []
  for (let i = 0; i < 4; i++) {
    const j = jing.rows[i]
    const g = gang.rows[i]
    const total = j.each + g.each
    if (total <= 0) continue
    bonusRows.push({
      seat: i,
      jing: { zheng: j.zheng, fu: j.fu, s: j.s, val: j.each },
      ming: g.ming,
      an: g.an,
      gangVal: g.gangVal,
      gangJing: g.gangJing,
      gangJingVal: g.gangJingVal,
      total: total
    })
  }

  return {
    ok: true,
    draw: true,
    deltas: deltas,
    sum: sum,
    rules: rules,
    /* 胡牌这一笔整体为 0，结构保持与正常一局一致，下游不用分叉 */
    hu: {
      ok: true,
      deltas: [0, 0, 0, 0],
      items: [],
      winner: -1,
      dealerSeat: dealerSeat,
      base: 0,
      patternName: '流局',
      winTypeName: '流局'
    },
    huItems: [],
    base: 0,
    patternName: '流局',
    winType: '流局',
    /* 精分：流局照常结 */
    jing: jing,
    jingRows: jing.rows,
    gang: gang,
    gangRows: gang.rows,
    bonusRows: bonusRows,
    events: events,
    dealerSeat: dealerSeat,
    winner: -1
  }
}

/** 三条流各自算完再相加，彼此不做乘法 */
function calcRound(input, ruleConfig) {
  const rules = mergeRules(ruleConfig)
  const round = input || {}

  // 流局没有胡牌可算，只结精分与杠分
  if (round.winType === 'draw') return calcDraw(round, rules)

  const hu = calcHu(round, rules)
  if (!hu.ok) return hu

  const counters = round.counters || []
  const jing = calcJing(counters, rules)
  const gang = calcGang(counters, rules)

  const deltas = [0, 0, 0, 0]
  for (let i = 0; i < 4; i++) deltas[i] = hu.deltas[i] + jing.deltas[i] + gang.deltas[i]

  const events = []
  hu.items.forEach(function (h) {
    events.push({ kind: 'hu', from: h.seat, to: hu.winner, amount: h.amount })
  })
  jing.pairs.forEach(function (p) {
    events.push({ kind: 'jing', from: p.from, to: p.to, amount: p.amount })
  })
  gang.pairs.forEach(function (p) {
    events.push({ kind: 'gang', from: p.from, to: p.to, amount: p.amount })
  })

  // 旧读取方（流水文案、统计）读 bonusRows，total = 每家要付给他的子数
  const bonusRows = []
  for (let i = 0; i < 4; i++) {
    const j = jing.rows[i]
    const g = gang.rows[i]
    const total = j.each + g.each
    if (total <= 0) continue
    bonusRows.push({
      seat: i,
      jing: { zheng: j.zheng, fu: j.fu, s: j.s, val: j.each },
      ming: g.ming,
      an: g.an,
      gangVal: g.gangVal,
      gangJing: g.gangJing,
      gangJingVal: g.gangJingVal,
      total: total
    })
  }

  const sum = deltas.reduce(function (a, b) { return a + b }, 0)
  if (sum !== 0) return { ok: false, error: '结算不平（' + sum + '），请检查输入' }

  return {
    ok: true,
    deltas: deltas,
    sum: sum,
    rules: rules,
    /* 胡牌 */
    hu: hu,
    huItems: hu.items,
    base: hu.base,
    patternName: hu.patternName,
    winType: hu.winTypeName,
    /* 精分 */
    jing: jing,
    jingRows: jing.rows,
    /* 杠分 */
    gang: gang,
    gangRows: gang.rows,
    /* 兼容旧字段 */
    bonusRows: bonusRows,
    events: events,
    dealerSeat: hu.dealerSeat,
    winner: hu.winner
  }
}

/* ----------------------------- 展示 / 清洗（前后端共用） ----------------------------- */
function emptyCounters() {
  const arr = []
  for (let i = 0; i < 4; i++) arr.push({ jing: 0, zheng: 0, fu: 0, ming: 0, an: 0, gangJing: 0 })
  return arr
}

function patternName(key) {
  const p = findPattern(key)
  return p ? p.name : ''
}

function winTypeName(key) {
  const w = findWinType(key)
  return w ? w.name : LEGACY_WIN_NAMES[key] || ''
}

/** 一行文案概括胡牌这一笔的倍率（精分 / 杠分不参与折算，只列胡牌项） */
function summarizeRules(ruleConfig) {
  const r = mergeRules(ruleConfig)
  return (
    '庄' + (r.dealerDouble ? '×2' : '×1') +
    '·杠开×' + r.kongBloomMul * 2 +
    '·精钓×' + r.jingDiaoMul +
    '·德国×' + r.deGuoMul + '+' + r.deBonus
  )
}

/** 精分一行文案：精 10 → 收 30 / 付 20 / 净 +10 */
function describeJingRow(row) {
  const r = row || {}
  if (!r.each) return ''
  return '精分 ' + r.each + ' → 收 ' + r.receive + ' / 付 ' + r.pay + ' / 净 ' + (r.net > 0 ? '+' : '') + r.net
}

/** 杠分一行文案 */
function describeGangRow(row) {
  const r = row || {}
  const parts = []
  if (r.ming > 0) parts.push('明杠 ' + r.ming)
  if (r.an > 0) parts.push('暗杠 ' + r.an)
  if (r.gangJing > 0) parts.push('杠精 ' + r.gangJing)
  if (!parts.length) return ''
  return parts.join(' · ') + ' → 每家 ' + r.each
}

/** 兼容旧流水（精与杠合在一起的老结构） */
function describeBonusRow(row) {
  const r = row || {}
  const parts = []
  if (r.jing && r.jing.s > 0) {
    let t = '精 ' + r.jing.s + ' → ' + r.jing.val
    parts.push(t)
  }
  if (r.gangVal > 0) parts.push('杠 ' + r.gangVal)
  if (r.gangJingVal > 0) parts.push('杠精 ' + r.gangJingVal)
  return parts.join(' · ')
}

/** 云函数 / 本地模式共用的房规白名单清洗 */
function sanitizeRules(input) {
  const src = input || {}
  const out = {}
  for (let i = 0; i < RULE_NUM_KEYS.length; i++) {
    const k = RULE_NUM_KEYS[i]
    if (src[k] !== undefined && src[k] !== null && src[k] !== '') out[k] = parseInt(src[k], 10)
  }
  for (let i = 0; i < RULE_BOOL_KEYS.length; i++) {
    if (src[RULE_BOOL_KEYS[i]] !== undefined) out[RULE_BOOL_KEYS[i]] = !!src[RULE_BOOL_KEYS[i]]
  }
  return mergeRules(out)
}

/** 一局输入的清洗：所有计数取非负整数 */
function sanitizeRound(round) {
  const r = round || {}
  const c = r.counters || []
  const counters = []
  for (let i = 0; i < 4; i++) {
    const x = c[i] || {}
    counters.push({
      jing: num(x.jing),
      zheng: num(x.zheng),
      fu: num(x.fu),
      ming: num(x.ming),
      an: num(x.an),
      gangJing: num(x.gangJing)
    })
  }
  return {
    pattern: r.pattern,
    winType: r.winType,
    jingDiao: !!r.jingDiao,
    deGuo: !!r.deGuo,
    deZhongDe: !!r.deZhongDe,
    winner: r.winner,
    discarder: r.discarder,
    counters: counters
  }
}

module.exports = {
  DEFAULT_RULES: DEFAULT_RULES,
  RULE_LIMITS: RULE_LIMITS,
  PATTERNS: PATTERNS,
  WIN_TYPES: WIN_TYPES,
  mergeRules: mergeRules,
  calcHu: calcHu,
  calcJing: calcJing,
  calcGang: calcGang,
  calcRound: calcRound,
  jingSum: jingSum,
  calcJingValue: calcJingValue,
  emptyCounters: emptyCounters,
  patternName: patternName,
  winTypeName: winTypeName,
  summarizeRules: summarizeRules,
  describeJingRow: describeJingRow,
  describeGangRow: describeGangRow,
  describeBonusRow: describeBonusRow,
  sanitizeRules: sanitizeRules,
  sanitizeRound: sanitizeRound
}
