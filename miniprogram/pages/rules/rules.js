const scoring = require('../../utils/scoring.js')

/* 规则页的价目一律从引擎默认值取，改默认值后这里自动跟着变 */
const R = scoring.DEFAULT_RULES
const BONUS = R.deBonus + ' 子'

/* 位置表：庄固定在 0 号位，其余三个是闲家，逐情形实算「进账 / 支出」 */
const POS_CASES = [
  { label: '庄自摸 · 三家各付', round: { winType: 'self', winner: 0 } },
  { label: '闲2 自摸 · 三家各付', round: { winType: 'self', winner: 1 } },
  { label: '庄胡 · 闲2 点炮（只点炮者付）', round: { winType: 'ron', winner: 0, discarder: 1 } },
  { label: '闲2 胡 · 庄点炮（只庄付）', round: { winType: 'ron', winner: 1, discarder: 0 } },
  { label: '闲2 点炮 · 闲4 胡（三家分摊）', round: { winType: 'ron', winner: 3, discarder: 1 } }
]

function buildPosCases() {
  return POS_CASES.map(function (c) {
    const r = scoring.calcHu(Object.assign({ pattern: 'ping', dealerSeat: 0 }, c.round), {})
    const cells = (r.rows || []).map(function (row) {
      return {
        seat: row.seat,
        seatName: row.seat === 0 ? '庄1' : '闲' + (row.seat + 1),
        receive: row.receive > 0 ? '+' + row.receive : '—',
        pay: row.pay > 0 ? '−' + row.pay : '—',
        win: row.isWinner
      }
    })
    return {
      label: c.label,
      cells: cells,
      total: r.ok ? r.items.reduce(function (a, h) { return a + h.amount }, 0) : 0
    }
  })
}

Page({
  data: {
    bonus: BONUS,
    // 牌型表直接取自计分引擎，避免和实际口径各改一处
    patterns: scoring.PATTERNS.map(function (p) { return [p.name, String(p.base) + ' 子', p.note] }),
    mults: [
      ['自摸', '×2', '三家都付'],
      ['点炮', '×2', '只加在点炮者这一份'],
      ['杠开', '×' + R.kongBloomMul * 2, '在自摸 ×2 之上再乘'],
      ['精钓', '×' + R.jingDiaoMul, '只可自摸；十三烂 / 七星不计，另加 ' + BONUS],
      ['德国', '×' + R.deGuoMul, '另加 ' + BONUS + '；小七对遇德国按大七对底'],
      ['德中德', '×' + R.deZhongDeMul, '与德国二选一（已含德国），另加 ' + BONUS],
      ['庄家', '×2', '庄付双倍，庄胡三家双倍；只影响胡牌']
    ],
    posCases: buildPosCases(),
    jing: [
      ['精分', '直接填得分', '各家填自己的精分子数，引擎不折算、不乘倍率'],
      ['正精 / 副精', '2 子 / 1 子', '只是换算参考：要自己数精时按此折，不区分则每颗 1 子'],
      ['进项', '精分 × 3', '其余三家各付一份给他'],
      ['支出', '另三家精分之和', '他也要向别人的精各付一份'],
      ['净额', '进项 − 支出', '四人净额相加恒为 0']
    ],
    samples: [
      {
        title: '胡牌 · 闲家自摸平胡（庄在座）',
        body: '平胡 1 子 × 自摸 2 = 2；庄付 4、另两闲各付 2 → 胡家进账 8 子。'
      },
      {
        title: '胡牌 · 闲家七星十三烂 · 德中德 · 闲家点炮',
        body: '底 4 × 德中德 4 = 16；点炮者再 ×2 并加 5 → 37；庄 32；另一闲 16 → 胡家进账 85 子。'
      },
      {
        title: '胡牌 · 闲2 点炮、闲4 胡 · 德国（平胡底）',
        body: '底 1 × 德国 2 = 2。点炮者 2×2 + 5 = 9；庄 2×2 = 4；另一闲 2 → 胡家进账 15 子。与记分表「闲点炮闲 · 德国 4 / 9 / 2」逐格一致。'
      },
      {
        title: '精分 · 四家 1号10、2号20、3号15、4号35',
        body: '合计 80 子。1 号收 30 付 70 净 −40；2 号收 60 付 60 净 0；3 号收 45 付 65 净 −20；4 号收 105 付 45 净 +60。四家净额相加为 0。'
      },
      {
        title: '精分 · 只有一家有精',
        body: '1 号 10 子、其余为 0：1 号收 30 付 0 净 +30，另三家各付 10、净 −10。'
      }
    ]
  },

  onShareAppMessage: function () {
    return { title: '南麻起手雷计分规则', path: '/pages/index/index' }
  }
})
