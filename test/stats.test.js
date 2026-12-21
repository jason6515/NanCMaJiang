/**
 * 总数据统计聚合测试
 * 运行：node test/stats.test.js
 *
 * 锁口径：只算未撤销的记分局；净分优先取房间累计 totals；
 * 胡 / 自摸 / 点炮 / 精杠 各自独立计数；行按净分从高到低排。
 */
const assert = require('assert')
const stats = require('../miniprogram/utils/stats.js')

let passed = 0
const failures = []

function t(name, fn) {
  try {
    fn()
    passed++
    console.log('  OK  ' + name)
  } catch (e) {
    failures.push(name + ' :: ' + e.message)
    console.log('  FAIL  ' + name + '\n        ' + e.message)
  }
}

function room() {
  return {
    code: '123456',
    seats: [
      { nick: '钟小言' },
      { nick: '阿彪' },
      { nick: '老钱' },
      { nick: '小赵' }
    ],
    totals: [4, 12, -8, -8],
    _you: { seat: 0 },
    moves: [
      { type: 'score', roundNo: 1, input: { winner: 0, winType: 'self', pattern: 'ping' }, deltas: [24, -8, -8, -8], bonusRows: [{ seat: 0, total: 6 }] },
      { type: 'score', roundNo: 2, input: { winner: 1, winType: 'ron', discarder: 2, pattern: 'ping' }, deltas: [-16, 32, -8, -8], bonusRows: [] },
      { type: 'score', roundNo: 3, undone: true, input: { winner: 3, winType: 'self' }, deltas: [-3, -3, -3, 9], bonusRows: [{ seat: 3, total: 9 }] },
      { type: 'undo', roundNo: 2, deltas: [0, 0, 0, 0] }
    ]
  }
}

console.log('\n【总数据统计】')

t('只统计未撤销的记分局', function () {
  const s = stats.roomStats(room())
  assert.strictEqual(s.rounds, 2, '撤销/撤销记录都该排除')
  assert.strictEqual(s.has, true)
})

t('净分取房间 totals（与底部结算栏一致）', function () {
  const s = stats.roomStats(room())
  const bySeat = {}
  s.rows.forEach(function (r) { bySeat[r.seat] = r })
  assert.strictEqual(bySeat[1].totalText, '+12')
  assert.strictEqual(bySeat[0].totalText, '+4')
  assert.strictEqual(bySeat[2].totalText, '-8')
  assert.strictEqual(bySeat[3].totalText, '-8')
})

t('场均 = 净分 / 局数（一位小数）', function () {
  const s = stats.roomStats(room())
  const bySeat = {}
  s.rows.forEach(function (r) { bySeat[r.seat] = r })
  assert.strictEqual(bySeat[0].avgText, '+2.0')
  assert.strictEqual(bySeat[2].avgText, '-4.0')
})

t('胡 / 自摸 / 点炮 / 精杠 分开计数', function () {
  const s = stats.roomStats(room())
  const bySeat = {}
  s.rows.forEach(function (r) { bySeat[r.seat] = r })
  assert.strictEqual(bySeat[0].hu, 1)
  assert.strictEqual(bySeat[0].selfDraw, 1)
  assert.strictEqual(bySeat[0].deal, 0)
  assert.strictEqual(bySeat[0].jing, 1, '第 1 局有精杠')
  assert.strictEqual(bySeat[1].hu, 1)
  assert.strictEqual(bySeat[1].selfDraw, 0, '点炮胡不算自摸')
  assert.strictEqual(bySeat[2].deal, 1, '点炮的人记一次点炮')
  assert.strictEqual(bySeat[3].hu, 0, '撤销局里的胡不该算')
  assert.strictEqual(bySeat[3].jing, 0, '撤销局里的精杠不该算')
})

t('按座位排，左列数字就是座位号', function () {
  const s = stats.roomStats(room())
  assert.deepStrictEqual(s.rows.map(function (r) { return r.seat }), [0, 1, 2, 3], '行序必须与房间座位一致')
  assert.deepStrictEqual(s.rows.map(function (r) { return r.seatNo }), [1, 2, 3, 4])
  assert.strictEqual(s.rows[1].top, true, '净分最高的座位号描金')
  assert.strictEqual(s.rows[0].top, false)
  assert.strictEqual(s.rows.filter(function (r) { return r.top }).length, 1)
})

t('空位沿用「空位」叫法，不编成座位号名字', function () {
  const r = room()
  r.seats[2] = null
  const s = stats.roomStats(r)
  const empty = s.rows.filter(function (x) { return x.seat === 2 })[0]
  assert.strictEqual(empty.nick, '空位')
  assert.strictEqual(empty.empty, true)
})

t('标出「我」，昵称过长会截断', function () {
  const s = stats.roomStats(room())
  const me = s.rows.filter(function (r) { return r.me })
  assert.strictEqual(me.length, 1)
  assert.strictEqual(me[0].seat, 0)

  const r = room()
  r.seats[0] = { nick: '钟小言同学你好' }
  const long = stats.roomStats(r).rows.filter(function (x) { return x.seat === 0 })[0]
  assert.strictEqual(long.nick.length, 5)
})

t('空位且无分数的人不出现在统计里', function () {
  const r = room()
  r.seats[3] = null
  r.totals = [4, 12, -8, 0]
  const s = stats.roomStats(r)
  assert.strictEqual(s.rows.length, 3)
  assert.ok(!s.rows.some(function (x) { return x.seat === 3 }))
})

t('没有局数时 has=false，场均显示破折号', function () {
  const r = room()
  r.moves = []
  const s = stats.roomStats(r)
  assert.strictEqual(s.has, false)
  assert.strictEqual(s.rounds, 0)
  assert.strictEqual(s.rows[0].avgText, '—')
})

t('房间无 totals 时用流水分兜底', function () {
  const r = room()
  r.totals = null
  const s = stats.roomStats(r)
  const bySeat = {}
  s.rows.forEach(function (x) { bySeat[x.seat] = x })
  assert.strictEqual(bySeat[0].totalText, '+8')
  assert.strictEqual(bySeat[1].totalText, '+24')
})

t('胡牌 / 精分 / 总分三列拆开', function () {
  const r = {
    seats: [{ nick: '甲' }, { nick: '乙' }, { nick: '丙' }, { nick: '丁' }],
    totals: [30, -10, -10, -10],
    moves: [{
      type: 'score',
      roundNo: 1,
      input: { winner: 0, winType: 'self' },
      deltas: [30, -10, -10, -10],
      huItems: [{ seat: 1, amount: 8 }, { seat: 2, amount: 8 }, { seat: 3, amount: 8 }],
      jingRows: [{ seat: 0, net: 6 }, { seat: 1, net: -2 }, { seat: 2, net: -2 }, { seat: 3, net: -2 }],
      gangRows: []
    }]
  }
  const s = stats.roomStats(r)
  const bySeat = {}
  s.rows.forEach(function (x) { bySeat[x.seat] = x })
  assert.strictEqual(bySeat[0].huScoreText, '+24')
  assert.strictEqual(bySeat[0].huScore, 24, '模板靠原始数值判断正负色，必须一并输出')
  assert.strictEqual(bySeat[0].jingScoreText, '+6')
  assert.strictEqual(bySeat[0].jingScore, 6)
  assert.strictEqual(bySeat[0].totalText, '+30')
  assert.strictEqual(bySeat[1].huScoreText, '-8')
  assert.strictEqual(bySeat[1].jingScoreText, '-2')
  assert.strictEqual(bySeat[1].totalText, '-10')
  assert.strictEqual(bySeat[1].huScoreCls, 'neg')
})

t('老流水带杠分：杠分仍归在精分一列', function () {
  const r = {
    seats: [{ nick: '甲' }, { nick: '乙' }, { nick: '丙' }, { nick: '丁' }],
    totals: [30, -10, -10, -10],
    moves: [{
      type: 'score',
      roundNo: 1,
      input: { winner: 0, winType: 'self' },
      deltas: [30, -10, -10, -10],
      huItems: [{ seat: 1, amount: 8 }, { seat: 2, amount: 8 }, { seat: 3, amount: 8 }],
      jingRows: [],
      gangRows: [{ seat: 0, net: 6, each: 2 }, { seat: 1, net: -2, each: 0 }, { seat: 2, net: -2, each: 0 }, { seat: 3, net: -2, each: 0 }]
    }]
  }
  const s = stats.roomStats(r)
  const bySeat = {}
  s.rows.forEach(function (x) { bySeat[x.seat] = x })
  assert.strictEqual(bySeat[0].huScoreText, '+24')
  assert.strictEqual(bySeat[0].jingScoreText, '+6', '杠分归在精分一列')
})

console.log('\n———————————————')
if (failures.length) {
  console.log('失败 ' + failures.length + ' 项：')
  failures.forEach(function (f) { console.log('  · ' + f) })
  process.exitCode = 1
} else {
  console.log('通过 ' + passed + ' / ' + passed)
}
