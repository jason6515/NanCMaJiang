/**
 * 全局常量：存储键、缓存时效、分页大小。
 * 业务口径（牌型 / 胡法 / 房规默认值）只在 scoring.js 定义，这里不重复。
 */
const KEY = {
  /* 本机档案 */
  PROFILE: 'nc_profile',
  PROFILE_BAK: 'nc_profile_bak',
  NICK: 'nc_nick',
  RULES: 'nc_rules',
  /* 身份与登录态 */
  OPENID: 'nc_openid',
  LOCAL_ID: 'nc_local_id',
  LOGGED_OUT: 'nc_logged_out',
  /* 房间快照与一次性标记 */
  ROOMS: 'nc_rooms_v2',
  AVATAR_HEALED: 'nc_avatar_healed'
}

/** 旧版本用过的键，启动时清一次，避免白占空间 */
const LEGACY_KEYS = ['nc_rooms']

/** 流水一页多少条（触底追加）；列表接口的默认条数也用它 */
const PAGE_SIZE = 20

/** 历史页一页多少桌：超过 10 桌就翻页，不再往下堆 */
const ROOM_PAGE = 10

/** 时效（毫秒） */
const TTL = {
  /* 启动探测拿到的列表，10 秒内首页 / 历史直接复用 */
  BOOT_REUSE: 10 * 1000,
  /* 首屏列表 1.2 秒内重复调用复用，翻页只做并发去重 */
  LIST_THROTTLE: 1200,
  /* 我的汇总 30 秒内复用 */
  STATS: 30 * 1000,
  /* 小程序码生成失败后 60 秒才允许再请求（码图本身最多留 8 张，按时间淘汰） */
  QR_FAIL: 60 * 1000,
  /* 页面热启动窗口：一分钟内回来不重复拉数据 */
  WARM: 60 * 1000,
  /* 云端列表否决本机镜像后的防抖时间 */
  MIRROR_GRACE: 60 * 1000
}

/** 云函数无响应兜底（毫秒） */
const CLOUD_TIMEOUT = 5000

/**
 * 取小程序码单独放宽：它要在云函数里调一次微信 openapi（还要落盘），
 * 冷启动叠加起来偶尔会摸到 5 秒，用通用超时会误判成「云服务不可用」。
 */
const QR_TIMEOUT = 9000

/** 断网重连退避：3s → 8s → 20s → 45s → 90s */
const RECHECK_STEPS = [3000, 8000, 20000, 45000, 90000]

module.exports = {
  KEY: KEY,
  LEGACY_KEYS: LEGACY_KEYS,
  PAGE_SIZE: PAGE_SIZE,
  ROOM_PAGE: ROOM_PAGE,
  TTL: TTL,
  CLOUD_TIMEOUT: CLOUD_TIMEOUT,
  QR_TIMEOUT: QR_TIMEOUT,
  RECHECK_STEPS: RECHECK_STEPS
}
