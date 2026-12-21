/** 视图数据组装：房间 / 流水 / 历史共用，统一名字、分数与正负配色 */
const fmt = require('./format.js')
const scoring = require('./scoring.js')
const ops = require('./roomOps.js')

function seatsOf(room) {
  return (room && room.seats) || [null, null, null, null]
}

/** 四家显示名：空位统一「空位」，过长按列宽截断 */
function names(room) {
  return seatsOf(room).map(function (s, i) {
    return fmt.shortNick(s && s.nick)
  })
}

function clsOf(v) {
  return v > 0 ? 'pos' : v < 0 ? 'neg' : ''
}

function cell(key, nick, value) {
  return { key: key, nick: nick, value: value, text: fmt.signed(value), cls: clsOf(value) }
}

/** 四家总分 */
function totalCells(room) {
  const n = names(room)
  const totals = (room && room.totals) || [0, 0, 0, 0]
  return n.map(function (nick, i) {
    return cell('t' + i, nick, totals[i] || 0)
  })
}

/** 一局的口径标签：小七对 · 自摸 · 精钓 */
function roundTags(input) {
  const src = input || {}
  // 流局没有牌型和叠加，只有这一句
  if (src.winType === 'draw') return '流局'
  const tags = []
  tags.push(scoring.patternName(src.pattern))
  tags.push(scoring.winTypeName(src.winType))
  if (src.jingDiao) tags.push('精钓')
  if (src.deGuo) tags.push('德国')
  if (src.deZhongDe) tags.push('德中德')
  if (src.robKong) tags.push('抢杠')
  return tags.filter(Boolean).join(' · ')
}

/** 一局的名字：优先用记分时的快照，老数据退回当前座位名 */
function moveNames(room, move) {
  const cur = names(room)
  const snap = move && move.nicks
  if (!Array.isArray(snap) || !snap.length) return cur
  return cur.map(function (nick, i) {
    return fmt.shortNick(snap[i] || nick)
  })
}

/** 一局拆成胡牌 / 精分：胡牌取 huItems，剩下（精分 + 杠分）归精分 */
function splitMove(move) {
  const m = move || {}
  const total = (m.deltas || []).map(function (v) { return Number(v) || 0 })
  const hu = [0, 0, 0, 0]
  const jing = [0, 0, 0, 0]

  // 新流水直接存了胡牌净分（单局体积因此只有旧结构的三分之一）
  if (Array.isArray(m.hu) && m.hu.length === 4) {
    for (let i = 0; i < 4; i++) {
      hu[i] = Number(m.hu[i]) || 0
      jing[i] = total[i] - hu[i]
    }
    return { hu: hu, jing: jing }
  }

  if (m.huItems && m.huItems.length) {
    const winner = Number((m.input || {}).winner)
    m.huItems.forEach(function (h) {
      const seat = Number(h.seat)
      const amount = Number(h.amount) || 0
      if (seat >= 0 && seat < 4) hu[seat] -= amount
      if (winner >= 0 && winner < 4) hu[winner] += amount
    })
    for (let i = 0; i < 4; i++) jing[i] = total[i] - hu[i]
    return { hu: hu, jing: jing }
  }

  // 老数据只有 bonusRows（每家付的精/杠总数），按相互抵扣还原
  const each = [0, 0, 0, 0]
  ;(m.bonusRows || []).forEach(function (b) {
    const seat = Number(b.seat)
    if (seat >= 0 && seat < 4) each[seat] = Number(b.total) || 0
  })
  const sum = each.reduce(function (a, b) { return a + b }, 0)
  for (let i = 0; i < 4; i++) {
    jing[i] = each[i] * 4 - sum
    hu[i] = total[i] - jing[i]
  }
  return { hu: hu, jing: jing }
}

/** 对局卡三行：胡牌 / 精分 / 总分 */
function scoreRows(move) {
  const split = splitMove(move)
  const total = (move.deltas || []).map(function (v) { return Number(v) || 0 })
  const line = function (key, label, arr, strong) {
    return {
      key: key,
      label: label,
      strong: !!strong,
      cells: arr.map(function (v, i) {
        return { key: key + i, text: strong || v ? fmt.signed(v) : '—', cls: clsOf(v) }
      })
    }
  }
  return [
    line('hu', '胡牌', split.hu),
    line('jing', '精分', split.jing),
    line('total', '总分', total, true)
  ]
}

/** 一条流水（正序 move）→ 列表项 */
function moveItem(room, move) {
  const n = moveNames(room, move)
  const items = (move.deltas || []).map(function (v, i) {
    return cell('d' + i, n[i], v)
  })

  if (move.type === 'undo') {
    return {
      id: move.id,
      undo: true,
      undone: false,
      title: '撤销第 ' + move.roundNo + ' 局',
      sub: (move.operator ? move.operator.nick + ' 操作' : '') + ' · ' + fmt.timeText(move.at),
      items: items
    }
  }

  const input = move.input || {}
  const txt = move.txt || null
  return {
    id: move.id,
    undo: false,
    undone: !!move.undone,
    title: '第 ' + move.roundNo + ' 局 · ' +
      (input.winType === 'draw' ? '流局' : (n[input.winner] || '') + ' 胡'),
    sub: roundTags(input),
    operator: move.operator ? move.operator.nick : '',
    time: fmt.timeText(move.at),
    items: items,
    rows: scoreRows(move),
    // 新流水存的是压好的文案，直接展示；老流水再按结构化明细拼
    detail: txt ? txt.d || '' : (move.huItems || [])
      .map(function (h) {
        return n[h.seat] + ' 付 ' + h.amount + '（' + h.formula + '）'
      })
      .join('；'),
    jingDetail: txt ? txt.j || '' : (move.jingRows || [])
      .filter(function (r) { return r.each > 0 })
      .map(function (r) {
        const text = scoring.describeJingRow(r)
        return text ? n[r.seat] + ' ' + text : ''
      })
      .filter(Boolean)
      .join('；'),
    gangDetail: txt ? txt.g || '' : (move.gangRows || [])
      .filter(function (r) { return r.each > 0 })
      .map(function (r) {
        const text = scoring.describeGangRow(r)
        return text ? n[r.seat] + ' ' + text : ''
      })
      .filter(Boolean)
      .join('；'),
    bonus: txt ? txt.b || '' : (move.bonusRows || [])
      .map(function (b) {
        return n[b.seat] + ' ' + scoring.describeBonusRow(b)
      })
      .filter(function (t) { return t.length > 4 })
      .join('；')
  }
}

/** 房间列表卡片 */
function roomCard(room) {
  const totals = (room && room.totals) || [0, 0, 0, 0]
  const me = room && room._you ? room._you.seat : -1
  const top = totals.indexOf(Math.max.apply(null, totals))
  const status = room && room.status === ops.STATUS.ENDED ? ops.STATUS.ENDED : ops.STATUS.PLAYING
  return {
    code: room.code,
    name: room.name || '',
    status: status,
    statusText: status === ops.STATUS.ENDED ? '已结束' : '进行中',
    roundNo: room.roundNo || 1,
    time: fmt.timeText(room.updatedAt),
    players: (room.seats || []).filter(Boolean).length,
    isOwner: !!(room._you && room._you.isOwner),
    myText: me >= 0 ? fmt.signed(totals[me]) : '—',
    myCls: me >= 0 ? clsOf(totals[me]) : '',
    leader: top >= 0 && totals[top] > 0 ? names(room)[top] : '',
    leaderText: top >= 0 ? fmt.signed(totals[top]) : ''
  }
}

module.exports = {
  clsOf: clsOf,
  roundTags: roundTags,
  splitMove: splitMove,
  totalCells: totalCells,
  moveItem: moveItem,
  roomCard: roomCard
}
