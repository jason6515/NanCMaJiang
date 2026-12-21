/**
 * 房间页算分单：表单状态、精分直填、实时结算、视图组装。
 * 胡牌与精分各自独立结算、互不乘倍数；页面只需实现 calcSeats / calcTotals / guardEnded。
 */
const scoring = require('./scoring.js')
const fmt = require('./format.js')
const presenter = require('./presenter.js')
const ui = require('./ui.js')

const DEFAULT_FORM = {
  pattern: 'ping',
  winType: 'self',
  jingDiao: false,
  deGuo: false,
  deZhongDe: false,
  winner: 0,
  discarder: -1
}

/** 逐笔结算的类型名：只用于明细文案；三笔账都要列，漏一个就会出现「没有抬头」的行 */
const EVENT_KIND = { hu: '胡牌', jing: '精分', gang: '杠分' }

const BASE_RULES = scoring.mergeRules({})

/** 十三烂（含七星）不吃精钓：精钓要手里有精成钓，与烂牌互斥 */
const LAN_PATTERNS = { shiSanLan: true, qiXing: true }
function isLanPattern(key) {
  return !!LAN_PATTERNS[key]
}

/** 只读的静态项；可变状态由 freshState() 每次新建 */
const BASE_DATA = {
  winTypes: scoring.WIN_TYPES.map(function (w) { return { key: w.key, name: w.name } }),
  patterns: scoring.PATTERNS.map(function (p) { return { key: p.key, name: p.name, base: p.base } }),
  rules: BASE_RULES
}

/**
 * 明细算式带上倍率名：「1 ×2 自摸 ×2 精钓 ×4 德中德 ×2 庄胡 +5」。
 * 引擎只存最短的数字式（省流量），带名字的这版在界面上现算，
 * 用户能一眼核对到底乘了哪几项、有没有混进表外的组合。
 */
function exprOf(h) {
  const list = (h && h.mults) || []
  const body = list
    .map(function (m) {
      if (m.mul === null) return String(m.fixed)
      return '×' + m.mul + (m.label ? ' ' + m.label : '')
    })
    .join(' ')
  return body + (h && h.bonus > 0 ? ' +' + h.bonus : '')
}

const METHODS = {
  /* ---------------- 结算 ---------------- */
  recompute: function () {
    const d = this.data
    const rules = d.rules || BASE_RULES
    const form = d.form
    // 已结束的房间不显示「本局」数据，只留累计分
    const frozen = !!d.ended
    const round = {
      pattern: form.pattern,
      winType: form.winType,
      jingDiao: form.jingDiao,
      deGuo: form.deGuo,
      deZhongDe: form.deZhongDe,
      winner: form.winner,
      discarder: form.discarder,
      dealerSeat: d.bankerSeat,
      counters: d.counters
    }
    const res = scoring.calcRound(round, rules)
    const deltas = res.ok ? res.deltas : [0, 0, 0, 0]

    const seats = this.calcSeats() || []
    const totals = this.calcTotals() || [0, 0, 0, 0]
    const players = []
    // 空位怎么用：房主填名字加人，没座位的人点一下入座，其余人点开邀请
    const meSeat = typeof this.mySeat === 'number' ? this.mySeat : -1
    const emptyTip = this.isOwner ? '添加' : meSeat < 0 ? '入座' : '邀请'

    for (let i = 0; i < 4; i++) {
      const s = seats[i]
      const c = d.counters[i] || {}
      const jingS = scoring.jingSum(c)
      players.push({
        index: i,
        nick: s && s.nick ? s.nick : '空位',
        empty: !s,
        emptyTip: emptyTip,
        banker: d.bankerSeat === i,
        me: this.mySeat === i,
        totalText: fmt.signed(totals[i] || 0),
        totalCls: presenter.clsOf(totals[i] || 0),
        jingS: jingS > 0 ? String(jingS) : '',
        jingText: jingS > 0 ? String(jingS) : '—',
        jingOn: jingS > 0,
        deltaText: frozen ? '—' : res.ok ? fmt.signed(deltas[i]) : '—',
        deltaCls: frozen ? '' : presenter.clsOf(deltas[i]),
        winner: form.winner === i,
        discarder: form.discarder === i
      })
    }

    const names = players.map(function (p) { return p.nick })

    const jingRows = (res.jingRows || []).map(function (r, i) {
      return {
        key: 'j' + i,
        seat: r.seat,
        nick: names[r.seat],
        jing: r.s > 0 ? String(r.s) : '—',
        text: r.s > 0
          ? '精分 ' + r.each + ' · 进 ' + r.receive + ' · 出 ' + r.pay
          : '无精 · 进 ' + r.receive + ' · 出 ' + r.pay,
        netText: fmt.signed(r.net),
        netCls: presenter.clsOf(r.net)
      }
    })

    const preview = {
      ok: !!res.ok && !frozen,
      error: frozen ? '本房已结束记分，只能查看' : res.error || '',
      showDetail: d.preview.showDetail,
      huItems: (res.huItems || []).map(function (h, i) {
        return {
          key: 'h' + i,
          text: (h.seat === d.bankerSeat ? '庄 ' : '闲 ') + names[h.seat] + ' 出 ' + h.amount,
          formula: exprOf(h)
        }
      }),
      huWin: res.ok && !res.draw
        ? {
            text: (res.winner === d.bankerSeat ? '庄家' : '闲家') + ' ' + names[res.winner] + ' 进账',
            amount: (res.huItems || []).reduce(function (a, h) { return a + h.amount }, 0)
          }
        : null,
      hasJing: !!(res.jing && res.jing.total > 0),
      jingRows: jingRows,
      events: (res.events || []).map(function (ev, i) {
        return {
          key: 'e' + i,
          text: (EVENT_KIND[ev.kind] || '') + '  ' + names[ev.from] + ' → ' + names[ev.to] + '  ' + ev.amount
        }
      })
    }

    this.setData({
      players: players,
      preview: preview,
      canCalc: !!res.ok,
      roundTag: res.ok ? presenter.roundTags(round) : '',
      // 精钓在「十三烂 / 点炮」下不成立，界面上直接置灰，避免点了才报错
      jingLocked: isLanPattern(form.pattern) || form.winType === 'ron'
    })
  },

  /* ---------------- 精分：算分单里直接填 ---------------- */
  /** 点进精分格：先清空占位，直接打字就是这一家的精分 */
  onJingCellFocus: function (e) {
    if (this.guardEnded()) return
    const i = Number(e.currentTarget.dataset.index)
    if (!(this.calcSeats() || [])[i]) return
    this.setData({ ['players[' + i + '].jingS']: '' })
  },

  /** 精分格输入：直接写这一家的精数，正精 / 副精的旧值让位 */
  onJingCellInput: function (e) {
    if (this.guardEnded()) return
    const i = Number(e.currentTarget.dataset.index)
    if (!(this.calcSeats() || [])[i]) return
    const raw = String(e.detail.value || '').replace(/\D/g, '').slice(0, 3)
    const counters = this.data.counters.slice()
    const row = Object.assign({}, counters[i])
    row.jing = raw === '' ? 0 : Math.min(999, parseInt(raw, 10))
    row.zheng = 0
    row.fu = 0
    counters[i] = row
    this.setData({ counters: counters })
    this.recompute()
  },

  /** 离开格子：把真实值回填，没填就回到占位而不是 0 */
  onJingCellBlur: function (e) {
    const i = Number(e.currentTarget.dataset.index)
    const c = this.data.counters[i] || {}
    this.setData({ ['players[' + i + '].jingS']: c.jing ? String(c.jing) : '' })
  },

  /* ---------------- 选项 ---------------- */
  onPattern: function (e) {
    if (this.guardEnded()) return
    const key = e.currentTarget.dataset.key
    const patch = { 'form.pattern': key }
    // 十三烂（含七星）不吃精钓：切过去时把精钓自动撤掉，不留一个必报错的状态
    if (isLanPattern(key)) patch['form.jingDiao'] = false
    this.setData(patch)
    this.recompute()
  },

  onWinType: function (e) {
    if (this.guardEnded()) return
    const key = e.currentTarget.dataset.key
    const patch = { 'form.winType': key }
    if (key !== 'ron') patch['form.discarder'] = -1
    if (key === 'ron') patch['form.jingDiao'] = false
    if (key === 'draw') {
      // 流局只让「胡牌」这一笔不算；精分照常结，四个格子保留
      patch['form.jingDiao'] = false
      patch['form.deGuo'] = false
      patch['form.deZhongDe'] = false
    }
    this.setData(patch)
    this.recompute()
  },

  onToggle: function (e) {
    if (this.guardEnded()) return
    const key = e.currentTarget.dataset.key
    const f = this.data.form

    if (key === 'jingDiao' && f.winType === 'ron') return ui.toast('精钓只可自摸')
    // 十三烂 / 七星与精钓互斥：选了烂牌就不能再点精钓
    if (key === 'jingDiao' && isLanPattern(f.pattern)) return ui.toast('十三烂不能计精钓')

    const val = !f[key]
    const patch = {}
    patch['form.' + key] = val
    if (val && key === 'deGuo') patch['form.deZhongDe'] = false
    if (val && key === 'deZhongDe') patch['form.deGuo'] = false
    this.setData(patch)
    this.recompute()
  },

  onWinner: function (e) {
    if (this.guardEnded()) return
    const seat = Number(e.currentTarget.dataset.index)
    // 换胡家时把冲突的点炮清掉，免得停在一个必报错的状态
    const patch = { 'form.winner': seat }
    if (seat === this.data.form.discarder) patch['form.discarder'] = -1
    this.setData(patch)
    this.recompute()
  },

  onDiscarder: function (e) {
    if (this.guardEnded()) return
    const seat = Number(e.currentTarget.dataset.index)
    if (seat === this.data.form.winner) return ui.toast('点炮人不能是胡牌人')
    this.setData({ 'form.discarder': seat })
    this.recompute()
  },

  /** 换庄：两页都走同一个入口，落库方式由页面实现 */
  onSetBanker: function (e) {
    if (this.guardEnded()) return
    this.setBanker(Number(e.currentTarget.dataset.index))
  },

  /* ---------------- 其他 ---------------- */
  toggleDetail: function () {
    this.setData({ 'preview.showDetail': !this.data.preview.showDetail })
  },

  noop: function () {}
}

/** 每次新建可变状态，避免两个页面共用同一份 data */
function freshState() {
  return {
    form: Object.assign({}, DEFAULT_FORM),
    counters: scoring.emptyCounters(),
    players: [],
    preview: {
      ok: true,
      error: '',
      huItems: [],
      huWin: null,
      hasJing: false,
      jingRows: [],
      events: [],
      showDetail: false
    },
    canCalc: true,
    roundTag: '',
    jingLocked: false
  }
}

/** 把公共 data / 方法合进页面配置，页面自己的定义优先 */
function createPage(extra) {
  const page = {}
  const src = extra || {}
  Object.keys(src).forEach(function (k) { page[k] = src[k] })
  page.data = Object.assign({}, BASE_DATA, freshState(), src.data || {})
  Object.keys(METHODS).forEach(function (k) {
    if (!(k in page)) page[k] = METHODS[k]
  })
  return page
}

module.exports = {
  createPage: createPage,
  DEFAULT_FORM: DEFAULT_FORM
}
