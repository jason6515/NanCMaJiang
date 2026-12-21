/**
 * 页面轮询定时器。
 *
 * 只解决一个细节：单测是在 Node 里跑页面代码的，`setInterval` 会把进程吊住，
 * 测试跑完不退出（页面早已 onShow 过、没人来 clear）。Node 的定时器有 unref，
 * 小程序里没有，所以这里判断一下，有就调、没有就算了。
 */
function every(ms, fn) {
  const t = setInterval(fn, ms)
  if (t && typeof t.unref === 'function') t.unref()
  return t
}

function stop(t) {
  if (!t) return
  clearInterval(t)
}

module.exports = { every: every, stop: stop }
