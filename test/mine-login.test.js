/**
 * 「我的」页登录态刷新回归。
 *
 * 用户实测的问题：退出登录后再点登录，牌桌数刷新了，但页面仍停在
 * 「微信一键登录」卡、昵称头像不出来 —— 根因是登录成功后只更新了
 * nick/avatar，没有把 loggedOut 一起翻回 false，模板因此一直走登录分支。
 *
 * 这里直接跑页面逻辑，锁住「登录一次就同时恢复昵称头像与登录态」。
 */
const assert = require('assert')

const store = {}
let server = { nick: '钟小言', avatar: 'cloud://env/avatars/openid-1.png', profileSet: true }

function storage(k, v) {
  if (v === undefined) return store[k] === undefined ? '' : store[k]
  store[k] = v
}

global.wx = {
  getStorageSync: function (k) { return storage(k) },
  setStorageSync: function (k, v) { storage(k, v) },
  removeStorageSync: function (k) { delete store[k] },
  getStorageInfoSync: function () { return { keys: Object.keys(store), currentSize: 1, limitSize: 10240 } },
  getWindowInfo: function () { return { statusBarHeight: 44, windowWidth: 375 } },
  getMenuButtonBoundingClientRect: function () { return { top: 48, height: 32, left: 278 } },
  showToast: function () {},
  showModal: function (o) { if (o.success) o.success({ confirm: true }) },
  showLoading: function () {},
  hideLoading: function () {},
  getFileSystemManager: function () {
    return { saveFile: function (o) { o.success({ savedFilePath: 'wxfile://usr/avatar.png' }) } }
  },
  cloud: {
    callFunction: function (opt) {
      const d = opt.data || {}
      if (opt.name === 'login') {
        if (d.action === 'update') {
          server = { nick: d.nick, avatar: d.avatar || server.avatar, profileSet: true }
          return Promise.resolve({ result: { ok: true, openid: 'openid-1', profile: Object.assign({}, server), needProfile: false } })
        }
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
      // 汇总文档：我的页三个数字
      if (opt.name === 'room' && d.action === 'stats') {
        return Promise.resolve({ result: { ok: true, data: { all: 6, playing: 2, ended: 4 } } })
      }
      return Promise.resolve({ result: { ok: true, ver: 'v8', data: [] } })
    },
    uploadFile: function (opt) {
      const res = { fileID: 'cloud://env/avatars/openid-1.png' }
      if (opt.success) return opt.success(res)
      return Promise.resolve(res)
    }
  }
}

global.getApp = function () { return { globalData: { cloudReady: true, env: 'env-test' } } }
global.getCurrentPages = function () { return [] }

let pageConfig = null
global.Page = function (cfg) { pageConfig = cfg }

const api = require('../miniprogram/utils/api.js')
require('../miniprogram/pages/mine/mine.js')

function makePage() {
  // 模拟框架：data + setData（支持 'a.b' 路径）
  const page = Object.assign({}, pageConfig)
  page.data = JSON.parse(JSON.stringify(pageConfig.data || {}))
  page.setData = function (patch) {
    Object.keys(patch).forEach(function (key) {
      if (key.indexOf('.') < 0) {
        page.data[key] = patch[key]
        return
      }
      const parts = key.split('.')
      let cur = page.data
      for (let i = 0; i < parts.length - 1; i++) {
        if (!cur[parts[i]]) cur[parts[i]] = {}
        cur = cur[parts[i]]
      }
      cur[parts[parts.length - 1]] = patch[key]
    })
  }
  page.getTabBar = function () { return { setData: function () {} } }
  return page
}

function tick(times) {
  let p = Promise.resolve()
  for (let i = 0; i < (times || 4); i++) p = p.then(function () { return null })
  return p
}

let passed = 0
async function ok(name, fn) {
  await fn()
  passed++
  console.log('  OK  ' + name)
}

;(async function () {
  console.log('\n【我的页 · 登录态刷新】')

  await ok('已登录时进入：显示昵称头像，不显示登录卡', async function () {
    const page = makePage()
    page.onShow()
    await page.applyProfile()
    assert.strictEqual(page.data.loggedOut, false, '不应显示登录卡')
    assert.strictEqual(page.data.nick, '钟小言')
    assert.strictEqual(page.data.avatar, 'cloud://env/avatars/openid-1.png')
  })

  await ok('退出登录后：登录卡出现，昵称头像清空', async function () {
    const page = makePage()
    page.onShow()
    await page.applyProfile()
    page.onLogout()
    await tick()
    assert.strictEqual(page.data.loggedOut, true, '应显示登录卡')
    assert.strictEqual(page.data.nick, '')
    assert.strictEqual(page.data.avatar, '')
  })

  await ok('退出再登录：昵称头像与登录态同时回来（用户实测的那个 bug）', async function () {
    const page = makePage()
    page.onShow()
    await page.applyProfile()
    page.onLogout()
    await tick()
    assert.strictEqual(page.data.loggedOut, true)

    page.onLogin()
    await tick(6)
    assert.strictEqual(page.data.loggedOut, false, '登录后必须退出登录卡分支')
    assert.strictEqual(page.data.nick, '钟小言', '登录后昵称应立即出现')
    assert.strictEqual(page.data.avatar, 'cloud://env/avatars/openid-1.png', '登录后头像应立即出现')
    assert.strictEqual(page.data.profileSet, true)
    assert.strictEqual(page.data.logging, false, '登录中状态要收起')
  })

  await ok('云端档案被清空时退出再登录：用本机留档恢复昵称', async function () {
    // 最坏情况：users 档案被重置成占位昵称
    server = { nick: '玩家8484', avatar: '', profileSet: false }
    const page = makePage()
    page.onShow()
    await page.applyProfile()
    page.onLogout()
    await tick()
    page.onLogin()
    await tick(6)
    assert.strictEqual(page.data.loggedOut, false)
    assert.strictEqual(page.data.nick, '钟小言', '应恢复成退出前的昵称')
    assert.strictEqual(page.data.profileSet, true)
  })

  await ok('未登录时首页/我的页统计归零，不再拉列表', async function () {
    api.logout()
    const page = makePage()
    page.onShow()
    await tick()
    assert.strictEqual(page.data.loggedOut, true)
    assert.strictEqual(page.data.roomCount, 0)
    assert.strictEqual(page.data.playingCount, 0)
  })

  console.log('\n通过 ' + passed + ' 项')
})().catch(function (e) {
  console.error('\nFAIL ' + (e && e.message))
  console.error(e && e.stack)
  process.exit(1)
})
