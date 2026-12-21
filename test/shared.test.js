/**
 * 共享文件一致性 + 视图组装测试
 * 运行：node test/shared.test.js
 *
 * 云函数目录里的 scoring.js / roomOps.js 是 miniprogram/utils 的拷贝
 * （云函数不能跨目录 require），这里锁住两份内容完全一致，防止改一边忘一边。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
const shared = ['scoring.js', 'roomOps.js']

let passed = 0
function ok(name, fn) {
  try {
    fn()
    passed++
    console.log('  OK  ' + name)
  } catch (e) {
    console.log('  FAIL ' + name + '\n       ' + e.message)
    process.exitCode = 1
  }
}

console.log('\n【共享文件一致性】')
shared.forEach(function (f) {
  ok(f + ' 云函数副本与源文件一致', function () {
    const a = fs.readFileSync(path.join(root, 'miniprogram', 'utils', f), 'utf8')
    const b = fs.readFileSync(path.join(root, 'cloudfunctions', 'room', f), 'utf8')
    assert.strictEqual(b, a, '请运行 node scripts/sync-shared.js 同步')
  })
})

ok('security.js 两个云函数副本与源文件一致', function () {
  const a = fs.readFileSync(path.join(root, 'scripts', 'shared', 'security.js'), 'utf8')
  const b = fs.readFileSync(path.join(root, 'cloudfunctions', 'room', 'security.js'), 'utf8')
  const c = fs.readFileSync(path.join(root, 'cloudfunctions', 'login', 'security.js'), 'utf8')
  assert.strictEqual(b, a, '请运行 node scripts/sync-shared.js 同步')
  assert.strictEqual(c, a, '请运行 node scripts/sync-shared.js 同步')
})

console.log('\n【视图组装】')
const presenter = require('../miniprogram/utils/presenter.js')
const scoring = require('../miniprogram/utils/scoring.js')

const room = {
  code: '123456',
  seats: [{ nick: '张三' }, { nick: '李四' }, null, { nick: '王五' }],
  totals: [12, -4, 0, -8],
  roundNo: 3,
  updatedAt: Date.now(),
  _you: { seat: 1 },
  moves: [
    {
      id: 'm1',
      type: 'score',
      roundNo: 1,
      at: Date.now(),
      input: { pattern: 'qiXing', winType: 'ron', winner: 0, discarder: 1, deZhongDe: true },
      deltas: [85, -37, -32, -16],
      huItems: [{ seat: 1, amount: 37, formula: '4 ×4 ×2 +5' }],
      bonusRows: []
    },
    { id: 'u1', type: 'undo', roundNo: 1, at: Date.now(), deltas: [0, 0, 0, 0], operator: { nick: '张三' } }
  ]
}

ok('空座位有兜底名字', function () {
  assert.strictEqual(presenter.totalCells(room)[2].nick, '空位')
})

ok('总分带正负号与配色', function () {
  const cells = presenter.totalCells(room)
  assert.strictEqual(cells[0].text, '+12')
  assert.strictEqual(cells[0].cls, 'pos')
  assert.strictEqual(cells[1].cls, 'neg')
  assert.strictEqual(cells[2].text, '0')
  assert.strictEqual(cells[2].cls, '')
})

ok('流水项：牌型 + 胡法 + 叠加 都在副标题里', function () {
  const item = presenter.moveItem(room, room.moves[0])
  assert.strictEqual(item.title, '第 1 局 · 张三 胡')
  assert.ok(/七星十三烂/.test(item.sub) && /点炮/.test(item.sub) && /德中德/.test(item.sub))
  assert.strictEqual(item.items[3].text, '-16')
})

ok('每一列都带名字（对局卡 / 流水卡按列显示）', function () {
  const item = presenter.moveItem(room, room.moves[0])
  assert.strictEqual(item.items.length, 4)
  assert.deepStrictEqual(
    item.items.map(function (c) { return c.nick }),
    ['张三', '李四', '空位', '王五']
  )
})

ok('退座后历史局仍显示当时的名字（nicks 快照优先）', function () {
  const later = Object.assign({}, room, { seats: [null, { nick: '李四' }, null, null] })
  const move = Object.assign({}, room.moves[0], { nicks: ['张三', '李四', '王五', '老陈'] })
  const item = presenter.moveItem(later, move)
  assert.deepStrictEqual(
    item.items.map(function (c) { return c.nick }),
    ['张三', '李四', '王五', '老陈']
  )
})

ok('撤销记录单独成项', function () {
  const item = presenter.moveItem(room, room.moves[1])
  assert.strictEqual(item.undo, true)
  assert.ok(/撤销/.test(item.title))
})

ok('房规一句话摘要与设置页同源', function () {
  const text = scoring.summarizeRules({ dealerDouble: false })
  assert.ok(/庄×1/.test(text))
  assert.ok(/德国×2\+5/.test(text))
})

console.log('\n【整桌上云】')
const ops = require('../miniprogram/utils/roomOps.js')

ok('房主那一席换成真实 openid，本机随机 id 变占位', function () {
  const doc = ops.importDoc(
    {
      code: '839201',
      name: '  周三晚场  ',
      seats: [
        { openid: 'local-abc', nick: '钟', joinedAt: 1 },
        { openid: '', nick: '玩家2' },
        null,
        { openid: 'real-x', nick: '老李' }
      ],
      totals: [10, -4, 0, -6],
      roundNo: 3,
      bankerSeat: 1
    },
    'real-openid'
  )
  assert.strictEqual(doc.ownerOpenid, 'real-openid')
  assert.strictEqual(doc.seats[0].openid, 'real-openid')
  assert.strictEqual(doc.seats[1].openid, 'seat-839201-1')
  assert.strictEqual(doc.seats[2], null, '空位仍是空位')
  assert.deepStrictEqual(doc.memberOpenids, ['real-openid'], '本机 id 不能进成员表')
})

ok('分数与流水原样带走，局号不丢', function () {
  const doc = ops.importDoc(
    {
      code: '839201',
      totals: [2, -1, 0, -1],
      roundNo: 2,
      moves: [{ type: 'score', roundNo: 1, deltas: [2, -1, 0, -1], input: { pattern: 'ping', winType: 'self', winner: 0 } }]
    },
    'real-openid'
  )
  assert.deepStrictEqual(doc.totals, [2, -1, 0, -1])
  assert.strictEqual(doc.roundNo, 2)
  assert.strictEqual(doc.moves.length, 1)
  assert.deepStrictEqual(doc.moves[0].deltas, [2, -1, 0, -1])
  assert.strictEqual(doc.moves[0].input.winner, 0)
})

ok('名字裁剪到 16 字，状态与结束人是可信的才保留', function () {
  const doc = ops.importDoc(
    { code: '839201', name: '一二三四五六七八九十一二三四五六七', status: 'ended', endedBy: 'someone-else' },
    'real-openid'
  )
  assert.strictEqual(doc.name.length, 16)
  assert.strictEqual(doc.status, 'ended')
  assert.strictEqual(doc.endedBy, '', '别人结束的标记不认')
})

console.log('\n———————————————')
console.log('通过 ' + passed + ' 项')
