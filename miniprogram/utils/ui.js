/**
 * 轻量交互封装：提示、loading、确认、复制，各页共用一份，不再各写一遍。
 * 统一 icon: 'none'，避免系统对勾遮住文案。
 */
function toast(title) {
  wx.showToast({ title: title, icon: 'none' })
}

/** 失败提示：优先用错误自带文案，其次兜底 */
function fail(err, fallback) {
  toast((err && err.message) || fallback || '操作失败')
}

/** 带遮罩跑一个异步动作，无论成败都收起 loading */
function busy(title, run) {
  wx.showLoading({ title: title, mask: true })
  return run().then(
    function (v) { wx.hideLoading(); return v },
    function (e) { wx.hideLoading(); throw e }
  )
}

/** 二次确认，确认后执行 onOk */
function confirm(options, onOk) {
  const opt = Object.assign({ confirmColor: '#C8402D' }, options)
  const inner = opt.success
  opt.success = function (res) {
    if (inner) inner(res)
    if (res.confirm) onOk()
  }
  wx.showModal(opt)
}

/** 复制文本（房号 / 链接）并提示 */
function copy(text, tip) {
  wx.setClipboardData({
    data: String(text || ''),
    success: function () { toast(tip || '已复制') }
  })
}

/**
 * 跳二级页：页面栈满 10 层时 navigateTo 会静默失败（点了没反应，是平台
 * 「跳转异常」的常见来源），这里失败就改用 redirectTo 顶掉当前页。
 */
function go(url) {
  wx.navigateTo({
    url: url,
    fail: function () {
      wx.redirectTo({
        url: url,
        fail: function () { toast('页面打不开，请重试') }
      })
    }
  })
}

module.exports = {
  toast: toast,
  fail: fail,
  busy: busy,
  confirm: confirm,
  copy: copy,
  go: go
}
