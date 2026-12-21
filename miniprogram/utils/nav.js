/**
 * 自定义导航尺寸：状态栏、导航条高度、右上角胶囊留白。
 * 各页面共用，避免每页各算一套导致高度不一致。
 */
function navMetrics() {
  let info = {}
  try {
    info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
  } catch (e) {}
  const statusBar = (info && info.statusBarHeight) || 20
  const width = (info && info.windowWidth) || 375
  let menu = null
  try {
    menu = wx.getMenuButtonBoundingClientRect ? wx.getMenuButtonBoundingClientRect() : null
  } catch (e) {}
  if (menu && menu.height && menu.left) {
    return {
      statusBar: statusBar,
      navHeight: (menu.top - statusBar) * 2 + menu.height,
      rightInset: Math.max(12, width - menu.left + 8)
    }
  }
  return { statusBar: statusBar, navHeight: 44, rightInset: 96 }
}

module.exports = {
  navMetrics: navMetrics
}
