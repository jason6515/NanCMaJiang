# 轻量混合架构：前端缓存 + 云函数 + 云数据库

> 面向个人开发者、微信小程序原生 + 云开发（CloudBase）。
> 目标：打开即渲染、上万条记录不卡、分数永远算对；不引入服务器和额外云服务。

---

## 1. 结论先行

这套小程序此前启动慢，不是「数据库慢」，而是四件事叠加：

| 问题 | 影响 | 本版处理 |
|---|---|---|
| 列表返回整篇房间文档（含 `moves`） | 单条几十 KB，40 条约 1~4MB | 云函数 `field()` 投影，只回卡片字段（约 0.3KB/条） |
| 流水单局存整套结算明细 | 单局约 2KB，500 局 1MB，撞云函数 1MB 返回上限 | 只存输入 / 四家增减 / 展示文案，单局约 0.8KB |
| 启动重复请求：`login` → 探测 `list` → 首页 `list` | 同一份数据拉 3 次、2 次冷启动 | 登录一次带档案；探测结果 10 秒内复用；`viewOpenids` 单字段查询 |
| 没有缓存，必须等云函数才 `setData` | 首屏白屏 0.8~2s | 内存 + storage 双层缓存，先渲染再静默刷新 |
| 历史页是假分页（前端 `slice`） | 房间多时 `setData` 卡死 | 服务端游标分页，历史 10 桌/页翻页、流水 20 条/页触底追加 |

本版新增：账号体系（users）、12 小时自动结束、邀请码提速、汇总文档（stats）、云函数保活。

---

## 2. 分层与数据流

```
┌─────────────── 小程序 ───────────────┐
│ 页面（只渲染，不算分）                │
│   ↑ 先渲染缓存            ↓ 写操作    │
│ 内存缓存 → storage 缓存   云函数调用   │
└───────────────┬──────────────────────┘
                │ wx.cloud.callFunction
┌───────────────▼──────────────────────┐
│ 云函数 login：openid + users 档案      │
│ 云函数 room：房间读写 / 结算 / 分页     │
│   └─ metrics：stats/<openid> 汇总      │
└───────────────┬──────────────────────┘
                │
        rooms / users / stats / meta
```

### 读流程（打开页面 / 加载列表）

```
onShow
 ├─ 有内存缓存且未过期 ──────────────→ 直接渲染，不发请求（热启动）
 ├─ 无内存缓存 → 读 storage ─────────→ 先渲染（0 等待）
 └─ 后台静默拉取 ─→ 成功：覆盖内存 + storage + 界面
                 └→ 失败：保留缓存，底部提示「离线中」
```

代码：`pages/index/index.js` 的 `onShow` + `applyRooms`；`utils/cache.js`；`utils/guard.js`。

### 写流程（提交一局 / 改房规）

```
前端 → 云函数（校验 + 计分 + 落库）→ 成功
                                  ├─ 返回权威房间文档，覆盖本机镜像
                                  ├─ 清列表缓存 + 请求锁（invalidateList）
                                  └─ 失败：本机记账标记 pending，联网后 flushPending 补传
```

**计分永远在云函数**（`scoring.js` 与小程序共用同一份文件，`node scripts/sync-shared.js` 保证字节一致）。缓存只用于展示，不参与任何结算判断。

---

## 3. 三层缓存

| 层 | 实现 | 生命周期 | 用途 |
|---|---|---|---|
| 内存 | `utils/cache.js` 的 `mem` 对象 | 小程序进程 | 热启动零请求；页面返回不闪 |
| storage | `wx.setStorageSync` + 前缀 `ncmj:v1:` | 跨启动 | 冷启动首屏；断网兜底 |
| 云端 | 云数据库 | 永久 | 权威数据 |

缓存工具能力（`utils/cache.js`）：

```js
const hit = cache.read('rooms:page:all', 5 * 60 * 1000)
hit.has     // 有没有
hit.fresh   // 是否在 TTL 内（过期仍返回旧值 → 先渲染再刷新）
cache.write(key, value)
cache.patch(key, fn)   // 追加下一页，不重写整份
cache.drop(key) / cache.clear()
```

### 缓存策略配置表

| 数据 | key | TTL / 失效 | 说明 |
|---|---|---|---|
| 房间列表第一页 | `rooms:page:all` `playing` `ended` | 不设硬 TTL，写操作后立即 `drop` | 冷启动先渲染，随后必然静默刷新 |
| 邀请码 fileID / base64 | `qr:<房号>` | 不设硬 TTL，最多留 8 张，按时间裁旧 | 云端已有 `qrFileID`，本地再缓存一层 |
| 邀请码失败 | `qr:<房号>` = null | 60 秒负缓存 | 防止反复打微信接口 |
| 用户档案 | `nc_profile` | 永久，登录时云端覆盖 | 昵称 / 本机头像路径 / 云头像 fileID |
| 默认房规 | `nc_rules` | 永久 | 用户主动修改才变 |
| 我的统计（角标） | 无落盘 | 内存 30 秒 `throttle` | 读 `stats/<openid>`，不 count |
| 单房详情 | 不缓存 | — | 房间文档会实时变，`watch` 推送 + 5 秒心跳兜底；连不上转 2 秒版本轮询 |

> 私有数据都带 openid 语义：云端按 `viewOpenids` 隔离，本机档案只属于当前微信账号；退出登录会清空列表缓存与档案，不会串号。

---

## 4. 账号体系（本次新增）

微信小程序没有账号密码，**OPENID 就是账号**：云函数每次调用都能从上下文拿到，不需要授权弹窗。所以「微信一键登录」= 一次云函数调用。

### 数据模型

```js
// users/<openid>
{
  _id: openid,
  nick: '钟小言',
  avatar: 'cloud://env/avatars/<openid>.png', // 云存储 fileID
  profileSet: true,        // 是否完成过首次资料
  createdAt, updatedAt, lastLoginAt, loginCount
}
```

- `_id` 直接用 openid → 主键查询，不需要额外索引。
- 头像必须存云存储（`wx.cloud.uploadFile` 到 `avatars/<openid>.png`），数据库只存 fileID；本机临时路径别人读不到。
- 保存资料后 `login` 云函数会把最近 10 桌进行中房间的座位昵称 / 头像一起刷新，牌桌立刻显示新名字。

### 首次 vs 之后

| 场景 | 行为 |
|---|---|
| 第一次进入 | 自动建档（默认昵称「玩家xxxx」），返回 `needProfile: true`，我的页自动弹一次资料卡；点微信头像 + 选微信昵称，两步完成 |
| 之后每次 | 登录直接返回云端 `nick/avatar`，前端写入本地缓存，**不再要求设置** |
| 退出登录 | 本机档案转存到 `nc_profile_bak`（重新登录先铺屏），再清当前档案 + 列表缓存 + 请求锁；openid 与云端数据不动 |
| 重新登录 | 同一 openid，云端档案原样回来；云端档案仍为空 / 占位昵称时，用 `nc_profile_bak` 回填并写回云端 |
| 老用户迁移 | `users` 没档案时，登录会从 `rooms.seats` 里按 openid 找回昵称（头像只有云文件才可用），补建一条 `profileSet: true` 的档案 |
| 页面刷新 | 登录成功必须**同时**更新 `loggedOut` 与 `nick/avatar`（`mine.applyProfile` 一处收口）。只改昵称不改登录态，模板会一直停在「微信一键登录」分支——这是 V26 的实际 bug，已由 `test/mine-login.test.js` 锁住 |

> 平台限制说明：微信自 2022 年起不再通过接口返回真实头像昵称，首次必须由用户点一次 `open-type="chooseAvatar"` 并选择昵称（`input type="nickname"` 会带出微信昵称）。这是平台规则，不是实现取舍。

---

## 5. 云函数与数据库

### 查询规则

1. **列表一律投影**：`paging.SUMMARY_FIELDS` 白名单，`moves` / `ruleConfig` / `memberOpenids` 不返回。
2. **游标分页**：`(updatedAt desc, _id desc)`，多取一条判 `hasMore`，深页不碰 `skip`。
3. **单字段可见性**：`viewOpenids`（房主 + 成员合并），去掉 `$or` 两个字段。
4. **一次调用拿多份数据**：列表首屏顺带返回 `counts`（读汇总文档）+ `openid`；登录顺带返回档案。
5. **不做无 limit 的 get**：云函数端单次最多 100 条，代码里 limit 上限 50。

### 索引清单（控制台必须建）

| 集合 | 索引名 | 字段（顺序） | 类型 | 支撑查询 |
|---|---|---|---|---|
| `rooms` | `idx_view_updated` | `viewOpenids` ASC → `updatedAt` DESC → `_id` DESC | 非唯一 | 列表主查询（全部 tab，游标续读） |
| `rooms` | `idx_view_status_updated` | `viewOpenids` ASC → `status` ASC → `updatedAt` DESC → `_id` DESC | 非唯一 | 「进行中 / 已结束」tab 过滤 + 游标 |
| `rooms` | `idx_status_updated` | `status` ASC → `updatedAt` ASC | 非唯一 | 每小时 sweep 扫超时房间（status ≠ ended 且 updatedAt < cutoff） |
| `rooms` | `idx_code` | `code` ASC | **唯一** | 按房号进房，兼防撞号 |
| `users` | 无（`_id` = openid） | — | 主键 | 登录 / 改资料 |
| `stats` | 无（`_id` = openid） | — | 主键 | 我的页角标 / 历史页计数 |
| `meta` | 无（固定 `schema`） | — | 主键 | 迁移开关 |

> 排序方向必须与 `orderBy` 一致（等值字段在前、排序字段在后），否则索引不命中。

### 汇总文档 `stats/<openid>`

```js
{ all: 12, playing: 2, ended: 10, at: 1733568000000 }
```

- 建房 / 导入：`all+1, playing+1`
- 结束 / 恢复：`playing-1, ended+1` / 反过来（对**所有可见用户**各加一次）
- 删除：`all-1, ended-1`
- 加入 / 退出：只影响当事人
- 文档缺失（老用户）→ `metrics.recount()` 三次 `count` 重建并写回，自愈
- 列表 `withCount` 与我的页都读它，**不再每次 count**

写失败的汇总只影响角标，不影响记分；下次读发现缺失会自动重建。

### 12 小时自动结束

- 判定：`status !== 'ended' && now - updatedAt >= 12h`（`roomOps.isStale`）
- 读路径懒结束：打开房间、记分、改名等写操作前先 `loadRoom()`，超时即归档并拒绝继续改分
- 兜底：`room/config.json` 配置每小时 `sweep`，批量归档没人再打开的房
- **界面不显示倒计时**；归档只是把状态置为「已结束」，分数与流水全部保留
- 归档不改 `updatedAt`，历史排序仍按最后打牌时间

```json
{
  "permissions": { "openapi": ["wxacode.getUnlimited"] },
  "triggers": [
    { "name": "keepalive", "type": "timer", "config": "0 */5 * * * * *" },
    { "name": "sweep", "type": "timer", "config": "0 5 * * * * *" }
  ]
}
```

`keepalive` 每 5 分钟空跑一次（不碰数据库），把 `room` 容器维持热的，冷启动 800ms → 100ms 级；`sweep` 每小时兜底。

> ⚠️ **`permissions.openapi` 不能漏**。少了这一项，`wxacode.getUnlimited` 会直接报权限错误，前端只能看到「生成失败」。改完 config.json 必须重新上传部署 `room` 云函数，并在控制台确认「云函数 → 权限」里已含该项。
>
> **邀请码只走官方接口**：`wxacode.getUnlimited` 生成的小程序码被微信「扫一扫」后才拉起小程序并直接进房。项目里不做任何本地画码 —— 本地码扫出来只是文本，进不了房间。
>
> 个人主体未完成微信认证时，该接口固定返回 `85412 personal entity not verified`。这是平台限制，代码绕不过：完成微信认证后二维码自动可用，无需改代码。期间用「转发给好友」（卡片直达房间页）或房号邀请。

### 老数据迁移（viewOpenids）

`meta/schema.viewOpenids` 是开关：

- `false`：列表用老字段 `$or(memberOpenids, ownerOpenid)`，同时把读到的房间顺手补 `viewOpenids`
- `sweep` 每小时回填 50 条，补齐后把开关置 `true`
- 之后列表只查 `viewOpenids`，一条索引搞定

**上线后不需要手动跑脚本**：用户打开列表 / 进房就会补，最慢一小时 sweep 也会补完。

### 仍然保留的兼容代码（不是死代码）

下面几处只为「读得懂旧数据」，删掉会让已有房间的流水显示成空白或金额错位。等确认线上再没有老文档后可以一次性清掉：

| 位置 | 作用 | 判据 |
|---|---|---|
| `scoring.LEGACY_WIN_NAMES` | 抢杠已下线，但老流水里 `winType: 'robKong'` 还要显示成「抢杠」 | `rooms` 里没有该字段即可删 |
| `presenter.splitMove` 的 `huItems` / `bonusRows` 分支 | 旧流水存的是结构化明细，新流水只存 `hu` 净分与压好的文案 | 同上 |
| `description` / `describeBonusRow` | 旧「精 + 杠」合一的明细文案 | 同上 |
| `paging.buildWhere` 的 `legacy` 分支 | 迁移完成前按 `memberOpenids / ownerOpenid` 查 | `meta/schema.viewOpenids = true` 后即可删 |
| `store.purgeLegacy` | 清 `nc_rooms` 这类老存储键 | 版本发够半年后可删 |

判断标准很简单：**新代码永远不会写出这些形状**，只有历史文档里才有。写新功能时别照着它们的样子加字段。

### 邀请码提速

**为什么不能纯前端生成**：`wxacode.getUnlimited` 要 `access_token`，而它要 `appsecret` 换 —— 这个密钥不能出现在前端；码的格式也是微信私有的（带中心 logo 的圆形码）。所以「前端画一张能进房的码」做不到，自绘普通二维码微信扫不开（项目里 `scripts/qrcode.js` 只剩预览用）。

能做的是**让前端一次拿到图本身**，而不是拿到一个地址再去下载：

| 层 | 做法 |
|---|---|
| 端上 | **只放官方小程序码**（自绘普通二维码微信扫不开，已删掉这个假兜底） |
| 端上 | 云函数把 png 以 **base64** 一起返回，`<image src="data:image/png;base64,...">` 拿到就画，**不再走一次云存储下载**（弱网下这一段常比生成本身更久） |
| 端上 | base64 存本机（最多留 8 张，超了按时间裁最旧的），第二次打开邀请弹窗 **0 请求 0 下载** |
| 端上 | 老缓存只有 `fileID` 时退回「预下载 + 本地临时文件」，再退回云端 `fileID` |
| 端上 | 进房 `onLoad` 即与进房请求并行预取 `wxacode`，用户点「邀请」直接命中 |
| 端上 | 失败负缓存 60 秒，弹窗里可点「重试」强制绕过；图片 `binderror` 也按失败处理 |
| 云端 | 前端把 `getAccountInfoSync().miniProgram.envVersion` 带上来，**直接命中对应环境**；以前固定从 release 试起，开发版 / 体验版每次白等一到两轮失败 |
| 云端 | 已有 `qrFileID` 直接返回；新生成固定写 `wxacode/<房号>.png` 覆盖，宽度 430；`envVersion` 优先用前端给的，失败再兜底其余两个 |
| 云端 | 落盘（`uploadFile` + 写 `qrFileID`）失败只打日志、照样返回 base64 —— 这次能看，下次再落一次 |
| 云端 | 生成二维码**不刷新 `updatedAt`**，否则会把 12 小时自动结束一直推迟 |
| 云端 | 每次生成打一行 `码生成 环境=… 生成=…ms 落盘=…ms 体积=…KB`，Console 里能直接看出慢在哪一段 |

> `wxacode` 单独放宽到 9 秒超时（通用是 5 秒）：它要在云函数里调一次微信 openapi 再落盘，冷启动叠起来偶尔会摸到 5 秒，用通用超时会被误判成「云服务不可用」。

---

## 6. 前端规则（防卡顿）

1. `onLoad` 只做参数解析；`onShow` 先渲染缓存再异步刷新。
2. 列表分页：`onReachBottom` 追加下一页，`setData` 只传「新增的卡片」（`rooms` 数组追加，不整表重算）。
3. 请求锁：`guard.dedupe` 同 key 共用一个 Promise；`guard.throttle` 冷却窗口；`cloud.js` 统一 5 秒超时兜底。
4. 流水页分批：首屏 20 条，`onReachBottom` 追加 20 条，**只组装可见的那几十条**（500 局也不一次性 setData）。
4. 长列表虚拟化：当前一页 20 条，未启用；单页超过 50 条时应改 `recycle-view`。
5. 弱提示：静默刷新不打断操作，离线才在底部出现一行「离线中」。
6. 手动刷新：历史页下拉 `onPullDownRefresh` 强制走网络。

---

## 7. 风险与容量

### 配额消耗估算（100 日活，人均每天开 8 次）

| 项 | 次数/天 | 说明 |
|---|---|---|
| 云函数调用 | ≈ 1,600 | 每次启动 1 次 login + 1 次 list（缓存命中时更少） |
| 数据库读 | ≈ 5,000 | 列表 20 条 + 档案 1 条 + 汇总 1 条 |
| 数据库写 | ≈ 800 | 每局 1 次写 + 汇总 1 次 |
| 定时触发 | 288 + 24 | keepalive 每 5 分钟、sweep 每小时 |

远低于个人版免费额度；真正会先撞上的是**云函数并发**与**数据库单集合读写 QPS**，以控制台「配额」页为准。

### 限流思路

- 端上：`guard.throttle` 冷却 + 并发去重，已挡住绝大多数重复请求
- 云上：同一用户短时间重复 `list` 可直接回 `stats` 缓存的 counts，不查库（可按需加）
- 写操作天然低频（一局一次），不需要令牌桶；真要做可加 `users.lastWriteAt` 做 1 秒节流

### 缓存脏数据场景

| 场景 | 结果 | 兜底 |
|---|---|---|
| 别人改了房间，自己列表还是旧的 | 卡片信息旧 | 点进房间走 `get` + `watch`，详情永远新 |
| 写操作成功但清缓存失败 | 下次冷启动可能读到旧列表 | 列表本身有静默刷新；`invalidateList` 同步执行 |
| 断网时记分 | 本机先记，标 pending | 联网自动 `flushPending` 补传，云端按流水重算 |
| 汇总文档漂移 | 角标数字不准 | 缺失自动 recount；分数本身不受影响 |
| 退出登录后收到旧缓存 | 不会 | 退出时 `cache.clear()` + 列表清空 |

### 为什么暂不拆 `moves` 集合

单房上限 **500 局**（`roomOps.MAX_ROUNDS`）。实测：常规牌型整房约 350KB，最重牌型（七星德中德 + 四家各 9 精 + 12 字昵称）单局 1.4KB、整房 **685KB**，仍在云函数 1MB 返回上限以内。

为了让 500 局放得下，做了两件事：

1. **流水压缩**：一局只存 `input`（输入）、`deltas`（四家增减）、`hu`（胡牌净分）、`jc`（精标记）、`g`（是否含杠）、`txt`（胡 / 精 / 杠三段展示文案）。原来的 `huItems / jingRows / gangRows / bonusRows` 是派生数据，存它会让单局涨到 2KB。
2. **写放大消除**：记分改 `moves: _.push([move])`，单次只追加一条（约 1KB），不再重写整条流水数组；顺带避免两人同时记分时后写覆盖先写。

超过 500 局时 `scoreMove` 返回 `{ ok: false }`，云函数与本地都会拦下并提示「请重新创建新房间」。

**撤销不占局数**：`undoPatch` 会把 `roundNo` 回收到「有效局数 + 1」，撤销后可以立刻重记，不会被 500 局上限误拦；撤销日志只保留最近 20 条，反复撤销 / 重记也不会把文档撑大。

**为什么不拆 `room_moves` 集合**：`moves` 最坏 685KB，仍在一个文档、一次读取里；拆表会让「总分 / 撤销 / 统计」跨两个集合，必须自己保证原子性，漏写就是分数错。等单房要支持 2000 局以上再考虑。

---

## 8. 卡顿排查方法

1. **云开发控制台 → 云函数 → 日志**：每次调用都有一条记录，看 `duration`（毫秒）。正常热容器 30~80ms，冷启动 500~900ms。
2. **云开发控制台 → 数据库 → 慢查询**（部分版本在「运维 / 监控」下）：按集合筛选，看是否出现 `COLLSCAN`。出现即索引没建或排序方向不对。
3. **数据库 → 索引**：确认上表索引存在，且状态为「已生效」。改索引后要等构建完成。
4. **小程序端**：开发者工具 → Performance，看 `setData` 体积；单次超过 256KB 会明显卡。
5. **对比法**：把 `list` 的 `limit` 从 20 改 5，如果耗时几乎不变 → 不是数据量问题，是冷启动或索引问题。

---

## 9. 单元测试

```bash
node scripts/sync-shared.js     # 改过 scoring/roomOps 必须先同步
node test/preflight.js          # 页面四件套 / 引用 / 语法 / JSON
for f in test/*.test.js; do node "$f"; done
```

本版新增：

| 文件 | 覆盖 |
|---|---|
| `test/login-flow.test.js` | 首次建档、保存昵称头像（本机路径 + 云 fileID）、退出后不拉列表、重新登录拿回档案 |
| `test/auto-end.test.js` | 12 小时边界、归档不改 updatedAt、viewOpenids 增删、单字段查询与游标 |
| `test/stats-doc.test.js` | 汇总文档缺失静默跳过、recount 重建、加一减一 |
| `test/perf.test.js`（已有） | 1 万条 500 页游标不重不漏、limit 收敛、投影白名单 |
| `test/history-page.test.js`（已有） | 首屏 20、触底 40、到底停止、切 tab |
| `test/move-compact.test.js` | 11 种牌型下旧结构 / 压缩结构的展示与统计**逐格相同**、胡牌+精分=总分、混排统计一致、500 局体积 |
| `test/mine-login.test.js` | 退出→登录后 `loggedOut` 同步翻面、昵称头像立即出现、云端档案丢失时用留档恢复 |
| `test/round-limit.test.js` | 500 / 501 边界、撤销后回收局号可重记、压缩流水可还原 |
| `test/scan-entry.test.js` | 小程序码 scene 三种形态、场景值 1047 不误判 |

---

## 10. 上线检查清单

- [ ] 上传部署 `login`、`room` 云函数（`room` 新增 `metrics.js`、`paging.js`、`config.json`）
- [ ] 云函数超时改为 **10 秒**（冷启动 + 并行写容易踩 3 秒线）
- [ ] 建好 `rooms` 四条索引；`users` / `stats` / `meta` 集合首次调用会自动创建
- [ ] 数据库权限设为「仅创建者可读写」或「仅管理端」，业务全部走云函数（避免前端直连绕过校验）
- [ ] 上传 `room/config.json`：**触发器 + `openapi` 权限**（缺 `wxacode.getUnlimited` / `wxacode.get` 会导致二维码永远失败）
- [ ] 控制台「云函数 → 权限」确认 `wxacode.getUnlimited` 与 `wxacode.get` 已授权
- [ ] 真机验证：首次登录弹资料卡 → 保存 → 杀进程重开 → 昵称头像仍在
- [ ] 真机验证：我的页退出登录 → 重新登录 → 昵称头像应原样回来（不是「玩家xxxx」）
- [ ] 真机验证：用微信「扫一扫」扫邀请码 → 直接进小程序并落到该房
- [ ] 记满 500 局的房间再记分，应弹出「请重新创建新房间」
- [ ] 真机验证：建房 → 点邀请 → 出现小程序码（不是自己画的普通二维码，后者微信扫不开）
- [ ] 真机验证：把某房间 `updatedAt` 改到 13 小时前，打开应显示「已结束」
- [ ] 观察 1 天云函数日志：冷启动比例、`sweep` 是否正常执行

---

## 11. 文件索引

| 文件 | 职责 |
|---|---|
| `miniprogram/utils/cache.js` | 内存 + storage 缓存 |
| `miniprogram/utils/guard.js` | 并发去重 / 冷却 / 超时 |
| `miniprogram/utils/api.js` | 数据层门面：动作编排（本机 / 云端同一套） |
| `miniprogram/utils/store.js` | 本机存储：房间快照 / 档案 / 身份 |
| `miniprogram/utils/session.js` | 登录态与用户档案 |
| `miniprogram/utils/cloud.js` | 云调用唯一入口（超时 / 错误归一） |
| `miniprogram/utils/qr.js` | 小程序码 + 房号解析 |
| `miniprogram/utils/constants.js` | 存储键 / 缓存时效 / 分页 |
| `miniprogram/utils/roomOps.js` | 房间状态纯函数（与云函数共用） |
| `cloudfunctions/login/index.js` | openid 登录 + users 档案 |
| `cloudfunctions/room/index.js` | 动作编排：校验 → 规则 → 落库 → 统一返回体 |
| `cloudfunctions/room/db.js` | 集合常量 / 增删改 / 单次调用内复用 |
| `cloudfunctions/room/paging.js` | 投影 / 游标 / where |
| `cloudfunctions/room/metrics.js` | stats 汇总文档 |
| `cloudfunctions/room/config.json` | 定时触发器 |
