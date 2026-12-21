/**
 * 内容安全检测 + 邀请转发入口，运行：node test/content-security.test.js
 *
 * 锁住三件事：
 *   1. 文本 / 图片走微信官方内容安全接口（msgSecCheck v2 / imgSecCheck）；
 *   2. login 云函数 update：违规昵称 / 头像被拒且不写库，被拦头像从云存储删除；
 *   3. 邀请弹窗已去掉「转发给好友」按钮，只留复制房号与扫码。
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const Module = require('module')

/* ------------------------- 内存数据库 ------------------------- */
const tables = { users: {}, rooms: {} }
let openid = 'u1'

function cmd(op) {
  return function (v) { return { $op: op, v: v } }
}
const _ = { neq: cmd('neq'), lt: cmd('lt'), gt: cmd('gt'), inc: cmd('inc'), or: cmd('or') }

function getPath(doc, p) {
  return p.split('.').reduce(function (cur, k) { return cur === null || cur === undefined ? undefined : cur[k] }, doc)
}
function setPath(doc, p, v) {
  const parts = p.split('.')
  let cur = doc
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {}
    cur = cur[parts[i]]
  }
  cur[parts[parts.length - 1]] = v
}
function matchOne(doc, cond) {
  if (!cond) return true
  if (cond.$op === 'or') return cond.v.some(function (c) { return matchOne(doc, c) })
  return Object.keys(cond).every(function (k) {
    const raw = cond[k]
    const val = getPath(doc, k)
    if (raw && raw.$op === 'neq') return val !== raw.v
    if (raw && raw.$op === 'or') return matchOne(doc, raw)
    if (Array.isArray(val) && typeof raw !== 'object') return val.indexOf(raw) >= 0
    return JSON.stringify(val) === JSON.stringify(raw)
  })
}
function applyPatch(doc, data) {
  Object.keys(data || {}).forEach(function (k) {
    const v = data[k]
    if (v && v.$op === 'inc') return setPath(doc, k, Number(getPath(doc, k) || 0) + v.v)
    setPath(doc, k, v)
  })
}

const db = {
  command: _,
  createCollection: async function (name) { if (!tables[name]) tables[name] = {} },
  collection: function (name) {
    function rows() { return Object.keys(tables[name] || {}).map(function (id) { return tables[name][id] }) }
    function query(cond) {
      let limitN = 100
      const api = {
        orderBy: function () { return api },
        field: function () { return api },
        limit: function (n) { limitN = n; return api },
        get: async function () {
          return { data: rows().filter(function (d) { return matchOne(d, cond) }).slice(0, limitN).map(function (d) { return JSON.parse(JSON.stringify(d)) }) }
        }
      }
      return api
    }
    return {
      doc: function (id) {
        return {
          get: async function () {
            const d = tables[name][id]
            if (!d) throw new Error('document not exists')
            return { data: JSON.parse(JSON.stringify(d)) }
          },
          add: async function (o) {
            if (tables[name][o.data._id]) throw new Error('duplicate')
            tables[name][o.data._id] = JSON.parse(JSON.stringify(o.data))
            return { _id: o.data._id }
          },
          update: async function (o) {
            if (!tables[name][id]) throw new Error('document not exists')
            applyPatch(tables[name][id], o.data)
            return { stats: { updated: 1 } }
          }
        }
      },
      add: async function (o) {
        const id = o.data._id || ('id' + (Object.keys(tables[name]).length + 1))
        tables[name][id] = Object.assign({}, JSON.parse(JSON.stringify(o.data)), { _id: id })
        return { _id: id }
      },
      where: function (cond) { return query(cond) }
    }
  }
}

/* ------------------------- 可替换的内容安全实现 ------------------------- */
let msgImpl = async function () { return { errCode: 0, result: { suggest: 'pass', label: 100 } } }
let imgImpl = async function () { return { errCode: 0 } }
let msgCalls = []
let imgCalls = []
let downloadImpl = async function () { return { fileContent: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]) } }
let deleted = []

const fakeSdk = {
  DYNAMIC_CURRENT_ENV: 'dyn',
  init: function () {},
  database: function () { return db },
  getWXContext: function () { return { OPENID: openid, APPID: 'wx', ENV: 'test' } },
  openapi: {
    security: {
      msgSecCheck: async function (args) {
        msgCalls.push(Object.assign({}, args))
        return msgImpl(args)
      },
      imgSecCheck: async function (args) {
        imgCalls.push(args)
        return imgImpl(args)
      }
    }
  },
  downloadFile: async function (o) { return downloadImpl(o) },
  deleteFile: async function (o) { deleted = deleted.concat(o.fileList || []); return {} }
}

const load = Module._load
Module._load = function (request) {
  if (request === 'wx-server-sdk') return fakeSdk
  return load.apply(this, arguments)
}

const security = require('../cloudfunctions/login/security.js')
const loginFn = require('../cloudfunctions/login/index.js')

function call(data) {
  return loginFn.main(Object.assign({}, data))
}

let passed = 0
async function ok(name, fn) {
  await fn()
  passed++
  console.log('  OK  ' + name)
}

;(async function () {
  console.log('\n【内容安全检测模块】')

  await ok('文本检测通过：带 openid / scene / version 2 调 msgSecCheck', async function () {
    msgCalls = []
    const r = await security.checkText('正常昵称', 'u1', 1)
    assert.strictEqual(r.ok, true)
    assert.strictEqual(msgCalls.length, 1)
    assert.strictEqual(msgCalls[0].version, 2)
    assert.strictEqual(msgCalls[0].scene, 1)
    assert.strictEqual(msgCalls[0].openid, 'u1')
    assert.strictEqual(msgCalls[0].content, '正常昵称')
  })

  await ok('文本检测：risky / review 都拦下', async function () {
    msgImpl = async function () { return { errCode: 0, result: { suggest: 'risky', label: 20001 } } }
    assert.strictEqual((await security.checkText('坏', 'u1', 1)).ok, false)
    msgImpl = async function () { return { errCode: 0, result: { suggest: 'review', label: 100 } } }
    assert.strictEqual((await security.checkText('坏', 'u1', 1)).ok, false)
    msgImpl = async function () { throw { errCode: 87014, errMsg: 'risky content' } }
    const r3 = await security.checkText('坏', 'u1', 1)
    assert.strictEqual(r3.ok, false)
    assert.ok(/涉嫌违规/.test(r3.msg))
    msgImpl = async function () { throw new Error('openapi fail') }
    const r4 = await security.checkText('坏', 'u1', 1)
    assert.strictEqual(r4.ok, false, '接口异常时不放行未检测内容')
    msgImpl = async function () { return { errCode: 0, result: { suggest: 'pass', label: 100 } } }
  })

  await ok('图片检测：通过 / 违规 / 超 1MB / 接口异常', async function () {
    imgCalls = []
    let r = await security.checkImage('cloud://env/avatars/u1-1.png')
    assert.strictEqual(r.ok, true)
    assert.strictEqual(imgCalls.length, 1)
    assert.strictEqual(imgCalls[0].media.contentType, 'image/png')

    imgImpl = async function () { throw { errCode: 87014, errMsg: 'risky content' } }
    r = await security.checkImage('cloud://env/avatars/u1-1.png')
    assert.strictEqual(r.ok, false)
    assert.ok(/涉嫌违规/.test(r.msg))

    imgImpl = async function () { throw new Error('openapi fail') }
    r = await security.checkImage('cloud://env/avatars/u1-1.png')
    assert.strictEqual(r.ok, false, '接口异常时不放行未检测图片')

    imgImpl = async function () { return { errCode: 0 } }
    const big = Buffer.alloc(1024 * 1024 + 1, 0)
    downloadImpl = async function () { return { fileContent: big } }
    r = await security.checkImage('cloud://env/avatars/u1-big.png')
    assert.strictEqual(r.ok, false)
    assert.ok(/过大/.test(r.msg))
    downloadImpl = async function () { return { fileContent: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]) } }
  })

  console.log('\n【login 云函数 · 资料更新】')

  await ok('违规昵称被拒且不写库', async function () {
    openid = 'u1'
    msgImpl = async function () { return { errCode: 0, result: { suggest: 'risky', label: 20001 } } }
    const r = await call({ action: 'update', nick: '违规昵称' })
    assert.strictEqual(r.ok, false)
    assert.ok(/涉嫌违规/.test(r.msg))
    assert.notStrictEqual(tables.users.u1.nick, '违规昵称', '违规昵称不能落库')
    assert.strictEqual(tables.users.u1.profileSet, false)
    msgImpl = async function () { return { errCode: 0, result: { suggest: 'pass', label: 100 } } }
  })

  await ok('正常昵称通过并落库', async function () {
    const r = await call({ action: 'update', nick: '钟小言' })
    assert.strictEqual(r.ok, true)
    assert.strictEqual(tables.users.u1.nick, '钟小言')
    assert.strictEqual(tables.users.u1.profileSet, true)
  })

  await ok('违规头像被拒：不写库，且删除刚上传的云文件', async function () {
    deleted = []
    openid = 'u1'
    imgImpl = async function () { throw { errCode: 87014, errMsg: 'risky content' } }
    const fileID = 'cloud://env.avatars/avatars/u1-123.png'
    const r = await call({ action: 'update', nick: '钟小言', avatar: fileID })
    assert.strictEqual(r.ok, false)
    assert.ok(/涉嫌违规/.test(r.msg))
    assert.notStrictEqual(tables.users.u1.avatar, fileID, '违规头像不能落库')
    assert.ok(deleted.indexOf(fileID) >= 0, '被拦下的头像要从云存储删掉')
    imgImpl = async function () { return { errCode: 0 } }
  })

  await ok('别人的头像路径不能用', async function () {
    const r = await call({ action: 'update', nick: '钟小言', avatar: 'cloud://env.avatars/avatars/u2-1.png' })
    assert.strictEqual(r.ok, false)
    assert.ok(/无效/.test(r.msg))
  })

  await ok('正常头像通过：写库并删除旧头像', async function () {
    deleted = []
    const fileID = 'cloud://env.avatars/avatars/u1-456.png'
    const r = await call({ action: 'update', nick: '钟小言', avatar: fileID })
    assert.strictEqual(r.ok, true)
    assert.strictEqual(tables.users.u1.avatar, fileID)

    const oldID = fileID
    deleted = []
    const nextID = 'cloud://env.avatars/avatars/u1-789.png'
    const r2 = await call({ action: 'update', nick: '钟小言', avatar: nextID })
    assert.strictEqual(r2.ok, true)
    assert.strictEqual(tables.users.u1.avatar, nextID)
    assert.ok(deleted.indexOf(oldID) >= 0, '换头像成功后旧头像应删除')
  })

  console.log('\n【邀请入口 · 只留复制房号 + 扫码】')

  await ok('邀请弹窗里不再有 open-type="share" 的「转发给好友」按钮', async function () {
    const root = path.join(__dirname, '..', 'miniprogram')
    const indexWxml = fs.readFileSync(path.join(root, 'pages/index/index.wxml'), 'utf8')
    const roomWxml = fs.readFileSync(path.join(root, 'pages/room/room.wxml'), 'utf8')
    const qrBox = fs.readFileSync(path.join(root, 'templates/qr-box.wxml'), 'utf8')
    assert.ok(indexWxml.indexOf('open-type="share"') < 0, '首页建房邀请弹窗不应再有转发按钮')
    assert.ok(roomWxml.indexOf('open-type="share"') < 0, '房间邀请弹窗不应再有转发按钮')
    assert.ok(qrBox.indexOf('转发给好友') < 0, '二维码提示不应再引导转发')
  })

  console.log('\n通过 ' + passed + ' 项')
})().catch(function (e) {
  console.error('\nFAIL ' + (e && e.message))
  console.error(e && e.stack)
  process.exit(1)
})
