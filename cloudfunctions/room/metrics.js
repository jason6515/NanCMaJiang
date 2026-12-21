/**
 * 用户汇总文档：stats/<openid> = { all, playing, ended, at }。
 *
 * 为什么不用 count：历史页切一次 tab 就要 count 一次，房间上千后每次几秒；
 * 汇总文档一条 30 字节，读一次 10~30ms，且写操作时顺手加一减一就行。
 *
 * 一致性：变动与房间写入在同一个云函数里顺序执行；
 * 文档缺失（老用户 / 写失败）时 recount 用真实 count 重建，自愈。
 */

const COLL = 'stats'

/**
 * 写失败不抛：汇总只是加速，不能因为它让记分失败。
 * @returns {Promise<boolean>} false 表示文档还不存在，调用方负责 recount 重建
 */
async function bump(db, _, openid, delta) {
  if (!openid) return true
  const d = delta || {}
  const all = Number(d.all) || 0
  const playing = Number(d.playing) || 0
  const ended = Number(d.ended) || 0
  if (!all && !playing && !ended) return true
  try {
    await db
      .collection(COLL)
      .doc(openid)
      .update({
        data: {
          all: _.inc(all),
          playing: _.inc(playing),
          ended: _.inc(ended),
          at: Date.now()
        }
      })
    return true
  } catch (e) {
    // 文档还不存在（老用户第一次写入）：交给调用方 recount 重建
    return false
  }
}

async function read(db, openid) {
  if (!openid) return null
  try {
    const res = await db.collection(COLL).doc(openid).get()
    const d = res && res.data
    if (!d) return null
    return { all: d.all || 0, playing: d.playing || 0, ended: d.ended || 0, at: d.at || 0 }
  } catch (e) {
    return null
  }
}

/**
 * 用真实 count 重建汇总（只在文档缺失或用户手动刷新时跑）。
 * @param {Function} buildWhere paging.buildWhere
 */
async function recount(db, _, openid, buildWhere, legacy) {
  const where = function (opts) {
    return buildWhere(_, openid, Object.assign({ legacy: !!legacy }, opts))
  }
  const counted = await Promise.all([
    db.collection('rooms').where(where({})).count(),
    db.collection('rooms').where(where({ status: 'playing' })).count(),
    db.collection('rooms').where(where({ status: 'ended' })).count()
  ])
  const counts = {
    all: counted[0].total || 0,
    playing: counted[1].total || 0,
    ended: counted[2].total || 0
  }
  await write(db, openid, counts)
  return counts
}

async function write(db, openid, counts) {
  if (!openid) return
  try {
    await db
      .collection(COLL)
      .doc(openid)
      .set({
        data: {
          all: counts.all || 0,
          playing: counts.playing || 0,
          ended: counts.ended || 0,
          at: Date.now()
        }
      })
  } catch (e) {}
}

module.exports = {
  COLL: COLL,
  bump: bump,
  read: read,
  recount: recount
}
