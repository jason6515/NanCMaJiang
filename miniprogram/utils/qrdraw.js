/**
 * 邀请弹窗的二维码展示逻辑（首页建房弹窗 / 房间页邀请弹窗共用）。
 *
 * 二维码只用微信官方小程序码（扫一扫直接进房），这里不画本地码。
 * 有缓存立刻显示，没有就等云端生成，生成后无声替换；失败显示「重试」。
 *
 * 速度靠三层：
 *   1. 进房 / 建房那一刻就开始预取，用户点「邀请」时大多已经好了；
 *   2. 云函数把 png 以 base64 带回，弹窗拿到就画，不再走云存储下载；
 *   3. 没有 base64 的老缓存退回本地临时文件，再退回云端 fileID。
 */
const api = require('./api.js')

/** 把取到的码写进 data：base64 优先（不联网），其次本地文件，最后云端 fileID */
function paint(page, code, fileID) {
  const src = (code ? api.qrSrc(code) : '') || fileID || ''
  const cur = page.data.invite || {}
  const patch = {
    'invite.fileID': fileID || '',
    'invite.qrFail': !src
  }
  // src 可能是几十 KB 的 base64：没变就别再往视图层塞一遍（重复开弹窗很亏）
  if (cur.src !== src) patch['invite.src'] = src
  page.setData(patch)
}

/**
 * 打开邀请弹窗：有缓存立刻显示，没有就等云端生成。
 * @param {object} page 页面实例（需要 data.invite 与 inviteCode()）
 * @param {string} code 房号
 * @param {object} options { force:true } 强制绕过失败负缓存
 */
function loadInvite(page, code, options) {
  const o = options || {}
  const cur = page.data.invite || {}
  // 已经有图就直接用，连 paint 都不必：src 可能是几十 KB 的 base64，重推一遍很亏
  if (!o.force && cur.src) return Promise.resolve({ fileID: cur.fileID })
  page.setData({ 'invite.qrFail': false })
  return api.roomQrcode(code, { force: !!o.force }).then(function (res) {
    const fileID = res && res.fileID ? res.fileID : ''
    paint(page, code, fileID)
    return fileID ? res : null
  })
}

/** 进房 / 建房后立刻预取：用户点邀请时直接命中，不再等生成 */
function prewarm(code) {
  if (!code) return
  api.prewarmQrcode(code)
}

/** 图片地址失效（本地临时文件被清 / 云存储被清）：先退回云端地址，再退回失败态 */
function onError() {
  const cur = this.data.invite || {}
  if (cur.fileID && cur.src && cur.src !== cur.fileID) {
    this.setData({ 'invite.src': cur.fileID })
    return
  }
  this.setData({ 'invite.fileID': '', 'invite.src': '', 'invite.qrFail': true })
}

/** 生成失败：强制重取一次（房号由页面的 inviteCode() 提供） */
function onRetry() {
  const code = typeof this.inviteCode === 'function' ? this.inviteCode() : ''
  if (!code) return
  this.setData({ 'invite.fileID': '', 'invite.src': '', 'invite.qrFail': false })
  loadInvite(this, code, { force: true })
}

module.exports = {
  loadInvite: loadInvite,
  prewarm: prewarm,
  onError: onError,
  onRetry: onRetry
}
