/**
 * WXML 绑定校验：页面里 bindtap / catchtap 引用的方法必须真实存在。
 * 这类错误在小程序里只会「点了没反应」，不会报错，所以用测试兜住。
 * 运行：node test/bindings.test.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', 'miniprogram')

global.wx = {
  getStorageSync: function () { return '' },
  setStorageSync: function () {},
  getWindowInfo: function () { return { statusBarHeight: 20, pixelRatio: 2, windowWidth: 375 } },
  getSystemInfoSync: function () { return { statusBarHeight: 20, pixelRatio: 2, windowWidth: 375 } },
  getMenuButtonBoundingClientRect: function () { return { top: 24, height: 32, left: 281 } },
  showToast: function () {},
  showModal: function () {},
  showActionSheet: function () {},
  showLoading: function () {},
  hideLoading: function () {},
  navigateTo: function () {},
  navigateBack: function () {},
  switchTab: function () {},
  setClipboardData: function () {},
  stopPullDownRefresh: function () {},
  enableAlertBeforeUnload: function () {},
  disableAlertBeforeUnload: function () {},
  createSelectorQuery: function () {
    return { in: function () { return this }, select: function () { return this }, fields: function () { return this }, exec: function () {} }
  }
}
global.getApp = function () { return { globalData: {} } }
global.getCurrentPages = function () { return [{}] }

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

const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'))
let failed = 0

app.pages.forEach(function (page) {
  const wxml = path.join(ROOT, page + '.wxml')
  const js = path.join(ROOT, page + '.js')
  if (!fs.existsSync(wxml) || !fs.existsSync(js)) {
    console.log('  MISSING file  ' + page)
    failed++
    return
  }

  let config = null
  global.Page = function (cfg) { config = cfg }
  delete require.cache[require.resolve(js)]
  require(js)

  const need = handlers(fs.readFileSync(wxml, 'utf8'))
  importedTemplates(wxml).forEach(function (tpl) {
    handlers(fs.readFileSync(tpl, 'utf8')).forEach(function (h) {
      if (need.indexOf(h) < 0) need.push(h)
    })
  })

  const missing = need.filter(function (h) { return typeof config[h] !== 'function' })
  if (missing.length) {
    failed++
    console.log('  FAIL  ' + page + ' → ' + missing.join(', '))
  } else {
    console.log('  OK    ' + page + ' (' + need.length + ' 个事件)')
  }
})

// 页面上用到的 data 字段是否都在 data 或计算中出现（粗查 {{ }} 里的首字段）
const mixinSrc = fs.readFileSync(path.join(ROOT, 'utils/calcMixin.js'), 'utf8')
app.pages.forEach(function (page) {
  const wxmlFile = path.join(ROOT, page + '.wxml')
  const src = fs.readFileSync(wxmlFile, 'utf8')
  // 循环别名不是 data 字段
  const locals = { item: true, index: true }
  const aliasRe = /wx:for-(?:item|index)="([a-zA-Z0-9_]+)"/g
  let am
  while ((am = aliasRe.exec(src))) locals[am[1]] = true

  const fields = {}
  const re = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)/g
  let m
  while ((m = re.exec(src))) fields[m[1]] = true
  const code = fs.readFileSync(path.join(ROOT, page + '.js'), 'utf8') + mixinSrc
  const unknown = Object.keys(fields).filter(function (f) {
    if (locals[f]) return false
    if (['true', 'false', 'null', 'undefined'].indexOf(f) >= 0) return false
    return !new RegExp('\\b' + f + '\\s*:').test(code)
  })
  if (unknown.length) {
    failed++
    console.log('  DATA? ' + page + ' → ' + unknown.join(', '))
  }
})

/* 模板文件：字段可能由任意页面传入，取所有页面代码 + 所有 WXML 文本的并集判断 */
const templateFiles = fs.readdirSync(path.join(ROOT, 'templates'))
  .filter(function (f) { return f.endsWith('.wxml') })
  .map(function (f) { return path.join(ROOT, 'templates', f) })

let corpus = mixinSrc
app.pages.forEach(function (page) {
  corpus += fs.readFileSync(path.join(ROOT, page + '.js'), 'utf8')
  corpus += fs.readFileSync(path.join(ROOT, page + '.wxml'), 'utf8')
})

function knownField(name) {
  return new RegExp('\\b' + name + '\\s*:').test(corpus) || new RegExp('\\b' + name + '=').test(corpus)
}

templateFiles.forEach(function (file) {
  const src = fs.readFileSync(file, 'utf8')
  const locals = { item: true, index: true, true: true, false: true, null: true }
  const aliasRe = /wx:for-(?:item|index)="([a-zA-Z0-9_]+)"/g
  let am
  while ((am = aliasRe.exec(src))) locals[am[1]] = true

  const fields = {}
  const re = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)/g
  let m
  while ((m = re.exec(src))) fields[m[1]] = true

  const unknown = Object.keys(fields).filter(function (f) {
    return !locals[f] && !knownField(f)
  })
  if (unknown.length) {
    failed++
    console.log('  DATA? templates/' + path.basename(file) + ' → ' + unknown.join(', '))
  }
})

console.log('\n———————————————')
if (failed) {
  console.log('失败 ' + failed + ' 个页面')
  process.exitCode = 1
} else {
  console.log('全部页面的 WXML 绑定都有对应方法')
}
