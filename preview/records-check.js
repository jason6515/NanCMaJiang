/* 临时：渲染流水页，核对每列名字 */
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..', 'miniprogram')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

function convert(css) {
  return css
    .replace(/@import\s+"([^"]+)";/g, (m, p) => convert(read(p.replace(/^\.\.\/\.\.\//, '').replace(/^\.\.\//, ''))))
    .replace(/(-?\d*\.?\d+)rpx/g, (m, n) => parseFloat(n) * 0.5 + 'px')
    .replace(/env\(safe-area-inset-bottom\)/g, '0px')
    .replace(/^page\s*\{/m, '.frame {')
}

const css = convert(read('app.wxss')) + '\n' + convert(read('pages/records/records.wxss'))
const names = ['钟小言', '阿彪', '老钱', '小赵']

function mv(title, sub, ds, extra) {
  const cells = ds.map((v, i) => {
    const cls = v > 0 ? 'pos' : v < 0 ? 'neg' : ''
    return `<div class="mv-cell"><span class="mv-nick">${names[i]}</span><span class="mv-val num ${cls}">${v > 0 ? '+' + v : v}</span></div>`
  }).join('')
  return `<div class="mv ${extra || ''}">
    <div class="mv-head"><span class="mv-title">${title}</span><span class="mv-sub">${sub}</span></div>
    <div class="mv-cells">${cells}</div>
    <div class="mv-foot"><span class="mv-op">钟小言 记录 · 今天 18:42</span></div>
    <div class="mv-more">胡牌 · 阿彪 付 4（1×2×2）</div>
    <div class="mv-more">精分 · 钟小言 精分 6 → 收 18 / 付 2 / 净 +16</div>
  </div>`
}

const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}
  body{margin:0;background:#0B100F}
  .frame{width:375px;padding:0 12px 20px;box-sizing:border-box;background:#0B100F}
</style></head><body><div class="frame">
  <div class="panel">
    ${mv('第 3 局 · 钟小言 胡', '平胡 · 自摸 · 精钓', [24, -8, -8, -8])}
    ${mv('第 2 局 · 阿彪 胡', '小七对 · 点炮', [-8, 16, -4, -4])}
    ${mv('撤销第 1 局', '钟小言 操作 · 今天 18:30', [0, 0, 0, 0], 'is-undo undone')}
  </div>
</div></body></html>`

fs.writeFileSync(path.join(__dirname, 'records.html'), html)
console.log('ok')
