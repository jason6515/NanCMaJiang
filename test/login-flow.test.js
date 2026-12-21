/**
 * 微信登录 / 资料保存 / 退出登录
 * 运行：node test/login-flow.test.js
 *
 * 锁住三件事：
 *   1. 第一次进来自动建档，只提示一次完善资料；
 *   2. 之后再登录直接从云端档案回昵称头像，不用重新设置；
 *   3. 退出登录清本地态、列表不再拉取，重新登录能把资料拿回来。
 */
const assert = require('assert')

const store = {}
const calls = []
let server = null // 云端 users/<openid> 档案
let rejectUpdate = '' // 模拟登录云函数的内容安全拒绝文案

function storage(k, v) {
  if (v === undefined) return store[k] === undefined ? '' : store[k]
  store[k] = v
}

global.wx = {
  getStorageSync: function (k) { return storage(k) },
  setStorageSync: function (k, v) { storage(k, v) },
  removeStorageSync: function (k) { delete store[k] },
  getStorageInfoSync: function () { return { keys: Object.keys(store), currentSize: 1, limitSize: 10240 } },
  getFileSystemManager: function () {
    return {
      saveFile: function (o) { o.success({ savedFilePath: 'wxfile://usr/avatar.png' }) }
    }
  },
  cloud: {
    callFunction: function (opt) {
      const d = opt.data || {}
      calls.push(opt.name + ':' + (d.action || 'login'))
      if (opt.name === 'login') {
        if (d.action === 'update') {
          if (rejectUpdate) {
            return Promise.resolve({ result: { ok: false, msg: rejectUpdate } })
          }
          server = { nick: d.nick, avatar: d.avatar || '', profileSet: true }
          return Promise.resolve({ result: { ok: true, openid: 'openid-1', profile: Object.assign({}, server), needProfile: false } })
        }
        if (!server) server = { nick: '玩家1234', avatar: '', profileSet: false }
        return Promise.resolve({
          result: {
            ok: true,
            openid: 'openid-1',
            profile: Object.assign({}, server),
            needProfile: !server.profileSet,
            isNew: false
          }
        })
      }
      return Promise.resolve({ result: { ok: true, ver: 'v8', data: [] } })
    },
    uploadFile: function (opt) {
      calls.push('upload:' + opt.cloudPath)
      const res = { fileID: 'cloud://env/avatars/openid-1.png' }
      if (opt.success) return opt.success(res)
      return Promise.resolve(res)
    }
  }
}

global.getApp = function () {
  return { globalData: { cloudReady: true, env: 'env-test' } }
}
global.getCurrentPages = function () { return [] }

const api = require('../miniprogram/utils/api.js')

console.log('\n【登录与资料】')
let passed = 0
function ok(name, fn) {
  return Promise.resolve(fn()).then(function () {
    passed++
    console.log('  OK  ' + name)
  })
}

async function run() {
  await ok('第一次进来自动建档，并提示完善资料', async function () {
    const me = await api.login()
    assert.strictEqual(me.openid, 'openid-1')
    assert.strictEqual(me.needProfile, true)
    assert.strictEqual(api.needProfile(), true)
    assert.strictEqual(api.getProfile().profileSet, false)
    assert.strictEqual(api.loggedOut(), false)
  })

  await ok('保存昵称后云端落库，本地立刻生效', async function () {
    const p = await api.saveUserProfile({ nick: '钟小言', avatar: '' })
    assert.strictEqual(p.nick, '钟小言')
    assert.strictEqual(p.profileSet, true)
    assert.strictEqual(server.nick, '钟小言', '云端 users 档案应同步')
    assert.strictEqual(server.profileSet, true)
    assert.strictEqual(api.needProfile(), false)
  })

  await ok('换头像：本机存稳定路径，云端存 fileID', async function () {
    const p = await api.saveUserProfile({ nick: '钟小言', avatar: 'wxfile://tmp/choose.jpg' })
    assert.strictEqual(p.avatar, 'wxfile://usr/avatar.png', '本机显示用稳定路径')
    assert.strictEqual(p.avatarCloud, 'cloud://env/avatars/openid-1.png', '云端存 fileID 供别人看')
    assert.strictEqual(server.avatar, 'cloud://env/avatars/openid-1.png')
    assert.ok(calls.some(function (c) { return /^upload:avatars\/openid-1-/.test(c) }), '头像用带时间戳的新路径')
  })

  await ok('云端内容安全判定违规：报错给页面，本地与云端档案都不变', async function () {
    const before = Object.assign({}, api.getProfile())
    rejectUpdate = '内容涉嫌违规，请修改后再试'
    let err = null
    try {
      await api.saveUserProfile({ nick: '违规昵称', avatar: '' })
    } catch (e) {
      err = e
    }
    rejectUpdate = ''
    assert.ok(err && /涉嫌违规/.test(err.message), '应把云函数的拒绝文案抛出来')
    assert.strictEqual(api.getProfile().nick, before.nick, '本地昵称不应被违规内容覆盖')
    assert.strictEqual(server.nick, before.nick, '云端档案不变')
  })

  await ok('退出登录：清本地态，列表不再拉取', async function () {
    api.logout()
    assert.strictEqual(api.loggedOut(), true)
    assert.strictEqual(api.getProfile().profileSet, false)
    assert.strictEqual(api.getProfile().avatar, '')
    const rooms = await api.listRooms()
    assert.deepStrictEqual(rooms, [], '退出后不应再拉云端列表')
  })

  await ok('重新登录：云端档案直接回来，不用再设置', async function () {
    const me = await api.login({ force: true })
    assert.strictEqual(me.ok, true)
    assert.strictEqual(api.loggedOut(), false)
    assert.strictEqual(api.getProfile().nick, '钟小言')
    assert.strictEqual(api.getProfile().profileSet, true)
    assert.strictEqual(api.needProfile(), false, '老用户不该再被要求完善资料')
  })

  await ok('云端档案丢失时：重新登录用本机留档恢复，不会被「玩家xxxx」顶掉', async function () {
    api.logout()
    // 模拟最坏情况：users 里的档案被重置成占位昵称
    server = { nick: '玩家8484', avatar: '', profileSet: false }
    const me = await api.login({ force: true })
    assert.strictEqual(me.ok, true)
    const p = api.getProfile()
    assert.strictEqual(p.nick, '钟小言', '应恢复成退出前的昵称，而不是占位昵称')
    assert.strictEqual(p.profileSet, true)
    assert.strictEqual(server.nick, '钟小言', '恢复后应回写云端档案')
  })

  console.log('\n通过 ' + passed + ' 项')
}

run().catch(function (e) {
  console.error(e)
  process.exitCode = 1
})
