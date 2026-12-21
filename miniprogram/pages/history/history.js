const api = require('../../utils/api.js')
const presenter = require('../../utils/presenter.js')
const ui = require('../../utils/ui.js')
const nav = require('../../utils/nav.js').navMetrics()
const poll = require('../../utils/poll.js')
const C = require('../../utils/constants.js')

/* 一页 10 桌：超过 10 桌一律翻页，不在列表里无限往下堆 */
const PER_PAGE = C.ROOM_PAGE

Page({
  data: {
    statusBarHeight: nav.statusBar,
    navHeight: nav.navHeight,
    loaded: false,
    cloud: false,
    tab: 'all',
    tabs: [
      { key: 'all', name: '全部', count: 0 },
      { key: 'playing', name: '进行中', count: 0 },
      { key: 'ended', name: '已结束', count: 0 }
    ],
    rooms: [],
    total: 0,
    page: 1,
    pageCount: 1,
    paging: false,
    refreshing: false,
    /* 拉取失败时别显示成「还没有牌桌」，会让人以为数据丢了 */
    loadFail: false
  },

  onLoad: function () {
    this.resetPager()
    this._listVer = api.listVersion()
  },

  onShow: function () {
    const tb = typeof this.getTabBar === 'function' ? this.getTabBar() : null
    if (tb) tb.setData({ selected: 1 })
    this.setData({ cloud: api.cloudMode() })

    // 记分 / 结束 / 删除会让列表版本 +1：版本变了说明这一页的数据过期了
    const ver = api.listVersion()
    const stale = ver !== this._listVer
    this._listVer = ver

    const warm = !!(this.data.rooms.length && this._loadedAt && Date.now() - this._loadedAt < C.TTL.WARM)

    // 冷启动：缓存先铺一屏，网络回来再对齐
    if (!warm) {
      const cached = api.listCached(this.statusKey())
      if (cached.length) {
        this.total = cached.length
        this.apply(1, cached.slice(0, PER_PAGE))
      }
    }
    // 已经翻到第 2 页以后就别因为 onShow 把人弹回第一页；数据过期才重置
    if (stale || !warm) this.load()
    else if (this.data.page === 1) this.fetch(1, false)

    this.startPoll()
  },

  onHide: function () { this.stopPoll() },
  onUnload: function () { this.stopPoll() },

  /**
   * 前台每 15 秒对一次列表（只在第一页）。
   * 别的设备结束 / 新建了房间，翻到第一页时能自动跟上；看第 2 页以后不打扰。
   */
  startPoll: function () {
    this.stopPoll()
    const that = this
    this.poll = poll.every(15000, function () {
      if (that.data.paging || that.data.refreshing) return
      if (that.data.page !== 1) return
      that.fetch(1, false)
    })
  },

  stopPoll: function () {
    if (!this.poll) return
    poll.stop(this.poll)
    this.poll = null
  },

  /** 下拉刷新走 scroll-view 自己的 refresher（页面已锁定不滚，原生下拉刷不到） */
  onRefresh: function () {
    api.invalidateList()
    this.setData({ refreshing: true })
    return this.load()
  },

  statusKey: function () {
    return this.data.tab === 'all' ? '' : this.data.tab
  },

  /**
   * 清空翻页现场。
   * pages[n] = 第 n 页的返回（items / next / hasMore），翻回去直接用缓存；
   * cursors[n] = 取第 n+1 页要带的游标，只由服务端给，不自己算。
   */
  resetPager: function () {
    this.pages = {}
    this.cursors = ['']
    this.counts = null
    this.total = null
    this.setData({ page: 1, pageCount: 1 })
  },

  load: function () {
    this.resetPager()
    return this.fetch(1, true)
  },

  /**
   * @param {number} n 目标页码（从 1 开始）
   * @param {boolean} first 第一页：顺带取三个 tab 的条数
   */
  fetch: function (n, first) {
    const that = this
    const status = this.statusKey()
    this.setData({ paging: true })

    return api
      .listRoomsPage({
        cursor: this.cursors[n - 1] || '',
        status: status,
        limit: PER_PAGE,
        withCount: !!first
      })
      .then(function (page) {
        // 离线 / 本机模式一次把全部房间给回来、没有游标：那就自己按页切
        const all = page.items || []
        const paged = (!page.next && all.length > PER_PAGE)
          ? all.slice((n - 1) * PER_PAGE, n * PER_PAGE)
          : all
        that.cursors[n] = page.next || ''
        that.pages[n] = Object.assign({}, page, { items: paged })
        if (page.counts) that.counts = page.counts
        if (typeof page.total === 'number' && page.total >= 0) that.total = page.total
        that._loadedAt = Date.now()
        that.apply(n, paged)
        that.setData({ paging: false, loaded: true, refreshing: false, loadFail: false })
      })
      .catch(function (err) {
        that.setData({ paging: false, loaded: true, refreshing: false, loadFail: true })
        if (first) ui.fail(err, '加载失败')
      })
  },

  /** 把第 n 页铺到界面上：整页替换，不累加 */
  apply: function (n, items) {
    const cards = (items || []).map(presenter.roomCard)
    const total = this.total == null ? cards.length : this.total
    const counts = this.counts || {}

    this.setData({
      rooms: cards,
      total: total,
      page: n,
      pageCount: Math.max(1, Math.ceil(total / PER_PAGE)),
      tabs: [
        { key: 'all', name: '全部', count: counts.all || 0 },
        { key: 'playing', name: '进行中', count: counts.playing || 0 },
        { key: 'ended', name: '已结束', count: counts.ended || 0 }
      ]
    })
  },

  goto: function (n) {
    if (this.data.paging) return
    if (n < 1 || n > this.data.pageCount || n === this.data.page) return
    // 翻回去用缓存，不重新请求；往前翻才带游标去取
    if (this.pages[n]) {
      this.apply(n, this.pages[n].items)
      return
    }
    this.fetch(n, false)
  },

  onPrev: function () {
    this.goto(this.data.page - 1)
  },

  onNext: function () {
    this.goto(this.data.page + 1)
  },

  onTab: function (e) {
    const key = e.currentTarget.dataset.key
    if (key === this.data.tab) return
    const that = this
    // 先清空再拉，避免切 tab 时旧列表闪一下
    this.resetPager()
    this.setData({ tab: key, rooms: [], loaded: false }, function () {
      that.fetch(1, true)
    })
  },

  onOpen: function (e) {
    ui.go('/pages/records/records?code=' + e.currentTarget.dataset.code)
  },

  onEnter: function (e) {
    ui.go('/pages/room/room?code=' + e.currentTarget.dataset.code)
  },

  /** 已结束的房间可以删掉（仅房主），删除后本机与云端同时消失 */
  onDelete: function (e) {
    const ds = e.currentTarget.dataset
    const that = this
    ui.confirm(
      {
        title: '删除房间',
        content: '「' + (ds.name || ds.code) + '」的分数与流水会一起删除，不可恢复。',
        confirmText: '删除'
      },
      function () {
        ui.busy('删除中', function () { return api.deleteRoom(ds.code) })
          .then(function () {
            ui.toast('已删除')
            // 删完回到第一页：旧的游标建立在被删数据上，继续沿用会漏条目
            that.load()
          })
          .catch(function (err) { ui.fail(err, '删除失败') })
      }
    )
  },

  goHome: function () {
    wx.switchTab({ url: '/pages/index/index' })
  }
})
