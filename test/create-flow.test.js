/**
 * 首页建房流程测试（用内存替身跑 Page 逻辑）
 * 运行：node test/create-flow.test.js
 *
 * 覆盖用户明确要的流程：
 *   1. 点「开一桌」先弹窗起名
 *   2. 创建后停在「房号 + 二维码 + 转发」，此时已可扫码/转发加入
 *   3. 确认后才进房间
 *   4. 首页只列进行中的房间（结束的只在历史里）
 *   5. 二维码载荷可被 parseCode 解析成房号
 */
const assert = require('assert')

const store = {}
const toasts = []
const navigations = []

global.wx = {
  getStorageSync: function (k) { return store[k] === undefined ? '' : store[k] },
  setStorageSync: function (k, v) { store[k] = v },
  getWindowInfo: function () { return { statusBarHeight: 20, pixelRatio: 2, windowWidth: 375 } },
  showToast: function (o) { toasts.push(o.title) },
  showModal: function (o) { toasts.push((o && o.title) || '') },
  showLoading: function () {},
  hideLoading: function () {},
  showActionSheet: function () {},
  navigateTo: function (o) { navigations.push(o.url) },
  navigateBack: function () { navigations.push('back') },
  switchTab: function (o) { navigations.push(o.url) },
  setClipboardData: function () {},
  scanCode: function () {},
  createSelectorQuery: function () {
    return {
      in: function () { return this },
      select: function () { return this },
      fields: function () { return this },
      exec: function (cb) { cb([]) }
    }
  }
}
global.getApp = function () { return { globalData: { cloudReady: false } } }
global.getCurrentPages = function () { return [{}, {}] }

const api = require('../miniprogram/utils/api.js')

let pageConfig = null
global.Page = function (cfg) { pageConfig = cfg }
require('../miniprogram/pages/index/index.js')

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
  const inst = Object.create(pageConfig)
  inst.data = JSON.parse(JSON.stringify(pageConfig.data))
  inst.setData = function (patch, cb) {
    Object.keys(patch || {}).forEach(function (k) { setDeep(inst.data, k, patch[k]) })
    if (cb) cb()
  }
  return inst
}

function ev(dataset, detail) {
  return { currentTarget: { dataset: dataset || {} }, detail: detail || {} }
}

function wait(ms) {
  return new Promise(function (r) { setTimeout(r, ms || 40) })
}

let passed = 0
const failures = []
const queue = []
function t(name, fn) { queue.push({ name: name, fn: fn }) }

let page = null
let roomCode = ''

console.log('\n【首页建房流程】')

t('点「开一桌」先弹窗，默认名字已填好', function () {
  page = makePage()
  page.onLoad({})
  page.onCreateTap()
  assert.strictEqual(page.data.createShow, true)
  assert.strictEqual(page.data.step, 'name')
  assert.ok(page.data.roomName.length > 0, '默认应该有个名字，省一次输入')
})

t('输入房间名称', function () {
  page.onNameInput(ev({}, { value: '周三晚场' }))
  assert.strictEqual(page.data.roomName, '周三晚场')
})

t('确认创建：房间已生成，停在邀请这一步（还没进房）', async function () {
  page.onCreateConfirm()
  await wait(80)
  assert.strictEqual(page.data.step, 'invite')
  assert.strictEqual(page.data.created.name, '周三晚场')
  assert.ok(/^\d{6}$/.test(page.data.created.code), '应有 6 位房号')
  roomCode = page.data.created.code
  assert.strictEqual(navigations.length, 0, '此时不应该自动跳进房间')
})

t('生成的房号能被扫码解析，别人可借此加入', async function () {
  assert.strictEqual(api.parseCode('ncmj://join/' + roomCode), roomCode)
  assert.strictEqual(api.parseCode('c=' + roomCode), roomCode)
  const joined = await api.joinRoom(roomCode)
  assert.ok(joined, '按房号能进房')
})

t('转发卡片指向这个房间', function () {
  const share = page.onShareAppMessage()
  assert.ok(share.path.indexOf(roomCode) >= 0)
  assert.ok(share.title.indexOf('周三晚场') >= 0)
})

t('确认「进入房间」才跳转', function () {
  navigations.length = 0
  page.onEnterRoom()
  assert.strictEqual(navigations[0], '/pages/room/room?code=' + roomCode)
  assert.strictEqual(page.data.createShow, false)
})

t('首页只列进行中的房间', async function () {
  page.loadRooms()
  await wait(40)
  assert.ok(page.data.playing.some(function (r) { return r.code === roomCode }))
  assert.strictEqual(page.data.playing[0].name, '周三晚场')

  await api.endRoom(roomCode)
  page.loadRooms()
  await wait(40)
  assert.ok(!page.data.playing.some(function (r) { return r.code === roomCode }), '结束的房间不该留在首页')
})

t('结束房间后回首页：不动手刷新也从「进行中」消失', async function () {
  const room = await api.createRoom(null, '结束刷新校验')
  page.loadRooms()
  await wait(40)
  assert.ok(page.data.playing.some(function (r) { return r.code === room.code }), '刚建的房应该在首页')

  await api.endRoom(room.code)
  // 模拟从房间页退回首页：60 秒热启动窗口内，靠列表版本判断数据已过期
  page.onShow()
  await wait(120)
  assert.ok(
    !page.data.playing.some(function (r) { return r.code === room.code }),
    '列表版本变了必须强制重拉，不能停在旧数据上'
  )
})

setTimeout(async function () {
  for (let i = 0; i < queue.length; i++) {
    try {
      await queue[i].fn()
      passed++
      console.log('  OK  ' + queue[i].name)
    } catch (e) {
      failures.push(queue[i].name + ' :: ' + e.message)
      console.log('  FAIL  ' + queue[i].name + '\n        ' + e.message)
    }
  }
  console.log('\n———————————————')
  if (failures.length) {
    console.log('失败 ' + failures.length + ' 项：')
    failures.forEach(function (f) { console.log('  · ' + f) })
    process.exitCode = 1
  } else {
    console.log('通过 ' + passed + ' / ' + passed)
  }
}, 50)
