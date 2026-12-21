const api = require('../../utils/api.js')
const scoring = require('../../utils/scoring.js')
const ops = require('../../utils/roomOps.js')
const sync = require('../../utils/sync.js')
const presenter = require('../../utils/presenter.js')
const qrdraw = require('../../utils/qrdraw.js')
const calcMixin = require('../../utils/calcMixin.js')
const stats = require('../../utils/stats.js')
const ui = require('../../utils/ui.js')

const toast = ui.toast
const fail = ui.fail
const busy = ui.busy

/**
 * setData 体积守卫（只在开发版生效，正式版零开销）。
 *
 * 现在流水只渲染最近 3 局、总数据是 4 行聚合，正常都在 10KB 以内。
 * 一旦有人把「全部流水塞进 data」，这里会先在 Console 提醒 ——
 * 那是白屏和卡顿最主要的成因，等真机反馈就太晚了。
 */
let devEnv = null

function guardSetData(patch) {
  try {
    if (devEnv === null) {
      const info = wx.getAccountInfoSync && wx.getAccountInfoSync()
      devEnv = !!(info && info.miniProgram && info.miniProgram.envVersion !== 'release')
    }
    if (!devEnv) return
    const kb = Math.round(JSON.stringify(patch).length / 1024)
    if (kb >= 100) console.warn('[perf] setData 过大 ' + kb + 'KB：' + Object.keys(patch).join(','))
  } catch (e) {}
}

const nav = require('../../utils/nav.js').navMetrics()

Page(calcMixin.createPage({
  data: {
    statusBarHeight: nav.statusBar,
    navHeight: nav.navHeight,
    rightInset: nav.rightInset,
    loaded: false,
    code: '',
    name: '',
    navTitle: '',
    roundNo: 1,
    ended: false,
    bankerSeat: 0,
    permOwner: false,
    permText: '全员可操作',
    isOwner: false,
    spectator: false,
    submitting: false,
    syncing: false,

    rounds: [],
    roundTotal: 0,
    stats: { rounds: 0, has: false, rows: [] },

    settingsShow: false,
    exitShow: false,
    invite: { show: false, fileID: '', src: '', qrFail: false },

    /* 进房失败 / 超时：正常加载不出来就切错误态，绝不停在转圈上 */
    loadFail: false,
    loadErr: ''
  },

  onLoad: function (options) {
    const code = options && options.code
    if (!code) {
      // 分享卡片点进来却没带房号：直接回首页，别留一页白屏
      toast('缺少房号，先回首页')
      this.leavePage()
      return
    }
    this.setData({ code: String(code) })
    // 一进房就预取小程序码：和进房请求几乎同时开始，用户点「邀请」时多半已经好了。
    // 让 join 先发 600ms，避免两个云函数调用同时冷启动反而把进房拖慢。
    const qrCode = String(code)
    this.qrPrewarm = setTimeout(function () { qrdraw.prewarm(qrCode) }, 600)
    this.enterGuarded(String(code))
  },

  onShow: function () {
    if (!this.data.loaded || this.entering) return
    this.refresh()
    this.startSync()
  },

  onHide: function () { this.stopSync() },
  onUnload: function () {
    this.stopSync()
    if (this.qrPrewarm) { clearTimeout(this.qrPrewarm); this.qrPrewarm = null }
    this.clearSyncGuard()
    this.clearEnterGuard()
    this.disableBackAlert()
  },

  /* ---------------- 算分器取值 ---------------- */
  calcSeats: function () {
    return (this.room && this.room.seats) || [null, null, null, null]
  },

  calcTotals: function () {
    return (this.room && this.room.totals) || [0, 0, 0, 0]
  },

  guardEnded: function () {
    if (!this.data.ended) return false
    toast('本房已结束记分')
    return true
  },

  /* ---------------- 进房 / 同步 ---------------- */
  enter: function (code) {
    const that = this
    /**
     * 兜底：8 秒还没进到房间（云函数超时、弱网、被平台限流）就切错误态。
     * 停在「正在进入房间」的转圈上是平台检测里最典型的「加载异常 / 白屏」。
     */
    this.clearEnterGuard()
    this.enterGuard = setTimeout(function () {
      that.enterGuard = null
      if (that.data.loaded) return
      that.entering = false
      that.setData({
        loadFail: true,
        loadErr: '没连上云端，检查网络后再试一次',
        syncing: false
      })
    }, 8000)
    /**
     * 首帧：本机有这房的快照就先画出来（分数、座位、流水都在），
     * 再等云端整房回来覆盖。没快照才走全屏 loading。
     */
    const hit = api.cachedRoom(code)
    if (hit) {
      this.entering = true
      this.setData({ syncing: true })
      this.applyRoom(hit)
      /**
       * 快照只是先出画面，不能让它把「记这一局」长期锁灰：
       * app.js 的云探测 / join 偶尔会挂很久，watch 首帧也不一定马上到。
       * 3.5 秒还没拿到云端整房就先放开只读，数据有 updatedAt 单调性保护，
       * 晚到的旧包会被丢弃，晚到的新包仍会覆盖上屏。
       */
      this.clearSyncGuard()
      this.syncGuard = setTimeout(function () {
        that.syncGuard = null
        if (that.data.syncing) that.setData({ syncing: false })
      }, 3500)
    }

    const run = function () {
      const work = function () {
        // 房主进自己的房、或房间已满时 join 会失败，退回直接读取（满员仍可观战）
        return api.joinRoom(code).catch(function (err) {
          return api.getRoom(code).then(function (room) {
            if (/已满/.test((err && err.message) || '')) {
              setTimeout(function () {
                toast('房间已满，先观战；房主移出一位后点空位即可入座')
              }, 500)
            }
            return room
          })
        })
      }
      // 已经用快照占了屏，就不再盖一层全屏 loading
      return hit ? work() : busy('进入房间', work)
    }

    const finish = function (room) {
      that.entering = false
      that.clearEnterGuard()
      that.clearSyncGuard()
      that.setData({ syncing: false, loadFail: false, loadErr: '' })
      that.applyRoom(room)
      that.startSync()
    }

    return run()
      .then(finish)
      .catch(function (err) {
        that.entering = false
        that.clearEnterGuard()
        that.clearSyncGuard()
        // 本机有快照：分数已经在屏幕上了，别因为一次网络失败把人踢回首页。
        // 挂上同步通道，watch / 轮询恢复后自动把最新数据补回来。
        if (hit) {
          // 一定要把只读锁放开：轮询模式下版本没变就不会推送，
          // 一直灰着「同步中…」等于这局谁也记不了。
          that.setData({ syncing: false })
          toast('网络不稳，先显示本机记录，网络恢复后自动同步')
          that.startSync()
          return
        }
        wx.showModal({
          title: '进入失败',
          content: err.message || '房间不存在',
          showCancel: false,
          success: function () { that.leavePage() }
        })
      })
  },

  /** 扫码 / 分享卡片进来时可能还没登录：先静默补一次再进房 */
  enterGuarded: function (code) {
    const that = this
    if (!api.loggedOut()) return this.enter(code)
    api.login({ force: true }).then(function (r) {
      if (!r || r.loggedOut) {
        wx.showModal({
          title: '请先登录',
          content: '登录后才能加入牌桌，去「我的」点微信一键登录。',
          showCancel: false,
          success: function () { that.leavePage() }
        })
        return
      }
      that.enter(code)
    })
  },

  /** 撤掉进房时的只读兜底定时器（拿到数据、失败、退出页面都要撤） */
  clearSyncGuard: function () {
    if (this.syncGuard) {
      clearTimeout(this.syncGuard)
      this.syncGuard = null
    }
  },

  /** 撤掉「进房超时」定时器 */
  clearEnterGuard: function () {
    if (this.enterGuard) {
      clearTimeout(this.enterGuard)
      this.enterGuard = null
    }
  },

  /** 错误态「重试」：清掉失败标记，重新走一次进房 */
  onRetryEnter: function () {
    if (!this.data.code) return this.leavePage()
    this.setData({ loadFail: false, loadErr: '' })
    this.enterGuarded(this.data.code)
  },

  startSync: function () {
    this.stopSync()
    const that = this
    this.syncer = sync.watchRoom(this.data.code, function (room) {
      // 任何一次推送都说明云端通了：撤掉「同步中…」的锁
      that.clearSyncGuard()
      if (that.data.syncing) that.setData({ syncing: false })
      that.applyRoom(room)
    })
  },

  stopSync: function () {
    if (this.syncer) {
      this.syncer.stop()
      this.syncer = null
    }
  },

  refresh: function () {
    const that = this
    api.getRoom(this.data.code).then(function (room) {
      // 切回前台时 watch 可能已推来更新的数据，别让这次更早发出的查询把分数打回去
      const cur = that.room
      if (cur && room && Number(room.updatedAt) &&
          Number(room.updatedAt) < Number(cur.updatedAt || 0)) return
      that.applyRoom(room)
    }).catch(function () {})
  },

  applyRoom: function (room) {
    if (!room) return
    const first = !this.room
    this.room = room
    if (room._you) {
      this.mySeat = room._you.seat
      this.isOwner = room._you.isOwner
    }
    const rules = scoring.mergeRules(room.ruleConfig || this.data.rules)
    const ended = room.status === ops.STATUS.ENDED
    const onlyOwner = room.permission === ops.PERM.OWNER
    const patch = {
      loaded: true,
      code: room.code,
      name: room.name || '',
      navTitle: room.name || '房号 ' + room.code,
      roundNo: room.roundNo || 1,
      ended: ended,
      bankerSeat: room.bankerSeat || 0,
      permOwner: onlyOwner,
      permText: onlyOwner ? '仅房主可操作' : '全员可操作',
      isOwner: !!this.isOwner,
      // 云端房间满了还进来的人没有座位：只能看，不能记
      spectator: !ended && api.cloudMode() && this.mySeat < 0,
      rules: rules,
      rulesSummary: scoring.summarizeRules(rules),
      roundTotal: (room.moves || []).filter(function (m) { return m.type === 'score' && !m.undone }).length,
      stats: stats.roomStats(room)
    }

    // 首次进房：默认把胡家设成自己，减少一次点击
    if (first && this.mySeat >= 0 && this.data.form.winner !== this.mySeat) {
      patch['form.winner'] = this.mySeat
    }
    guardSetData(patch)
    this.setData(patch)
    // 房间里状态翻转（别人结束 / 房主重新开始）时，让首页、历史的列表跟着失效：
    // 退回列表页会强制重拉，不用等 15 秒那一次对齐
    if (typeof this._endedSeen === 'boolean' && this._endedSeen !== ended) api.invalidateList()
    this._endedSeen = ended
    // 云端整房自带 qrFileID：存进本机缓存，别的设备进房时就不用再生成一次
    if (room.qrFileID) api.seedQrcode(room.code, room.qrFileID)
    this.recompute()
    this.buildRounds()
    this.syncBackAlert(ended)
  },

  /** 进行中才有「离开提醒」；已结束的房间退出不再打扰 */
  syncBackAlert: function (ended) {
    if (this.alertOn === !ended) return
    this.alertOn = !ended
    if (ended) this.disableBackAlert()
    else this.enableBackAlert()
  },

  buildRounds: function () {
    const room = this.room || {}
    const moves = (room.moves || []).slice().reverse()
    const list = []
    for (let i = 0; i < moves.length && list.length < 3; i++) {
      if (moves[i].type !== 'score') continue
      if (moves[i].undone) continue
      list.push(presenter.moveItem(room, moves[i]))
    }
    this.setData({ rounds: list })
  },

  /* ---------------- 座位 ---------------- */
  /**
   * 点座位：
   *   空位 —— 房主填名字加人 / 没座位的人点一下入座 / 其余人开邀请
   *   有人 —— 房主可改名、移出；本人可改名、离座
   */
  onPlayerTap: function (e) {
    const idx = Number(e.currentTarget.dataset.index)
    const seat = (this.room && this.room.seats && this.room.seats[idx]) || null

    if (this.data.ended) return toast('本房已结束记分')
    if (!seat) return this.onEmptyTap(idx)

    const that = this
    const isMine = idx === this.mySeat
    const items = []
    const actions = []
    if (this.isOwner && !isMine) {
      items.push('改昵称')
      actions.push('rename')
      items.push('移出座位')
      actions.push('kick')
    }
    if (isMine) {
      items.push('改昵称')
      actions.push('rename')
      items.push('离开座位')
      actions.push('leave')
    }
    if (!items.length) return toast('只有房主可以管理座位')

    wx.showActionSheet({
      itemList: items,
      success: function (res) {
        const act = actions[res.tapIndex]
        if (act === 'rename') that.rename(idx)
        if (act === 'kick') that.kick(idx)
        if (act === 'leave') that.leaveSeat()
      }
    })
  },

  onEmptyTap: function (idx) {
    // 房主点空位就是给这一席填名字；邀请入口在「设置 · 邀请好友」和建房弹窗里
    if (this.isOwner) return this.addOffline(idx)
    // 没有座位的人点空位就是入座；已经坐下的人点空位给出邀请
    if (typeof this.mySeat !== 'number' || this.mySeat < 0) return this.joinSeat()
    this.openInvite()
  },

  /** 房主加离线玩家：只填名字，占住这一席，进不来的人也能先记分 */
  addOffline: function (idx) {
    const that = this
    wx.showModal({
      title: '添加玩家',
      editable: true,
      placeholderText: '输入玩家昵称',
      content: '',
      success: function (res) {
        if (!res.confirm) return
        const nick = String(res.content || '').trim()
        if (!nick) return toast('昵称不能为空')
        api.addSeat(that.data.code, idx, nick)
          .then(function (room) {
            that.applyRoom(room)
            toast('已添加 ' + nick)
          })
          .catch(function (err) { fail(err, '添加失败') })
      }
    })
  },

  /** 房主移出座位：把位置让给要进来的好友，分数与流水保留 */
  kick: function (idx) {
    const that = this
    const seat = (this.room && this.room.seats && this.room.seats[idx]) || null
    if (!seat) return
    ui.confirm(
      {
        title: '移出座位',
        content: '「' + seat.nick + '」会离开这个座位，空出的位置可以让别人进来；已记的分数不受影响。',
        confirmText: '移出'
      },
      function () {
        api.kickSeat(that.data.code, idx)
          .then(function (room) {
            that.applyRoom(room)
            toast('已移出')
          })
          .catch(function (err) { fail(err, '操作失败') })
      }
    )
  },

  /** 没座位的人入座：占第一个空位 */
  joinSeat: function () {
    const that = this
    busy('入座中', function () { return api.joinRoom(that.data.code) })
      .then(function (room) {
        that.applyRoom(room)
        toast('已入座')
      })
      .catch(function (err) { fail(err, '入座失败') })
  },

  setBanker: function (idx) {
    if (idx === this.data.bankerSeat) return
    const seat = (this.room && this.room.seats && this.room.seats[idx]) || null
    if (!seat) return toast('空位不能当庄')
    const that = this
    api.setBanker(this.data.code, idx)
      .then(function (room) {
        that.applyRoom(room)
        toast('已换庄')
      })
      .catch(function (err) { fail(err, '操作失败') })
  },

  rename: function (idx) {
    const that = this
    const seat = (this.room && this.room.seats && this.room.seats[idx]) || null
    wx.showModal({
      title: '改昵称',
      editable: true,
      placeholderText: '输入昵称',
      content: seat ? seat.nick : '',
      success: function (res) {
        if (!res.confirm) return
        api.renameSeat(that.data.code, idx, res.content)
          .then(function (room) { that.applyRoom(room) })
          .catch(function (err) { fail(err, '改名失败') })
      }
    })
  },

  leaveSeat: function () {
    const that = this
    ui.confirm(
      {
        title: '离开座位',
        content: '座位会释放给其他人，房间分数与流水保留。',
        confirmText: '离开'
      },
      function () {
        api.leaveRoom(that.data.code)
          .then(function () { that.leavePage() })
          .catch(function (err) { fail(err) })
      }
    )
  },

  /* ---------------- 提交 / 撤销 ---------------- */
  onSubmit: function () {
    if (this.data.ended || this.data.submitting) return
    if (this.data.syncing) return toast('正在同步最新分数，稍等一下')
    if (this.data.spectator) return toast('不在座位上，只能查看')
    // 单房 500 局上限：本地先拦一次，云端也会校验（防止旧版本绕过）
    if (Number(this.data.roundNo || 1) - 1 >= ops.MAX_ROUNDS) {
      wx.showModal({
        title: '本房已记满 ' + ops.MAX_ROUNDS + ' 局',
        content: '超过单房间最大局数，请结束本房后重新创建新房间。',
        showCancel: false
      })
      return
    }
    if (!this.data.preview.ok) return toast(this.data.preview.error || '请补全本局信息')

    const that = this
    const d = this.data
    this.setData({ submitting: true })

    /*
     * 幂等键：前端 5 秒没等到响应会提示失败，但云函数可能更晚才写进去。
     * 同内容重试必须带同一个 id，否则云端会把同一局记两遍。
     * 内容变了（改了牌型 / 胡家 / 精分）说明是新的一局，换新 id。
     */
    const sig = JSON.stringify([
      d.form.pattern, d.form.winType, d.form.jingDiao,
      d.form.deGuo, d.form.deZhongDe, d.form.winner, d.form.discarder, d.counters
    ])
    if (this.cidSig !== sig) {
      this.cidSig = sig
      this.cid = 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
    }

    busy('记账中', function () {
      return api.submitRound(d.code, {
        pattern: d.form.pattern,
        winType: d.form.winType,
        jingDiao: d.form.jingDiao,
        deGuo: d.form.deGuo,
        deZhongDe: d.form.deZhongDe,
        winner: d.form.winner,
        discarder: d.form.discarder,
        counters: d.counters
      }, that.cid)
    })
      .then(function (res) {
        // 这一局已经落库，下一次提交（哪怕内容一模一样）必须换新 id
        that.cid = ''
        that.cidSig = ''
        that.setData({
          submitting: false,
          syncing: false,
          counters: scoring.emptyCounters(),
          form: Object.assign({}, calcMixin.DEFAULT_FORM, { winner: d.form.winner })
        })
        that.applyRoom(res.room)
        toast('第 ' + res.move.roundNo + ' 局已记')
      })
      .catch(function (err) {
        that.setData({ submitting: false })
        that.recompute()
        const msg = err.message || '提交失败'
        if (/最大局数|记满/.test(msg)) {
          wx.showModal({
            title: '本房已记满 ' + ops.MAX_ROUNDS + ' 局',
            content: '超过单房间最大局数，请结束本房后重新创建新房间。',
            showCancel: false
          })
          return
        }
        // 云函数版本落后会误报「请选择牌型」，本地校验通过时给出准确提示
        if (!/请选择牌型|请选择胡牌方式/.test(msg)) return toast(msg)
        wx.showModal({
          title: '云端版本不一致',
          content: '本地校验已通过，是云函数 room 的代码较旧。请重新上传部署云函数后再记分。',
          showCancel: false
        })
      })
  },

  onUndo: function () {
    if (this.data.ended) return
    if (this.data.spectator) return toast('不在座位上，只能查看')
    if (!this.data.roundTotal) return toast('还没有可撤销的局')
    const that = this
    ui.confirm(
      {
        title: '撤销上一局',
        content: '分数会回滚，流水里留一条撤销记录。',
        confirmText: '撤销'
      },
      function () {
        busy('撤销中', function () { return api.undoRound(that.data.code) })
          .then(function (room) {
            that.applyRoom(room)
            toast('已撤销')
          })
          .catch(function (err) { fail(err, '撤销失败') })
      }
    )
  },

  /* ---------------- 设置面板 ---------------- */
  onSettingsOpen: function () {
    this.setData({ settingsShow: true })
  },

  onSettingsClose: function () {
    this.setData({ settingsShow: false })
  },

  onSettingsTap: function (e) {
    const key = e.currentTarget.dataset.key
    this.setData({ settingsShow: false })
    const that = this
    if (key === 'invite') return this.openInvite()
    if (key === 'records') return ui.go('/pages/records/records?code=' + this.data.code)
    if (key === 'config') return ui.go('/pages/rulesconfig/rulesconfig?code=' + this.data.code)
    if (key === 'rules') return ui.go('/pages/rules/rules')
    if (key === 'permission') return this.togglePermission()
    if (key === 'resume') {
      api.resumeRoom(this.data.code)
        .then(function (room) {
          that.applyRoom(room)
          toast('已恢复记分')
        })
        .catch(function (err) { fail(err, '操作失败') })
      return
    }
    if (key === 'delete') return this.onDeleteRoom()
    if (key === 'exit') return this.onExitTap()
    if (key !== 'end') return
    ui.confirm(
      {
        title: '结束记分',
        content: '结束后本房归档到「历史 · 已结束」，分数保留，仍可查看流水。房主可随时重新开始。',
        confirmText: '结束记分'
      },
      function () { that.doEnd(false) }
    )
  },

  /** 结束记分；结束后是否直接离房由 leaveAfter 决定 */
  doEnd: function (leaveAfter) {
    const that = this
    busy('结束记分', function () { return api.endRoom(that.data.code) })
      .then(function (room) {
        that.applyRoom(room)
        if (leaveAfter) that.leavePage()
        else toast('已结束记分')
      })
      .catch(function (err) { fail(err, '操作失败') })
  },

  togglePermission: function () {
    const that = this
    const next = this.data.permOwner ? ops.PERM.ALL : ops.PERM.OWNER
    api.setPermission(this.data.code, next)
      .then(function (room) {
        that.applyRoom(room)
        toast(next === ops.PERM.OWNER ? '仅房主可操作' : '全员可操作')
      })
      .catch(function (err) { fail(err, '操作失败') })
  },

  /* ---------------- 退出 ---------------- */
  onExitTap: function () {
    // 已结束的房间只是回看，退出不需要再确认
    if (this.data.ended) {
      this.leavePage()
      return
    }
    this.setData({ exitShow: true, settingsShow: false })
  },

  onExitCancel: function () {
    this.setData({ exitShow: false })
  },

  onExitOnly: function () {
    this.setData({ exitShow: false })
    this.leavePage()
  },

  onEndAndExit: function () {
    this.setData({ exitShow: false })
    this.doEnd(true)
  },

  leavePage: function () {
    this.stopSync()
    this.disableBackAlert()
    if (getCurrentPages().length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/index/index' })
  },

  /** 删除已结束的房间（房主）：云端与本机快照一起清掉 */
  onDeleteRoom: function () {
    const that = this
    const label = this.data.name || ('房号 ' + this.data.code)
    ui.confirm(
      {
        title: '删除房间',
        content: '「' + label + '」的分数与流水会一起删除，不可恢复。',
        confirmText: '删除'
      },
      function () {
        busy('删除中', function () { return api.deleteRoom(that.data.code) })
          .then(function () {
            toast('已删除')
            that.leavePage()
          })
          .catch(function (err) { fail(err, '删除失败') })
      }
    )
  },

  enableBackAlert: function () {
    if (this.data.ended) return
    if (typeof wx.enableAlertBeforeUnload !== 'function') return
    try {
      wx.enableAlertBeforeUnload({
        message: '本房还在进行中。离开后牌桌保留，可用房号再次进入；要结束记分请回房间点「设置 · 结束记分」。'
      })
    } catch (e) {}
  },

  disableBackAlert: function () {
    if (typeof wx.disableAlertBeforeUnload !== 'function') return
    try { wx.disableAlertBeforeUnload() } catch (e) {}
  },

  /* ---------------- 邀请 ---------------- */
  openInvite: function () {
    const code = this.data.code
    // 留上一张码：只翻开关，不重推 src（可能是几十 KB 的 base64）
    this.setData({ 'invite.show': true, 'invite.qrFail': false })
    qrdraw.loadInvite(this, code)
  },

  onInviteClose: function () {
    this.setData({ 'invite.show': false })
  },

  inviteCode: function () {
    return this.data.code
  },

  onQrError: qrdraw.onError,
  onQrRetry: qrdraw.onRetry,

  onCopyCode: function () {
    ui.copy(this.data.code, '房号已复制')
  },

  /* ---------------- 入口 ---------------- */
  onRecords: function () {
    ui.go('/pages/records/records?code=' + this.data.code)
  },

  onShareAppMessage: function () {
    const label = this.data.name ? this.data.name + ' · ' : ''
    return {
      title: label + '南麻起手雷计分房 ' + this.data.code + '，等你入座',
      path: '/pages/room/room?code=' + this.data.code
    }
  }
}))
