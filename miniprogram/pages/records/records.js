const api = require('../../utils/api.js')
const ops = require('../../utils/roomOps.js')
const presenter = require('../../utils/presenter.js')
const ui = require('../../utils/ui.js')
const C = require('../../utils/constants.js')

/* 流水可能到 500 局，一次性 setData 会明显卡；首屏一页，触底再追加 */
const PAGE = C.PAGE_SIZE

Page({
  data: {
    code: '',
    totals: [],
    list: [],
    loaded: false,
    status: 'playing',
    canUndo: false,
    hasMore: false,
    loadingMore: false,
    /* 拉不到房间时给出错误态 + 重试，别停在「0 条记录」像个坏页 */
    loadFail: false,
    loadErr: ''
  },

  onLoad: function (options) {
    this.setData({ code: (options && options.code) || '' })
  },

  onShow: function () {
    if (!this.data.code) {
      // 没带房号进来（分享链接被截断、手动改路径）：直接给错误态，别留空页
      this.setData({ loadFail: true, loadErr: '缺少房号，回上一页重新进入', loaded: true })
      return
    }
    this.load()
  },

  onPullDownRefresh: function () {
    this.load(function () { wx.stopPullDownRefresh() })
  },

  /** 滚到底再追加一页，不重传已有卡片 */
  onReachBottom: function () {
    this.renderMore()
  },

  load: function (done) {
    const that = this
    this.setData({ loadFail: false })
    return api
      .getRoom(this.data.code)
      .then(function (room) {
        // 只留原始 move，按需组装：500 局也只把可见的几十条转成视图对象
        that._room = room
        that._moves = (room.moves || []).slice().reverse()
        that._showed = 0
        const list = that.pick(PAGE)
        that.setData({
          loaded: true,
          totals: presenter.totalCells(room),
          list: list,
          status: room.status === ops.STATUS.ENDED ? ops.STATUS.ENDED : ops.STATUS.PLAYING,
          // 必须看全量：最新几页可能全是撤销记录，只看首屏会误判「没有可撤销的局」
          canUndo: room.status !== ops.STATUS.ENDED && (room.moves || []).some(function (m) {
            return m && m.type === 'score' && !m.undone
          }),
          hasMore: that._showed < that._moves.length,
          loadingMore: false
        })
        if (done) done()
      })
      .catch(function (err) {
        if (done) done()
        that.setData({
          loaded: true,
          loadFail: true,
          loadErr: (err && err.message) || '网络不稳，稍后再试'
        })
        ui.fail(err, '加载失败')
      })
  },

  /** 从游标处取 n 条并组装成视图对象 */
  pick: function (n) {
    const from = this._showed || 0
    const to = Math.min(from + n, (this._moves || []).length)
    const out = []
    for (let i = from; i < to; i++) out.push(presenter.moveItem(this._room, this._moves[i]))
    this._showed = to
    return out
  },

  renderMore: function () {
    if (!this.data.hasMore || this.data.loadingMore || !this._moves) return
    this.setData({ loadingMore: true })
    const more = this.pick(PAGE)
    this.setData({
      list: this.data.list.concat(more),
      hasMore: this._showed < this._moves.length,
      loadingMore: false
    })
  },

  onUndo: function () {
    const that = this
    ui.confirm(
      {
        title: '撤销上一局',
        content: '分数会回滚，并留下一条撤销记录。',
        confirmText: '撤销'
      },
      function () {
        api.undoRound(that.data.code)
          .then(function () {
            that.load()
            ui.toast('已撤销')
          })
          .catch(function (err) { ui.fail(err, '撤销失败') })
      }
    )
  },

  /** 错误态重试 */
  onRetry: function () {
    if (!this.data.code) return ui.toast('缺少房号，回首页重新进房')
    this.load()
  },

  onEnter: function () {
    // 从房间页点「全部流水」进来的：直接退回去，别把房间页再叠一层
    const stack = getCurrentPages ? getCurrentPages() : []
    const prev = stack.length > 1 ? stack[stack.length - 2] : null
    if (prev && prev.route && /pages\/room\/room$/.test(prev.route)) {
      wx.navigateBack()
      return
    }
    ui.go('/pages/room/room?code=' + this.data.code)
  },

  onShareAppMessage: function () {
    return {
      title: '南麻起手雷计分 · 房间 ' + this.data.code,
      path: '/pages/room/room?code=' + this.data.code
    }
  }
})
