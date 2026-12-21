/**
 * 房间生命周期 + 数据持久化 + 二维码回归测试
 * 运行：node test/room-lifecycle.test.js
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

let api = require('../miniprogram/utils/api.js')
const S = require('../miniprogram/utils/scoring.js')

let passed = 0
const failures = []
const queue = []
function t(name, fn) {
  queue.push({ name: name, fn: fn })
}

function round() {
  return {
    pattern: 'ping',
    winType: 'self',
    winner: 1,
    discarder: -1,
    counters: S.emptyCounters()
  }
}

console.log('\n【房间生命周期】')

let code = ''

t('创建房间：状态为进行中', function () {
  return api.createRoom().then(function (room) {
    code = room.code
    assert.strictEqual(room.status, 'playing')
    assert.strictEqual(room.endedAt, 0)
  })
})

t('新建的房间留在列表里', function () {
  return api.listRooms().then(function (rooms) {
    const hit = rooms.filter(function (r) { return r.code === code })
    assert.strictEqual(hit.length, 1, '首页应能看到刚建的房间')
    assert.strictEqual(hit[0].status, 'playing')
  })
})

t('重启后（重新加载模块）房间仍在', function () {
  delete require.cache[require.resolve('../miniprogram/utils/api.js')]
  api = require('../miniprogram/utils/api.js')
  return api.listRooms().then(function (rooms) {
    assert.ok(rooms.some(function (r) { return r.code === code }), '重开小程序后应保留')
  })
})

t('记一局成功', function () {
  return api.submitRound(code, round()).then(function (res) {
    assert.strictEqual(res.move.roundNo, 1)
    assert.strictEqual(res.room.roundNo, 2)
  })
})

t('结束记分：归档为已结束，分数保留', function () {
  return api.endRoom(code).then(function (room) {
    assert.strictEqual(room.status, 'ended')
    assert.ok(room.endedAt > 0)
    assert.ok(room.totals.some(function (v) { return v !== 0 }), '分数不应该被清空')
  })
})

t('已结束的房间不能再记分', function () {
  return api.submitRound(code, round()).then(function () {
    throw new Error('应该被拒绝')
  }, function (err) {
    assert.ok(/结束记分/.test(err.message), err.message)
  })
})

t('已结束的房间：换庄 / 改名 / 改房规 / 撤销 全被拒绝', async function () {
  const reject = async function (p, label) {
    try {
      await p
    } catch (e) {
      assert.ok(/结束记分/.test(e.message), label + ' 的提示应说明已结束：' + e.message)
      return
    }
    throw new Error(label + ' 应该被拒绝')
  }
  await reject(api.setBanker(code, 2), '换庄')
  await reject(api.renameSeat(code, 0, '新名字'), '改名')
  await reject(api.setRules(code, S.mergeRules({})), '改房规')
  await reject(api.undoRound(code), '撤销')
})

t('恢复记分后可以继续记', function () {
  return api
    .resumeRoom(code)
    .then(function (room) {
      assert.strictEqual(room.status, 'playing')
      return api.submitRound(code, round())
    })
    .then(function (res) {
      assert.strictEqual(res.move.roundNo, 2, '局号接着走')
    })
})

t('历史筛选：进行中 / 已结束都能被分到', function () {
  return api.listRooms().then(function (rooms) {
    const playing = rooms.filter(function (r) { return r.status === 'playing' })
    const ended = rooms.filter(function (r) { return r.status === 'ended' })
    assert.ok(playing.length >= 1)
    assert.strictEqual(ended.length, 0, '恢复后应回到进行中')
  })
})

t('删除：进行中的房间不许删', function () {
  return api.deleteRoom(code).then(function () {
    throw new Error('应该被拒绝')
  }, function (err) {
    assert.ok(/结束记分/.test(err.message), err.message)
  })
})

t('删除：先结束再删，本机列表与房间一起消失', async function () {
  await api.endRoom(code)
  const res = await api.deleteRoom(code)
  assert.strictEqual(res.deleted, true)
  const rooms = await api.listRooms()
  assert.ok(!rooms.some(function (r) { return r.code === code }), '列表里不该再有这桌')
  try {
    await api.getRoom(code)
    throw new Error('应该取不到')
  } catch (e) {
    assert.ok(/不存在/.test(e.message), e.message)
  }
})

console.log('\n【资料与解析】')

t('保存昵称与头像', function () {
  const p = api.setProfile({ nick: '张三', avatar: 'wxfile://usr/a.png' })
  assert.strictEqual(p.nick, '张三')
  assert.strictEqual(api.getProfile().avatar, 'wxfile://usr/a.png')
})

t('昵称超长截断到 12 字', function () {
  const p = api.setProfile({ nick: '一二三四五六七八九十十一十二' })
  assert.strictEqual(p.nick.length, 12)
})

t('扫码结果解析房号', function () {
  assert.strictEqual(api.parseCode('839201'), '839201')
  assert.strictEqual(api.parseCode('ncmj://join/839201'), '839201')
  assert.strictEqual(api.parseCode('https://x.cn/p?code=839201'), '839201')
  assert.strictEqual(api.parseCode('c=839201'), '839201')
  assert.strictEqual(api.parseCode('c%3D839201'), '839201')
  assert.strictEqual(api.parseCode('没有任何数字'), '')
})

console.log('\n【二维码】')

const qrcode = require('../scripts/qrcode.js')

function fnv(str) {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = (h * 0x01000193) >>> 0
  }
  return h.toString(16)
}

function fingerprint(qr) {
  return fnv(qr.modules.map(function (row) {
    return row.map(function (v) { return v ? 1 : 0 }).join('')
  }).join(''))
}

// 指纹来自与 qrcode@1.5.3（纠错 M、字节模式）逐格比对一致的结果
const FIXTURES = [
  { text: 'ncmj://join/839201', version: 2, mask: 2, size: 25, hash: '87e5430c' },
  { text: 'ncmj://join/000001', version: 2, mask: 6, size: 25, hash: 'd5596b44' },
  { text: 'c=839201', version: 1, mask: 2, size: 21, hash: '1e8a3794' }
]

FIXTURES.forEach(function (f) {
  t('二维码矩阵与标准库一致：' + f.text, function () {
    const qr = qrcode.encode(f.text)
    assert.strictEqual(qr.version, f.version)
    assert.strictEqual(qr.mask, f.mask)
    assert.strictEqual(qr.size, f.size)
    assert.strictEqual(fingerprint(qr), f.hash)
  })
})

t('中文载荷可编码', function () {
  const qr = qrcode.encode('南麻起手雷 839201')
  assert.ok(qr.size >= 21)
})

t('超长内容抛出明确错误', function () {
  let threw = false
  try {
    qrcode.encode(new Array(300).join('a'))
  } catch (e) {
    threw = true
    assert.ok(/过长/.test(e.message))
  }
  assert.ok(threw, '应该抛错')
})

;(async function run() {
  for (let i = 0; i < queue.length; i++) {
    const item = queue[i]
    try {
      await item.fn()
      passed++
      console.log('  OK  ' + item.name)
    } catch (e) {
      failures.push(item.name + ' :: ' + e.message)
      console.log('  FAIL  ' + item.name + '\n        ' + e.message)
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
})()
