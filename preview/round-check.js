/* 临时：渲染「对局」卡与流水卡，核对每列名字是否显示 */
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..', 'miniprogram')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

function convert(css) {
  return css
    .replace(/@import\s+"([^"]+)";/g, (m, p) => {
      const rel = p.replace(/^\.\.\/\.\.\//, '').replace(/^\.\.\//, '')
      return convert(read(rel))
    })
    .replace(/(-?\d*\.?\d+)rpx/g, (m, n) => parseFloat(n) * 0.5 + 'px')
    .replace(/env\(safe-area-inset-bottom\)/g, '0px')
    .replace(/^page\s*\{/m, '.frame {')
}

const css =
  convert(read('app.wxss')) + '\n' +
  convert(read('pages/room/room.wxss')) + '\n' +
  convert(read('pages/records/records.wxss'))

const nicks = ['钟小言', '玩家7102', '空位', '空位']
const vals = [
  ['+4', 'neg', '-4', '', '0', '', '0', ''],
]

function card(title, sub, ds) {
  const cells = ds.map((v, i) => {
    const cls = v > 0 ? 'pos' : v < 0 ? 'neg' : ''
    return `<div class="rd-cell"><span class="rd-nick">${nicks[i]}</span><span class="rd-val num ${cls}">${v > 0 ? '+' + v : v}</span></div>`
  }).join('')
  return `<div class="rd"><div class="rd-head"><span class="rd-title">${title}</span><span class="rd-sub">${sub}</span></div><div class="rd-cells">${cells}</div></div>`
}

function mv(title, sub, ds) {
  const cells = ds.map((v, i) => {
    const cls = v > 0 ? 'pos' : v < 0 ? 'neg' : ''
    return `<div class="mv-cell"><span class="mv-nick">${nicks[i]}</span><span class="mv-val num ${cls}">${v > 0 ? '+' + v : v}</span></div>`
  }).join('')
  return `<div class="mv"><div class="mv-head"><span class="mv-title">${title}</span><span class="mv-sub">${sub}</span></div>
    <div class="mv-cells">${cells}</div>
    <div class="mv-foot"><span class="mv-op">钟小言 记录 · 今天 18:42</span></div>
    <div class="mv-more">胡牌 · 玩家7102 付 4（1×2×2）</div></div>`
}

const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}
  body{margin:0;background:#0B100F;display:flex;gap:20px;align-items:flex-start}
  .col{width:375px;padding:10px;box-sizing:border-box;background:#0B100F}
  .cap{font:11px/1.6 -apple-system;color:#7d8b86;margin:6px 0}
</style></head><body>
  <div class="col frame">
    <div class="cap">房间页 · 对局（每列上方有名字）</div>
    <div class="panel rounds">
      ${card('第 1 局 · 钟小言 胡', '平胡 · 点炮', [4, -4, 0, 0])}
      ${card('第 2 局 · 玩家7102 胡', '小七对 · 自摸 · 德国', [-8, 32, -8, -16])}
    </div>
  </div>
  <div class="col frame">
    <div class="cap">流水页 · 同一局</div>
    <div class="panel">
      ${mv('第 1 局 · 钟小言 胡', '平胡 · 点炮', [4, -4, 0, 0])}
    </div>
  </div>
</body></html>`

fs.writeFileSync(path.join(__dirname, 'round.html'), html)
console.log('ok')
