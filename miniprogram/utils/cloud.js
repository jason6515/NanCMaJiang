/**
 * 云调用层：wx.cloud.callFunction 的唯一入口。
 *
 * 只做三件事，不含业务：
 *   1. 统一硬超时（云函数没部署时可能永不回调，不能让页面一直转圈）；
 *   2. 把「环境不通 / 没部署 / 版本旧」识别成基础设施错误，业务码错误原样抛出；
 *   3. 归一化返回值（room 云函数返回 { ok, msg, data, ... }）。
 */
const guard = require('./guard.js')
const C = require('./constants.js')

/* 配了环境 ID 且基础库支持云能力，才值得去调用（和「现在是不是云模式」是两件事） */
function appGlobal() {
  const app = getApp()
  return (app && app.globalData) || {}
}

/** 当前是否走云端（由启动探测 / 断网降级决定） */
function mode() {
  return !!appGlobal().cloudReady
}

function enabled() {
  if (!wx.cloud) return false
  return mode() || !!appGlobal().env
}

function timeoutMs() {
  const g = appGlobal()
  return (g && g.cloudTimeout) || C.CLOUD_TIMEOUT
}

/** 基础设施类错误（云函数没部署 / 环境不通 / 版本落后）——这类错误才允许降级 */
function infraError(message) {
  const err = new Error(message)
  err.__infra = true
  return err
}

function isInfra(err) {
  return !!(err && err.__infra)
}

function callFunction(name, data, ms) {
  let pending
  try {
    pending = wx.cloud.callFunction({ name: name, data: data })
  } catch (e) {
    pending = Promise.reject(e)
  }
  return guard.timeout(pending, ms || timeoutMs(), '云服务响应超时')
}

/** 错误文本里出现这些说明是「通道」问题，不是业务拒绝 */
const INFRA_TEXT = /request:fail|FunctionName|not found|cloud\.callFunction:fail|timeout|网络|Environment not (found|exist)|env not (found|exist)/i

/** login 云函数：登录 / 改资料 / 读资料一个入口 */
function callLogin(action, payload) {
  const data = Object.assign({ action: action || 'login' }, payload || {})
  return callFunction('login', data).then(function (res) {
    return (res && res.result) || {}
  })
}

/** room 云函数：抛出可直接展示的中文错误，返回值原样交给上层组装 */
function callRoom(action, payload, ms) {
  return callFunction('room', Object.assign({ action: action }, payload), ms)
    .then(function (res) {
      const r = (res && res.result) || {}
      if (!r.ok) {
        // 旧版云函数只是缺个别动作，其余功能仍可用：提示重新部署，不整体降级
        if (r.msg === '未知操作') throw new Error('云函数版本较旧，请重新上传部署 room')
        throw new Error(r.msg || '操作失败')
      }
      return r
    })
    .catch(function (err) {
      if (isInfra(err)) throw err
      // 硬超时同属通道问题：必须走降级，否则页面只能看到一个失败提示
      if (err && err.__timeout) throw infraError(err.message || '云服务响应超时')
      const text = (err && (err.errMsg || err.message)) || ''
      if (INFRA_TEXT.test(text)) throw infraError('云服务未就绪，请检查云函数 room 是否已部署')
      throw err
    })
}

/** 云端状态切换：只改全局标记，重连节奏由调用方决定 */
function setReady(ready) {
  const app = getApp()
  if (app && app.globalData) app.globalData.cloudReady = !!ready
}

module.exports = {
  appGlobal: appGlobal,
  mode: mode,
  enabled: enabled,
  isInfra: isInfra,
  callFunction: callFunction,
  callLogin: callLogin,
  callRoom: callRoom,
  setReady: setReady
}
