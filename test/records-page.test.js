/**
 * 流水页分批渲染回归。
 *
 * 单房最多 500 局，一次 setData 500 张卡片会明显卡。
 * 页面改成「首屏 20 条 + 触底追加」，这里锁住：
 *   1. 首屏只渲染 20 条，setData 不带全量；
 *   2. 触底逐页追加，顺序与原始流水一致；
 *   3. 全部加载后不再重复触发；
 *   4. 撤销后重新加载回到首屏，canUndo 仍正确。
 */
const assert = require('assert')

const store = {}
let room = null

global.wx = {
  getStorageSync: function (k) { return store[k] === undefined ? '' : store[k] },
  setStorageSync: function (k, v) { store[k] = v },
  removeStorageSync: function (k) { delete store[k] },
  getStorageInfoSync: function () { return { keys: Object.keys(store), currentSize: 1, limitSize: 10240 } },
  showToast: function () {},
  showModal: function (o) { if (o.success) o.success({ confirm: true }) },
  showLoading: function () {},
  hideLoading: function () {},
  stopPullDownRefresh: function () {},
  navigateTo: function () {},
  cloud: {
    callFunction: function () {
      return Promise.resolve({ result: { ok: true, ver: 'v8', data: [] } })
    }
  }
}
global.getApp = function () { return { globalData: { cloudReady: false, env: '' } } }
global.getCurrentPages = function () { return [] }

// 本机模式：getRoom 直接读本机快照
const api = require('../miniprogram/utils/api.js')
// 页面只依赖这两个接口，直接替换成内存实现，专测渲染节奏
api.getRoom = function () { return Promise.resolve(room) }
api.undoRound = function () {
  room = Object.assign({}, room, { roundNo: room.roundNo - 1 })
  return Promise.resolve(room)
}
let pageConfig = null
global.Page = function (cfg) { pageConfig = cfg }
require('../miniprogram/pages/records/records.js')

function makePage() {
  const page = Object.assign({}, pageConfig)
  page.data = JSON.parse(JSON.stringify(pageConfig.data || {}))
  page.setData = function (patch) {
    Object.keys(patch).forEach(function (k) { page.data[k] = patch[k] })
  }
  return page
}

/** 造一个 500 局的房间（流水够多，才测得出分批） */
function makeRoom(n) {
  const moves = []
  for (let i = 1; i <= n; i++) {
    moves.push({
      id: 'm' + i,
      type: 'score',
      roundNo: i,
      at: 1700000000000 + i * 60000,
      input: { winner: i % 4, winType: i % 2 ? 'self' : 'ron', discarder: (i + 1) % 4, pattern: 'ping' },
      deltas: [4, -2, -2, 0],
      nicks: ['钟小言', '阿彪', '老钱', '小赵'],
      hu: [4, -2, -2, 0],
      jc: [0, 0, 0, 0],
      g: 0,
      txt: { d: '阿彪 付 2（1 ×2）', j: '', g: '' },
      undone: false
    })
  }
  return {
    code: '839201', name: '长局测试', status: 'playing', roundNo: n + 1,
    seats: [{ nick: '钟小言' }, { nick: '阿彪' }, { nick: '老钱' }, { nick: '小赵' }],
    totals: [4, -2, -2, 0],
    moves: moves
  }
}

let passed = 0
async function ok(name, fn) {
  await fn()
  passed++
  console.log('  OK  ' + name)
}

;(async function () {
  console.log('\n【流水页 · 分批渲染】')

  await ok('首屏只渲染 20 条，hasMore 为真', async function () {
    room = makeRoom(500)
    const page = makePage()
    page.onLoad({ code: room.code })
    await page.load()
    assert.strictEqual(page.data.list.length, 20, '首屏应为 20 条')
    assert.strictEqual(page.data.hasMore, true)
    assert.strictEqual(page.data.list[0].title.indexOf('第 500 局'), 0, '应按最新在前')
    assert.strictEqual(page.data.list[19].title.indexOf('第 481 局'), 0, '第 20 条应是第 481 局')
  })

  await ok('触底追加下一页，顺序连续', async function () {
    const page = makePage()
    page.onLoad({ code: room.code })
    await page.load()
    page.onReachBottom()
    assert.strictEqual(page.data.list.length, 40)
    assert.strictEqual(page.data.list[20].title.indexOf('第 480 局'), 0)
    assert.strictEqual(page.data.list[39].title.indexOf('第 461 局'), 0)
    assert.strictEqual(page.data.hasMore, true)
  })

  await ok('连续触底直到最后，条数正好 500 且不再请求', async function () {
    const page = makePage()
    page.onLoad({ code: room.code })
    await page.load()
    for (let i = 0; i < 40; i++) page.onReachBottom()
    assert.strictEqual(page.data.list.length, 500, '应加载完全部 500 条')
    assert.strictEqual(page.data.hasMore, false)
    const before = page.data.list.length
    page.onReachBottom()
    assert.strictEqual(page.data.list.length, before, '到底后不应再追加')
    // 末条是最早的第 1 局
    assert.strictEqual(page.data.list[499].title.indexOf('第 1 局'), 0)
  })

  await ok('每页只 setData 新增的 20 条（不重传旧卡片）', async function () {
    const page = makePage()
    page.onLoad({ code: room.code })
    await page.load()
    const sizes = []
    const rawSet = page.setData
    page.setData = function (patch) {
      if (patch.list) sizes.push(patch.list.length)
      return rawSet(patch)
    }
    page.onReachBottom()
    page.onReachBottom()
    assert.deepStrictEqual(sizes, [40, 60], 'setData 的 list 应是「已有 + 新增」而非新的全量')
    assert.strictEqual(page.data.list.length, 60)
  })

  await ok('最新一屏全是撤销记录时，撤销按钮仍可用（不能被首屏误导）', async function () {
    const r = makeRoom(40)
    // 后 20 条改成撤销记录：首屏看到的全是 undo，但更早还有 20 局有效
    for (let i = 20; i < 40; i++) {
      r.moves[i] = Object.assign({}, r.moves[i], { type: 'undo', targetId: r.moves[i - 1].id })
    }
    room = r
    const page = makePage()
    page.onLoad({ code: room.code })
    await page.load()
    assert.strictEqual(page.data.list.length, 20)
    assert.ok(page.data.list.every(function (m) { return m.undo }), '首屏应全是撤销记录')
    assert.strictEqual(page.data.canUndo, true, '更早还有有效局，撤销按钮必须保留')
  })

  await ok('撤销后回到首屏，canUndo 仍可用', async function () {
    room = makeRoom(500)
    const page = makePage()
    page.onLoad({ code: room.code })
    await page.load()
    for (let i = 0; i < 5; i++) page.onReachBottom()
    assert.strictEqual(page.data.list.length, 120)
    page.onUndo()
    await new Promise(function (r) { setTimeout(r, 20) })
    assert.strictEqual(page.data.list.length, 20, '撤销后会重新加载首屏')
    assert.strictEqual(page.data.canUndo, true)
  })

  await ok('拉不到房间时给出错误态，重试能恢复', async function () {
    const realGet = api.getRoom
    api.getRoom = function () { return Promise.reject(new Error('network down')) }
    const page = makePage()
    page.onLoad({ code: '839201' })
    await page.load()
    assert.strictEqual(page.data.loadFail, true, '失败要切错误态，不能停在「0 条记录」')
    assert.ok(/network/.test(page.data.loadErr), '错误文案要带上网关原因')
    api.getRoom = realGet
    room = makeRoom(3)
    page.onRetry()
    await new Promise(function (r) { setTimeout(r, 20) })
    assert.strictEqual(page.data.loadFail, false, '重试成功后要收起错误态')
    assert.strictEqual(page.data.list.length, 3)
  })

  console.log('\n通过 ' + passed + ' 项')
})().catch(function (e) {
  console.error('\nFAIL ' + (e && e.message))
  console.error(e && e.stack)
  process.exit(1)
})
