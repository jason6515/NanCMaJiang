const { envList } = require('./envList.js')
const api = require('./utils/api.js')
const report = require('./utils/report.js')

/**
 * 版本更新：小程序常驻后台时不会自己拉新包，用户可能一直跑旧代码。
 * 旧前端 + 新云函数是最难查的一类问题（比如旧版算分单对着新版引擎报「请选择牌型」）。
 * 新包下载完后提示一次，点了就重启到新版；没点也没关系，下次启动会再判断。
 */
function setupUpdate() {
  if (typeof wx.getUpdateManager !== 'function') return
  const um = wx.getUpdateManager()
  um.onUpdateReady(function () {
    wx.showModal({
      title: '有新版本',
      content: '更新后体验更顺畅，现在重启？',
      confirmText: '重启',
      cancelText: '稍后',
      success: function (res) {
        if (res && res.confirm) um.applyUpdate()
      }
    })
  })
  um.onUpdateFailed(function () {
    // 下载失败不打扰用户：下次启动还会再试一次
    console.warn('[app] 新版本下载失败')
  })
}

App({
  globalData: {
    env: '',
    cloudReady: false,
    /* 扫小程序码进来时待加入的房号：冷启动 / 热启动都从 onShow 收口 */
    pendingCode: '',
    /* 启动时刻：首页首次出内容时用它算首屏耗时 */
    launchedAt: 0
  },

  onLaunch: function () {
    this.globalData.launchedAt = Date.now()

    // 有新包就在下次可用时提示重启，避免长期跑旧代码
    setupUpdate()

    // 版本号跟着异常一起上报，否则线上报错分不清是哪一版
    try {
      const info = wx.getAccountInfoSync()
      const v = info && info.miniProgram && info.miniProgram.version
      report.setVersion(v)
    } catch (e) {}

    // storage 用量：二维码 base64 进来后要盯一下，超 8MB 就得裁缓存
    try {
      const info = wx.getStorageInfoSync()
      if (info && info.currentSize > 8000) {
        console.warn('[perf] storage 已用 ' + info.currentSize + 'KB，接近 10MB 上限')
      }
    } catch (e) {}

    // 老版本遗留的存储键，清一次即可，不影响现行数据
    api.purgeLegacy()

    // envList 里存的就是环境 ID 字符串，第一个即当前环境
    const env = (envList && envList[0]) || ''
    this.globalData.env = env

    if (!wx.cloud) {
      console.warn('基础库版本过低，无法使用云能力')
      return
    }
    if (!env) {
      console.warn('未配置云开发环境 ID，当前进入本地模式')
      return
    }
    try {
      wx.cloud.init({ env: env, traceUser: true })
      this.globalData.cloudReady = true
    } catch (e) {
      console.error('云开发初始化失败', e)
      return
    }
    // 登录顺带把云端昵称头像取回来；已主动退出的不自动登录
    api.login().then(function (me) {
      if (me && me.loggedOut) return
      // 云函数没部署时立刻全局切本机，避免首页能看、进房却失败
      api.probeCloud()
    }).catch(function () {
      // 登录失败不拦路：本机模式照样能记分，别让首屏卡在这儿
    })
    // 兜底记录：真机上偶发白屏时，至少能在控制台看到是哪个页面抛的错；
    // 同时发一条到云端 logs，用户不截图也能事后捞出来（每分钟限 5 条）
    if (typeof wx.onError === 'function') {
      wx.onError(function (msg) {
        console.error('[app] 未捕获异常', msg)
        report.report('error', msg)
      })
    }
    if (typeof wx.onUnhandledRejection === 'function') {
      wx.onUnhandledRejection(function (res) {
        console.warn('[app] 未处理的 Promise', res && res.reason)
        report.report('reject', res && res.reason)
      })
    }
    // 网络恢复的那一刻就重连并补传，不用退出再进来
    if (typeof wx.onNetworkStatusChange === 'function') {
      wx.onNetworkStatusChange(function (res) {
        if (!res || !res.isConnected) return
        api.retryCloud().then(function (ok) {
          if (ok) api.flushPending()
        })
      })
    }
  },

  /** 回到前台：接住扫码进来的房号 + 试一次云端，并补传断网期间的分数 */
  onShow: function (options) {
    this.captureScene(options)
    if (!this.globalData.env) return
    api.retryCloud().then(function (ok) {
      if (ok) api.flushPending()
    })
  },

  /**
   * 小程序码的 scene 会在不同启动路径下出现：
   * 冷启动在 options.query.scene，热启动在 options.scene / options.query.scene。
   * 这里统一解析成房号，交给首页 onShow 处理。
   * 注意：App.onShow 的 options.scene 是「场景值」（如 1047 的整数），
   * 小程序码带的参数在 options.query.scene 里，必须优先读它。
   */
  captureScene: function (options) {
    const o = options || {}
    const q = o.query || {}
    const raw = q.scene || q.code || (typeof o.scene === 'string' ? o.scene : '') || o.path || ''
    const code = api.sceneCode(raw)
    if (code) this.globalData.pendingCode = code
  }
})
