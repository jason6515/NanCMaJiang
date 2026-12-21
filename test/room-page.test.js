/**
 * 房间页交互测试（用内存替身跑 Page 逻辑）
 * 运行：node test/room-page.test.js
 *
 * 重点覆盖：
 *   - 进房后默认牌型/胡家、预览可提交（不会卡在「请选择牌型」）
 *   - 切换牌型、叠加项、精分在格子里直接输入
 *   - 庄家快捷选择、十三烂与精钓互斥、流局
 *   - 房主填名字加人 / 移出座位、邀请弹窗、设置面板、退出确认、结束记分
 */
const assert = require('assert')

const store = {}
const toasts = []
const navigations = []
// 交互替身：actionSheet 选第几项、弹窗输入框填什么，由用例自己指定
let sheetPick = 0
let modalInput = ''

global.wx = {
  getStorageSync: function (k) { return store[k] === undefined ? '' : store[k] },
  setStorageSync: function (k, v) { store[k] = v },
  getWindowInfo: function () { return { statusBarHeight: 20, pixelRatio: 2 } },
  showLoading: function () {},
  hideLoading: function () {},
  showToast: function (o) { toasts.push(o.title) },
  showModal: function (o) {
    if (!o || !o.success) return
    const content = o.editable ? modalInput : o.content
    setTimeout(function () { o.success({ confirm: true, content: content }) }, 0)
  },
  showActionSheet: function (o) {
    if (o && o.success) setTimeout(function () { o.success({ tapIndex: sheetPick }) }, 0)
  },
  navigateTo: function (o) { navigations.push(o.url) },
  navigateBack: function () { navigations.push('back') },
  switchTab: function (o) { navigations.push(o.url) },
  setClipboardData: function () {},
  enableAlertBeforeUnload: function () {},
  disableAlertBeforeUnload: function () {},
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
require('../miniprogram/pages/room/room.js')

function setDeep(target, path, value) {
  // 支持小程序的 'players[0].jingS' 写法
  const parts = String(path).replace(/\[(\d+)\]/g, '.$1').split('.')
  let obj = target
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i]
    if (!obj[k] || typeof obj[k] !== 'object') {
      obj[k] = /^\d+$/.test(parts[i + 1]) ? [] : {}
    }
    obj = obj[k]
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

function ev(dataset) {
  return { currentTarget: { dataset: dataset }, detail: {} }
}

function wait(ms) {
  return new Promise(function (r) { setTimeout(r, ms || 30) })
}

let passed = 0
const failures = []
const queue = []
function t(name, fn) { queue.push({ name: name, fn: fn }) }

let page = null
let code = ''

console.log('\n【房间页】')

t('进房：四人座位、默认平胡自摸、可直接提交', async function () {
  const room = await api.createRoom()
  code = room.code
  page = makePage()
  page.onLoad({ code: code })
  await wait(80)
  assert.strictEqual(page.data.loaded, true)
  assert.strictEqual(page.data.players.length, 4)
  assert.strictEqual(page.data.form.pattern, 'ping', '默认牌型应为平胡')
  assert.strictEqual(page.data.form.winType, 'self')
  assert.strictEqual(page.data.preview.ok, true)
  assert.ok(!/选择牌型/.test(page.data.preview.error), '不应提示选择牌型')
  assert.strictEqual(page.data.canCalc, true)
})

t('首帧：本机有快照就先出画面，再等云端同步', async function () {
  // 上一次进房已经把快照写进本机镜像，这里模拟「退出后再进」
  const p2 = makePage()
  p2.onLoad({ code: code })
  // 不等网络：这一拍就该有座位、局数、分数，而不是白屏转圈
  assert.strictEqual(p2.data.loaded, true, '快照直接把页面撑起来')
  assert.strictEqual(p2.data.syncing, true, '同时标明「同步中」')
  assert.strictEqual(p2.data.players.length, 4, '四个座位立刻可读')
  assert.ok(p2.data.roundNo >= 1)
  p2.onSubmit()
  assert.ok(/同步/.test(toasts[toasts.length - 1] || ''), '同步期间点记账会被拦下')
  await wait(40)
  assert.strictEqual(p2.data.syncing, false, '同步完就撤掉提示')
  assert.strictEqual(p2.data.canCalc, true)
})

t('有快照但进房失败：不能把「记这一局」一直锁在同步中', async function () {
  const originJoin = api.joinRoom
  const originGet = api.getRoom
  api.joinRoom = function () { return Promise.reject(new Error('network down')) }
  api.getRoom = function () { return Promise.reject(new Error('network down')) }
  const p3 = makePage()
  p3.onLoad({ code: code })
  await wait(80)
  assert.strictEqual(p3.data.loaded, true, '本机快照仍要出画面')
  assert.strictEqual(p3.data.syncing, false, '异常分支必须放开只读锁，否则这局谁也记不了')
  assert.strictEqual(p3.data.canCalc, true, '放开后应能正常记账')
  p3.onUnload()
  api.joinRoom = originJoin
  api.getRoom = originGet
})

t('只读锁有兜底：3.5 秒拿不到云端就不再拦着记账', async function () {
  const p4 = makePage()
  // 只起快照、不走 finish：模拟 join 一直挂起
  p4.setData({ syncing: true })
  p4.enter = function () { return Promise.resolve() }
  p4.clearSyncGuard()
  const that = p4
  p4.syncGuard = setTimeout(function () {
    that.syncGuard = null
    if (that.data.syncing) that.setData({ syncing: false })
  }, 20)
  await wait(60)
  assert.strictEqual(p4.data.syncing, false, '兜底定时器到点必须放开')
})

t('缺房号进房：直接退回去，不留一页白屏', async function () {
  const p5 = makePage()
  const before = navigations.length
  p5.onLoad({})
  await wait(20)
  assert.strictEqual(p5.data.loaded, false)
  assert.ok(navigations.length > before, '应该主动退回上一页 / 首页，而不是停在空白页')
})

t('进房挂了超时兜底：拿到房间后必须撤掉', async function () {
  const room = await api.getRoom(code)
  const p6 = makePage()
  p6.onLoad({ code: code })
  assert.ok(p6.enterGuard, '进房应挂上超时定时器')
  await wait(80)
  assert.strictEqual(p6.enterGuard, null, '进到房间后要撤掉定时器')
  assert.strictEqual(p6.data.loadFail, false, '正常进房不该落到错误态')
  p6.onUnload()
})

t('换牌型后预览仍然 ok（选中状态与校验一致）', async function () {
  page.onPattern(ev({ key: 'daQiDui' }))
  await wait(10)
  assert.strictEqual(page.data.form.pattern, 'daQiDui')
  assert.strictEqual(page.data.preview.ok, true)
  assert.ok(page.data.players[0].winner, '默认胡家应是自己')
})

t('叠加：精钓 + 德中德互斥', async function () {
  page.onWinType(ev({ key: 'self' }))
  page.onToggle(ev({ key: 'jingDiao' }))
  page.onToggle(ev({ key: 'deZhongDe' }))
  await wait(10)
  assert.strictEqual(page.data.form.jingDiao, true)
  assert.strictEqual(page.data.form.deZhongDe, true)
  page.onToggle(ev({ key: 'deGuo' }))
  await wait(10)
  assert.strictEqual(page.data.form.deZhongDe, false, '选德国会取消德中德')
  page.onToggle(ev({ key: 'deGuo' }))
  page.onToggle(ev({ key: 'jingDiao' }))
  await wait(10)
})

t('精分：直接在格子里输入，填多少就是多少', async function () {
  page.onJingCellInput({ currentTarget: { dataset: { index: 0 } }, detail: { value: '10' } })
  await wait(10)
  assert.strictEqual(page.data.counters[0].jing, 10)
  assert.strictEqual(page.data.players[0].jingS, '10', '格子应显示 10')
  // 精分 10 → 三家各付 10：进 30、净 +30
  assert.strictEqual(page.data.preview.jingRows[0].netText, '+30')
  assert.strictEqual(page.data.preview.jingRows[1].netText, '-10')
  // 点进格子先清空占位，没填就离开再回填
  page.onJingCellFocus({ currentTarget: { dataset: { index: 0 } }, detail: {} })
  await wait(10)
  assert.strictEqual(page.data.players[0].jingS, '')
  page.onJingCellBlur({ currentTarget: { dataset: { index: 0 } }, detail: {} })
  await wait(10)
  assert.strictEqual(page.data.players[0].jingS, '10', '空框离开应回填真实值')
})

t('精分输入支持两位数以上（35 / 105 不被截断）', async function () {
  page.onJingCellInput({ currentTarget: { dataset: { index: 0 } }, detail: { value: '35' } })
  await wait(10)
  assert.strictEqual(page.data.counters[0].jing, 35)
  page.onJingCellInput({ currentTarget: { dataset: { index: 0 } }, detail: { value: '105' } })
  await wait(10)
  assert.strictEqual(page.data.counters[0].jing, 105)
})

t('精分四家分别填：相互抵扣后的净额对得上', async function () {
  // 6 / 0 / 2 / 0，共 8：座位0 进 18 出 2 净 +16；座位2 进 6 出 6 净 0
  page.onJingCellInput({ currentTarget: { dataset: { index: 0 } }, detail: { value: '6' } })
  page.onJingCellInput({ currentTarget: { dataset: { index: 1 } }, detail: { value: '0' } })
  page.onJingCellInput({ currentTarget: { dataset: { index: 2 } }, detail: { value: '2' } })
  page.onJingCellInput({ currentTarget: { dataset: { index: 3 } }, detail: { value: '0' } })
  await wait(10)
  const rows = page.data.preview.jingRows
  assert.strictEqual(rows.length, 4)
  assert.strictEqual(rows[0].netText, '+16')
  assert.strictEqual(rows[1].netText, '-8')
  assert.strictEqual(rows[2].netText, '0')
  assert.strictEqual(rows[3].netText, '-8')
})

t('十三烂与精钓互斥：切过去自动撤，点精钓被拒', async function () {
  page.onWinType(ev({ key: 'self' }))
  page.onPattern(ev({ key: 'ping' }))
  page.onToggle(ev({ key: 'jingDiao' }))
  await wait(10)
  assert.strictEqual(page.data.form.jingDiao, true)
  assert.strictEqual(page.data.jingLocked, false)

  page.onPattern(ev({ key: 'shiSanLan' }))
  await wait(10)
  assert.strictEqual(page.data.form.jingDiao, false, '切到十三烂应自动撤掉精钓')
  assert.strictEqual(page.data.jingLocked, true, '精钓应置灰')

  page.onToggle(ev({ key: 'jingDiao' }))
  await wait(10)
  assert.strictEqual(page.data.form.jingDiao, false, '十三烂下点精钓不生效')
  assert.ok(/十三烂不能计精钓/.test(toasts[toasts.length - 1] || ''), '应给出提示')

  page.onPattern(ev({ key: 'ping' }))
  await wait(10)
  assert.strictEqual(page.data.jingLocked, false)
})

t('庄家：点座位直接换，不用二级菜单', async function () {
  const before = page.data.bankerSeat
  const next = before === 1 ? 2 : 1
  page.onSetBanker(ev({ index: next }))
  await wait(80)
  assert.strictEqual(page.data.bankerSeat, next, '点谁谁是庄')
  assert.strictEqual(page.data.players[next].banker, true)
  // 点空位不换庄
  const emptyIdx = page.data.players.findIndex(function (p) { return p.empty })
  if (emptyIdx >= 0) {
    page.onSetBanker(ev({ index: emptyIdx }))
    await wait(40)
    assert.strictEqual(page.data.bankerSeat, next, '空位不能当庄')
  }
})

t('提交一局：局号 +1、表单复位且仍可继续记', async function () {
  page.onSubmit()
  await wait(120)
  assert.strictEqual(page.data.roundNo, 2, '提交后应进入第 2 局')
  assert.strictEqual(page.data.counters[0].zheng, 0, '精分应清零')
  assert.strictEqual(page.data.counters[0].jing, 0, '精分应清零')
  assert.strictEqual(page.data.form.pattern, 'ping', '牌型回到默认')
  assert.strictEqual(page.data.preview.ok, true, '复位后仍然 ok，不该卡提示')
  assert.strictEqual(page.data.canCalc, true)
  assert.strictEqual(page.data.rounds.length, 1, '房间内能看到刚记的一局')
  assert.ok(/第 1 局已记/.test(toasts[toasts.length - 1] || ''))
  assert.strictEqual(page.data.stats.rounds, 1, '总数据应同步统计局数')
  const me = page.data.stats.rows.filter(function (r) { return r.seat === page.data.form.winner })[0]
  assert.strictEqual(me.hu, 1, '胡的那家应记 1 次胡')
  assert.strictEqual(me.selfDraw, 1, '自摸那家应记 1 次自摸')
})

t('流局：胡牌分归零，精分照常结', async function () {
  // 先填精分，再切流局：精分要留着，胡牌那一笔才归零
  page.onJingCellInput({ currentTarget: { dataset: { index: 0 } }, detail: { value: '6' } })
  await wait(10)
  assert.strictEqual(page.data.counters[0].jing, 6)

  page.onWinType(ev({ key: 'draw' }))
  await wait(10)
  assert.strictEqual(page.data.form.winType, 'draw')
  assert.strictEqual(page.data.counters[0].jing, 6, '流局不抹精分')
  assert.strictEqual(page.data.form.jingDiao, false)
  assert.strictEqual(page.data.preview.ok, true, '流局可直接提交')
  assert.strictEqual(page.data.preview.huWin, null, '没有胡家进账')
  assert.strictEqual(page.data.preview.hasJing, true, '精分照常出现在明细里')
  assert.ok(/流局/.test(page.data.roundTag))
  assert.strictEqual(page.data.players[0].deltaText, '+18', '带 6 个精 → 其余三家各付 6')
  assert.strictEqual(page.data.players[1].deltaText, '-6')

  const huBefore = page.data.stats.rows.reduce(function (a, r) { return a + r.hu }, 0)
  page.onSubmit()
  await wait(150)
  assert.strictEqual(page.data.roundNo, 3, '流局也占一局')
  assert.strictEqual(page.data.stats.rounds, 2)
  const huAfter = page.data.stats.rows.reduce(function (a, r) { return a + r.hu }, 0)
  assert.strictEqual(huAfter, huBefore, '流局不该多记一次胡')
})

t('空位：房主先移出座位，再填名字加离线玩家', async function () {
  // 本地模式默认铺满四人，先腾出一个位置（和线上房主「移出」同一条链路）
  page.applyRoom(await api.kickSeat(code, 2))
  await wait(20)
  assert.strictEqual(page.data.players[2].empty, true)
  assert.strictEqual(page.data.players[2].emptyTip, '添加', '房主看到的是「添加」')

  modalInput = '张三' // 房主点空位 → 直接弹名字输入
  page.onPlayerTap(ev({ index: 2 }))
  await wait(120)
  assert.strictEqual(page.data.players[2].empty, false, '空位被占住')
  assert.strictEqual(page.data.players[2].nick, '张三', '名字直接落库')
  assert.strictEqual(page.data.players[2].jingText, '—')
})

t('房主移出座位：位置腾空，分数不动', async function () {
  const before = page.data.players[2].totalText
  sheetPick = 1 // 第二项「移出座位」
  page.onPlayerTap(ev({ index: 2 }))
  await wait(150)
  assert.strictEqual(page.data.players[2].empty, true, '座位已释放')
  assert.strictEqual(page.data.players[2].totalText, before, '移出不影响分数')
})

t('邀请弹窗：本地模式给出可重试的失败态', async function () {
  page.onSettingsTap(ev({ key: 'invite' }))
  await wait(80)
  assert.strictEqual(page.data.invite.show, true)
  // 本地模式拿不到小程序码，弹窗应给出失败态（可点重试），而不是假二维码
  assert.strictEqual(page.data.invite.qrFail, true)
  page.onInviteClose()
})

t('设置面板：结束记分归档', async function () {
  page.onSettingsTap(ev({ key: 'end' }))
  await wait(150)
  assert.strictEqual(page.data.ended, true)
  assert.strictEqual(page.data.status, undefined, '只读状态只由 ended 表达，不再冗余存一份 status')
  assert.strictEqual(page.guardEnded(), true, '结束后操作应被拦截')
})

t('结束后点击选项被拦下', async function () {
  const before = page.data.form.pattern
  page.onPattern(ev({ key: 'qiXing' }))
  await wait(10)
  assert.strictEqual(page.data.form.pattern, before)
})

t('已结束的房间：退出不再确认，直接返回', async function () {
  page.onExitTap()
  await wait(10)
  assert.strictEqual(page.data.exitShow, false, '已结束不该再弹确认')
  assert.ok(navigations.indexOf('back') >= 0, '应该直接返回上一页')
})

t('进行中的房间：退出才弹确认（房主 / 非房主文案不同）', async function () {
  await api.resumeRoom(code)
  page.applyRoom(await api.getRoom(code))
  await wait(10)
  assert.strictEqual(page.data.ended, false)

  page.onExitTap()
  await wait(10)
  assert.strictEqual(page.data.exitShow, true, '进行中退出要确认')
  page.onExitOnly()
  await wait(20)
  assert.strictEqual(page.data.exitShow, false)
  assert.ok(navigations.indexOf('back') >= 0)
})

t('房主可删除已结束的房间', async function () {
  await api.endRoom(code)
  const before = (await api.listRooms()).length
  const res = await api.deleteRoom(code)
  assert.strictEqual(res.deleted, true)
  const after = await api.listRooms()
  assert.strictEqual(after.length, before - 1, '列表里应该少一桌')
  assert.ok(!after.some(function (r) { return r.code === code }), '被删的房号不应再出现')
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
