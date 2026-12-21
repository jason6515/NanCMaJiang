/**
 * 静态版式预览（仅用于肉眼看 UI，不参与小程序运行）。
 * 把真实 wxss 按 1rpx = 0.5px 转成网页 CSS，拼出等价结构。
 * 用法：node preview/build.js  →  preview/preview.html
 */
const fs = require('fs')
const path = require('path')

const scoring = require('../miniprogram/utils/scoring.js')
const ROOT = path.join(__dirname, '..', 'miniprogram')
const OUT = path.join(__dirname, 'preview.html')

function read(p) {
  return fs.readFileSync(path.join(ROOT, p), 'utf8')
}

function convert(css, depth) {
  const once = css.replace(/@import\s+"([^"]+)";/g, function (m, p) {
    const rel = p.replace(/^\.\.\/\.\.\//, '').replace(/^\.\.\//, '')
    return convert(read(rel), (depth || 0) + 1)
  })
  return once
    .replace(/(-?\d*\.?\d+)rpx/g, function (m, n) {
      return parseFloat(n) * 0.5 + 'px'
    })
    .replace(/calc\(([^)]*?)env\(safe-area-inset-bottom\)\)/g, '0px')
    .replace(/env\(safe-area-inset-bottom\)/g, '0px')
    .replace(/^page\s*\{/m, '.frame {')
}

/**
 * 页面级样式在小程序里互不干扰；拼成一张 HTML 时需要加作用域前缀。
 * 先剥掉注释再套前缀：注释里出现花括号 / 多行中文说明会把选择器和后面的
 * 规则搅在一起，曾让整段 `.dd-cell{flex:1}` 失效（底部结算栏挤出屏幕）。
 */
function scoped(css, scope) {
  const clean = convert(css).replace(/\/\*[\s\S]*?\*\//g, '')
  return clean.replace(/(^|\n)\s*([^{}\n][^{}]*?)\s*\{([^{}]*)\}/g, function (m, lb, sel, body) {
    return lb + sel.split(',').map(function (s) {
      return scope + ' ' + s.trim()
    }).join(', ') + '{' + body + '}'
  })
}

/**
 * 每页的 wxss 都按页级类名加作用域（真机本来就按页面隔离）。
 * 早先 index 的 `.head{display:flex}` 会串到流水 / 历史 / 规则 / 隐私页，
 * 让这些页的「大标题 + 副标题」变成左右并排，预览图和真机对不上。
 */
const css = [
  convert(read('app.wxss')),
  scoped(read('pages/index/index.wxss'), '.pg-index'),
  scoped(read('pages/mine/mine.wxss'), '.pg-mine'),
  scoped(read('pages/history/history.wxss'), '.pg-history'),
  scoped(read('pages/room/room.wxss'), '.pg-room'),
  scoped(read('pages/privacy/privacy.wxss'), '.pg-privacy'),
  scoped(read('pages/records/records.wxss'), '.pg-records'),
  scoped(read('pages/rules/rules.wxss'), '.pg-rules'),
  scoped(read('pages/rulesconfig/rulesconfig.wxss'), '.pg-rules-config')
].join('\n')

/* --- 用真实编码器画一个二维码，避免占位图糊弄视觉检查 --- */
const qr = require(path.join(__dirname, '..', 'scripts', 'qrcode.js')).encode('ncmj://join/839201')
function qrSvg(size) {
  const n = qr.size
  const cell = size / n
  let rects = ''
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.modules[r][c]) rects += '<rect x="' + c * cell + '" y="' + r * cell + '" width="' + cell + '" height="' + cell + '"/>'
    }
  }
  return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + ' ' + size + '" style="display:block">' +
    '<rect width="' + size + '" height="' + size + '" fill="#fff"/><g fill="#0B1210">' + rects + '</g></svg>'
}

const NAV = function (title) {
  return '<div class="navframe"><div class="nav-status"><span>15:41</span><span class="nav-dots">●●●</span></div>' +
    '<div class="nav-bar"><span class="nav-backtxt">‹</span><span class="nav-t">' + title + '</span>' +
    '<span class="nav-cap">••• ⊙</span></div></div>'
}

/* tab 页用自定义导航：左侧品牌名 19px，与页面大标题形成层级 */
const NAV_TAB = function () {
  return '<div class="navframe"><div class="nav-status"><span>15:41</span><span class="nav-dots">●●●</span></div>' +
    '<div class="tnav-row"><span class="tnav-t">南麻起手雷计分</span></div></div>'
}

const TAB = function (active) {
  return '<div class="tabbar">' + ['首页', '历史', '我的']
    .map(function (t) {
      return '<span class="' + (t === active ? 'on' : '') + '">' + t + '</span>'
    })
    .join('') + '</div>'
}

/* ------------------------------- 首页 ------------------------------- */
function home(many) {
  const rooms = [
    { name: '周三晚场', round: 3, code: '839201', players: 4, time: '今天 15:39', score: '+36', cls: 'pos' },
    { name: '公司午休', round: 1, code: '623027', players: 3, time: '今天 12:20', score: '0', cls: '' },
    { name: '周末两天', round: 12, code: '774118', players: 4, time: '今天 11:02', score: '-36', cls: 'neg' },
    { name: '楼下茶楼', round: 5, code: '512806', players: 4, time: '昨天 21:40', score: '+120', cls: 'pos' },
    { name: '老钱家', round: 2, code: '408735', players: 3, time: '昨天 20:12', score: '-8', cls: 'neg' },
    { name: '阿彪生日', round: 6, code: '390517', players: 4, time: '昨天 15:20', score: '+52', cls: 'pos' },
    { name: '牌友临时局', round: 1, code: '268190', players: 2, time: '12-06 22:00', score: '0', cls: '' },
    { name: '冬至夜', round: 9, code: '155420', players: 4, time: '12-05 20:30', score: '-64', cls: 'neg' }
  ]
  return '<div class="frame pg-index">' +
    '<div class="screen screen-tab">' + NAV_TAB() +
    '<div class="fix">' +
    userChip() +

    '<div class="create"><div class="create-main"><span class="create-t">开一桌</span>' +
    '<span class="create-s">起个名字，出房号和二维码</span></div><div class="create-btn">创建</div></div>' +

    '<div class="section"><div class="section-head"><span class="section-title">加入房间</span></div>' +
    '<div class="join"><div class="join-input num">6 位房号</div><div class="join-btn">加入</div><div class="join-scan">扫码</div></div></div>' +

    '<div class="section section-list"><div class="section-head"><span class="section-title">进行中</span>' +
    '<span class="section-more">历史</span></div></div>' +
    '</div>' +

    '<div class="scroll"><div class="scroll-in"><div class="panel">' +
    (many ? rooms : rooms.slice(0, 2)).map(function (r) {
      return '<div class="pcard"><div class="room-main"><div class="room-line">' +
        '<span class="room-name">' + r.name + '</span><span class="tag live">第 ' + r.round + ' 局</span></div>' +
        '<span class="room-meta num">' + r.code + ' · ' + r.players + ' 人 · ' + r.time + '</span></div>' +
        '<span class="room-score num ' + r.cls + '">' + r.score + '</span><span class="room-arrow">›</span></div>'
    }).join('') +
    '</div></div></div>' +
    '</div>' + TAB('首页') + '</div>'
}

/* --------------------------- 建房弹窗（起名） --------------------------- */
function createDialog() {
  return '<div class="frame pg-index">' + NAV_TAB() +
    '<div class="screen screen-tab"><div class="fix">' +
    userChip() +
    '<div class="create"><div class="create-main"><span class="create-t">开一桌</span>' +
    '<span class="create-s">起个名字，出房号和二维码</span></div><div class="create-btn">创建</div></div>' +
    '<div class="section"><div class="section-head"><span class="section-title">加入房间</span></div>' +
    '<div class="join"><div class="join-input num">6 位房号</div><div class="join-btn">加入</div><div class="join-scan">扫码</div></div></div>' +
    '</div></div>' +
    '<div class="mask"></div>' +
    '<div class="dialog"><div class="dlg-title">新建房间</div><div class="dlg-sub">起个名字，牌友一眼认得</div>' +
    '<div class="field"><span class="field-label">房间名称</span><div class="field-box">' +
    '<div class="field-input">周三晚场</div><span class="field-clear">✕</span></div></div>' +
    '<div class="dlg-actions"><div class="dlg-btn ghost">取消</div><div class="dlg-btn primary">创建房间</div></div>' +
    '</div>' + TAB('首页') + '</div>'
}

function userChip() {
  // 首页不再放个人资料入口，只有大标题
  return '<div class="head"><div class="h1">记分台</div></div>'
}

/* --------------------------- 建房弹窗（邀请） --------------------------- */
function inviteDialog() {
  return '<div class="frame pg-index">' + NAV_TAB() +
    '<div class="screen screen-tab"><div class="fix">' +
    userChip() +
    '<div class="create"><div class="create-main"><span class="create-t">开一桌</span>' +
    '<span class="create-s">起个名字，出房号和二维码</span></div><div class="create-btn">创建</div></div>' +
    '<div class="section"><div class="section-head"><span class="section-title">加入房间</span></div>' +
    '<div class="join"><div class="join-input num">6 位房号</div><div class="join-btn">加入</div><div class="join-scan">扫码</div></div></div>' +
    '</div></div>' +
    '<div class="mask"></div>' +
    '<div class="dialog invite"><div class="dlg-title">周三晚场</div>' +
    '<div class="dlg-sub">房间已建好 · 扫码或复制房号即可入座</div>' +
    '<div class="code-row"><span class="code-num num">839201</span><span class="code-copy">复制</span></div>' +
    '<div class="qr-box">' + qrSvg(174) + '</div>' +
    '<div class="dlg-hint">微信扫一扫直接进房，或复制房号发给牌友</div>' +
    '<div class="dlg-actions"><div class="dlg-btn primary">进入房间</div></div>' +
    '<div class="dlg-cancel">稍后再进（房间留在首页）</div>' +
    '</div>' + TAB('首页') + '</div>'
}

/* ------------------------------- 我的 ------------------------------- */
function mine(withDialog) {
  return '<div class="frame pg-mine">' +
    '<div class="screen screen-tab">' + NAV_TAB() +
    '<div class="scroll"><div class="scroll-in mine-in">' +
    '<div class="head"><div class="h1">个人中心</div></div>' +
    '<div class="profile"><div class="pf-avatar pf-avatar-ph">钟</div>' +
    '<div class="pf-main"><span class="pf-nick">钟小言</span><span class="pf-sub">微信头像昵称 · 已与账号绑定</span></div>' +
    '<span class="pf-arrow">›</span></div>' +
    '<div class="stats"><div class="st"><span class="st-v num">12</span><span class="st-k">牌桌</span></div>' +
    '<div class="st"><span class="st-v num">2</span><span class="st-k">进行中</span></div>' +
    '<div class="st"><span class="st-v num">10</span><span class="st-k">已结束</span></div></div>' +
    '<div class="section"><div class="section-head"><span class="section-title">设置</span></div><div class="panel">' +
    '<div class="panel-row"><span class="pr-label">默认房规</span><div class="pr-value"><span class="pr-arrow">›</span></div></div>' +
    '<div class="panel-row"><span class="pr-label">计分规则</span><div class="pr-value"><span class="pr-text">胡牌 · 精分</span><span class="pr-arrow">›</span></div></div>' +
    '<div class="panel-row"><span class="pr-label">隐私保护</span><div class="pr-value"><span class="pr-arrow">›</span></div></div>' +
    '<div class="panel-row"><span class="pr-label">关于</span><div class="pr-value"><span class="pr-text">版本 V1.0.0</span><span class="pr-arrow">›</span></div></div>' +
    '<div class="panel-row"><span class="pr-label danger">退出登录</span><div class="pr-value"><span class="pr-arrow">›</span></div></div>' +
    '</div></div>' +
    '<div class="legal-note">本小程序仅作线下牌局的记分工具，不涉及下注、结算或任何财物往来，请理性娱乐</div>' +
    '</div></div>' +
    (withDialog
      ? '<div class="mask"></div><div class="dialog edit"><div class="dlg-title">编辑资料</div>' +
        '<div class="dlg-sub">会显示在牌桌座位上</div>' +
        '<div class="ed-avatar-wrap"><div class="ed-avatar"><span class="ed-avatar-ph">钟</span></div>' +
        '<span class="ed-avatar-tip">点击更换头像</span></div>' +
        '<div class="ed-field"><span class="ed-label">昵称</span><div class="ed-input">钟小言</div></div>' +
        '<div class="dlg-actions"><div class="dlg-btn ghost">取消</div><div class="dlg-btn primary">保存</div></div></div>'
      : '') +
    '</div>' + TAB('我的') + '</div>'
}

/* ------------------------------- 历史 ------------------------------- */
function history() {
  const rooms = [
    { name: '周三晚场', status: '已结束', ended: true, code: '839201', round: 8, players: 4, my: '+128', cls: 'pos', leader: '钟小言 +128', time: '12-02 23:10' },
    { name: '公司午休', status: '进行中', ended: false, code: '623027', round: 3, players: 4, my: '-12', cls: 'neg', leader: '阿彪 +44', time: '今天 15:39' },
    { name: '周末两天', status: '已结束', ended: true, code: '774118', round: 12, players: 4, my: '-36', cls: 'neg', leader: '老钱 +52', time: '11-30 22:04' }
  ]
  return '<div class="frame pg-history">' +
    '<div class="screen screen-tab">' + NAV_TAB() +
    '<div class="fix">' +
    '<div class="head"><div class="h1">牌桌记录</div>' +
    '<div class="head-sub">云端同步，换手机登录就能接着记</div></div>' +
    '<div class="tabs"><div class="tab on"><span class="tab-name">全部</span><span class="tab-count num">12</span></div>' +
    '<div class="tab"><span class="tab-name">进行中</span><span class="tab-count num">2</span></div>' +
    '<div class="tab"><span class="tab-name">已结束</span><span class="tab-count num">10</span></div></div>' +
    '</div>' +
    '<div class="scroll"><div class="scroll-in"><div class="panel">' + rooms.map(function (r) {
      return '<div class="room"><div class="rm-head"><div class="rm-title">' +
        '<span class="rm-name">' + r.name + '</span>' +
        '<span class="tag ' + (r.ended ? 'end' : 'live') + '">' + r.status + '</span></div>' +
        '<span class="rm-time">' + r.time + '</span></div>' +
        '<div class="rm-body"><div class="rm-left"><span class="rm-code num">房号 ' + r.code + ' · 第 ' + r.round + ' 局 · ' + r.players + ' 人</span>' +
        '<span class="rm-leader">领先 ' + r.leader + '</span></div>' +
        '<div class="rm-right"><span class="rm-my num ' + r.cls + '">' + r.my + '</span>' +
        '<span class="rm-my-label">我的分</span></div></div>' +
        '<div class="rm-foot"><span class="rm-detail">查看流水</span><div class="rm-actions">' +
        (r.ended ? '<span class="rm-del">删除</span>' : '') +
        '<div class="rm-go ' + (r.ended ? 'ghost' : '') + '">' + (r.ended ? '查看房间' : '继续记分') + '</div>' +
        '</div></div></div>'
    }).join('') + '</div>' +
    '</div></div>' +
    '<div class="pager"><div class="pg-btn off">上一页</div><span class="pg-ind num">1 / 2</span>' +
    '<div class="pg-btn">下一页</div></div>' +
    '</div>' + TAB('历史') + '</div>'
}

/* ------------------------------- 房间 ------------------------------- */
const NAMES = ['钟小言', '阿彪', '老钱', '小赵']

const FMT = require(path.join(ROOT, 'utils/format.js'))
const sgn = function (v) { return FMT.signed(v) }
const clsv = function (v) { return v > 0 ? 'pos' : v < 0 ? 'neg' : '' }

/** 一份固定的房间流水：总数据、对局卡、底部总分都从它算，避免三处数字打架 */
/**
 * 房间样例直接跑真实引擎 + 压缩流水，保证预览里的总数据、对局卡、
 * 流水明细与真机完全同源（手写 fixture 会和实际展示对不上）。
 */
function roomFixture() {
  const ops = require('../miniprogram/utils/roomOps.js')
  const seats = NAMES.map(function (n) { return { openid: 'o-' + n, nick: n } })
  const room = { seats: seats, totals: [0, 0, 0, 0], roundNo: 1, moves: [] }
  const rounds = [
    { pattern: 'ping', winType: 'self', winner: 0 },
    { pattern: 'ping', winType: 'self', winner: 1, jingDiao: true },
    { pattern: 'ping', winType: 'ron', winner: 0, discarder: 2 },
    { pattern: 'xiaoQiDui', winType: 'self', winner: 3, counters: [{}, {}, {}, { an: 1 }] }
  ]
  rounds.forEach(function (r, i) {
    const input = scoring.sanitizeRound(Object.assign({ dealerSeat: 0 }, r))
    const result = scoring.calcRound(input, scoring.mergeRules({}))
    if (!result.ok) throw new Error('预览样例结算失败：' + result.error)
    const applied = ops.scoreMove(room, input, result, { openid: 'o-钟小言', nick: '钟小言' })
    if (!applied.ok) throw new Error('预览样例写入失败：' + applied.msg)
    // 让流水时间呈递增，截图里能看出先后顺序
    applied.move.at = Date.now() - (rounds.length - i) * 1800e3
    Object.assign(room, applied.patch)
  })
  return {
    code: '839201', name: '周三晚场', status: 'playing',
    seats: seats, totals: room.totals, roundNo: room.roundNo,
    _you: { seat: 1, isOwner: true },
    moves: room.moves
  }
}

const PRESENTER = require(path.join(ROOT, 'utils/presenter.js'))
const STATS = require(path.join(ROOT, 'utils/stats.js'))

/** 用真实聚合逻辑生成总数据表，样式和线上一致 */
function statsBlock() {
  const s = STATS.roomStats(roomFixture())
  return '<div class="section-head"><span class="section-title">总数据</span>' +
    '<span class="section-note num">共 ' + s.rounds + ' 局</span></div>' +
    '<div class="stp"><div class="stp-head">' +
    '<span class="stp-h rank"></span><span class="stp-h name" style="width:' + s.nameW * 0.5 + 'px">玩家</span>' +
    ['胡', '自摸', '点炮', '精'].map(function (h) {
      return '<span class="stp-h">' + h + '</span>'
    }).join('') +
    '<span class="stp-h avg">场均</span>' +
    '<span class="stp-h sc">胡牌</span><span class="stp-h sc">精分</span><span class="stp-h total">总分</span></div>' +
    s.rows.map(function (r) {
      const cnt = function (n, text) {
        return '<span class="stp-v num ' + (n ? 'on' : 'zero') + '">' + text + '</span>'
      }
      const sc = function (v, text, cls) {
        return '<span class="stp-v num sc ' + (v ? cls : 'zero') + '">' + text + '</span>'
      }
      return '<div class="stp-row ' + (r.me ? 'me' : '') + (r.empty ? ' is-empty' : '') + (r.top ? ' top' : '') + '">' +
        '<span class="stp-rank num">' + r.seatNo + '</span>' +
        '<div class="stp-who" style="width:' + s.nameW * 0.5 + 'px"><span class="stp-nick">' + r.nick + '</span>' +
        (r.me ? '<span class="stp-me">我</span>' : '') + '</div>' +
        cnt(r.hu, r.huText) + cnt(r.selfDraw, r.selfText) + cnt(r.deal, r.dealText) + cnt(r.jing, r.jingText) +
        '<span class="stp-v num avg">' + r.avgText + '</span>' +
        '<span class="stp-v num g1 sc ' + (r.huScore ? r.huScoreCls : 'zero') + '">' + r.huScoreText + '</span>' +
        sc(r.jingScore, r.jingScoreText, r.jingScoreCls) +
        '<span class="stp-v num total ' + r.totalCls + '">' + r.totalText + '</span></div>'
    }).join('') + '</div>'
}

/** 对局卡：一行名字 + 胡牌 / 精分 / 总分三行 */
function roundsBlock(count) {
  const room = roomFixture()
  const list = room.moves.slice(-count)
  return '<div class="panel rounds">' + list.map(function (m) {
    const item = PRESENTER.moveItem(room, m)
    return '<div class="rd"><div class="rd-head"><span class="rd-title">' + item.title + '</span>' +
      '<span class="rd-sub">' + item.sub + '</span></div>' +
      '<div class="rd-cells"><span class="rd-key"></span>' +
      item.items.map(function (c) { return '<div class="rd-cell"><span class="rd-nick">' + c.nick + '</span></div>' }).join('') +
      '</div>' +
      item.rows.map(function (row) {
        return '<div class="rd-line ' + (row.strong ? 'strong' : '') + '"><span class="rd-key">' + row.label + '</span>' +
          row.cells.map(function (c) {
            return '<div class="rd-cell"><span class="rd-val num ' + c.cls + '">' + c.text + '</span></div>'
          }).join('') + '</div>'
      }).join('') + '</div>'
  }).join('') + '</div>'
}

function room(ended, draw, emptySeat) {
  const names = NAMES
  const fx = roomFixture()
  const totals = fx.totals
  // 流局态：胡牌不计，精分照常结（3 / 1 / — / 2 → 净 +6 / −2 / −6 / +2）
  const deltas = draw ? [6, -2, -6, 2] : fx.moves[fx.moves.length - 1].deltas
  const chips = function (list, on) {
    return list.map(function (t) { return '<div class="chip ' + (t === on ? 'on' : '') + '">' + t + '</div>' }).join('')
  }
  const cells = function (list, cls) {
    return list.map(function (t) { return '<div class="scell"><span class="' + cls + '">' + t + '</span></div>' }).join('')
  }
  return '<div class="frame pg-room"><div class="navframe"><div class="nav-status"><span>15:41</span><span class="nav-dots">●●●</span></div>' +
    '<div class="nav-bar"><span class="nav-backtxt">‹</span><span class="nav-t">周三晚场</span><span class="nav-cap">设置</span></div></div>' +
    '<div class="room-screen"><div class="body">' +
    '<div class="meta"><span class="num">房号 839201</span><span class="meta-dot">·</span>' +
    '<span class="num">第 4 局</span><span class="meta-dot">·</span><span class="' + (ended ? 'meta-ended' : 'meta-live') + '">' +
    (ended ? '已结束' : '进行中') + '</span><span class="meta-dot">·</span><span>全员可操作</span></div>' +
    (ended ? '<div class="ended-bar">本房已结束记分，只能查看 · 分数已归档到历史</div>' : '') +
    '<div class="sheet ' + (ended ? 'sheet-readonly' : '') + '">' +
    '<div class="srow"><div class="slabel">玩家</div><div class="scells">' +
    names.map(function (n, i) {
      if (i === emptySeat) {
        return '<div class="scell pcell is-empty"><span class="pempty">＋</span><span class="pempty-t">添加</span></div>'
      }
      return '<div class="scell pcell"><span class="pnick">' + n + '</span><div class="ptags">' +
        (i === 0 ? '<span class="ptag">庄</span>' : '') + (i === 1 ? '<span class="ptag ghost">我</span>' : '') + '</div></div>'
    }).join('') + '</div></div>' +
    '<div class="srow"><div class="slabel">庄家</div><div class="scells">' +
    names.map(function (n, i) {
      const cls = i === emptySeat ? 'scell pick is-empty' : 'scell pick' + (i === 0 ? ' on' : '')
      return '<div class="' + cls + '"><span class="pick-t">' + (i === emptySeat ? '空位' : n) + '</span></div>'
    }).join('') + '</div></div>' +
    '<div class="srow"><div class="slabel">精分</div><div class="scells">' +
    (draw ? ['3', '1', '—', '2'] : ['6', '—', '2', '—']).map(function (v, i) {
      if (i === emptySeat) return '<div class="scell jcell is-empty"><span class="sv faint">—</span></div>'
      return '<div class="scell jcell"><span class="jinput num ' + (v === '—' ? 'faint' : '') + '">' + v + '</span></div>'
    }).join('') + '</div></div>' +
    '<div class="srow crow"><div class="slabel">胡牌</div><div class="cchips grid4">' +
    chips(scoring.WIN_TYPES.map(function (w) { return w.name }), draw ? '流局' : '自摸') + '</div></div>' +
    (draw ? '' :
      '<div class="srow crow"><div class="slabel">牌型</div><div class="cchips grid5">' +
      chips(scoring.PATTERNS.map(function (p) { return p.name }), '平胡') + '</div></div>' +
      '<div class="srow crow"><div class="slabel">叠加</div><div class="cchips grid3">' +
      chips(['精钓', '德国', '德中德'], '精钓') + '</div></div>' +
      '<div class="srow"><div class="slabel">胡家</div><div class="scells">' +
      names.map(function (n, i) {
        if (i === emptySeat) return '<div class="scell pick"><span class="pick-t dim">空位</span></div>'
        return '<div class="scell pick ' + (i === 0 ? 'on' : '') + '"><span class="pick-t">' + n + '</span></div>'
      }).join('') + '</div></div>') +
    '</div>' +
    (ended ? '' : (draw
      ? '<div class="sheet-tip">流局：没人胡，胡牌这一笔不算；精分照常结，谁手里带几个精就按上面的数照算。</div>'
      : '<div class="sheet-tip">精分直接在「精分」行按座位填，填几家算几家，其余三家各付一份。胡牌与精分分开算，互不乘倍数。叠加里德国与德中德二选一，十三烂 / 七星不计精钓。</div>')) +
    statsBlock() +
    '<div class="section-head"><span class="section-title">对局</span><span class="section-more">全部流水 ›</span></div>' +
    roundsBlock(1) +
    '</div>' +
    '<div class="dock"><div class="dock-display">' + names.map(function (n, i) {
      const who = i === emptySeat ? '空位' : n
      return '<div class="dd-cell"><span class="dd-nick">' + who + '</span>' +
        '<span class="dd-delta num ' + (ended ? '' : clsv(deltas[i])) + '">' + (ended ? '—' : sgn(deltas[i])) + '</span>' +
        '<span class="dd-total"><span class="dd-cap">累计</span><span class="num ' + clsv(totals[i]) + '">' + sgn(totals[i]) + '</span></span></div>'
    }).join('') + '</div>' +
    '<div class="dock-meta">' + (ended
      ? '<span class="dm-tag ended">共 ' + fx.moves.filter(function (m) { return m.type === 'score' && !m.undone }).length + ' 局 · 记分已关闭</span>'
      : (draw
          ? '<span class="dm-tag">流局 · 不结胡牌</span>'
          : '<span class="dm-tag">平胡 · 自摸 · 精钓</span>') + '<span class="dm-link">计算明细</span>') +
    '</div><div class="dock-actions">' + (ended
      ? '<div class="ab-mini">退出</div><div class="ab-main ghost">查看流水</div>'
      : '<div class="ab-mini">撤销</div><div class="ab-main">记这一局</div>') +
    '</div></div>' +
    '</div></div>'
}

/* ------------------------- 总数据（单独看版式） ------------------------- */
function statsOnly() {
  return '<div class="frame pg-room"><div class="navframe"><div class="nav-status"><span>15:41</span><span class="nav-dots">●●●</span></div>' +
    '<div class="nav-bar"><span class="nav-backtxt">‹</span><span class="nav-t">周三晚场</span><span class="nav-cap">设置</span></div></div>' +
    '<div class="room-screen"><div class="body">' + statsBlock() +
    '<div class="section-head"><span class="section-title">对局</span><span class="section-more">全部流水 ›</span></div>' +
    roundsBlock(2) +
    '</div></div></div>'
}

/* ------------------------------- 隐私 ------------------------------- */
function privacyPage() {
  const sec = function (title, body) {
    return '<div class="sec"><div class="sec-t">' + title + '</div>' +
      body.map(function (b) { return '<div class="sec-b">' + b + '</div>' }).join('') + '</div>'
  }
  return '<div class="frame pg-privacy">' + NAV('隐私保护') +
    '<div class="page">' +
    '<div class="head"><div class="h1">我们只用了这些数据</div>' +
    '<div class="lead">记分不需要注册，也不要手机号和位置。</div></div>' +
    sec('用到的数据', [
      '昵称：你填写或从微信选择的昵称，显示在牌桌座位上；不填就用本机随机名。头像只存在这台手机，不上传。',
      '牌局：房号、座位、每局的牌型与分数，以及记分和撤销的时间与操作人。',
      '身份标识 openid：由微信生成，只用来区分牌桌上的四家，不含手机号、微信号或真实姓名。'
    ]) +
    sec('不会碰的数据', [
      '不读通讯录、位置、通话记录；相册只在你点头像时读取你选中的那一张；剪贴板只写入房号，不读取内容。',
      '不做用户画像，不投放广告，不接入第三方统计，不向任何人出售或共享。'
    ]) +
    sec('存在哪里 · 谁能看', [
      '云端为主：房间、每局的牌型与分数、你的昵称和微信 openid 都存在微信云开发数据库，与你这个微信号绑定。换手机、重装小程序，用同一个微信登录就会自动同步回来。',
      '手机本地：只是离线时的临时副本（最近看过的牌桌与头像），联网后自动与云端对齐；即使清掉也能从云端补回。',
      '房号相当于口令，请只发给牌友。只进房、没坐下的人不能改分。'
    ]) +
    sec('你的控制权', [
      '改昵称头像：我的 → 点击资料卡。',
      '删房间：历史 → 已结束的房间 → 删除（房主）。这是唯一会真正删除云端数据的操作，删掉后不可恢复。',
      '换手机：不需要任何操作，登录即同步。在微信里删掉小程序只清手机上的临时副本，云端数据仍在。'
    ]) +
    sec('权限说明', [
      '摄像头：只在点「扫码」时识别房号二维码，不录制、不上传画面。',
      '头像昵称：使用微信提供的选择器与输入框，只拿到你确认后的结果。'
    ]) +
    '</div></div>'
}

/* ------------------------------- 流水 ------------------------------- */
function recordsPage() {
  const room = roomFixture()
  const list = room.moves.slice().reverse()
  return '<div class="frame pg-records">' + NAV('流水') +
    '<div class="page">' +
    '<div class="head"><div class="rec-top"><span class="kicker">房间 ' + room.code + '</span>' +
    '<span class="tag live">进行中</span></div><div class="totals">' +
    room.seats.map(function (s, i) {
      return '<div class="t-cell"><span class="t-nick">' + s.nick + '</span>' +
        '<span class="t-val num ' + clsv(room.totals[i]) + '">' + sgn(room.totals[i]) + '</span></div>'
    }).join('') + '</div></div>' +
    '<div class="section-head"><span class="section-title">' + list.length + ' 条记录</span>' +
    '<span class="section-more">撤销上一局</span></div>' +
    '<div class="panel">' + list.map(function (m) {
      const it = PRESENTER.moveItem(room, m)
      return '<div class="mv' + (it.undone ? ' undone' : '') + '">' +
        '<div class="mv-head"><span class="mv-title">' + it.title + '</span>' +
        (it.sub ? '<span class="mv-sub">' + it.sub + '</span>' : '') + '</div>' +
        '<div class="mv-cells">' + it.items.map(function (c) {
          return '<div class="mv-cell"><span class="mv-nick">' + c.nick + '</span>' +
            '<span class="mv-val num ' + c.cls + '">' + c.text + '</span></div>'
        }).join('') + '</div>' +
        '<div class="mv-foot"><span class="mv-op">' + (it.operator ? it.operator + ' 记录 · ' + it.time : it.time) + '</span></div>' +
        (it.detail ? '<div class="mv-more">胡牌 · ' + it.detail + '</div>' : '') +
        (it.jingDetail ? '<div class="mv-more">精分 · ' + it.jingDetail + '</div>' : '') +
        '</div>'
    }).join('') + '</div>' +
    '<div class="foot"><div class="foot-btn">回到记分台</div></div>' +
    '</div></div>'
}

/* ------------------------------- 规则说明 ------------------------------- */
function trRow(k, n, d) {
  return '<div class="tr"><span class="td-k">' + k + '</span>' +
    '<span class="td-n num">' + n + '</span><span class="td-d">' + d + '</span></div>'
}

const POS_CASES = [
  { label: '庄自摸 · 三家各付', round: { winType: 'self', winner: 0 } },
  { label: '闲2 自摸 · 三家各付', round: { winType: 'self', winner: 1 } },
  { label: '庄胡 · 闲2 点炮（只点炮者付）', round: { winType: 'ron', winner: 0, discarder: 1 } },
  { label: '闲2 胡 · 庄点炮（只庄付）', round: { winType: 'ron', winner: 1, discarder: 0 } },
  { label: '闲2 点炮 · 闲4 胡（三家分摊）', round: { winType: 'ron', winner: 3, discarder: 1 } }
]

function rulesPage() {
  const posCase = function (label, total, cells) {
    return '<div class="pos-card"><div class="pos-head"><span class="pos-title">' + label + '</span>' +
      '<span class="pos-total num">胡家进 ' + total + '</span></div><div class="pos-grid">' +
      cells.map(function (c) {
        return '<div class="pos-cell ' + (c.win ? 'on' : '') + '"><span class="pos-seat">' + c.seat + '</span>' +
          '<div class="pos-io num"><span class="p-in">' + c.in + '</span><span class="p-slash">/</span>' +
          '<span class="p-out">' + c.out + '</span></div></div>'
      }).join('') + '</div></div>'
  }
  return '<div class="frame pg-rules">' + NAV('规则') +
    '<div class="page">' +
    '<div class="head"><div class="h1">胡牌 · 精分</div>' +
    '<div class="lead">三笔账各算各的，互不乘倍数，四人合计恒为 0。单位统一是「子」。</div></div>' +
    '<div class="section"><div class="section-head"><span class="section-title">胡牌（没胡的人付给胡家）</span></div>' +
    '<div class="panel panel-pad"><div class="formula num">P = 底子 × 倍率 + 附加 5</div>' +
    '<div class="lead mt">倍率逐项相乘。自摸三家都付；点炮只由表里指定的人付：庄胡只点炮者付，闲胡庄点炮只庄付。</div></div></div>' +
    '<div class="section"><div class="section-head"><span class="section-title">牌型底子</span></div>' +
    '<div class="panel">' + scoring.PATTERNS.map(function (p) {
      return trRow(p.name, String(p.base), p.note)
    }).join('') + '</div></div>' +
    '<div class="section"><div class="section-head"><span class="section-title">胡牌倍率</span></div>' +
    '<div class="panel">' +
    trRow('自摸', '×2', '三家都付') + trRow('点炮', '×2', '只加在点炮者这一份') +
    trRow('杠开', '×' + scoring.DEFAULT_RULES.kongBloomMul * 2, '在自摸 ×2 之上再乘') +
    trRow('精钓', '×' + scoring.DEFAULT_RULES.jingDiaoMul, '只可自摸；十三烂 / 七星不计，另加 5 子') +
    trRow('德国', '×' + scoring.DEFAULT_RULES.deGuoMul, '另加 5 子；小七对遇德国按大七对底') +
    trRow('德中德', '×' + scoring.DEFAULT_RULES.deZhongDeMul, '与德国二选一（已含德国），另加 5 子') +
    trRow('庄家', '×2', '庄付双倍，庄胡三家双倍；只影响胡牌') +
    '</div></div>' +
    '<div class="section"><div class="section-head"><span class="section-title">每个位置的进账 / 支出（平胡底 1 子）</span></div>' +
    POS_CASES.map(function (c) {
      const r = scoring.calcHu(Object.assign({ pattern: 'ping', dealerSeat: 0 }, c.round), {})
      const cells = (r.rows || []).map(function (row) {
        return {
          seat: row.seat === 0 ? '庄1' : '闲' + (row.seat + 1),
          in: row.receive > 0 ? '+' + row.receive : '—',
          out: row.pay > 0 ? '−' + row.pay : '—',
          win: !!row.isWinner
        }
      })
      const total = (r.items || []).reduce(function (a, h) { return a + h.amount }, 0)
      return posCase(c.label, String(total), cells)
    }).join('') + '</div>' +
    '<div class="section"><div class="section-head"><span class="section-title">精分（只算精，四人相互抵扣）</span></div>' +
    '<div class="panel">' + trRow('精 10', '+30 / −70', '净 −40') + '</div></div>' +
    '<div class="footnote end">不同牌桌习惯不同，房规里每一项都能单独调。</div>' +
    '</div></div>'
}

/* ------------------------------- 房规设置 ------------------------------- */
function rulesConfigPage() {
  const sw = function (label, note, on) {
    return '<div class="sw-row"><div class="sw-txt"><span class="sw-label">' + label + '</span>' +
      '<span class="sw-note">' + note + '</span></div>' +
      '<span class="sw-mock ' + (on ? 'on' : '') + '"><i></i></span></div>'
  }
  const num = function (label, note, value) {
    return '<div class="num-row"><div class="num-txt"><span class="num-label">' + label + '</span>' +
      (note ? '<span class="num-note">' + note + '</span>' : '') + '</div>' +
      '<div class="stepper"><span class="st-btn">−</span><span class="st-val num">' + value + '</span>' +
      '<span class="st-btn">+</span></div></div>'
  }
  return '<div class="frame pg-rules-config">' + NAV('房规') +
    '<div class="page">' +
    '<div class="panel panel-pad summary"><span class="sum-label">本房间当前房规</span>' +
    '<span class="sum-text">' + scoring.summarizeRules() + '</span></div>' +
    '<div class="section"><div class="section-head"><span class="section-title">结算开关</span></div>' +
    '<div class="panel">' + sw('庄家翻倍', '只影响胡牌；庄付双倍，庄胡则三家双倍', true) + '</div></div>' +
    '<div class="section"><div class="section-head"><span class="section-title">倍率与子数</span></div>' +
    '<div class="panel">' + num('杠开倍率', '在自摸 ×2 之上再乘', '2') + num('精钓倍率', '单吊摸精', '2') +
    num('德国倍率', '', '2') + num('德中德倍率', '', '4') +
    num('精钓/德国附加', '精钓、德国、德中德额外加的子', '5') +
    '</div>' +
    '<div class="footnote mt">精钓、德国、德中德的附加子数就是上面「精钓/德国附加」那一项。</div></div>' +
    '<div class="actions"><div class="act-reset">恢复默认</div><div class="act-save">保存</div></div>' +
    '<div class="footnote">房规改完即对后续每一局生效，已记录的局不受影响。</div>' +
    '</div></div>'
}

const ZOOM = Number(process.argv[3] || 1)
/* 第四参数传 shot：输出无标签、无外框阴影的单帧，专供截图 / 推广图 */
const SHOT = process.argv[4] === 'shot'
const html = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>南麻起手雷计分 · 版式预览</title>' +
  '<style>' +
  'body{margin:0;padding:28px;background:#EFEFEC;display:flex;gap:30px;flex-wrap:wrap;align-items:flex-start;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}' +
  '.shot{padding:0;gap:0}' +
  '.shot .label{display:none}' +
  '.shot .frame{box-shadow:none;border-radius:0}' +
  '.col{display:flex;flex-direction:column;gap:10px}' +
  '.label{font-size:12px;color:#8B877E;letter-spacing:1px}' +
  '.frame{position:relative;transform:translateZ(0);width:375px;height:812px;overflow:hidden;border-radius:34px;box-shadow:0 0 0 8px #E2E1DC,0 18px 40px rgba(23,22,20,.14);background-color:#FFFFFF;color:#171614;font-size:15px}' +
  '.page{overflow:hidden;height:100%;padding-bottom:56px}' +
  /* 真机上 .screen 铺满 100vh；预览里外框本身就是 375×812，按 100% 算才不溢出 */
  '.frame .screen{height:100%}' +
  /* 预览里 safe-area 被抹成 0，tab 栏高度要显式补回来，否则底部翻页条被 tab 压住 */
  '.frame .screen-tab{padding-bottom:52px}' +
  '.frame .scroll{overflow:auto;scrollbar-width:none}' +
  '.frame .scroll::-webkit-scrollbar{display:none}' +
  '.num{font-family:"SF Mono",Menlo,Consolas,monospace}' +
  '.pos{color:#C8402D}.neg{color:#17835C}.sub{color:#57544C}.dim{color:#8B877E}' +
  '.sw-mock{width:44px;height:26px;border-radius:13px;background:rgba(23,22,20,.10);position:relative;flex-shrink:0}' +
  '.sw-mock i{position:absolute;top:3px;left:3px;width:20px;height:20px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(23,22,20,.2)}' +
  '.sw-mock.on{background:#8A6A28}.sw-mock.on i{left:21px;background:#fff}' +
  '.navframe{position:relative;z-index:5;background:#FFFFFF}' +
  '.nav-status{height:26px;display:flex;align-items:center;justify-content:space-between;padding:0 22px;font-size:10px;color:#171614}' +
  '.nav-dots{letter-spacing:2px;font-size:8px;color:#8B877E}' +
  '.nav-bar{height:44px;display:flex;align-items:center;justify-content:center;position:relative}' +
  '.nav-t{font-size:15px;color:#171614}' +
  '.nav-backtxt{position:absolute;left:16px;font-size:22px;color:#171614;line-height:1}' +
  '.nav-cap{position:absolute;right:78px;font-size:11px;color:#6E4F16}' +
  '.tabbar{position:absolute;left:0;right:0;bottom:0;height:52px;display:flex;background:rgba(255,255,255,.97);border-top:1px solid rgba(23,22,20,.08)}' +
  '.tabbar span{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;font-size:14px;color:#8B877E;letter-spacing:.5px}' +
  '.tabbar span::after{content:"";display:block;width:13px;height:2px;margin-top:5px;border-radius:2px;background:transparent}' +
  '.tabbar span.on{color:#6E4F16;font-weight:600}' +
  '.tabbar span.on::after{background:#8A6A28}' +
  '.tnav-row{height:44px;display:flex;align-items:center;padding:0 16px}' +
  '.tnav-t{font-size:19px;font-weight:600;letter-spacing:.5px;color:#171614}' +
  '.frame .mask{position:absolute;left:0;top:0;right:0;bottom:0;background:rgba(23,22,20,.42);z-index:30}' +
  '.frame .dialog{position:absolute;left:24px;right:24px;top:50%;transform:translateY(-50%);z-index:31}' +
  '.frame .dialog.invite{top:45%}' +
  '.frame .dialog.edit{top:46%}' +
  '.frame .sheet-panel{position:absolute;z-index:31}' +
  '.frame .jpanel{position:absolute;left:0;right:0;bottom:0;z-index:31}' +
  '.frame .dock{position:absolute}' +
  '.frame .qr-img{width:174px;height:174px}' +
  '.frame .qr-box{width:190px;height:190px;padding:8px}' +
  '.legal-note{margin-top:6px;padding:0 8px;font-size:11.5px;line-height:1.7;text-align:center;color:#8B877E}' +
  '.frame .dlg-btn{display:flex;align-items:center;justify-content:center}' +
  '.frame button{font-family:inherit}' +
  css +
  '</style></head><body' + (SHOT ? ' class="shot"' : '') + ' style="zoom:' + ZOOM + '">' +
  [
    ['首页', home()],
    ['首页 · 多桌', home(true)],
    ['建房 · 起名', createDialog()],
    ['建房 · 二维码邀请', inviteDialog()],
    ['我的', mine(false)],
    ['我的 · 编辑资料', mine(true)],
    ['历史', history()],
    ['房间', room(false)],
    ['房间 · 流局', room(false, true)],
    ['房间 · 空位', room(false, false, 2)],
    ['房间 · 已结束', room(true)],
    ['总数据', statsOnly()],
    ['流水', recordsPage()],
    ['规则', rulesPage()],
    ['房规设置', rulesConfigPage()],
    ['隐私保护', privacyPage()]
  ].filter(function (p) {
    const key = process.argv[2]
    if (!key) return true
    // 前面加 # 表示只取同名帧（「房间」会命中流局 / 空位 / 已结束，出单张图时用它）
    if (key.charAt(0) === '#') return p[0] === key.slice(1)
    return p[0].indexOf(key) >= 0
  }).map(function (p) {
    const m = p[1].match(/^<div class="frame([^"]*)">/)
    const extra = m ? m[1] : ''
    const inner = p[1].replace(/^<div class="frame[^"]*">/, '').replace(/<\/div>$/, '')
    // 规则 / 隐私比一屏长，外框放开高度，避免底部被裁掉
    const tall = (p[0] === '隐私保护' || p[0] === '规则' || p[0] === '房规设置') ? ' style="height:auto;overflow:visible"' : ''
    return '<div class="col"><div class="label">' + p[0] + '</div><div class="frame' + extra + '"' + tall + '>' + inner + '</div></div>'
  }).join('') +
  '</body></html>'

fs.writeFileSync(OUT, html)
console.log('written ' + OUT)
