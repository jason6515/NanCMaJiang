/*
 * 历史页分页：真正走服务端游标，不再一次性把全部房间塞进内存。
 * 运行：node test/history-page.test.js
 */
const assert = require('assert')

const store = {}
const app = { globalData: { env: 'test-env', cloudReady: true, cloudTimeout: 5000 } }

function seedRooms(n) {
  const rows = []
  for (let i = 0; i < n; i++) {
    rows.push({
      _id: 'r' + String(200000 + i),
      code: String(300000 + i),
      name: '牌局' + i,
      ownerOpenid: 'openid-test',
      permission: 'all',
      seats: [{ openid: 'openid-test', nick: '我', avatar: '', joinedAt: 1 }, null, null, null],
      bankerSeat: 0,
      roundNo: i + 1,
      totals: [i, 0, 0, -i],
      status: i % 3 === 0 ? 'ended' : 'playing',
      endedAt: i % 3 === 0 ? 1 : 0,
      createdAt: 1,
      updatedAt: 1700000000000 + i
    })
  }
  return rows.sort(function (a, b) { return b.updatedAt - a.updatedAt })
}

const rows = seedRooms(45)
const calls = []

function pageByCursor(cursor, limit, status) {
  let list = rows
  if (status === 'ended') list = rows.filter(function (r) { return r.status === 'ended' })
  if (status === 'playing') list = rows.filter(function (r) { return r.status !== 'ended' })
  if (cursor) {
    const i = cursor.indexOf('_')
    const t = Number(cursor.slice(0, i))
    const id = cursor.slice(i + 1)
    list = list.filter(function (r) {
      return r.updatedAt < t || (r.updatedAt === t && r._id < id)
    })
  }
  const hasMore = list.length > limit
  const items = hasMore ? list.slice(0, limit) : list
  const last = items[items.length - 1]
  return {
    items: items,
    hasMore: hasMore,
    next: hasMore && last ? last.updatedAt + '_' + last._id : ''
  }
}

global.wx = {
  getStorageSync: function (k) { return store[k] === undefined ? '' : store[k] },
  setStorageSync: function (k, v) { store[k] = v },
  removeStorageSync: function (k) { delete store[k] },
  getStorageInfoSync: function () { return { keys: Object.keys(store) } },
  showToast: function () {},
  showLoading: function () {},
  hideLoading: function () {},
  showModal: function (o) { if (o && o.success) o.success({ confirm: false }) },
  stopPullDownRefresh: function () {},
  navigateTo: function () {},
  switchTab: function () {},
  cloud: {
    callFunction: function (opt) {
      const data = (opt && opt.data) || {}
      if (opt.name === 'login') return Promise.resolve({ result: { ok: true, openid: 'openid-test' } })
      calls.push(data)
      if (data.action !== 'list') return Promise.resolve({ result: { ok: true, ver: 'v8' } })
      const page = pageByCursor(data.cursor || '', data.limit || 20, data.status || '')
      const result = {
        ok: true,
        ver: 'v8',
        data: page.items,
        next: page.next,
        hasMore: page.hasMore,
        openid: 'openid-test'
      }
      if (data.withCount) {
        result.counts = {
          all: rows.length,
          playing: rows.filter(function (r) { return r.status !== 'ended' }).length,
          ended: rows.filter(function (r) { return r.status === 'ended' }).length
        }
        result.total = result.counts[data.status || 'all']
      }
      return Promise.resolve({ result: result })
    }
  }
}

global.getApp = function () { return app }

const api = require('../miniprogram/utils/api.js')

let pageConfig = null
global.Page = function (cfg) { pageConfig = cfg }
require('../miniprogram/pages/history/history.js')

function setDeep(target, path, value) {
  const parts = String(path).split('.')
  let obj = target
  for (let i = 0; i < parts.length - 1; i++) {
    if (!obj[parts[i]] || typeof obj[parts[i]] !== 'object') obj[parts[i]] = {}
    obj = obj[parts[i]]
  }
  obj[parts[parts.length - 1]] = value
}

function makePage() {
  const page = Object.assign({}, pageConfig)
  page.data = JSON.parse(JSON.stringify(pageConfig.data))
  page.setData = function (patch, cb) {
    Object.keys(patch || {}).forEach(function (k) { setDeep(page.data, k, patch[k]) })
    if (typeof cb === 'function') cb()
  }
  return page
}

function wait(ms) {
  return new Promise(function (r) { setTimeout(r, ms || 30) })
}

(async function () {
  await api.probeCloud()
  calls.length = 0

  const page = makePage()
  page.onLoad()
  page.onShow()
  await wait(60)

  assert.strictEqual(page.data.rooms.length, 10, '首屏应只渲染 10 桌，实际 ' + page.data.rooms.length)
  assert.strictEqual(page.data.page, 1, '首屏停在第 1 页')
  assert.strictEqual(page.data.pageCount, 5, '45 桌 / 每页 10 桌 = 5 页，实际 ' + page.data.pageCount)
  assert.strictEqual(page.data.total, 45, '三个 tab 的条数应一次带回')
  assert.strictEqual(page.data.tabs[0].count, 45)
  assert.strictEqual(page.data.tabs[1].count, 30, '进行中应为 30（45 - 15）')
  assert.strictEqual(page.data.tabs[2].count, 15, '已结束应为 15')

  // 第一页不能把 45 桌全塞进来
  assert.ok(page.data.rooms.length < rows.length, '首屏不该全量渲染')

  // 第一页再点「上一页」：越界，不发请求
  let before = calls.length
  page.onPrev()
  await wait(30)
  assert.strictEqual(calls.length, before, '第 1 页不该还能往前翻')

  // 下一页：整页替换成第 2 页的 10 桌，不是往下累加
  page.onNext()
  await wait(60)
  assert.strictEqual(page.data.page, 2)
  assert.strictEqual(page.data.rooms.length, 10, '翻页应整页替换，实际 ' + page.data.rooms.length)
  assert.strictEqual(page.data.rooms[0].code, String(300034), '第 2 页应从第 11 桌（300034）开始')

  // 翻回第 1 页：走缓存，不再请求
  before = calls.length
  page.onPrev()
  await wait(30)
  assert.strictEqual(page.data.page, 1)
  assert.strictEqual(page.data.rooms.length, 10)
  assert.strictEqual(page.data.rooms[0].code, String(300044))
  assert.strictEqual(calls.length, before, '翻回已看过的页不该再请求')

  // 一路翻到最后一页：45 桌 → 第 5 页只剩 5 桌
  for (let i = 0; i < 4; i++) {
    page.onNext()
    await wait(60)
  }
  assert.strictEqual(page.data.page, 5)
  assert.strictEqual(page.data.rooms.length, 5, '末页应剩 5 桌，实际 ' + page.data.rooms.length)

  // 末页再点「下一页」：越界，不发请求
  before = calls.length
  page.onNext()
  await wait(30)
  assert.strictEqual(calls.length, before, '末页不该继续翻')

  // 切 tab：清空翻页现场，重新从第 1 页拉，且条数正确
  page.onTab({ currentTarget: { dataset: { key: 'ended' } } })
  await wait(60)
  assert.strictEqual(page.data.page, 1, '切 tab 应回到第 1 页')
  assert.strictEqual(page.data.rooms.length, 10, '已结束 15 桌，第 1 页 10 桌')
  assert.strictEqual(page.data.pageCount, 2, '15 桌应为 2 页')
  assert.ok(page.data.rooms.every(function (r) { return r.status === 'ended' }), 'tab 过滤结果不对')

  page.onNext()
  await wait(60)
  assert.strictEqual(page.data.rooms.length, 5, '已结束第 2 页应 5 桌')

  // 分页请求不应带 withCount（只有每轮的首页才 count）
  const countCalls = calls.filter(function (c) { return c.withCount })
  assert.strictEqual(countCalls.length, 2, '只有首屏和切 tab 该带 withCount，实际 ' + countCalls.length)

  // 每页请求都按 10 桌走，没有谁偷偷要 20
  assert.ok(calls.every(function (c) { return c.limit === 10 }), '每页条数应统一为 10')

  console.log('OK  首屏 10 桌 + 5 页 + 三 tab 计数（' + rows.length + ' 桌模拟数据）')
  console.log('OK  上一页 / 下一页整页替换，翻回旧页用缓存不再请求')
  console.log('OK  首末页越界不发请求，切 tab 重置到第 1 页')
  console.log('\n全部通过')
})().catch(function (e) {
  console.error('FAIL', (e && e.stack) || e)
  process.exit(1)
})
