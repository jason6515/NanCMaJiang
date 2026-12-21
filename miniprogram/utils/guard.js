/**
 * 请求闸门：并发去重 + 冷却窗口 + 超时。
 *
 * 三个问题一起解决：
 *   1. onShow 和下拉刷新同一时刻各发一次请求 —— dedupe 让它们共用同一个 Promise；
 *   2. tab 来回切、页面反复 show —— throttle 在窗口期内直接给上次结果；
 *   3. 云函数卡住不返回 —— timeout 兜底，避免页面一直转圈。
 */
const inflight = {}
const recent = {}

function dedupe(key, fn) {
  if (inflight[key]) return inflight[key]
  let p
  try {
    p = Promise.resolve(fn())
  } catch (e) {
    p = Promise.reject(e)
  }
  inflight[key] = p
  const done = function () {
    if (inflight[key] === p) delete inflight[key]
  }
  p.then(done, done)
  return p
}

/**
 * 冷却窗口内直接复用上一次的 Promise（含结果），窗口外重新发。
 * 失败会立刻清掉记录，下一次可以重试。
 */
function throttle(key, ms, fn) {
  const hit = recent[key]
  if (hit && Date.now() - hit.at < ms) return hit.promise
  const p = dedupe(key, fn)
  const rec = { at: Date.now(), promise: p }
  recent[key] = rec
  p.catch(function () {
    if (recent[key] === rec) delete recent[key]
  })
  return p
}

function timeout(promise, ms, message) {
  return new Promise(function (resolve, reject) {
    let settled = false
    const timer = setTimeout(function () {
      if (settled) return
      settled = true
      const err = new Error(message || '请求超时')
      err.__timeout = true
      reject(err)
    }, ms)
    Promise.resolve(promise).then(
      function (v) {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(v)
      },
      function (e) {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(e)
      }
    )
  })
}

function reset(key) {
  if (key) {
    delete inflight[key]
    delete recent[key]
    return
  }
  Object.keys(inflight).forEach(function (k) { delete inflight[k] })
  Object.keys(recent).forEach(function (k) { delete recent[k] })
}

module.exports = {
  dedupe: dedupe,
  throttle: throttle,
  timeout: timeout,
  reset: reset
}
