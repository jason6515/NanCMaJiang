/**
 * 登录态与用户档案：微信 openid 即账号，调用即登录，不弹授权框。
 *
 * 本机档案先落一份（秒显、断网可用），云端档案是权威：
 *   - 云端已建档 → 昵称头像直接回来，不用再设置；
 *   - 云端还没有（新用户 / 老数据未迁移）→ 拿本机留档回填，避免变成随机昵称。
 */
const cloud = require('./cloud.js')
const store = require('./store.js')
const cache = require('./cache.js')
const guard = require('./guard.js')
const C = require('./constants.js')

const KEY = C.KEY
/** 「玩家1234」是建档时的占位昵称，等同于还没设置 */
const PLACEHOLDER_NICK = /^玩家\d{4}$/

/** 同一时刻只跑一次登录，页面 onShow / onLaunch 都等它 */
let loginPromise = null

/** 登录态：微信小程序没有账号密码，退出 = 清本地登录态，云端数据仍绑在 openid 上 */
function loggedOut() {
  return wx.getStorageSync(KEY.LOGGED_OUT) === 1
}

function clearLoggedOut() {
  try { wx.removeStorageSync(KEY.LOGGED_OUT) } catch (e) {}
}

/**
 * 云端档案落到本地：资料已完善时以云端为准，
 * 云端还没建档才退回本机 / 退出前留的档案，头像优先本机路径（不联网也能显示）。
 */
function applyCloudProfile(cloudProfile) {
  if (!cloudProfile) return store.getProfile()
  const local = store.readProfile()
  const bak = store.readBackup()
  const nick = cloudProfile.profileSet && cloudProfile.nick
    ? cloudProfile.nick
    : (local.nick || bak.nick || cloudProfile.nick || store.getNick())
  const next = {
    nick: String(nick).slice(0, 12),
    avatar: local.avatar || bak.avatar || cloudProfile.avatar || '',
    avatarCloud: cloudProfile.avatar || local.avatarCloud || bak.avatarCloud || '',
    profileSet: !!(cloudProfile.profileSet || bak.profileSet)
  }
  store.writeProfile(next)
  if (next.nick) wx.setStorageSync(KEY.NICK, next.nick)
  return store.getProfile()
}

/** 头像压缩：内容安全图片检测限 1MB / 750×1334，先缩到 600px 宽再传，失败退回原图 */
function shrinkAvatar(path) {
  return new Promise(function (resolve) {
    if (!path || !wx.compressImage) return resolve(path)
    try {
      wx.compressImage({
        src: path,
        quality: 80,
        compressedWidth: 600,
        success: function (res) { resolve((res && res.tempFilePath) || path) },
        fail: function () { resolve(path) }
      })
    } catch (e) {
      resolve(path)
    }
  })
}

/** 头像上传云存储：每次换新路径（不覆盖旧头像），失败换带时间戳的路径再试一次 */
function uploadAvatar(tempPath, openid) {
  if (!tempPath || !cloud.enabled() || !openid) return Promise.resolve('')
  if (!wx.cloud || typeof wx.cloud.uploadFile !== 'function') return Promise.resolve('')
  return shrinkAvatar(tempPath).then(function (src) {
    const base = 'avatars/' + openid + '-' + Date.now()
    const tryUpload = function (cloudPath) {
      return new Promise(function (resolve) {
        try {
          wx.cloud.uploadFile({
            cloudPath: cloudPath,
            filePath: src,
            success: function (res) { resolve(res && res.fileID ? res.fileID : '') },
            fail: function () { resolve('') }
          })
        } catch (e) {
          resolve('')
        }
      })
    }
    return tryUpload(base + '.png').then(function (fileID) {
      if (fileID) return fileID
      return tryUpload(base + '-' + (Date.now() % 100000) + '.png')
    })
  })
}

/**
 * 头像落盘：chooseAvatar 给的是临时文件，复制到本地用户目录存一份稳定路径。
 */
function saveAvatar(tempPath) {
  return new Promise(function (resolve) {
    if (!tempPath) return resolve(store.getProfile())
    const p = store.getProfile()
    // 已经是本地稳定路径（wxfile://usr/）就直接用
    if (/^wxfile:\/\/usr/.test(tempPath)) {
      store.writeProfile(Object.assign({}, p, { avatar: tempPath }))
      return resolve(store.getProfile())
    }
    try {
      wx.getFileSystemManager().saveFile({
        tempFilePath: tempPath,
        success: function (res) {
          store.writeProfile(Object.assign({}, p, { avatar: res.savedFilePath }))
          resolve(store.getProfile())
        },
        fail: function () {
          store.writeProfile(Object.assign({}, p, { avatar: tempPath }))
          resolve(store.getProfile())
        }
      })
    } catch (e) {
      store.writeProfile(Object.assign({}, p, { avatar: tempPath }))
      resolve(store.getProfile())
    }
  })
}

/**
 * 老用户头像只存过本机路径（旧版本没上传云存储）：
 * 登录后静默补传一次，成功后把 fileID 写进云端档案，换手机也能看到。
 */
function healAvatar(localPath, openid, nick) {
  if (!localPath || !openid || !cloud.enabled()) return
  if (wx.getStorageSync(KEY.AVATAR_HEALED)) return
  uploadAvatar(localPath, openid).then(function (fileID) {
    if (!fileID) return
    cloud.callLogin('update', { nick: nick, avatar: fileID })
      .then(function (r) {
        if (!r || !r.ok) return
        wx.setStorageSync(KEY.AVATAR_HEALED, 1)
        store.setProfile({ avatarCloud: fileID })
      })
      .catch(function () {})
  }).catch(function () {})
}

/**
 * 登录：openid 是微信自带的，调用即登录，不用授权弹窗。
 * 云端档案存在 → 直接拿到昵称头像；第一次 → needProfile = true，引导一次即可。
 * 未部署 / 断网 → 退回本机标识，记分功能不受影响。
 */
function login(options) {
  const o = options || {}
  if (o.force) loginPromise = null
  if (loginPromise) return loginPromise

  if (!cloud.enabled()) {
    loginPromise = Promise.resolve({
      ok: true,
      openid: store.localOpenid(),
      local: true,
      profile: store.getProfile(),
      needProfile: false
    })
    return loginPromise
  }

  // 已主动退出：不自动再登，等用户点「微信一键登录」（force）
  if (loggedOut() && !o.force) {
    loginPromise = Promise.resolve({
      ok: true,
      openid: store.getOpenid(),
      loggedOut: true,
      profile: store.getProfile(),
      needProfile: false
    })
    return loginPromise
  }

  loginPromise = cloud.callLogin('login', {})
    .then(function (r) {
      if (r && r.openid) {
        try { wx.setStorageSync(KEY.OPENID, r.openid) } catch (e) {}
      }
      if (r && r.ok) {
        clearLoggedOut()
        const bak = store.readBackup()
        const cp = r.profile || {}
        // 云端还没有可用档案（users 刚建 / 老数据未迁移）：拿本机留档回填云端，
        // 保证「退出再登录」不会变成随机昵称
        const lost = !cp.profileSet || !cp.nick || PLACEHOLDER_NICK.test(String(cp.nick || ''))
        if (lost && bak.nick) {
          r.profile = { nick: bak.nick, avatar: cp.avatar || bak.avatarCloud || '', profileSet: true }
          r.needProfile = false
          cloud.callLogin('update', { nick: bak.nick, avatar: bak.avatarCloud || undefined })
            .then(function (u) {
              if (u && u.profile) applyCloudProfile(u.profile)
              try { wx.removeStorageSync(KEY.PROFILE_BAK) } catch (e) {}
            })
            .catch(function () {})
        }
        if (r.profile) applyCloudProfile(r.profile)
        if (bak.avatar && !bak.avatarCloud) healAvatar(bak.avatar, r.openid || store.getOpenid(), store.getProfile().nick)
        const g = cloud.appGlobal()
        if (g) g.needProfile = !!r.needProfile
        r.profile = store.getProfile()
      }
      return r || { ok: false, openid: store.localOpenid(), local: true }
    })
    .catch(function () {
      // 登录失败不影响记分：本机档案先用着
      return { ok: false, openid: store.localOpenid(), local: true, profile: store.getProfile() }
    })
  return loginPromise
}

/** 主动退出：清本地登录态与列表缓存；openid 保留，重新登录还是同一个账号 */
function logout() {
  try {
    // 退出前留一份档案：重新登录可立刻显示原来的昵称头像，不会被随机名字顶掉
    const cur = store.readProfile()
    if (cur.nick && cur.profileSet) wx.setStorageSync(KEY.PROFILE_BAK, cur)
    wx.removeStorageSync(KEY.PROFILE)
    wx.removeStorageSync(KEY.NICK)
    wx.setStorageSync(KEY.LOGGED_OUT, 1)
  } catch (e) {}
  loginPromise = Promise.resolve({
    ok: true,
    openid: store.getOpenid(),
    loggedOut: true,
    profile: { nick: '', avatar: '', avatarCloud: '', profileSet: false }
  })
  cache.clear()
  guard.reset()
  const g = cloud.appGlobal()
  if (g) g.needProfile = false
}

/**
 * 保存资料：先过云端内容安全检测（昵称 / 新头像），通过后本机与云端一起落。
 *   - 云函数判定违规：抛错给页面提示，本地档案不改；
 *   - 云通道不通：保持离线可用，只落本机（不写入没经过检测的云端头像）。
 */
function saveUserProfile(patch) {
  const p = store.getProfile()
  const nick = String((patch && patch.nick) || '').trim().slice(0, 12) || p.nick
  const raw = (patch && patch.avatar) || ''
  const avatarChanged = !!raw && raw !== p.avatar && raw !== p.avatarCloud
  const temp = avatarChanged ? raw : ''

  function finishLocal(avatarCloud) {
    return saveAvatar(temp).then(function (local) {
      const merged = store.setProfile({
        nick: nick,
        avatar: local.avatar || p.avatar || '',
        avatarCloud: avatarCloud || p.avatarCloud || '',
        profileSet: true
      })
      const g = cloud.appGlobal()
      if (g) g.needProfile = false
      try { wx.removeStorageSync(KEY.PROFILE_BAK) } catch (e) {}
      return merged
    })
  }

  return login().then(function (me) {
    if (!cloud.enabled() || (me && me.loggedOut)) return finishLocal('')
    const openid = (me && me.openid) || store.getOpenid()
    return uploadAvatar(temp, openid).then(function (fileID) {
      const payload = { nick: nick }
      if (fileID) payload.avatar = fileID
      return cloud.callLogin('update', payload).then(
        function (r) {
          if (r && r.ok === false) throw new Error(r.msg || '保存失败')
          if (!(r && r.ok && r.profile)) return finishLocal('')
          return saveAvatar(temp).then(function () {
            const applied = applyCloudProfile(r.profile)
            const merged = store.setProfile({
              nick: applied.nick,
              avatar: applied.avatar || p.avatar || '',
              avatarCloud: applied.avatarCloud || fileID || p.avatarCloud || '',
              profileSet: true
            })
            const g = cloud.appGlobal()
            if (g) g.needProfile = false
            try { wx.removeStorageSync(KEY.PROFILE_BAK) } catch (e) {}
            return merged
          })
        },
        function () {
          return finishLocal('')
        }
      )
    })
  })
}

function needProfile() {
  const g = cloud.appGlobal()
  if (typeof g.needProfile === 'boolean') return g.needProfile
  return !store.getProfile().profileSet
}

/** 当前登录 Promise（启动探测要排在它后面，否则会拿本机 id 去认「我」） */
function inflight() {
  return loginPromise
}

/** 退出后重新登录：下次 login 必须真的打一次云调用 */
function reset() {
  loginPromise = null
}

module.exports = {
  loggedOut: loggedOut,
  login: login,
  logout: logout,
  saveUserProfile: saveUserProfile,
  needProfile: needProfile,
  inflight: inflight,
  reset: reset
}
