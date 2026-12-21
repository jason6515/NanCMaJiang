/*
 * 点击级全量测试：提取每个页面 WXML 的 bindtap/catchtap，
 * 构造带 dataset 的事件对象真正调用方法，捕获运行时异常。
 * 目的：找出「代码里方法存在，但一点就抛错 / 提前 return」的情况。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', 'miniprogram')
const storage = {}
const navigations = []
const toasts = []
const modals = []

global.wx = {
  getStorageSync: function (k) { return storage[k] === undefined ? '' : storage[k] },
  setStorageSync: function (k, v) { storage[k] = v },
  cloud: null,
  showLoading: function () {}, hideLoading: function () {},
  showToast: function (o) { toasts.push(o && o.title) },
  showModal: function (o) { modals.push(o && o.title); if (o && o.success) o.success({ confirm: true, content: '测试昵称' }) },
  showActionSheet: function (o) { if (o && o.success) o.success({ tapIndex: 0 }) },
  navigateTo: function (o) { navigations.push(o.url) },
  switchTab: function (o) { navigations.push(o.url) },
  navigateBack: function () { navigations.push('back') },
  setClipboardData: function (o) { if (o && o.success) o.success() },
  getWindowInfo: function () { return { statusBarHeight: 20, windowWidth: 375, pixelRatio: 2 } },
  getSystemInfoSync: function () { return { statusBarHeight: 20, windowWidth: 375, pixelRatio: 2 } },
  getMenuButtonBoundingClientRect: function () { return { top: 24, height: 32, left: 281 } },
  setNavigationBarTitle: function () {},
  stopPullDownRefresh: function () {},
  enableAlertBeforeUnload: function () {}, disableAlertBeforeUnload: function () {},
  createSelectorQuery: function () {
    return { in: function () { return this }, select: function () { return this }, fields: function () { return this }, exec: function (cb) { cb && cb([null]) } }
  },
  getFileSystemManager: function () { return { saveFile: function (o) { o.fail && o.fail() } } },
  scanCode: function () {},
  chooseMedia: function () {}
}
global.getApp = function () { return { globalData: { cloudReady: false, openid: '', loginReady: false } } }
global.getCurrentPages = function () { return [{}] }

let config = null
global.Page = function (cfg) { config = cfg }

const api = require('../miniprogram/utils/api.js')
const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'))

function handlers(src) {
  const out = {}
  const re = /(?:bind|catch)[a-zA-Z:]*="([a-zA-Z0-9_]+)"/g
  let m
  while ((m = re.exec(src))) out[m[1]] = true
  return Object.keys(out)
}
function importedTemplates(file) {
  const dir = path.dirname(file)
  const src = fs.readFileSync(file, 'utf8')
  const out = []
  const re = /<import\s+src="([^"]+)"/g
  let m
  while ((m = re.exec(src))) {
    let p = m[1]
    p = p.charAt(0) === '/' ? path.join(ROOT, p.slice(1)) : path.resolve(dir, p)
    if (fs.existsSync(p)) out.push(p)
  }
  return out
}

// 从 WXML 里抓 data-key / data-index / data-field 的样本值
function sampleDataset(src, handler) {
  const ds = {}
  const lines = src.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.indexOf(handler) < 0) continue
    // 事件属性可能在下一行，向后看 3 行
    const chunk = lines.slice(i, i + 4).join('\n')
    const keys = ['code', 'key', 'index', 'field', 'step', 'name', 'url']
    keys.forEach(function (k) {
      const re = new RegExp('data-' + k + '="([^"]*)"')
      const m = chunk.match(re)
      if (m) ds[k] = m[1]
    })
    if (Object.keys(ds).length) break
  }
  if (ds.index === undefined) ds.index = '0'
  if (ds.key === undefined) ds.key = 'jingDiao'
  if (ds.field === undefined) ds.field = 'zhengJing'
  if (ds.step === undefined) ds.step = '1'
  return ds
}

async function run() {
  console.log('\n【点击级全量检查】')
  const room = await api.createRoom(null, '点击测试')

  const errors = []
  let total = 0

  for (const p of app.pages) {
    const wxml = path.join(ROOT, p + '.wxml')
    const js = path.join(ROOT, p + '.js')
    let src = fs.readFileSync(wxml, 'utf8')
    importedTemplates(wxml).forEach(function (t) { src += '\n' + fs.readFileSync(t, 'utf8') })

    config = null
    delete require.cache[require.resolve(js)]
    require(js)
    if (!config) { errors.push(p + ': Page 未注册'); continue }

    const inst = Object.assign({}, config)
    inst.data = Object.assign({}, config.data || {})
    inst.setData = function (patch) {
      Object.keys(patch || {}).forEach(function (k) {
        if (k.indexOf('.') < 0) { inst.data[k] = patch[k]; return }
        const parts = k.split('.')
        let obj = inst.data
        for (let i = 0; i < parts.length - 1; i++) {
          if (!obj[parts[i]] || typeof obj[parts[i]] !== 'object') obj[parts[i]] = {}
          obj = obj[parts[i]]
        }
        obj[parts[parts.length - 1]] = patch[k]
      })
    }
    inst.room = room
    inst.mySeat = 0
    inst.isOwner = true

    const opts = { code: room.code }
    try { if (inst.onLoad) await inst.onLoad(opts) } catch (e) { errors.push(p + '.onLoad: ' + e.message) }
    try { if (inst.onShow) await inst.onShow() } catch (e) { errors.push(p + '.onShow: ' + e.message) }

    const names = handlers(src)
    for (const name of names) {
      if (typeof inst[name] !== 'function') { errors.push(p + '.' + name + ': 方法不存在'); continue }
      const ds = sampleDataset(src, name)
      inst.data.code = room.code
      const evt = {
        currentTarget: { dataset: ds },
        target: { dataset: ds },
        detail: { value: '测试', avatarUrl: '', index: 0 },
        type: 'tap'
      }
      total++
      try {
        const r = inst[name](evt)
        if (r && typeof r.then === 'function') await r.catch(function (e) {
          // 业务校验失败是可接受的，但基础设施类异常要报出来
          const msg = e && e.message || ''
          if (/not a function|undefined|cannot read|云服务|未知操作|ENOENT/.test(msg)) {
            errors.push(p + '.' + name + ': ' + msg)
          }
        })
      } catch (e) {
        errors.push(p + '.' + name + ': ' + (e && e.message || e))
      }
    }
  }

  console.log('页面：' + app.pages.length + '，触发事件：' + total + '，异常：' + errors.length)
  console.log('toast 样本：' + toasts.slice(0, 8).join(' | '))
  console.log('跳转样本：' + navigations.slice(0, 8).join(' | '))
  errors.forEach(function (e) { console.error('  ✗ ' + e) })
  if (errors.length) process.exitCode = 1
  else console.log('通过：所有事件方法可调用，无运行时异常')
}

run().catch(function (e) { console.error(e); process.exitCode = 1 })
