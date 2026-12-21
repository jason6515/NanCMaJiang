/**
 * 自动结束 + viewOpenids + 单字段查询
 * 运行：node test/auto-end.test.js
 */
const assert = require('assert')

const ops = require('../miniprogram/utils/roomOps.js')
const paging = require('../cloudfunctions/room/paging.js')

const HOUR = 60 * 60 * 1000
let passed = 0
function ok(name, fn) {
  fn()
  passed++
  console.log('  OK  ' + name)
}

/* 极简 command 替身：只保留 buildWhere 用到的算子 */
const _ = {
  or: function (arr) { return { $or: arr } },
  and: function (arr) { return { $and: arr } },
  neq: function (v) { return { $ne: v } },
  lt: function (v) { return { $lt: v } }
}

console.log('\n【12 小时自动结束】')

ok('刚记完一局不算超时', function () {
  const now = Date.now()
  const room = { status: 'playing', updatedAt: now - HOUR }
  assert.strictEqual(ops.isStale(room, now), false)
})

ok('11 小时 59 分仍在进行中', function () {
  const now = Date.now()
  assert.strictEqual(ops.isStale({ status: 'playing', updatedAt: now - (12 * HOUR - 1) }, now), false)
})

ok('满 12 小时判定超时', function () {
  const now = Date.now()
  assert.strictEqual(ops.isStale({ status: 'playing', updatedAt: now - 12 * HOUR }, now), true)
})

ok('已结束的房间不会再被判定超时', function () {
  const now = Date.now()
  assert.strictEqual(ops.isStale({ status: 'ended', updatedAt: now - 30 * HOUR }, now), false)
})

ok('归档只改状态，不动 updatedAt（历史排序仍按最后打牌时间）', function () {
  const room = { status: 'playing', updatedAt: 1000 }
  const patch = ops.autoEndPatch(5000)
  assert.strictEqual(patch.status, 'ended')
  assert.strictEqual(patch.endedAt, 5000)
  assert.strictEqual(patch.endedBy, 'auto')
  assert.strictEqual('updatedAt' in patch, false)
  assert.strictEqual(room.updatedAt, 1000)
})

console.log('\n【viewOpenids 单字段】')

ok('建房就写入房主', function () {
  const room = ops.makeRoom({ code: '123456', openid: 'o1', nick: '甲' })
  assert.deepStrictEqual(room.viewOpenids, ['o1'])
})

ok('入座把成员并进 viewOpenids', function () {
  const room = ops.makeRoom({ code: '123456', openid: 'o1', nick: '甲' })
  const res = ops.joinPatch(room, 'o2', '乙')
  assert.ok(res.patch.viewOpenids.indexOf('o2') >= 0)
})

ok('已在座的重复进入不重复加', function () {
  const room = ops.makeRoom({ code: '123456', openid: 'o1', nick: '甲' })
  const res = ops.joinPatch(room, 'o1', '甲')
  assert.strictEqual(res.patch, null)
})

ok('退出的人从 viewOpenids 移除，房主保留', function () {
  const room = ops.makeRoom({ code: '123456', openid: 'o1', nick: '甲' })
  const joined = Object.assign({}, room, ops.joinPatch(room, 'o2', '乙').patch)
  const left = ops.leavePatch(joined, 'o2')
  assert.deepStrictEqual(left.viewOpenids, ['o1'])
  const ownerOut = ops.leavePatch(joined, 'o1')
  // 房主退出：自己仍可见（房间归他），其他成员不受影响
  assert.deepStrictEqual(ownerOut.viewOpenids, ['o1', 'o2'])
})

ok('老数据没有 viewOpenids 时从房主 / 成员 / 座位推断', function () {
  const legacy = {
    ownerOpenid: 'o1',
    memberOpenids: ['o1', 'o2'],
    seats: [{ openid: 'o1' }, { openid: 'o3' }, null, null]
  }
  assert.deepStrictEqual(ops.viewList(legacy), ['o1', 'o2', 'o3'])
})

console.log('\n【列表查询：单字段，不再 $or】')

ok('迁移完成后只查 viewOpenids 一个字段', function () {
  const where = paging.buildWhere(_, 'o1', { legacy: false })
  assert.deepStrictEqual(where, { viewOpenids: 'o1' })
})

ok('迁移未完成退回老字段，老房间不消失', function () {
  const where = paging.buildWhere(_, 'o1', { legacy: true })
  assert.ok(where.$or, '应包含 $or 兜底')
  assert.strictEqual(where.$or.length, 3)
})

ok('状态过滤仍然生效', function () {
  const where = paging.buildWhere(_, 'o1', { status: 'playing', legacy: false })
  assert.deepStrictEqual(where, {
    $and: [{ viewOpenids: 'o1' }, { status: { $ne: 'ended' } }]
  })
})

ok('游标条件照旧（updatedAt + _id 破平局）', function () {
  const where = paging.buildWhere(_, 'o1', {
    legacy: false,
    cursor: { t: 1000, id: 'r123456' }
  })
  assert.strictEqual(where.$and.length, 2)
  assert.deepStrictEqual(where.$and[1].$or[1], { updatedAt: 1000, _id: { $lt: 'r123456' } })
})

console.log('\n通过 ' + passed + ' 项')
