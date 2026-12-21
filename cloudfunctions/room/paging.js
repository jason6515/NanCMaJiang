/**
 * 列表分页与投影（云函数侧，纯函数，便于单测）。
 *
 * 两件事：
 *   1. 只取列表要用的字段 —— 房间文档里 moves 会随局数涨到几十 KB，
 *      列表拉整篇是启动慢的最大来源；投影后单条约 0.3KB。
 *   2. 游标分页 —— 深页不碰 skip。游标 = 上一页最后一条的 (updatedAt, _id)，
 *      按 (updatedAt desc, _id desc) 严格续读，不重不漏。
 */

const MAX_LIMIT = 50
const DEFAULT_LIMIT = 20

/** 列表卡片需要的最小字段集，moves / ruleConfig / memberOpenids 一律不返回 */
const SUMMARY_FIELDS = {
  code: true,
  name: true,
  ownerOpenid: true,
  permission: true,
  seats: true,
  bankerSeat: true,
  roundNo: true,
  totals: true,
  status: true,
  endedAt: true,
  createdAt: true,
  updatedAt: true
}

function normalizeLimit(v) {
  const n = parseInt(v, 10)
  if (!isFinite(n) || n <= 0) return DEFAULT_LIMIT
  return Math.min(n, MAX_LIMIT)
}

function encodeCursor(doc) {
  const t = Number((doc && doc.updatedAt) || 0)
  const id = String((doc && doc._id) || '')
  if (!id) return ''
  return t + '_' + id
}

function decodeCursor(str) {
  const s = String(str || '')
  const i = s.indexOf('_')
  if (i <= 0) return null
  const t = Number(s.slice(0, i))
  const id = s.slice(i + 1)
  if (!isFinite(t) || !id) return null
  return { t: t, id: id }
}

/**
 * 组 where。三段与关系：本人可见 → 状态 → 游标。
 *
 * 可见性只查 viewOpenids 一个数组字段（房主 + 成员合并），
 * 一条 (viewOpenids, updatedAt, _id) 复合索引就够，不再 $or 两个字段。
 * 迁移未完成时传 opts.legacy = true，退回老字段，保证老房间不消失。
 */
function buildWhere(_, openid, opts) {
  const o = opts || {}
  const ands = [
    o.legacy
      ? _.or([{ viewOpenids: openid }, { memberOpenids: openid }, { ownerOpenid: openid }])
      : { viewOpenids: openid }
  ]
  if (o.status === 'ended') ands.push({ status: 'ended' })
  else if (o.status === 'playing') ands.push({ status: _.neq('ended') })
  if (o.cursor) {
    ands.push(_.or([
      { updatedAt: _.lt(o.cursor.t) },
      { updatedAt: o.cursor.t, _id: _.lt(o.cursor.id) }
    ]))
  }
  return ands.length === 1 ? ands[0] : _.and(ands)
}

/** 多取一条用来判断还有没有下一页，避免额外 count */
function pageMeta(rows, limit) {
  const list = Array.isArray(rows) ? rows : []
  const hasMore = list.length > limit
  const items = hasMore ? list.slice(0, limit) : list
  const last = items[items.length - 1]
  return {
    items: items,
    hasMore: hasMore,
    next: hasMore && last ? encodeCursor(last) : ''
  }
}

module.exports = {
  SUMMARY_FIELDS: SUMMARY_FIELDS,
  normalizeLimit: normalizeLimit,
  encodeCursor: encodeCursor,
  decodeCursor: decodeCursor,
  buildWhere: buildWhere,
  pageMeta: pageMeta
}
