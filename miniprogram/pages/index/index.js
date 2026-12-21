const api = require('../../utils/api.js')
const presenter = require('../../utils/presenter.js')
const qrdraw = require('../../utils/qrdraw.js')
const poll = require('../../utils/poll.js')
const ui = require('../../utils/ui.js')
const nav = require('../../utils/nav.js').navMetrics()
const C = require('../../utils/constants.js')

const toast = ui.toast

function defaultRoomName() {
  const d = new Date()
  return d.getMonth() + 1 + '月' + d.getDate() + '日牌局'
}

Page({
  data: {
    statusBarHeight: nav.statusBar,
    navHeight: nav.navHeight,
    code: '',
    playing: [],
    joining: false,
    /* 列表拉不到时给一句实话，别显示成「还没有牌桌」 */
    roomsFail: false,

    loggedOut: false,

    // 建房弹窗：step = name（起名）→ invite（房号 + 二维码 + 转发）
    createShow: false,
    step: 'name',
    roomName: '',
    creating: false,
    created: { code: '', name: '' },
    invite: { fileID: '', src: '', qrFail: false }
  },

  onLoad: function (options) {
    // 扫小程序码进来：scene = "c%3D839201"；分享卡片直接带 code
    const o = options || {}
    const fromScene = api.sceneCode(o.scene)
    if (fromScene) this.pendingCode = fromScene
    const shared = api.parseCode(o.code)
    if (shared) this.pendingCode = shared
    this._listVer = api.listVersion()
  },

  onShow: function () {
    const tb = typeof this.getTabBar === 'function' ? this.getTabBar() : null
    if (tb) tb.setData({ selected: 0 })
    // 热启动扫码：App.onShow 已经把房号存进 globalData，这里接过来
    const g = getApp()
    if (g && g.globalData && g.globalData.pendingCode) {
      this.pendingCode = g.globalData.pendingCode
      g.globalData.pendingCode = ''
    }
    const that = this
    // 云端状态只用于「探测结果和上次不一样就强制重拉」，页面上不显示，不必进 data
    this._cloud = api.cloudMode()
    this.applyUser()
    // 登录是静默的：不弹授权框，回来后直接把云端昵称头像铺上
    api.login().then(function () { that.applyUser() }).catch(function () {})

    // 记分 / 结束 / 建房 / 删除都会让列表版本 +1：版本变了说明手上这份过期了
    const ver = api.listVersion()
    const stale = ver !== this._listVer
    this._listVer = ver

    // 热启动：一分钟内折回来且已有数据，先用内存里的，不再闪一下缓存
    const warm = !!(this._rooms && this._rooms.length && this._loadedAt && Date.now() - this._loadedAt < C.TTL.WARM)

    if (!warm) {
      // 冷启动：先用本地缓存出界面（0 等待），网络结果回来再覆盖
      const cached = api.listCached('all')
      if (cached.length) this.applyRooms(cached)
    }
    // 过期就强制重拉（刚结束的房必须立刻从「进行中」消失），否则后台静默对齐
    if (!warm || stale) this.loadRooms({ force: stale })

    // 页面在前台时每隔一会儿对一次列表：别人结束了房间，这边也能自动跟上
    this.startRoomsPoll()

    // 云端如果刚恢复，列表当场换成云端数据，不用用户手动刷新
    api.retryCloud().then(function (ok) {
      if (!!ok === that._cloud) return
      that._cloud = !!ok
      that.loadRooms({ force: true })
    }).catch(function () {})

    if (this.pendingCode) {
      const code = this.pendingCode
      this.pendingCode = ''
      this.joinByCode(code)
    }
  },

  /**
   * 页面在前台时每 15 秒对一次列表。
   * 别人结束 / 新建了房间，这边不用退出重进也能跟上；页面隐藏就停掉，不白耗流量。
   */
  startRoomsPoll: function () {
    this.stopRoomsPoll()
    const that = this
    this.roomsPoll = poll.every(15000, function () {
      if (that.data.creating || that.data.joining || that.data.createShow) return
      that.loadRooms()
    })
  },

  stopRoomsPoll: function () {
    if (!this.roomsPoll) return
    poll.stop(this.roomsPoll)
    this.roomsPoll = null
  },

  onHide: function () { this.stopRoomsPoll() },
  onUnload: function () { this.stopRoomsPoll() },

  /** 首页不再展示资料入口，只保留「未登录」提示卡 */
  applyUser: function () {
    const out = api.loggedOut()
    if (out) this.setData({ loggedOut: true, playing: [] })
    else if (this.data.loggedOut) this.setData({ loggedOut: false })
  },

  /** 已退出登录时，建房 / 进房前先补一次登录（openid 免密，一步到位） */
  ensureLogin: function () {
    if (!api.loggedOut()) return Promise.resolve(true)
    const that = this
    return api.login({ force: true }).then(function (r) {
      const ok = !!(r && r.ok && !r.loggedOut)
      that.applyUser()
      return ok
    })
  },

  /** 只把「进行中」的牌桌铺到首页，最多一屏 */
  applyRooms: function (rooms) {
    // 首屏打点：只记第一次出内容（缓存或网络都算），用来判断冷启动到底多慢
    if (!this._paintLogged) {
      this._paintLogged = true
      const app = getApp()
      const launchedAt = (app && app.globalData && app.globalData.launchedAt) || 0
      if (launchedAt) console.log('[perf] 首屏 ' + (Date.now() - launchedAt) + 'ms')
    }
    const playing = (rooms || [])
      .map(presenter.roomCard)
      .filter(function (r) { return r.status === 'playing' })
      .slice(0, 20)
    // 定时对齐时内容没变就别 setData：避免每 15 秒无谓重渲染（卡片会闪）
    const sig = playing
      .map(function (r) { return r.code + ':' + r.roundNo + ':' + r.myText + ':' + r.time })
      .join('|')
    if (sig === this._roomsSig) return
    this._roomsSig = sig
    this.setData({ playing: playing })
  },

  loadRooms: function (options) {
    const o = options || {}
    const that = this
    return api
      .listRooms(o.force ? { force: true } : undefined)
      .then(function (rooms) {
        that._rooms = rooms || []
        that._loadedAt = Date.now()
        that.applyRooms(that._rooms)
        if (that.data.roomsFail) that.setData({ roomsFail: false })
        return that._rooms
      })
      .catch(function () {
        // 失败了保留缓存 / 内存里的内容，不要把界面清空成空白
        if (!that._rooms || !that._rooms.length) that.applyRooms([])
        that.setData({ roomsFail: true })
        return that._rooms || []
      })
  },

  /* ---------------- 建桌 ---------------- */
  onCreateTap: function () {
    const that = this
    if (!api.loggedOut()) return this.openCreate()
    this.ensureLogin().then(function (ok) {
      if (!ok) return toast('登录失败，请稍后再试')
      that.openCreate()
    })
  },

  openCreate: function () {
    this.setData({
      createShow: true,
      step: 'name',
      roomName: defaultRoomName(),
      creating: false,
      created: { code: '', name: '' },
      invite: { fileID: '', src: '', qrFail: false }
    })
  },

  onNameInput: function (e) {
    this.setData({ roomName: String(e.detail.value || '').slice(0, 16) })
  },

  onNameClear: function () {
    this.setData({ roomName: '' })
  },

  /** 第一步确认：房间在云端建好，其他人此刻就能扫码 / 转发进来 */
  onCreateConfirm: function () {
    if (this.data.creating) return
    const name = String(this.data.roomName || '').trim() || defaultRoomName()
    const that = this
    this.setData({ creating: true })
    ui.busy('建房中', function () { return api.createRoom(null, name) })
      .then(function (room) {
        that.setData({
          creating: false,
          step: 'invite',
          created: { code: room.code, name: room.name || name },
          invite: { fileID: '', src: '', qrFail: false }
        })
        that.loadRooms()
        qrdraw.prewarm(room.code)
        qrdraw.loadInvite(that, room.code)
      })
      .catch(function (err) {
        that.setData({ creating: false })
        wx.showModal({ title: '创建失败', content: err.message || '请稍后再试', showCancel: false })
      })
  },

  /* ---------------- 邀请 ---------------- */
  inviteCode: function () {
    return this.data.created.code
  },

  onQrError: qrdraw.onError,
  onQrRetry: qrdraw.onRetry,

  onCopyCode: function () {
    ui.copy(this.data.created.code, '房号已复制')
  },

  onEnterRoom: function () {
    const code = this.data.created.code
    if (!code) return
    this.setData({ createShow: false, created: { code: '', name: '' } })
    ui.go('/pages/room/room?code=' + code)
  },

  onCloseCreate: function () {
    if (this.data.creating) return
    const wasInvite = this.data.step === 'invite'
    // 清掉 created：否则首页右上角「转发」会一直分享上一桌
    this.setData({ createShow: false, created: { code: '', name: '' } })
    if (wasInvite) this.loadRooms()
  },

  /* ---------------- 加入 ---------------- */
  onCodeInput: function (e) {
    this.setData({ code: e.detail.value.replace(/\D/g, '').slice(0, 6) })
  },

  onJoin: function () {
    const code = String(this.data.code || '').trim()
    if (code.length !== 6) return toast('请输入 6 位房号')
    this.joinByCode(code)
  },

  joinByCode: function (code) {
    if (this.data.joining) return
    const that = this
    if (!api.loggedOut()) return this.doJoin(code)
    this.ensureLogin().then(function (ok) {
      if (!ok) return toast('请先微信一键登录')
      that.doJoin(code)
    })
  },

  doJoin: function (code) {
    const that = this
    this.setData({ joining: true })
    return ui.busy('进桌中', function () { return api.joinRoom(code) })
      .then(function (room) {
        that.setData({ joining: false, code: '' })
        ui.go('/pages/room/room?code=' + room.code)
      })
      .catch(function (err) {
        that.setData({ joining: false })
        wx.showModal({ title: '加入失败', content: err.message || '请核对房号', showCancel: false })
      })
  },

  /** 扫一扫：小程序码 / 二维码 / 纯房号都能识别 */
  onScan: function () {
    const that = this
    wx.scanCode({
      scanType: ['qrCode', 'barCode'],
      success: function (res) {
        const code = api.parseCode(res.result || res.path || '')
        if (!code) return toast('没识别到房号')
        that.joinByCode(code)
      },
      fail: function () {}
    })
  },

  onRoomTap: function (e) {
    ui.go('/pages/room/room?code=' + e.currentTarget.dataset.code)
  },

  goHistory: function () {
    wx.switchTab({ url: '/pages/history/history' })
  },

  goMine: function () {
    wx.switchTab({ url: '/pages/mine/mine' })
  },

  noop: function () {},

  onShareAppMessage: function () {
    const room = this.data.created
    if (room && room.code) {
      return {
        title: '南麻起手雷计分 · ' + (room.name || '牌局') + '，等你入座',
        path: '/pages/room/room?code=' + room.code
      }
    }
    return { title: '南麻起手雷计分', path: '/pages/index/index' }
  }
})
