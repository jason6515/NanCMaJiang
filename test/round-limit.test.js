/**
 * 单房 500 局上限 + 流水压缩
 *
 * 背景：云函数返回数据上限 1MB，超过会被静默截断（页面看起来「数据不全」）。
 * 原来的流水把 huItems / jingRows / gangRows / bonusRows 整套对象都存下来，
 * 单局约 2KB，500 局就是 1MB，正好压线。现在单局只存输入、四家增减和展示文案。
 */
const assert = require('assert')
const scoring = require('../miniprogram/utils/scoring.js')
const ops = require('../miniprogram/utils/roomOps.js')
const presenter = require('../miniprogram/utils/presenter.js')

let pass = 0
const fails = []

function t(name, fn) {
  try {
    fn()
    pass++
    console.log('  OK  ' + name)
  } catch (e) {
    fails.push({ name: name, err: e })
    console.log('  FAIL ' + name + ' :: ' + e.message)
  }
}

const seats = [{ nick: '钟小言' }, { nick: '阿彪阿彪' }, { nick: '老王' }, { nick: '小李' }]

/** 最重的一局：七星十三烂德中德自摸 + 明杠/暗杠/杠精 + 四家精 */
const heavy = {
  pattern: 'qiXing',
  winType: 'self',
  winner: 0,
  deZhongDe: true,
  dealerSeat: 0,
  counters: [
    { zheng: 3, fu: 2, ming: 2, an: 1, gangJing: 1 },
    { jing: 3 },
    { jing: 2 },
    { jing: 1 }
  ]
}

function build(rounds) {
  const room = { seats: seats, totals: [0, 0, 0, 0], roundNo: 1, moves: [] }
  const result = scoring.calcRound(heavy, {})
  for (let i = 0; i < rounds; i++) {
    const applied = ops.scoreMove(room, heavy, result, { openid: 'o', nick: '钟小言' })
    assert.strictEqual(applied.ok, true, applied.msg)
    room.totals = applied.patch.totals
    room.roundNo = applied.patch.roundNo
    room.moves = applied.patch.moves
  }
  return { room: room, result: result }
}

const built = build(500)

t('500 局都能记上，第 501 局被拒', function () {
  assert.strictEqual(built.room.moves.length, 500)
  assert.strictEqual(built.room.roundNo, 501)
  const over = ops.scoreMove(built.room, heavy, built.result, { openid: 'o', nick: '钟小言' })
  assert.strictEqual(over.ok, false)
  assert.ok(/500/.test(over.msg), over.msg)
  assert.ok(/新房间/.test(over.msg), over.msg)
})

t('500 局的房间文档小于 500KB（云函数返回上限 1MB）', function () {
  const doc = {
    code: '123456',
    name: '12月7日牌局',
    seats: seats,
    ownerOpenid: 'o',
    viewOpenids: ['o'],
    totals: built.room.totals,
    roundNo: built.room.roundNo,
    moves: built.room.moves
  }
  const kb = Buffer.byteLength(JSON.stringify(doc), 'utf8') / 1024
  assert.ok(kb < 500, '房间文档 ' + kb.toFixed(0) + 'KB')
  console.log('      实测：' + kb.toFixed(0) + 'KB / 500 局，单局约 ' + Math.round((kb * 1024) / 500) + 'B')
})

t('单局不再存结构化明细，只存展示文案', function () {
  const m = built.room.moves[0]
  assert.strictEqual(m.huItems, undefined)
  assert.strictEqual(m.jingRows, undefined)
  assert.strictEqual(m.bonusRows, undefined)
  assert.ok(m.txt && /付/.test(m.txt.d), '缺胡牌文案')
  assert.ok(/精分 8/.test(m.txt.j), '缺精分文案')
  assert.ok(/明杠 2/.test(m.txt.g), '缺杠分文案')
  assert.ok(Array.isArray(m.hu) && m.hu.length === 4, '缺胡牌净分')
})

t('压缩后流水仍能还原：胡牌 + 精分 = 总分', function () {
  built.room.moves.forEach(function (m) {
    const split = presenter.splitMove(m)
    for (let i = 0; i < 4; i++) {
      assert.strictEqual(split.hu[i] + split.jing[i], m.deltas[i])
    }
  })
})

t('压缩后流水页文案完整', function () {
  const item = presenter.moveItem(built.room, built.room.moves[499])
  assert.strictEqual(item.undo, false)
  assert.ok(item.title.indexOf('第 500 局') === 0, item.title)
  assert.ok(item.detail.length > 0)
  assert.ok(item.jingDetail.length > 0)
  assert.ok(item.gangDetail.length > 0)
})

t('总数据仍能算出 500 局、精列有值', function () {
  const stats = require('../miniprogram/utils/stats.js').roomStats(built.room)
  assert.strictEqual(stats.rounds, 500)
  assert.ok(stats.rows.some(function (r) { return r.jing > 0 }), '精的次数要统计到')
  assert.strictEqual(stats.rows.length, 4)
})

console.log('\n———————————————')
if (fails.length) {
  console.log('失败 ' + fails.length + ' 项：')
  fails.forEach(function (f) {
    console.log('  · ' + f.name + ' :: ' + (f.err && f.err.message))
  })
  process.exit(1)
}
console.log('通过 ' + pass + ' / ' + pass)
