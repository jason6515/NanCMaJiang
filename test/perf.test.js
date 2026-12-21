/*
 * 性能相关单测：游标分页（万条数据）、TTL 缓存、请求锁、列表接口契约。
 * 运行：node test/perf.test.js
 */
const assert = require('assert')

/* ---------------- 1. 游标分页纯函数 ---------------- */
const paging = require('../cloudfunctions/room/paging.js')

function seed(n) {
  const rows = []
  // 每 7 条共用一个 updatedAt，专门制造「同毫秒并列」，考游标能不能续上
  for (let i = 0; i < n; i++) {
    const t = 1700000000000 + Math.floor(i / 7)
    rows.push({ _id: 'r' + String(1000000 + i), code: String(100000 + i), updatedAt: t, status: i % 5 === 0 ? 'ended' : 'playing' })
  }
  // 云端是 updatedAt desc, _id desc
  rows.sort(function (a, b) {
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
    return a._id < b._id ? 1 : a._id > b._id ? -1 : 0
  })
  return rows
}

/** 用纯函数模拟云函数的 where + orderBy + cursor + limit */
function queryPage(rows, cursor, limit) {
  const c = cursor ? paging.decodeCursor(cursor) : null
  const filtered = rows.filter(function (r) {
    if (!c) return true
    if (r.updatedAt < c.t) return true
    return r.updatedAt === c.t && r._id < c.id
  })
  return paging.pageMeta(filtered.slice(0, limit + 1), limit)
}

const TOTAL = 10000
const rows = seed(TOTAL)

let cursor = ''
let seen = 0
let pages = 0
const ids = {}
const started = Date.now()

while (true) {
  const meta = queryPage(rows, cursor, 20)
  meta.items.forEach(function (r) {
    assert.ok(!ids[r._id], '同一行被翻出两次：' + r._id)
    ids[r._id] = true
  })
  seen += meta.items.length
  pages++
  if (!meta.hasMore) break
  cursor = meta.next
  assert.ok(cursor, 'hasMore 时必须给出游标')
}

const elapsed = Date.now() - started

assert.strictEqual(seen, TOTAL, '分页总数对不上：' + seen)
assert.strictEqual(pages, Math.ceil(TOTAL / 20), '页数不对：' + pages)
assert.ok(elapsed < 2000, '一万条内存翻页耗时异常：' + elapsed + 'ms')

/* limit 收敛：默认 20、最大 50、脏值回落到默认 */
assert.strictEqual(paging.normalizeLimit(undefined), 20)
assert.strictEqual(paging.normalizeLimit(0), 20)
assert.strictEqual(paging.normalizeLimit(-3), 20)
assert.strictEqual(paging.normalizeLimit('abc'), 20)
assert.strictEqual(paging.normalizeLimit(999), 50)
assert.strictEqual(paging.normalizeLimit(8), 8)

/* 游标编解码：空 / 残缺不能炸 */
assert.strictEqual(paging.encodeCursor({ updatedAt: 1, _id: '' }), '')
assert.deepStrictEqual(paging.decodeCursor('1700000000000_r1'), { t: 1700000000000, id: 'r1' })
assert.strictEqual(paging.decodeCursor(''), null)
assert.strictEqual(paging.decodeCursor('_x'), null)
assert.strictEqual(paging.decodeCursor('abc'), null)

/* 投影：列表绝不能带 moves / ruleConfig */
const fields = paging.SUMMARY_FIELDS
assert.ok(fields.code && fields.totals && fields.seats, '摘要字段缺失')
assert.ok(!fields.moves, '投影里不该有 moves')
assert.ok(!fields.ruleConfig, '投影里不该有 ruleConfig')
assert.ok(!fields.memberOpenids, '投影里不该有 memberOpenids')

/* ---------------- 2. 缓存 TTL ---------------- */
const store = {}
global.wx = {
  getStorageSync: function (k) { return store[k] === undefined ? '' : store[k] },
  setStorageSync: function (k, v) { store[k] = v },
  removeStorageSync: function (k) { delete store[k] },
  getStorageInfoSync: function () { return { keys: Object.keys(store) } }
}

const cache = require('../miniprogram/utils/cache.js')
cache.clear()

assert.strictEqual(cache.read('k').has, false, '空缓存应判 miss')
cache.write('k', [1, 2, 3])
assert.deepStrictEqual(cache.read('k').value, [1, 2, 3], '写入后应能读回')

// 手动把时间戳拨到 10 分钟前：数据仍读得出来，age 用来判断新旧
const doc = store['ncmj:v1:k']
doc.at = Date.now() - 10 * 60 * 1000
store['ncmj:v1:k'] = doc
const aged = cache.read('k')
assert.ok(aged.age >= 10 * 60 * 1000 - 1000, 'age 应反映写入时间')
assert.ok(aged.value.length === 3, '过期数据仍要能读出来（先渲染再刷新）')

cache.drop('k')
assert.strictEqual(cache.read('k').has, false, 'drop 后应为空')

/* ---------------- 3. 请求锁 ---------------- */
const guard = require('../miniprogram/utils/guard.js')
guard.reset()

async function testGuard() {
  let runs = 0
  const slow = function () {
    runs++
    return new Promise(function (resolve) { setTimeout(function () { resolve(runs) }, 30) })
  }

  // 并发 3 次同 key：只发一次
  const all = await Promise.all([
    guard.dedupe('same', slow),
    guard.dedupe('same', slow),
    guard.dedupe('same', slow)
  ])
  assert.strictEqual(runs, 1, 'dedupe 没挡住并发，实际发了 ' + runs + ' 次')
  assert.deepStrictEqual(all, [1, 1, 1], '并发结果应一致')

  // 结束后再调：重新发
  await guard.dedupe('same', slow)
  assert.strictEqual(runs, 2, 'dedupe 结束后应允许重发')

  // 冷却窗口内复用上次结果
  guard.reset()
  let hits = 0
  const job = function () {
    hits++
    return Promise.resolve(hits)
  }
  await guard.throttle('t', 500, job)
  await guard.throttle('t', 500, job)
  assert.strictEqual(hits, 1, 'throttle 窗口内不该重复执行')

  // 超时
  const hang = new Promise(function () {})
  let timedOut = false
  try {
    await guard.timeout(hang, 20, 'boom')
  } catch (e) {
    timedOut = !!e.__timeout
  }
  assert.ok(timedOut, 'timeout 没生效')
}

/* ---------------- 4. 列表接口契约（mock 云函数） ---------------- */
const app = { globalData: { env: 'test-env', cloudReady: true, cloudTimeout: 5000 } }
global.getApp = function () { return app }

const cloudRows = seed(45).map(function (r) { return Object.assign({}, r, { name: '', seats: [null, null, null, null], totals: [0, 0, 0, 0], roundNo: 1 }) })
let listCalls = []

global.wx.cloud = {
  callFunction: function (opt) {
    const data = (opt && opt.data) || {}
    if (data.action !== 'list') return Promise.resolve({ result: { ok: true, ver: 'v8' } })
    listCalls.push(data)
    const meta = queryPage(cloudRows, data.cursor || '', paging.normalizeLimit(data.limit))
    return Promise.resolve({
      result: {
        ok: true,
        ver: 'v8',
        data: meta.items,
        next: meta.next,
        hasMore: meta.hasMore,
        openid: 'openid-test'
      }
    })
  }
}

const api = require('../miniprogram/utils/api.js')

async function testApi() {
  await api.probeCloud()

  const first = await api.listRoomsPage({ limit: 20 })
  assert.strictEqual(first.items.length, 20, '首屏应 20 条')
  assert.strictEqual(first.hasMore, true, '45 条应有下一页')

  const second = await api.listRoomsPage({ cursor: first.next, limit: 20 })
  assert.strictEqual(second.items.length, 20)

  // 首屏结果写进了缓存
  const cached = api.listCached('all')
  assert.strictEqual(cached.length, 20, '首屏应写入缓存')

  // 请求锁：并发两次同参数只应发一次
  listCalls = []
  await Promise.all([
    api.listRoomsPage({ cursor: second.next, limit: 20 }),
    api.listRoomsPage({ cursor: second.next, limit: 20 })
  ])
  assert.strictEqual(listCalls.length, 1, '并发翻页应合并成一次调用，实际 ' + listCalls.length)

  // 翻页请求不改写首屏缓存
  assert.strictEqual(api.listCached('all').length, 20, '翻页不该覆盖首屏缓存')
}

(async function () {
  await testGuard()
  await testApi()
  console.log('OK  游标分页：' + TOTAL + ' 条 / ' + pages + ' 页，模拟耗时 ' + elapsed + 'ms（含校验）')
  console.log('OK  缓存 TTL / 请求锁 / 超时')
  console.log('OK  列表接口契约：' + listCalls.length + ' 次调用/页，缓存与并发合并正常')
  console.log('\n全部通过')
})().catch(function (e) {
  console.error('FAIL', e && e.stack || e)
  process.exit(1)
})
