/**
 * 微信内容安全检测（云调用），room / login 两个云函数共用。
 * 源文件：scripts/shared/security.js，改完跑 node scripts/sync-shared.js 同步到云函数目录。
 *
 * 检测不通过（违规 / 疑似违规 / 接口不可用）一律拒绝写入：
 * 未通过检测的昵称、房间名、头像不会落库，也不会展示给其他用户。
 */
const cloud = require('wx-server-sdk')

const MAX_IMAGE_BYTES = 1024 * 1024
const TEXT_BLOCKED = '内容涉嫌违规，请修改后再试'
const IMAGE_BLOCKED = '头像图片涉嫌违规，请更换一张'
const TEXT_UNAVAILABLE = '内容安全检测暂不可用，请稍后再试'
const IMAGE_UNAVAILABLE = '头像安全检测暂不可用，请稍后再试'

function errCodeOf(e) {
  if (!e) return 0
  if (e.errCode !== undefined) return Number(e.errCode) || 0
  if (e.errcode !== undefined) return Number(e.errcode) || 0
  return 0
}

/**
 * 文本检测：security.msgSecCheck v2。
 * scene：1 资料（昵称 / 房间名）、2 评论、3 论坛、4 社交日志。
 * @returns {Promise<{ok:boolean, msg?:string}>}
 */
async function checkText(content, openid, scene) {
  const text = String(content === undefined || content === null ? '' : content).trim()
  if (!text) return { ok: true }
  try {
    const res = await cloud.openapi.security.msgSecCheck({
      openid: openid || '',
      scene: scene || 1,
      version: 2,
      content: text.slice(0, 2500)
    })
    if (res && errCodeOf(res) === 87014) return { ok: false, msg: TEXT_BLOCKED }
    const suggest = res && res.result && res.result.suggest
    if (suggest === 'risky' || suggest === 'review') return { ok: false, msg: TEXT_BLOCKED }
    return { ok: true }
  } catch (e) {
    if (errCodeOf(e) === 87014) return { ok: false, msg: TEXT_BLOCKED }
    console.warn('[NCMJ] 文本内容检测调用失败：' + ((e && (e.errMsg || e.message)) || e))
    return { ok: false, msg: TEXT_UNAVAILABLE }
  }
}

function imageType(buf) {
  if (buf && buf.length >= 4) {
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png'
    if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg'
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif'
  }
  return 'image/png'
}

/**
 * 图片检测：security.imgSecCheck（同步，限 1MB / 750×1334）。
 * fileID 为云存储文件，先下载成 Buffer 再检测。
 * @returns {Promise<{ok:boolean, msg?:string}>}
 */
async function checkImage(fileID) {
  try {
    const dl = await cloud.downloadFile({ fileID: fileID })
    const buf = dl && dl.fileContent
    if (!buf || !buf.length) return { ok: false, msg: '头像图片读取失败，请重试' }
    if (buf.length > MAX_IMAGE_BYTES) return { ok: false, msg: '头像图片过大，请换一张' }
    const res = await cloud.openapi.security.imgSecCheck({
      media: { contentType: imageType(buf), value: buf }
    })
    if (res && errCodeOf(res) === 87014) return { ok: false, msg: IMAGE_BLOCKED }
    return { ok: true }
  } catch (e) {
    if (errCodeOf(e) === 87014) return { ok: false, msg: IMAGE_BLOCKED }
    console.warn('[NCMJ] 图片内容检测调用失败：' + ((e && (e.errMsg || e.message)) || e))
    return { ok: false, msg: IMAGE_UNAVAILABLE }
  }
}

/** 删除云存储文件（如被拦下的头像），失败只记日志 */
async function removeFile(fileID) {
  if (!fileID) return
  try {
    await cloud.deleteFile({ fileList: [fileID] })
  } catch (e) {
    console.warn('[NCMJ] 删除云文件失败：' + ((e && (e.errMsg || e.message)) || e))
  }
}

module.exports = {
  MAX_IMAGE_BYTES: MAX_IMAGE_BYTES,
  checkText: checkText,
  checkImage: checkImage,
  removeFile: removeFile
}
