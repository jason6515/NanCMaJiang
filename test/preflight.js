/*
 * 编译前自检：把微信开发者工具会报 ENOENT / 编译失败的因素一次性查完。
 * 运行：node test/preflight.js
 */
const fs = require('fs')
const path = require('path')
const cp = require('child_process')

const ROOT = path.join(__dirname, '..', 'miniprogram')
const problems = []

function exists(p) { return fs.existsSync(p) }

// 1. 所有页面四件套
const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'))
app.pages.forEach(function (p) {
  ;['js', 'json', 'wxml', 'wxss'].forEach(function (ext) {
    const f = path.join(ROOT, p + '.' + ext)
    if (!exists(f)) problems.push('页面文件缺失: ' + p + '.' + ext)
  })
})

// 2. WXML import 的模板是否存在
function walk(dir, out) {
  fs.readdirSync(dir).forEach(function (name) {
    const p = path.join(dir, name)
    const st = fs.statSync(p)
    if (st.isDirectory()) walk(p, out)
    else if (name.endsWith('.wxml')) out.push(p)
  })
  return out
}
const wxmls = walk(ROOT, [])
wxmls.forEach(function (f) {
  const src = fs.readFileSync(f, 'utf8')
  const re = /<import\s+src="([^"]+)"/g
  let m
  while ((m = re.exec(src))) {
    let p = m[1]
    p = p.charAt(0) === '/' ? path.join(ROOT, p.slice(1)) : path.resolve(path.dirname(f), p)
    if (!exists(p)) problems.push(path.relative(ROOT, f) + ' 引用了不存在的模板: ' + m[1])
  }
})

// 3. usingComponents 引用的组件四件套
function checkComponents(jsonFile) {
  const cfg = JSON.parse(fs.readFileSync(jsonFile, 'utf8'))
  const uc = cfg.usingComponents || {}
  Object.keys(uc).forEach(function (name) {
    let rel = uc[name]
    let base
    if (rel.charAt(0) === '/') base = path.join(ROOT, rel.slice(1))
    else base = path.resolve(path.dirname(jsonFile), rel)
    ;['js', 'json', 'wxml', 'wxss'].forEach(function (ext) {
      if (!exists(base + '.' + ext)) problems.push(path.relative(ROOT, jsonFile) + ' 的组件 ' + name + ' 缺 ' + ext)
    })
  })
}
walk(ROOT, []).filter(function (f) { return f.endsWith('.json') }).forEach(checkComponents)
checkComponents(path.join(ROOT, 'app.json'))

// 4. 所有 JS 语法
walk(ROOT, []).filter(function (f) { return f.endsWith('.js') }).forEach(function (f) {
  try {
    cp.execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' })
  } catch (e) {
    problems.push('JS 语法错误: ' + path.relative(ROOT, f) + ' → ' + String(e.stderr || '').split('\n')[0])
  }
})

// 5. 所有 JSON 可解析
walk(ROOT, []).filter(function (f) { return f.endsWith('.json') }).forEach(function (f) {
  try { JSON.parse(fs.readFileSync(f, 'utf8')) }
  catch (e) { problems.push('JSON 解析失败: ' + path.relative(ROOT, f) + ' → ' + e.message) }
})

// 6. 会直接导致线上故障的关键配置，删了就报出来
// 隐私校验已显式关闭（不要授权弹窗、复制 / 换头像直接用），字段必须还在且是布尔值
if (typeof app.__usePrivacyCheck__ !== 'boolean') {
  problems.push('app.json 必须显式配置 __usePrivacyCheck__ 布尔值（本项目为 false：不弹隐私授权窗）')
}
if (app.lazyCodeLoading !== 'requiredComponents') {
  problems.push('app.json 的 lazyCodeLoading 应为 requiredComponents（按需注入，影响启动耗时）')
}
const proj = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'project.config.json'), 'utf8'))
const lib = String(proj.libVersion || '')
const minor = lib.split('.').map(Number)
const tooOld = !(minor[0] >= 3 || (minor[0] === 2 && minor[1] >= 21 && minor[2] >= 2))
if (tooOld) {
  problems.push('project.config.json 的 libVersion=' + (lib || '空') + ' 低于 2.21.2，chooseAvatar 在模拟器里不可用')
}

console.log('\n【编译前自检】')
console.log('页面 ' + app.pages.length + ' 个，WXML ' + wxmls.length + ' 个，问题 ' + problems.length + ' 个')
problems.forEach(function (p) { console.error('  ✗ ' + p) })
if (problems.length) process.exitCode = 1
else console.log('通过：文件齐全、引用完整、语法正确，可以重新编译')
