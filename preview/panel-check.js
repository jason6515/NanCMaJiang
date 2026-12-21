/* 临时：把精分面板 / 规则页位置表按真实 wxss 渲染成网页，肉眼核对版式 */
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..', 'miniprogram')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
function convert(css) {
  return css
    .replace(/@import\s+"([^"]+)";/g, (m, p) =>
      convert(read(p.replace(/^\.\.\/\.\.\//, '').replace(/^\.\.\//, ''))))
    .replace(/(-?\d*\.?\d+)rpx/g, (m, n) => parseFloat(n) * 0.5 + 'px')
    .replace(/env\(safe-area-inset-bottom\)/g, '0px')
    .replace(/^page\s*\{/m, '.frame {')
}

const base = convert(read('app.wxss'))
const calc = convert(read('styles/calc.wxss'))
const rulesCss = convert(read('pages/rules/rules.wxss'))

const panel = `<div class="frame" style="width:375px;padding-top:40px">
<div class="jpanel" style="position:static;border-radius:20px 20px 0 0">
  <div class="jp-head"><span class="jp-title">精分结算</span><span class="jp-sub">各家相互抵扣</span></div>
  <div class="jp-tabs"><div class="jp-tab on">精分</div><div class="jp-tab">杠分</div></div>
  <div class="jp-board">
    <div class="jp-bh"><span class="jp-b-nick">玩家</span><span class="jp-b-s">精分</span><span class="jp-b-in">进项</span><span class="jp-b-out">支出</span><span class="jp-b-net">净</span></div>
    <div class="jp-b on"><span class="jp-b-nick">张三</span><span class="jp-b-s num">10</span><span class="jp-b-in num">30</span><span class="jp-b-out num">70</span><span class="jp-b-net num neg">-40</span></div>
    <div class="jp-b"><span class="jp-b-nick">李四</span><span class="jp-b-s num">20</span><span class="jp-b-in num">60</span><span class="jp-b-out num">60</span><span class="jp-b-net num">0</span></div>
    <div class="jp-b"><span class="jp-b-nick">王五</span><span class="jp-b-s num">15</span><span class="jp-b-in num">45</span><span class="jp-b-out num">65</span><span class="jp-b-net num neg">-20</span></div>
    <div class="jp-b"><span class="jp-b-nick">赵六</span><span class="jp-b-s num">35</span><span class="jp-b-in num">105</span><span class="jp-b-out num">45</span><span class="jp-b-net num pos">+60</span></div>
  </div>
  <div class="jp-hint">精分 = 其余三家各付给他的子数。进项 = 精分×3，支出 = 另外三家的精分之和，相减就是净收付。</div>
  <div class="jp-row"><span class="jp-label">精分</span><div class="jp-steps"><div class="jp-btn">−</div><input class="jp-input num" value="10"><div class="jp-btn">＋</div></div></div>
  <div class="jp-foot"><div class="jp-clear">清零本家</div><div class="jp-done">完成</div></div>
</div></div>`

function posCard(t, total, cells) {
  return `<div class="pos-card">
    <div class="pos-head"><span class="pos-title">${t}</span><span class="pos-total num">胡家进 ${total}</span></div>
    <div class="pos-grid">${cells.map((c) => `
      <div class="pos-cell ${c.win ? 'on' : ''}"><span class="pos-seat">${c.n}</span>
        <div class="pos-io num"><span class="p-in">${c.i}</span><span class="p-slash">/</span><span class="p-out">${c.o}</span></div>
      </div>`).join('')}
    </div></div>`
}
const cells = (arr) => arr.map((c, i) => ({ n: i === 0 ? '庄' : '闲' + i, i: c[0], o: c[1], win: c[2] }))
const rules = `<div class="frame" style="width:375px;background:#0B100F;padding:16px 12px">
  <div class="section-head"><span class="section-title">每个位置的进账 / 支出（平胡底 1 子）</span></div>
  ${posCard('庄自摸', 12, cells([['+12','—',1],['—','−4'],['—','−4'],['—','−4']]))}
  ${posCard('闲家自摸', 8, cells([['—','−4'],['+8','—',1],['—','−2'],['—','−2']]))}
  ${posCard('庄胡 · 闲点炮', 4, cells([['+4','—',1],['—','−4'],['—','—'],['—','—']]))}
  ${posCard('闲胡 · 庄点炮', 4, cells([['—','−4'],['+4','—',1],['—','—'],['—','—']]))}
  ${posCard('闲胡 · 闲点炮', 5, cells([['—','−2'],['+5','—',1],['—','−2'],['—','−1']]))}
  <div class="lead mt" style="margin-top:10px">左边是进账（+），右边是支出（−）。</div>
</div>`

fs.writeFileSync(path.join(__dirname, 'panel.html'),
  `<!doctype html><html><head><meta charset="utf-8"><style>${base}\n${calc}\n${rulesCss}
  body{margin:0;background:#0d0f0e;display:flex;gap:24px;align-items:flex-start}</style></head><body>${panel}${rules}</body></html>`)
console.log('ok')
