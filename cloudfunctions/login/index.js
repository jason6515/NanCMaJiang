/**
 * 登录 / 用户资料云函数。
 *
 * 微信小程序没有账号密码：OPENID 就是账号，云函数每次都能从上下文拿到。
 * 所以「登录」= 拿 openid + 读（或建）users/<openid> 档案：
 *   - 第一次进：建档案，返回 needProfile = true，前端引导一次头像昵称；
 *   - 之后每次：直接从云端档案回昵称头像，不用再设置。
 *
 * 头像存云存储 avatars/<openid>.png，数据库只存 fileID，
 * 这样别人也能看到（本机临时路径别人读不到）。
 */
const cloud = require('wx-server-sdk')
const security = require('./security.js')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const _ = db.command
const USERS = 'users'
const ROOMS = 'rooms'
const MAX_NICK = 12
let ensured = false

async function ensureCollection() {
  if (ensured) return
  try {
    await db.createCollection(USERS)
  } catch (e) {}
  ensured = true
}

function cleanNick(v) {
  return String(v || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NICK)
}

function defaultNick(openid) {
  const tail = String(openid || '').slice(-4) || String(Math.floor(Math.random() * 9000) + 1000)
  return '玩家' + tail
}

function isCloudFile(v) {
  return typeof v === 'string' && v.indexOf('cloud://') === 0
}

/** 头像只允许指向自己名下的云存储路径 avatars/<openid>... */
function isOwnAvatar(fileID, openid) {
  const marker = '/avatars/' + openid
  const s = String(fileID || '')
  const i = s.indexOf(marker)
  if (i < 0) return false
  const next = s.charAt(i + marker.length)
  return next === '' || next === '.' || next === '-' || next === '/'
}

function shape(doc) {
  return {
    nick: doc.nick || '',
    avatar: doc.avatar || '',
    profileSet: !!doc.profileSet,
    createdAt: doc.createdAt || 0,
    loginCount: doc.loginCount || 1
  }
}

async function getDoc(openid) {
  try {
    const res = await db.collection(USERS).doc(openid).get()
    return res && res.data ? res.data : null
  } catch (e) {
    return null
  }
}

/**
 * 老用户救急：users 还没建档时，从他在牌桌座位上的昵称头像把资料找回来。
 * 早期版本只把昵称写在 rooms.seats 里，头像只存在本机，这里能救回昵称。
 */
async function seedFromRooms(openid) {
  const read = async function (where) {
    const res = await db
      .collection(ROOMS)
      .where(where)
      .orderBy('updatedAt', 'desc')
      .limit(6)
      .field({ seats: true })
      .get()
    return res.data || []
  }
  const pick = function (rooms) {
    for (let i = 0; i < rooms.length; i++) {
      const seats = rooms[i].seats || []
      for (let k = 0; k < seats.length; k++) {
        const s = seats[k]
        if (s && s.openid === openid && s.nick) {
          return { nick: cleanNick(s.nick), avatar: isCloudFile(s.avatar) ? s.avatar : '' }
        }
      }
    }
    return null
  }
  try {
    const hit = pick(await read({ viewOpenids: openid }))
    if (hit) return hit
  } catch (e) {}
  try {
    return pick(await read(_.or([{ memberOpenids: openid }, { ownerOpenid: openid }])))
  } catch (e) {
    return null
  }
}

/** 建档（并发两次也只留一条：_id 固定为 openid） */
async function ensureUser(openid) {
  await ensureCollection()
  const doc = await getDoc(openid)
  if (doc) return { doc: doc, created: false }
  const now = Date.now()
  const seed = await seedFromRooms(openid)
  const fresh = {
    _id: openid,
    nick: seed && seed.nick ? seed.nick : defaultNick(openid),
    avatar: seed && seed.avatar ? seed.avatar : '',
    profileSet: !!(seed && seed.nick),
    createdAt: now,
    updatedAt: now,
    lastLoginAt: now,
    loginCount: 1
  }
  try {
    await db.collection(USERS).add({ data: fresh })
  } catch (e) {
    // 并发下已被另一路创建
    const again = await getDoc(openid)
    if (again) return { doc: again, created: false }
    throw e
  }
  return { doc: fresh, created: true }
}

/**
 * 改名 / 换头像后，把还在进行中的房间座位一起刷新，
 * 牌桌上立刻看到新名字，不用等下次入座。只动最近 10 桌，控制写次数。
 */
async function syncSeats(openid, nick, avatar) {
  try {
    const res = await db
      .collection(ROOMS)
      .where({ viewOpenids: openid, status: _.neq('ended') })
      .orderBy('updatedAt', 'desc')
      .limit(10)
      .field({ _id: true, seats: true, code: true })
      .get()

    await Promise.all(
      res.data.map(function (room) {
        const seats = room.seats || []
        let idx = -1
        for (let i = 0; i < seats.length; i++) {
          if (seats[i] && seats[i].openid === openid) { idx = i; break }
        }
        if (idx < 0) return null
        const patch = {}
        patch['seats.' + idx + '.nick'] = nick
        if (avatar) patch['seats.' + idx + '.avatar'] = avatar
        return db.collection(ROOMS).doc(room._id).update({ data: patch }).catch(function () {})
      })
    )
  } catch (e) {
    // 同步失败不影响资料保存
  }
}

exports.main = async (event) => {
  event = event || {}
  const ctx = cloud.getWXContext()
  const openid = ctx.OPENID || ''
  const action = event.action || 'login'

  if (!openid) {
    return { ok: false, msg: '没拿到微信身份，请在小程序内使用', openid: '', profile: null }
  }

  try {
    if (action === 'update') {
      const nick = cleanNick(event.nick)
      if (!nick) return { ok: false, msg: '昵称不能为空' }
      if (event.avatar !== undefined && event.avatar && !isCloudFile(event.avatar)) {
        return { ok: false, msg: '头像还没上传成功，请重试' }
      }

      const hit = await ensureUser(openid)
      const oldAvatar = hit.doc.avatar || ''
      const hasNewAvatar = event.avatar !== undefined && !!event.avatar && event.avatar !== oldAvatar
      if (hasNewAvatar && !isOwnAvatar(event.avatar, openid)) {
        return { ok: false, msg: '头像地址无效，请重新上传' }
      }

      // 内容安全检测：昵称、新头像先过微信官方接口，不通过直接拒绝、不写库；
      // 昵称没改就不重复检测，省接口额度（未上架小程序 msgSecCheck 每天限 100 次）
      if (nick !== (hit.doc.nick || '')) {
        const textCheck = await security.checkText(nick, openid, 1)
        if (!textCheck.ok) {
          if (hasNewAvatar) await security.removeFile(event.avatar)
          return { ok: false, msg: textCheck.msg }
        }
      }
      if (hasNewAvatar) {
        const imgCheck = await security.checkImage(event.avatar)
        if (!imgCheck.ok) {
          await security.removeFile(event.avatar)
          return { ok: false, msg: imgCheck.msg }
        }
      }

      const now = Date.now()
      const patch = { nick: nick, updatedAt: now, profileSet: true, lastLoginAt: now }
      if (event.avatar !== undefined) patch.avatar = event.avatar || ''
      await db.collection(USERS).doc(openid).update({ data: patch })

      const avatar = event.avatar !== undefined ? event.avatar || '' : oldAvatar
      await syncSeats(openid, nick, avatar)
      if (hasNewAvatar && oldAvatar && isOwnAvatar(oldAvatar, openid)) {
        await security.removeFile(oldAvatar)
      }
      return {
        ok: true,
        openid: openid,
        profile: Object.assign(shape(hit.doc), {
          nick: nick,
          avatar: avatar,
          profileSet: true
        }),
        needProfile: false,
        isNew: false
      }
    }

    // 默认登录：建档 + 记一次登录，返回云端档案
    const hit = await ensureUser(openid)
    const now = Date.now()
    if (!hit.created) {
      await db.collection(USERS).doc(openid).update({
        data: { lastLoginAt: now, loginCount: _.inc(1) }
      })
      // 档案还是默认昵称（历史遗留的空档）：从牌桌座位把昵称找回来，只做一次
      if (!hit.doc.profileSet) {
        const seed = await seedFromRooms(openid)
        if (seed && seed.nick) {
          const patch = { nick: seed.nick, profileSet: true, updatedAt: now }
          if (seed.avatar) patch.avatar = seed.avatar
          await db.collection(USERS).doc(openid).update({ data: patch })
          hit.doc = Object.assign({}, hit.doc, patch)
        }
      }
    }
    return {
      ok: true,
      openid: openid,
      appid: ctx.APPID || '',
      unionid: ctx.UNIONID || '',
      env: ctx.ENV || '',
      profile: shape(hit.doc),
      needProfile: !hit.doc.profileSet,
      isNew: hit.created,
      at: now
    }
  } catch (e) {
    return { ok: false, msg: e.message || '登录服务异常', openid: openid, profile: null }
  }
}
