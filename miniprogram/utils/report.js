/**
 * 前端异常上报。
 *
 * 真机白屏时我们手上只有用户一句「打不开」，Console 又够不着。
 * 这里把 onError / onUnhandledRejection 的错发一条到云端 `logs` 集合，
 * 带着页面路径和版本号，事后能按时间点捞出来。
 *
 * 三条纪律（都很重要）：
 *   1. 每分钟最多 5 条 —— 死循环抛错时不能把云函数配额刷爆；
 *   2. 任何失败都吞掉 —— 上报是旁路，不能反过来让业务报错、更不能弹提示；
 *   3. 只发错误文本与页面路径，不发分数 / 昵称这类业务数据。
 */
const cloud = require('./cloud.js')

const MAX_PER_MIN = 5

let windowAt = 0
let count = 0
let version = ''

/** 版本号由 app.js 启动时注入（开发版取不到，留空即可） */
function setVersion(v) {
  version = String(v || '').slice(0, 20)
}

function currentPage() {
  try {
    const pages = getCurrentPages()
    const p = pages[pages.length - 1]
    return (p && p.route) || ''
  } catch (e) {
    return ''
  }
}

/**
 * @param {string} kind error / reject / custom
 * @param {*} err Error 对象或字符串
 */
function report(kind, err) {
  try {
    const now = Date.now()
    if (now - windowAt > 60000) {
      windowAt = now
      count = 0
    }
    if (++count > MAX_PER_MIN) return

    const raw = typeof err === 'string'
      ? err
      : ((err && (err.message || err.reason || err.errMsg)) || String(err || ''))
    const msg = String(raw).slice(0, 400)
    if (!msg) return
    if (!cloud.enabled()) return

    cloud
      .callRoom('log', { kind: kind, msg: msg, page: currentPage(), ver: version }, 3000)
      .catch(function () {})
  } catch (e) {}
}

module.exports = {
  report: report,
  setVersion: setVersion
}
