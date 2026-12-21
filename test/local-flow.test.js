/**
 * 本地模式端到端测试（不走微信 API，用内存替身跑通数据层）
 * 运行：node test/local-flow.test.js
 */
const assert = require('assert')

const store = {}
global.wx = {
  getStorageSync: function (k) { return store[k] === undefined ? '' : store[k] },
  setStorageSync: function (k, v) { store[k] = v },
  cloud: null
}
global.getApp = function () {
  return { globalData: { cloudReady: false } }
}

const api = require('../miniprogram/utils/api.js')
const S = require('../miniprogram/utils/scoring.js')

let passed = 0
const failures = []
function t(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(function () { passed++; console.log('  OK  ' + name) })
    .catch(function (e) {
      failures.push(name + ' :: ' + e.message)
      console.log('  FAIL ' + name + '\n       ' + e.message)
    })
}
function eq(a, b, label) {
  assert.deepStrictEqual(a, b, (label || '') + ' 期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a))
}
function zc() {
  return [
    { zheng: 0, fu: 0, ming: 0, an: 0, gangJing: 0 },
    { zheng: 0, fu: 0, ming: 0, an: 0, gangJing: 0 },
    { zheng: 0, fu: 0, ming: 0, an: 0, gangJing: 0 },
    { zheng: 0, fu: 0, ming: 0, an: 0, gangJing: 0 }
  ]
}

let CODE = ''

async function main() {
  console.log('\n【本地模式完整流程】')

  await t('创建房间：4 个座位、初始 0 分、默认房规', async function () {
    const room = await api.createRoom()
    assert.ok(room.code && room.code.length === 6, '房号应为 6 位')
    CODE = room.code
    eq(room.totals, [0, 0, 0, 0])
    eq(room.roundNo, 1)
    eq(room.seats.length, 4)
    assert.strictEqual(room.seats[3].nick, '玩家4')
    assert.strictEqual(room.ruleConfig.dealerDouble, true)
    assert.strictEqual(room._you.seat, 0)
    assert.strictEqual(room._you.isOwner, true)
  })

  await t('换庄：座位 2 设为庄家', async function () {
    const room = await api.setBanker(CODE, 2)
    eq(room.bankerSeat, 2)
    const again = await api.getRoom(CODE)
    eq(again.bankerSeat, 2)
  })

  await t('第 1 局：闲家(0) 平胡 自摸，庄在座位 2', async function () {
    const res = await api.submitRound(CODE, {
      pattern: 'ping',
      winType: 'self',
      winner: 0,
      discarder: -1,
      counters: zc()
    })
    assert.strictEqual(res.move.roundNo, 1)
    // 平胡1 × 自摸2 = 2；庄(2) 付 4，另两闲各 2 → 赢家 8
    eq(res.room.totals, [8, -2, -4, -2])
    eq(res.room.roundNo, 2)
  })

  await t('第 2 局：闲家(1) 七星十三烂 德中德 闲(3)点炮', async function () {
    const res = await api.submitRound(CODE, {
      pattern: 'qiXing',
      winType: 'ron',
      winner: 1,
      discarder: 3,
      deZhongDe: true,
      counters: zc()
    })
    // 庄(2) 付 32、炮家(3) 付 37、闲(0) 付 16；赢家收 85
    eq(res.move.deltas, [-16, 85, -32, -37])
    eq(res.room.totals, [8 - 16, -2 + 85, -4 - 32, -2 - 37])
    eq(res.room.roundNo, 3)
  })

  await t('第 3 局：精分与杠分独立结算', async function () {
    const counters = zc()
    counters[0] = { zheng: 2, fu: 3, ming: 0, an: 0, gangJing: 0 } // 精分 7 → 三家各付 7
    counters[2] = { zheng: 0, fu: 1, ming: 1, an: 0, gangJing: 0 } // 精分 1 + 明杠 1
    const res = await api.submitRound(CODE, {
      pattern: 'ping',
      winType: 'self',
      winner: 0,
      discarder: -1,
      counters: counters
    })
    // 胡分：庄(2)付 4、闲 3 付 2、闲 1 付 2 → 座位0 收 8
    // 精分：精分 [7,0,1,0]，相互抵扣 → 座位0 收 21、付 1；座位2 收 3、付 7
    // 杠分：座位2 明杠，每家付 1 → 座位2 收 3
    const d = res.move.deltas
    eq(d, [27, -11, -5, -11])
    assert.strictEqual(d.reduce(function (a, b) { return a + b }, 0), 0)
    // 精分与杠分各自留痕（新流水存的是压好的文案，单局体积更小）
    assert.ok(res.move.txt.j.indexOf('精分 7') >= 0, res.move.txt.j)
    assert.ok(res.move.txt.j.indexOf('精分 1') >= 0, res.move.txt.j)
    assert.ok(res.move.txt.g.indexOf('明杠 1') >= 0, res.move.txt.g)
    eq(res.move.jc, [1, 0, 1, 0])
  })

  await t('撤销：分数回滚、局号回收可重记、流水留痕', async function () {
    const before = await api.getRoom(CODE)
    const room = await api.undoRound(CODE)
    // 局号回收到「有效局数 + 1」，撤销后可以立刻重记，不会撞 500 局上限
    eq(room.roundNo, before.roundNo - 1)
    const last = room.moves[room.moves.length - 1]
    assert.strictEqual(last.type, 'undo')
    assert.strictEqual(last.operator.nick.length > 0, true)
    const target = room.moves.filter(function (m) { return m.type === 'score' && !m.undone })
    assert.strictEqual(target.length, room.roundNo - 1)
    // 被撤销的那局仍在数组里，但打了 undone 标记（流水页显示「已撤销」）
    assert.ok(room.moves.some(function (m) { return m.type === 'score' && m.undone }))
    // 撤销后马上重记：局号复用，不会被拦
    const again = await api.submitRound(CODE, {
      pattern: 'ping', winType: 'self', winner: 0, discarder: -1, counters: zc()
    })
    assert.strictEqual(again.move.roundNo, room.roundNo)
  })

  await t('改房规：关掉庄家翻倍后，同样一局不再翻倍', async function () {
    const rules = S.mergeRules({ dealerDouble: false })
    await api.setRules(CODE, rules)
    const res = await api.submitRound(CODE, {
      pattern: 'ping',
      winType: 'self',
      winner: 0,
      discarder: -1,
      counters: zc()
    })
    // 平胡1 × 自摸2 = 2，三家各 2 → 收 6
    eq(res.move.deltas, [6, -2, -2, -2])
  })

  await t('改房规：精分不乘倍率，5 颗精就是 5 子/户', async function () {
    const rules = S.mergeRules({ dealerDouble: false })
    await api.setRules(CODE, rules)
    const counters = zc()
    counters[0] = { zheng: 0, fu: 5, ming: 0, an: 0, gangJing: 0 } // s=5 → 每户 5
    const res = await api.submitRound(CODE, {
      pattern: 'ping',
      winType: 'self',
      winner: 0,
      discarder: -1,
      counters: counters
    })
    // 胡分：平胡 1 × 自摸 2 = 2，三家各 2 → 收 6；精分：三家各付 5 → 收 15
    eq(res.move.deltas, [21, -7, -7, -7])
  })

  await t('异常输入被拒：德国 + 德中德', async function () {
    let err = null
    try {
      await api.submitRound(CODE, {
        pattern: 'ping',
        winType: 'self',
        winner: 0,
        counters: zc(),
        deGuo: true,
        deZhongDe: true
      })
    } catch (e) {
      err = e
    }
    assert.ok(err && /不可同时选/.test(err.message), '应拒绝互斥组合')
  })

  await t('流水条数与撤销记录可完整回放', async function () {
    const fresh = await api.createRoom()
    const code = fresh.code
    await api.submitRound(code, { pattern: 'daQiDui', winType: 'self', winner: 1, counters: zc() })
    await api.undoRound(code)
    const again = await api.getRoom(code)
    assert.strictEqual(again.moves.length, 2)
    assert.strictEqual(again.moves[0].undone, true)
    assert.strictEqual(again.moves[1].type, 'undo')
    eq(again.totals, [0, 0, 0, 0])
  })

  console.log('\n———————————————')
  console.log('通过 ' + passed + ' / ' + (passed + failures.length))
  if (failures.length) {
    console.log('失败：')
    failures.forEach(function (f) { console.log(' - ' + f) })
    process.exit(1)
  }
}

main()
