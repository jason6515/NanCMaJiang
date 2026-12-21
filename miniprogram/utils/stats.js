/**
 * 总数据：按座位聚合流水，输出玩家 / 胡 / 自摸 / 点炮 / 场均 / 胡牌 / 精分 / 总分。
 * 只算未撤销的记分局；总分优先取房间 totals。
 */
const fmt = require('./format.js')
const presenter = require('./presenter.js')

function signed1(v) {
  const n = Math.round(v * 10) / 10
  return (n > 0 ? '+' : '') + n.toFixed(1)
}

function countText(n) {
  return n > 0 ? String(n) : '—'
}

/** 分数：0 显示破折号，减少整屏零值 */
function scoreText(v) {
  return v ? fmt.signed(v) : '—'
}

/** 估算昵称占宽（rpx）：中文按 26、数字 / 字母按 14，用于把玩家列收到刚好 */
function textW(s) {
  const str = String(s || '')
  let w = 0
  for (let i = 0; i < str.length; i++) w += str.charCodeAt(i) < 128 ? 14 : 26
  return w
}

function roomStats(room) {
  const seats = (room && room.seats) || []
  const moves = (room && room.moves) || []
  const acc = []

  for (let i = 0; i < 4; i++) {
    const s = seats[i] || null
    acc.push({
      seat: i,
      key: 'p' + i,
      nick: (s && s.nick) || '座位' + (i + 1),
      empty: !s,
      hu: 0,
      selfDraw: 0,
      deal: 0,
      jing: 0,
      flow: 0,
      huScore: 0,
      jingScore: 0
    })
  }

  let rounds = 0
  moves.forEach(function (m) {
    if (!m || m.type !== 'score' || m.undone) return
    rounds++

    const deltas = m.deltas || []
    const split = presenter.splitMove(m)
    for (let i = 0; i < 4; i++) {
      acc[i].flow += Number(deltas[i] || 0)
      acc[i].huScore += split.hu[i]
      acc[i].jingScore += split.jing[i]
    }

    const input = m.input || {}
    // 流局没有胡家，别给它记一次胡 / 自摸
    const winner = input.winType === 'draw' ? -1 : Number(input.winner)
    if (winner >= 0 && winner < 4) {
      acc[winner].hu++
      if (input.winType === 'ron') {
        const discarder = Number(input.discarder)
        if (discarder >= 0 && discarder < 4 && discarder !== winner) acc[discarder].deal++
      } else {
        acc[winner].selfDraw++
      }
    }

    if (Array.isArray(m.jc)) {
      for (let i = 0; i < 4; i++) if (m.jc[i]) acc[i].jing++
    } else {
      ;(m.bonusRows || []).forEach(function (b) {
        const seat = Number(b.seat)
        if (seat >= 0 && seat < 4) acc[seat].jing++
      })
    }
  })

  const totals = (room && room.totals && room.totals.length === 4) ? room.totals : null
  const mySeat = room && room._you ? room._you.seat : -1

  const seated = acc
    .map(function (r) {
      r.net = totals ? Number(totals[r.seat] || 0) : r.flow
      return r
    })
    .filter(function (r) { return !r.empty || r.net !== 0 || r.hu > 0 })
    // 按座位排：1/2/3/4 与房间顶部、底部结算栏逐位对齐，坐下就能找到自己那一行
    .sort(function (a, b) { return a.seat - b.seat })

  // 领先者：只有正分才戴金标，全负时不选
  const leadSeat = seated.reduce(function (best, r) {
    return r.net > 0 && r.net > best.net ? r : best
  }, { net: 0, seat: -1 }).seat

  const rows = seated.map(function (r) {
      const avgText = rounds ? signed1(r.net / rounds) : '—'
      const seatInfo = seats[r.seat]

      return {
        key: r.key,
        seat: r.seat,
        seatNo: r.seat + 1,
        // 空位沿用底部结算栏的「空位」叫法，不再编成「座位3」
        nick: fmt.shortNick((seatInfo && seatInfo.nick) || ''),
        empty: r.empty,
        me: r.seat === mySeat,
        top: r.seat === leadSeat,
        hu: r.hu,
        selfDraw: r.selfDraw,
        deal: r.deal,
        jing: r.jing,
        huText: countText(r.hu),
        selfText: countText(r.selfDraw),
        dealText: countText(r.deal),
        jingText: countText(r.jing),
        avgText: avgText,
        huScore: r.huScore,
        jingScore: r.jingScore,
        huScoreText: scoreText(r.huScore),
        jingScoreText: scoreText(r.jingScore),
        huScoreCls: presenter.clsOf(r.huScore),
        jingScoreCls: presenter.clsOf(r.jingScore),
        totalText: fmt.signed(r.net),
        totalCls: presenter.clsOf(r.net)
      }
    })

  /**
   * 玩家列宽度按本表最长的一行算：短昵称不再在名字后留一大片空白，
   * 腾出的宽度由 right 列之间的等距间隙吸收（见 stats.wxss 的 space-between）。
   * 112 是下限（空位 / 两字名时不至于挤成一团），142 是上限（四字名 + 「我」标签）。
   * 上限再大就会把九列顶出卡片：750 - 56(页边距) - 20(表内边距) 只够 142。
   */
  let maxNeed = 0
  rows.forEach(function (r) {
    const need = textW(r.nick) + (r.me ? 36 : 0) + 6
    if (need > maxNeed) maxNeed = need
  })
  const nameW = Math.max(112, Math.min(142, Math.round(maxNeed / 2) * 2))

  return {
    rounds: rounds,
    has: rounds > 0,
    nameW: nameW,
    rows: rows
  }
}

module.exports = {
  roomStats: roomStats
}
