/**
 * 邀请小程序码 + 房号解析。
 *
 * 小程序码只能由微信官方接口（wxacode.getUnlimited）生成：它要 access_token，
 * 而 access_token 要 appsecret 换，appsecret 不能出现在前端；码本身的格式也是
 * 微信私有的（带中心 logo 的圆形码）。所以「纯前端画一张能进房的码」是做不到的。
 *
 * 能做的就是让前端一次拿到图本身，而不是拿到一个地址再去下载：
 *   · 云函数把 png 以 base64 一起返回，拿到即可渲染，零额外网络；
 *   · base64 存本机 7 天，第二次打开邀请弹窗是 0 请求；
 *   · 老缓存只有 fileID 时退回「预下载 + 本地临时文件」那套；
 *   · 并发去重、失败负缓存 60 秒、进房即预取，异常都不打断页面。
 */
const cloud = require('./cloud.js')
const store = require('./store.js')
const cache = require('./cache.js')
const guard = require('./guard.js')
const C = require('./constants.js')

/* <image> 认 data URI；码图固定是 png */
const B64_PREFIX = 'data:image/png;base64,'

/* 最多留几张码图：一张 40~60KB，堆多了会白占 storage 额度 */
const MAX_B64 = 8

/**
 * 当前小程序版本。云函数据此直接命中对应环境，不必从 release 盲试。
 * 开发者工具 / 开发版 → develop，体验版 → trial，正式版 → release。
 */
function miniEnv() {
  try {
    const info = wx.getAccountInfoSync()
    const v = info && info.miniProgram && info.miniProgram.envVersion
    if (v === 'develop' || v === 'trial' || v === 'release') return v
  } catch (e) {}
  return 'release'
}

/**
 * 取小程序码。
 * @returns {Promise<{fileID:string, b64:string}|null>} null 表示暂时取不到（已进负缓存）
 */
function roomQrcode(code, options) {
  const o = options || {}
  const key = 'qr:' + code
  const hit = cache.read(key)
  if (!o.force) {
    // 缓存命中先给：云端整房带回来的 fileID、或上次生成的 base64，都算命中
    if (hit.has && hit.value && (hit.value.fileID || hit.value.b64)) {
      if (hit.value.fileID) prefetch(code, hit.value.fileID)
      return Promise.resolve(hit.value)
    }
  }
  if (!cloud.mode() || store.localAuthRoom(code)) return Promise.resolve(null)
  if (!o.force && hit.has && !hit.value && hit.age < C.TTL.QR_FAIL) return Promise.resolve(null)

  return guard
    .dedupe(key, function () {
      return cloud.callRoom(
        'wxacode',
        { code: code, scene: 'c=' + code, env: miniEnv() },
        C.QR_TIMEOUT
      )
    })
    .then(function (r) {
      const d = (r && r.data) || {}
      const fileID = d.fileID || ''
      const b64 = d.b64 || ''
      if (!fileID && !b64) {
        cache.write(key, null)
        return null
      }
      const prev = cache.read(key)
      // 已经有 base64 就别被「只有 fileID」的响应盖掉：base64 是更快的那个
      if (b64 || !(prev.has && prev.value && prev.value.b64)) {
        cache.write(key, { fileID: fileID, b64: b64, at: Date.now() })
      }
      if (b64) trimB64(key)
      if (fileID) prefetch(code, fileID)
      return { fileID: fileID, b64: b64 }
    })
    .catch(function (err) {
      // 取码是「有则更好」的能力：失败只记日志并给负缓存，绝不打断页面
      cache.write(key, null)
      console.warn('[NCMJ] 邀请码生成失败：' + ((err && (err.message || err.errMsg)) || '未知原因'))
      return null
    })
}

/**
 * 码图预下载：把云存储里的 png 落到本地临时文件。
 *
 * `<image src="cloud://...">` 每次都要走一遍云存储下载，弱网下要等两三秒。
 * 已经有 base64 的不用下——那种情况显示根本不需要文件。
 */
const PATH_KEY = 'qrpath:'

function prefetch(code, fileID) {
  if (!code || !fileID) return
  if (!wx.cloud || typeof wx.cloud.downloadFile !== 'function') return
  const hit = cache.read(PATH_KEY + code)
  if (hit.has && hit.value && hit.value.fileID === fileID && hit.value.path) return
  const doc = cache.read('qr:' + code)
  if (doc.has && doc.value && doc.value.b64) return
  try {
    wx.cloud.downloadFile({
      fileID: fileID,
      success: function (res) {
        const path = res && res.tempFilePath ? res.tempFilePath : ''
        if (path) cache.write(PATH_KEY + code, { fileID: fileID, path: path, at: Date.now() })
      },
      fail: function () {}
    })
  } catch (e) {}
}

/**
 * 本地码图路径。临时文件被系统回收后要退回云端地址，
 * 所以这里除了读缓存还要确认文件真的还在。
 */
function localPath(code) {
  const hit = cache.read(PATH_KEY + code)
  if (!hit.has || !hit.value || !hit.value.path) return ''
  const path = hit.value.path
  try {
    if (wx.getFileSystemManager) {
      wx.getFileSystemManager().accessSync(path)
    }
  } catch (e) {
    return ''
  }
  return path
}

/**
 * 弹窗直接可用的图片地址：base64 最优先（不联网），其次本地临时文件。
 * 两者都没有说明要退回云端 fileID，由调用方拼上去。
 */
function srcOf(code) {
  if (!code) return ''
  const hit = cache.read('qr:' + code)
  if (hit.has && hit.value && hit.value.b64) return B64_PREFIX + hit.value.b64
  return localPath(code)
}

/**
 * 只留最近 MAX_B64 张码图。storage 总共 10MB，
 * 一张 40~60KB，攒到几百个房间就得清，否则别的缓存会被挤掉。
 */
function trimB64(keepKey) {
  try {
    if (!wx.getStorageInfoSync) return
    const info = wx.getStorageInfoSync()
    const keys = (info.keys || []).filter(function (k) {
      return k.indexOf(cache.PREFIX + 'qr:') === 0 && k !== cache.PREFIX + keepKey
    })
    if (keys.length < MAX_B64) return
    const dated = keys
      .map(function (k) {
        let doc = null
        try { doc = wx.getStorageSync(k) } catch (e) {}
        return { k: k, at: (doc && doc.at) || 0 }
      })
      .sort(function (a, b) { return a.at - b.at })
    dated.slice(0, dated.length - MAX_B64 + 1).forEach(function (d) {
      cache.drop(d.k.slice(cache.PREFIX.length))
    })
  } catch (e) {}
}

/**
 * 云端整房数据里已经带了 qrFileID（get / join 都会返回整房）。
 * 直接写进本机缓存，别的设备进房时就少一次「取码」往返。
 */
function seed(code, fileID) {
  if (!code || !fileID) return
  const key = 'qr:' + code
  const hit = cache.read(key)
  if (!hit.has || !hit.value || hit.value.fileID !== fileID) {
    // 保住已存的 base64：只补 fileID，别把更快的那个抹了
    const b64 = hit.has && hit.value && hit.value.b64 ? hit.value.b64 : ''
    cache.write(key, { fileID: fileID, b64: b64, at: Date.now() })
  }
  prefetch(code, fileID)
}

/** 进房后悄悄预取，等用户点「邀请」时直接命中缓存 */
function prewarm(code) {
  if (!code) return
  roomQrcode(code).catch(function () {})
}

/** 从扫码 / 链接 / scene 里解析房号 */
function parseCode(text) {
  const s = String(text || '')
  if (!s) return ''
  let m = s.match(/(?:code|c)=(\d{6})/)
  if (m) return m[1]
  m = s.match(/(\d{6})/)
  return m ? m[1] : ''
}

/**
 * 小程序码 / 分享卡片的入口参数：scene 可能带 %3D 转义，
 * 也可能非法（decodeURIComponent 会抛），统一在这里吃掉。
 */
function sceneCode(raw) {
  let text = String(raw || '')
  try {
    text = decodeURIComponent(text)
  } catch (e) {}
  return parseCode(text)
}

module.exports = {
  roomQrcode: roomQrcode,
  prewarm: prewarm,
  seed: seed,
  localPath: localPath,
  srcOf: srcOf,
  miniEnv: miniEnv,
  parseCode: parseCode,
  sceneCode: sceneCode
}
