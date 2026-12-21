/**
 * 计分引擎单元测试（对应设计文档 §9 验算 + §11 用例清单）
 * 运行：node test/scoring.test.js
 *
 * 说明：纯胡分用例传空精分，避免精分干扰；精分/杠分单独成组。
 */
const assert = require('assert')
const S = require('../miniprogram/utils/scoring.js')

let passed = 0
const failures = []

function zero() {
  return [
    { zheng: 0, fu: 0, ming: 0, an: 0, gangJing: 0 },
    { zheng: 0, fu: 0, ming: 0, an: 0, gangJing: 0 },
    { zheng: 0, fu: 0, ming: 0, an: 0, gangJing: 0 },
    { zheng: 0, fu: 0, ming: 0, an: 0, gangJing: 0 }
  ]
}

function t(name, fn) {
  try {
    fn()
    passed++
    console.log('  OK  ' + name)
  } catch (e) {
    failures.push({ name: name, error: e.message })
    console.log('  FAIL ' + name + '\n       ' + e.message)
  }
}

/** 纯胡分：四家精分清零，避免噪声 */
function hu(input) {
  return S.calcRound(
    Object.assign({ counters: zero() }, input),
    input.rules || {}
  )
}

function eq(actual, expected, label) {
  assert.deepStrictEqual(
    actual,
    expected,
    (label || '') + ' 期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(actual)
  )
}

console.log('\n【文档 §9 验算】')

t('例1 闲A平胡，闲B点炮（庄付双倍）', function () {
  const r = hu({ pattern: 'ping', winType: 'ron', winner: 0, discarder: 1, dealerSeat: 3 })
  assert.ok(r.ok, r.error)
  eq(r.deltas, [5, -2, -1, -2])
})

t('例2 庄家十三烂自摸（三家各 8）', function () {
  const r = hu({ pattern: 'shiSanLan', winType: 'self', winner: 3, dealerSeat: 3 })
  eq(r.deltas, [-8, -8, -8, 24])
})

t('例3 七星十三烂 + 德中德 + 闲家点炮', function () {
  const r = hu({ pattern: 'qiXing', winType: 'ron', winner: 0, discarder: 1, dealerSeat: 2, deZhongDe: true })
  eq(r.deltas, [85, -37, -32, -16])
})

t('例4 闲家大七对杠开（底 4 × 杠开 4，庄 32、两闲各 16）', function () {
  const r = hu({ pattern: 'daQiDui', winType: 'kongBloom', winner: 0, dealerSeat: 1 })
  eq(r.deltas, [64, -32, -16, -16])
})

t('例5 精分 s=7 → 每户就是 7 子（不乘任何倍率）', function () {
  const c = zero()
  c[0] = { zheng: 2, fu: 3, ming: 0, an: 0, gangJing: 0 }
  const row = S.calcJing(c, {}).rows[0]
  eq([row.s, row.each, row.receive], [7, 7, 21])
})

console.log('\n【牌型 × 胡法】')

t('大七对 自摸（底 4，庄 16、闲 8）', function () {
  const r = hu({ pattern: 'daQiDui', winType: 'self', winner: 0, dealerSeat: 1 })
  eq(r.deltas, [32, -16, -8, -8])
})

t('十三烂 点炮（炮 4、庄 4、闲 2）', function () {
  const r = hu({ pattern: 'shiSanLan', winType: 'ron', winner: 0, discarder: 1, dealerSeat: 2 })
  eq(r.deltas, [10, -4, -4, -2])
})

t('七星十三烂 自摸（庄 16，闲 8）', function () {
  const r = hu({ pattern: 'qiXing', winType: 'self', winner: 0, dealerSeat: 3 })
  eq(r.deltas, [32, -8, -8, -16])
})

t('小七对遇德国 点炮（按大七对底 4，闲点炮闲三家分摊）', function () {
  const r = hu({ pattern: 'xiaoQiDui', winType: 'ron', winner: 0, discarder: 1, dealerSeat: 3, deGuo: true })
  // 庄 4×2(庄)×2(德)=16、点炮 4×2(点炮)×2(德)+5=21、另一闲 4×2=8
  eq(r.deltas, [45, -21, -8, -16])
})

t('小七对遇德中德 也按大七对底', function () {
  const r = hu({ pattern: 'xiaoQiDui', winType: 'self', winner: 0, dealerSeat: 3, deZhongDe: true })
  // 闲 4×2×4+5=37、庄 4×2×4×2+5=69、另一闲 37
  eq(r.deltas, [143, -37, -37, -69])
})

console.log('\n【精钓 / 德国 / 德中德 附加子】')

t('德国 + 点炮：+5 只落在炮家', function () {
  const r = hu({ pattern: 'ping', winType: 'ron', winner: 0, discarder: 1, dealerSeat: 2, deGuo: true })
  eq(r.deltas, [15, -9, -4, -2])
})

t('德国 + 自摸：M=自摸2×德国2，三家各 +5 子', function () {
  const r = hu({ pattern: 'ping', winType: 'self', winner: 0, dealerSeat: 2, deGuo: true })
  eq(r.deltas, [31, -9, -13, -9])
})

t('德中德 + 点炮：炮家 ×4+5，其余 ×4', function () {
  const r = hu({ pattern: 'ping', winType: 'ron', winner: 0, discarder: 1, dealerSeat: 2, deZhongDe: true })
  eq(r.deltas, [25, -13, -8, -4])
})

console.log('\n【精钓 / 杠开】')

t('精钓 + 自摸：×2×2 再各加 5 子', function () {
  const r = hu({ pattern: 'ping', winType: 'self', winner: 0, dealerSeat: 3, jingDiao: true })
  // 闲 1×2(自摸)×2(精钓)+5=9、庄 再加庄家 ×2 = 13
  eq(r.deltas, [31, -9, -9, -13])
})

t('抢杠已下线：新牌局不接受这个胡法', function () {
  assert.strictEqual(S.WIN_TYPES.some(function (w) { return w.key === 'robKong' }), false)
  const r = hu({ pattern: 'ping', winType: 'robKong', winner: 0, discarder: 1 })
  assert.strictEqual(r.ok, false, '引擎不再承认抢杠')
  assert.strictEqual(S.winTypeName('robKong'), '抢杠', '老流水仍能读懂这个名字')
})

t('杠开：自摸 ×2 再 ×杠开 2 = ×4', function () {
  const r = hu({ pattern: 'ping', winType: 'kongBloom', winner: 0, dealerSeat: 1 })
  eq(r.deltas, [16, -8, -4, -4])
})

t('杠开倍率改为 3 → 合计 ×6', function () {
  const r = hu({
    pattern: 'ping',
    winType: 'kongBloom',
    winner: 0,
    dealerSeat: 1,
    rules: { kongBloomMul: 3 }
  })
  eq(r.deltas, [24, -12, -6, -6])
})

console.log('\n【精分 / 杠分 独立结算】')

t('精分不乘倍率：4/5/7/10 颗精，每户就是 4/5/7/10 子', function () {
  const r = S.mergeRules({})
  assert.strictEqual(S.calcJingValue([{ fu: 4 }], 0, r).val, 4)
  assert.strictEqual(S.calcJingValue([{ fu: 5 }], 0, r).val, 5)
  assert.strictEqual(S.calcJingValue([{ zheng: 2, fu: 3 }], 0, r).val, 7)
  assert.strictEqual(S.calcJingValue([{ zheng: 2, fu: 6 }], 0, r).val, 10)
})

t('用户例子：10 / 20 / 15 / 35 → 净 −40 / 0 / −20 / +60', function () {
  const c = zero()
  c[0] = { zheng: 5, fu: 0, ming: 0, an: 0, gangJing: 0 }  // 10
  c[1] = { zheng: 10, fu: 0, ming: 0, an: 0, gangJing: 0 } // 20
  c[2] = { zheng: 7, fu: 1, ming: 0, an: 0, gangJing: 0 }  // 15
  c[3] = { zheng: 17, fu: 1, ming: 0, an: 0, gangJing: 0 } // 35
  const r = S.calcJing(c, {})
  eq(r.rows.map(function (x) { return x.each }), [10, 20, 15, 35])
  eq(r.rows.map(function (x) { return x.receive }), [30, 60, 45, 105])
  eq(r.rows.map(function (x) { return x.pay }), [70, 60, 65, 45])
  eq(r.deltas, [-40, 0, -20, 60])
  assert.strictEqual(r.deltas.reduce(function (a, b) { return a + b }, 0), 0)
})

t('明杠 1 / 暗杠 2，三家各付（庄家不翻杠分）', function () {
  const c = zero()
  c[0] = { zheng: 0, fu: 0, ming: 1, an: 1, gangJing: 0 }
  const r = S.calcRound(
    { pattern: 'ping', winType: 'self', winner: 1, dealerSeat: 3, counters: c },
    {}
  )
  // 胡分：庄(3)付4？不对——庄付 1×2(自摸)×2(庄家)=4，闲0/闲2 各 2
  // 杠分：座位0 收 3/家，共 9
  eq(r.deltas, [7, 5, -5, -7])
})

t('杠精：每家额外 10，且不再计普通杠分', function () {
  const c = zero()
  c[0] = { zheng: 2, fu: 2, ming: 1, an: 1, gangJing: 1 }
  const jing = S.calcJing(c, {}).rows[0]
  const gang = S.calcGang(c, {}).rows[0]
  assert.strictEqual(jing.s, 6)
  assert.strictEqual(gang.gangVal, 0)
  assert.strictEqual(gang.gangJingVal, 10)
  assert.strictEqual(gang.each, 10)
})

t('精分整局：s=7 → 收 21、三家各付 7，叠加胡分', function () {
  const c = zero()
  c[0] = { zheng: 2, fu: 3, ming: 0, an: 0, gangJing: 0 }
  const r = S.calcRound(
    { pattern: 'ping', winType: 'self', winner: 0, dealerSeat: 1, counters: c },
    {}
  )
  // 胡分：庄 4、两闲各 2 → [8,-4,-2,-2]；精分：座位0 收 21、付 0
  eq(r.deltas, [29, -11, -9, -9])
})

t('精分两两相互结算：每人每户各付各收，净额相加为 0', function () {
  const c = zero()
  c[0] = { zheng: 1, fu: 0, ming: 0, an: 0, gangJing: 0 } // 精分 2，三家各付 2
  c[2] = { zheng: 1, fu: 0, ming: 0, an: 0, gangJing: 0 } // 精分 2，三家各付 2
  const r = S.calcJing(c, {})
  // 座位0：收 6、付 2 → 净 +4；座位2 同；另两家各付 4
  eq(r.rows.map(function (x) { return x.each }), [2, 0, 2, 0])
  eq(r.rows.map(function (x) { return x.net }), [4, -4, 4, -4])
  eq(r.deltas, [4, -4, 4, -4])
  // 12 笔两两转账
  assert.strictEqual(r.pairs.length, 6)
})

t('精分不吃庄家翻倍：庄家有精也只有 3 子/户', function () {
  const c = zero()
  c[1] = { zheng: 1, fu: 1, ming: 0, an: 0, gangJing: 0 } // s=3 → 3
  const r = S.calcRound(
    { pattern: 'ping', winType: 'self', winner: 0, dealerSeat: 1, counters: c },
    {}
  )
  // 胡分 [8,-4,-2,-2]；精分：座位1 精分 3 → 收 9、付 0；其余三家各付 3
  eq(r.jingRows.map(function (x) { return x.each }), [0, 3, 0, 0])
  eq(r.deltas, [5, 5, -5, -5])
})

t('精分与胡牌互不影响：换牌型不改精分，换精数不改胡分', function () {
  const c = zero()
  c[2] = { zheng: 2, fu: 1, ming: 0, an: 0, gangJing: 0 } // s=5 → 10
  const a = S.calcRound({ pattern: 'ping', winType: 'self', winner: 0, dealerSeat: 1, counters: c }, {})
  const b = S.calcRound({ pattern: 'qiXing', winType: 'self', winner: 0, dealerSeat: 1, counters: c }, {})
  eq(a.jing.deltas, b.jing.deltas)
  eq(a.hu.deltas, S.calcHu({ pattern: 'ping', winType: 'self', winner: 0, dealerSeat: 1 }, {}).deltas)
  const noJing = S.calcRound({ pattern: 'ping', winType: 'self', winner: 0, dealerSeat: 1, counters: zero() }, {})
  eq(a.hu.deltas, noJing.hu.deltas)
})

console.log('\n【异常输入】')

t('胡家 = 点炮者 → 拒绝', function () {
  assert.strictEqual(hu({ pattern: 'ping', winType: 'ron', winner: 1, discarder: 1, dealerSeat: 0 }).ok, false)
})

t('精钓 + 点炮 → 拒绝', function () {
  assert.strictEqual(
    hu({ pattern: 'ping', winType: 'ron', winner: 0, discarder: 1, dealerSeat: 2, jingDiao: true }).ok,
    false
  )
})

t('十三烂 / 七星 + 精钓 → 拒绝（互斥）', function () {
  assert.strictEqual(
    hu({ pattern: 'shiSanLan', winType: 'self', winner: 0, dealerSeat: 1, jingDiao: true }).ok,
    false
  )
  assert.strictEqual(
    hu({ pattern: 'qiXing', winType: 'self', winner: 0, dealerSeat: 1, jingDiao: true }).ok,
    false
  )
  // 平胡 / 七对子仍可精钓
  assert.strictEqual(
    hu({ pattern: 'ping', winType: 'self', winner: 0, dealerSeat: 1, jingDiao: true }).ok,
    true
  )
  assert.strictEqual(
    hu({ pattern: 'xiaoQiDui', winType: 'self', winner: 0, dealerSeat: 1, jingDiao: true }).ok,
    true
  )
})

console.log('\n【流局】')

t('流局：没人胡，胡牌一笔为 0，四家都没精时总分也全 0', function () {
  const r = S.calcRound({ winType: 'draw', dealerSeat: 1, counters: zero() }, {})
  assert.strictEqual(r.ok, true)
  assert.strictEqual(r.draw, true)
  eq(r.deltas, [0, 0, 0, 0])
  eq(r.huItems, [])
  assert.strictEqual(r.winner, -1)
  assert.strictEqual(r.patternName, '流局')
  assert.strictEqual(r.winType, '流局')
  assert.strictEqual(r.jing.total, 0, '没填精就没有精分')
  assert.strictEqual(r.events.length, 0)
})

t('流局不认牌型 / 叠加，但精分照常结', function () {
  const c = zero()
  c[0] = { jing: 6, zheng: 0, fu: 0, ming: 0, an: 0, gangJing: 0 }
  const r = S.calcRound(
    {
      winType: 'draw',
      pattern: 'qiXing',
      jingDiao: true,
      deZhongDe: true,
      winner: 2,
      dealerSeat: 1,
      counters: c
    },
    {}
  )
  assert.strictEqual(r.ok, true)
  // 座位0 有 6 个精 → 其余三家各付 6；胡牌、牌型、叠加都不参与
  eq(r.deltas, [18, -6, -6, -6])
  assert.strictEqual(r.jing.total, 6)
  assert.strictEqual(r.jingRows[0].each, 6)
  eq(r.huItems, [])
  assert.strictEqual(r.events.length, 3)
  assert.strictEqual(r.events[0].kind, 'jing')
})

t('流局多家带精：四家推磨，精分净额相抵', function () {
  const c = zero()
  c[0] = { jing: 3, zheng: 0, fu: 0, ming: 0, an: 0, gangJing: 0 }
  c[2] = { jing: 1, zheng: 0, fu: 0, ming: 0, an: 0, gangJing: 0 }
  const r = S.calcRound({ winType: 'draw', dealerSeat: 0, counters: c }, {})
  assert.strictEqual(r.ok, true)
  // 座位0 收 3×3=9、付 1（座位2 那 1 个精）→ 净 +8；座位2 收 3、付 3 → 净 0
  eq(r.deltas, [8, -4, 0, -4])
  assert.strictEqual(r.sum, 0)
  assert.strictEqual(r.jing.total, 4)
})

t('流局仍结杠分：明杠三家各付一份', function () {
  const c = zero()
  c[1] = { jing: 0, zheng: 0, fu: 0, ming: 1, an: 0, gangJing: 0 }
  const r = S.calcRound({ winType: 'draw', dealerSeat: 0, counters: c }, {})
  assert.strictEqual(r.ok, true)
  // 明杠 1 子 → 其余三家各付 1：座位1 +3，其余 -1
  eq(r.deltas, [-1, 3, -1, -1])
  assert.strictEqual(r.sum, 0)
  assert.strictEqual(r.bonusRows.length, 1)
  assert.strictEqual(r.bonusRows[0].seat, 1)
})

t('德国 + 德中德 → 拒绝', function () {
  assert.strictEqual(
    hu({ pattern: 'ping', winType: 'self', winner: 0, dealerSeat: 1, deGuo: true, deZhongDe: true }).ok,
    false
  )
})

t('缺胡牌人 / 缺胡牌方式 → 拒绝', function () {
  assert.strictEqual(S.calcRound({ pattern: 'ping', winType: 'self', dealerSeat: 0 }, {}).ok, false)
  assert.strictEqual(S.calcRound({ pattern: 'ping', winner: 0, dealerSeat: 0 }, {}).ok, false)
})

t('表外的旧胡法 / 旧牌型不再认', function () {
  assert.strictEqual(hu({ pattern: 'ping', winType: 'tianHu', winner: 0, dealerSeat: 0 }).ok, false)
  assert.strictEqual(hu({ pattern: 'deGuoXiaoQiDui', winType: 'self', winner: 0, dealerSeat: 0 }).ok, false)
})

console.log('\n【守恒：任意组合 Σdelta == 0】')

t('批量组合全部守恒', function () {
  const patterns = S.PATTERNS.map(function (p) { return p.key })
  const winTypes = S.WIN_TYPES.map(function (w) { return w.key })
  let checked = 0
  for (let p = 0; p < patterns.length; p++) {
    for (let w = 0; w < winTypes.length; w++) {
      for (let winner = 0; winner < 4; winner++) {
        for (let dealer = 0; dealer < 4; dealer++) {
          const counters = zero()
          counters[0] = { zheng: 1, fu: 2, ming: 1, an: 0, gangJing: 0 }
          counters[2] = { zheng: 0, fu: 0, ming: 0, an: 1, gangJing: 0 }
          const r = S.calcRound(
            {
              pattern: patterns[p],
              winType: winTypes[w],
              winner: winner,
              dealerSeat: dealer,
              discarder: winner === 0 ? 1 : 0,
              counters: counters
            },
            {}
          )
          if (!r.ok) continue
          checked++
          assert.strictEqual(r.sum, 0, '组合不平 ' + JSON.stringify({ p: patterns[p], w: winTypes[w], winner: winner, dealer: dealer }))
        }
      }
    }
  }
  assert.ok(checked > 100, '覆盖组合太少：' + checked)
})

console.log('\n———————————————')
console.log('通过 ' + passed + ' / ' + (passed + failures.length))
if (failures.length) {
  console.log('失败：')
  failures.forEach(function (f) { console.log(' - ' + f.name + ' :: ' + f.error) })
  process.exit(1)
}
