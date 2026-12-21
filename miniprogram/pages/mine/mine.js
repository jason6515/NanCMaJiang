const api = require('../../utils/api.js')
const ui = require('../../utils/ui.js')
const nav = require('../../utils/nav.js').navMetrics()

Page({
  data: {
    statusBarHeight: nav.statusBar,
    navHeight: nav.navHeight,
    nick: '',
    avatar: '',
    initial: '玩',
    profileSet: false,
    loggedOut: false,
    logging: false,
    roomCount: 0,
    playingCount: 0,
    endedCount: 0,
    editShow: false,
    editNick: '',
    editAvatar: '',
    saving: false
  },

  onShow: function () {
    const tb = typeof this.getTabBar === 'function' ? this.getTabBar() : null
    if (tb) tb.setData({ selected: 2 })
    this.setData({
      loggedOut: api.loggedOut()
    })
    this.applyProfile()
    this.loadStats()
  },

  /** 档案 → 视图：登录 / 退出 / 保存后都走这一处，避免各写一份 setData */
  renderProfile: function (p, out) {
    this.setData({
      loggedOut: out,
      nick: out ? '' : p.nick,
      avatar: out ? '' : p.avatar,
      initial: (p.nick || '玩').slice(0, 1),
      profileSet: !!p.profileSet
    })
  },

  /** 本地档案先渲染，登录返回的云端档案再覆盖（云端为准） */
  applyProfile: function (options) {
    const o = options || {}
    const out = api.loggedOut()
    this.renderProfile(api.getProfile(), out)
    // 非 force 时已退出就到此为止；force 表示用户主动点了登录，继续往下走真实云调用
    if (out && !o.force) return Promise.resolve(api.getProfile())
    const that = this
    return api.login(o.force ? { force: true } : undefined).then(function (r) {
      const q = api.getProfile()
      that.renderProfile(q, api.loggedOut())
      // 第一次注册：自动弹出一次资料卡，点两下就能用微信头像昵称
      if (r && r.ok && r.needProfile && !that._prompted) {
        that._prompted = true
        that.setData({ editShow: true, editNick: q.nick, editAvatar: q.avatar })
      }
      return q
    }).catch(function () {
      // 登录失败就退回本机档案：昵称头像还在，页面不会是空的
      const local = api.getProfile()
      that.renderProfile(local, api.loggedOut())
      return local
    })
  },

  /** 牌桌数直接读汇总文档，不再拉整页列表（原来只能数到前 20 条） */
  loadStats: function () {
    const that = this
    if (api.loggedOut()) {
      this.setData({ roomCount: 0, playingCount: 0, endedCount: 0 })
      return
    }
    api
      .userStats()
      .then(function (c) {
        that.setData({
          roomCount: c.all || 0,
          playingCount: c.playing || 0,
          endedCount: c.ended || 0
        })
      })
      .catch(function () {})
  },

  /* ---------------- 登录 / 退出 ---------------- */
  onLogin: function () {
    if (this.data.logging) return
    const that = this
    this.setData({ logging: true })
    // force 走一次真实云调用；成功后 applyProfile 会把 loggedOut 一并改掉
    this.applyProfile({ force: true }).then(function () {
      that.setData({ logging: false })
      if (api.loggedOut()) return ui.toast('登录失败，请稍后再试')
      that.loadStats()
      ui.toast('已登录')
    })
  },

  onLogout: function () {
    const that = this
    ui.confirm(
      {
        title: '退出登录',
        content: '退出后本机不再显示你的牌桌；账号数据仍在云端，重新登录即可恢复。',
        confirmText: '退出'
      },
      function () {
        api.logout()
        that._prompted = false
        that.renderProfile({ nick: '', avatar: '', profileSet: false }, true)
        that.setData({ roomCount: 0, playingCount: 0, endedCount: 0 })
        ui.toast('已退出登录')
      }
    )
  },

  /* ---------------- 资料 ---------------- */
  onEditOpen: function () {
    if (this.data.loggedOut) return this.onLogin()
    this.setData({
      editShow: true,
      editNick: this.data.nick,
      editAvatar: this.data.avatar
    })
  },

  onEditClose: function () {
    if (this.data.saving) return
    this.setData({ editShow: false })
  },

  /** 只暂存临时路径，点「保存」才真正落盘（取消不该改头像） */
  onChooseAvatar: function (e) {
    this.setData({ editAvatar: e.detail.avatarUrl || '' })
  },

  onNickInput: function (e) {
    this.setData({ editNick: String(e.detail.value || '').slice(0, 12) })
  },

  onSaveProfile: function () {
    if (this.data.saving) return
    const nick = String(this.data.editNick || '').trim()
    if (!nick) return ui.toast('昵称不能为空')
    const that = this
    this.setData({ saving: true })
    api
      .saveUserProfile({ nick: nick, avatar: this.data.editAvatar })
      .then(function (saved) {
        that.setData({
          saving: false,
          editShow: false,
          nick: saved.nick,
          avatar: saved.avatar,
          initial: (saved.nick || '玩').slice(0, 1),
          profileSet: true
        })
        ui.toast('已保存')
      })
      .catch(function (err) {
        that.setData({ saving: false })
        ui.fail(err, '保存失败')
      })
  },

  /* ---------------- 设置 ---------------- */
  onDefaultRules: function () {
    ui.go('/pages/rulesconfig/rulesconfig')
  },

  onRules: function () {
    ui.go('/pages/rules/rules')
  },

  onPrivacy: function () {
    ui.go('/pages/privacy/privacy')
  },

  onAbout: function () {
    wx.showModal({
      title: '关于',
      content: '南麻起手雷计分\n四人一桌的记分工具，计分口径按南麻起手雷通用规则，房规可在房间内逐项调整。\n仅作记录与核算，不涉及下注、结算或任何财物往来。',
      showCancel: false
    })
  },

  noop: function () {}
})
