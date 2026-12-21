/**
 * 本地缓存：内存 + storage 两层。
 *
 * 用法（先渲染、再刷新）：
 *   const hit = cache.read('rooms:first')
 *   if (hit.has) render(hit.value)            // 立刻出界面，不等网络
 *   fetch().then(function (fresh) {
 *     cache.write('rooms:first', fresh)       // 网络回来覆盖
 *     render(fresh)
 *   })
 *
 * 这里不判过期：列表的冷却窗在 guard.js，码图按「有没有值」直接用，
 * 需要限龄的地方读 hit.age 自己判断。缓存内容都是可重建的派生数据，
 * 不存单条房间（含 moves），否则会把 10MB 额度吃掉、读写变慢。
 */
const PREFIX = 'ncmj:v1:'
const mem = {}

function now() {
  return Date.now()
}

function readStore(key) {
  try {
    return wx.getStorageSync(PREFIX + key) || null
  } catch (e) {
    return null
  }
}

function writeStore(key, doc) {
  try {
    wx.setStorageSync(PREFIX + key, doc)
    return true
  } catch (e) {
    return false
  }
}

/**
 * @param {string} key
 * @returns {{value: *, at: number, age: number, has: boolean}}
 */
function read(key) {
  const doc = mem[key] || readStore(key)
  if (!doc || !('value' in doc)) {
    return { value: null, at: 0, age: 0, has: false }
  }
  if (!mem[key]) mem[key] = doc
  return { value: doc.value, at: doc.at || 0, age: now() - (doc.at || 0), has: true }
}

function write(key, value) {
  const doc = { at: now(), value: value }
  mem[key] = doc
  writeStore(key, doc)
  return doc
}

function drop(key) {
  delete mem[key]
  try {
    wx.removeStorageSync(PREFIX + key)
  } catch (e) {}
}

function clear() {
  Object.keys(mem).forEach(function (k) { delete mem[k] })
  try {
    const info = wx.getStorageInfoSync()
    ;(info.keys || []).forEach(function (k) {
      if (k.indexOf(PREFIX) === 0) wx.removeStorageSync(k)
    })
  } catch (e) {}
}

module.exports = {
  PREFIX: PREFIX,
  read: read,
  write: write,
  drop: drop,
  clear: clear
}
