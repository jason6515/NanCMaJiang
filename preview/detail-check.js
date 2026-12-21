const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..', 'miniprogram')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
function convert(css) {
  return css
    .replace(/@import\s+"([^"]+)";/g, (m, p) => convert(read(p.replace(/^\.\.\/\.\.\//, '').replace(/^\.\.\//, ''))))
    .replace(/(-?\d*\.?\d+)rpx/g, (m, n) => parseFloat(n) * 0.5 + 'px')
    .replace(/^page\s*\{/m, '.frame {')
}
const css = convert(read('app.wxss')) + '\n' + convert(read('styles/calc.wxss'))
const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}
body{margin:0;background:#0B100F}.frame{width:375px;padding:12px;box-sizing:border-box}</style></head><body><div class="frame">
<div class="detail" style="margin-top:0">
  <div class="d-sec">胡牌 · 子（按位置：庄 / 闲）</div>
  <div class="d-line"><span class="d-main">闲家 张三 进账</span><span class="d-formula num">5</span></div>
  <div class="d-line"><span class="d-main">闲 李四 出 37</span><span class="d-formula num">1 ×2 自摸 ×2 精钓 ×4 德中德 ×2 庄胡 +5</span></div>
  <div class="d-line"><span class="d-main">庄 王五 出 2</span><span class="d-formula num">1 ×2</span></div>
  <div class="d-line"><span class="d-main">闲 赵六 出 1</span><span class="d-formula num">1</span></div>
  <div class="d-sec">精分 · 子（只算精，相互抵扣）</div>
  <div class="d-line"><span class="d-main">张三 · 精分 10 · 进 30 · 出 70</span><span class="d-formula num neg">净 -40</span></div>
  <div class="d-line"><span class="d-main">李四 · 精分 20 · 进 60 · 出 60</span><span class="d-formula num">净 0</span></div>
  <div class="d-line"><span class="d-main">王五 · 精分 15 · 进 45 · 出 65</span><span class="d-formula num neg">净 -20</span></div>
  <div class="d-line"><span class="d-main">赵六 · 精分 35 · 进 105 · 出 45</span><span class="d-formula num pos">净 +60</span></div>
  <div class="d-sec">杠分 · 子</div>
  <div class="d-line"><span class="d-main">王五 · 明杠 1</span><span class="d-formula num pos">净 +3</span></div>
</div></div></body></html>`
fs.writeFileSync(path.join(__dirname, 'detail.html'), html)
console.log('ok')
