# V1.0.0 代码审计 · 重构报告

> 范围：`miniprogram/`、`cloudfunctions/`、`scripts/`、`test/`、`preview/`。
> 约束：**计分口径、界面、对外交互一律不变**；不新增业务功能。
> 结论：29 套测试 + 编译前自检全绿；WXML / WXSS 零改动；云函数新增 1 个模块，需整目录重新部署。

---

## 一、检查报告

### 1.1 隐患（已修复）

| # | 位置（重构前） | 问题 | 影响 | 处理 |
|---|---|---|---|---|
| 1 | `miniprogram/utils/api.js:554-563` | `submitRound` / `import` 在 `invalidateList()` 之前 `return`，写成功后列表缓存没清 | 回到首页首帧可能看到旧局数 / 旧总分（写后未刷新缓存） | 两个分支都先清缓存再返回 |
| 2 | `cloudfunctions/room/index.js:480-487` | 记分写库用「整份 `totals` 覆盖」 | 两台手机同时记分 → 后写的那次吃掉前一次的分数（丢局） | 改 `_.inc` 按差值累加 + 只 `push` 新流水；`db.addMove` 统一封装 |
| 3 | `cloudfunctions/room/index.js:502-505` | 撤销直接写绝对值，没有并发保护 | 连点两次 / 两人同时撤销 → 分数回滚两遍 | 以 `roundNo` 作乐观锁（`where` 条件更新），落空返回「房间刚有变动，请重试」 |
| 4 | `cloudfunctions/room/metrics.js:21-35` | `bump` 失败静默吞掉 | `stats` 文档缺失时角标长期偏差，且不会自愈 | `bump` 返回布尔；失败时按真实 `count` 重建一次（`bumpUser`） |
| 5 | `miniprogram/pages/index/index.js:39` | `decodeURIComponent(options.scene)` 未捕获异常 | 非法 scene（如 `%`）会让首页 `onLoad` 直接抛错白屏 | 统一走 `api.sceneCode()`，内部 `try/catch` |
| 6 | `miniprogram/pages/history/history.js:130-136` | 追加下一页时同一个 `setData` 里既传整个 `rooms`（含 `null` 占位）又传 `rooms[i]` | 渲染顺序不保证，可能出现空卡片闪一下 | 改成一次 `concat` 传入新卡片，数据结果不变 |

### 1.2 重复代码（已抽成公共模块）

| 重复内容 | 原位置 | 收敛到 |
|---|---|---|
| 云调用 + 硬超时 + 基础设施错误判定 | `api.js:481-511`（`withTimeout`/`infraError`）、`api.js:529-577`、`api.js:914-927` | `utils/cloud.js`：`callFunction` / `callRoom` / `callLogin`；超时直接复用 `guard.timeout` |
| 只读动作清单 | `api.js:387`、`cloudfunctions/room/index.js:241` 两份同数组 | `roomOps.READONLY_ACTIONS`（前后端同一份文件） |
| 操作人快照 | `api.js:330-334`、`cloud/index.js:220-224` 同函数 | `roomOps.operatorOf` |
| 「仅房主可操作」判断 | `api.js` 2 处、`cloud/index.js:226-228` | `roomOps.canEdit` |
| 档案读取（本机 / 备份两份同结构） | `api.js:63-72` 与 `115-124` | `store.readProfile(key)` |
| 二维码加载 / 失败态 / 重试 / 复制房号 | `pages/index` 与 `pages/room` 各写一套 | `qrdraw.onError` / `qrdraw.onRetry` / `ui.copy` |
| 房号解析正则 | `app.js:80` 与 `api.parseCode` 两套 | `qr.parseCode` / `qr.sceneCode` |
| 页面档案 → 视图的 `setData` | `mine.applyProfile` 两次、`onLogout` 一次 | `mine.renderProfile` |
| 房规 → 视图的 `setData` | `rulesconfig.fill` / `apply` 两处 | `rulesconfig.render` |
| 精分格单元格映射 | `calcMixin.onJingFocus` 内联函数 | 收进 `onJingCellFocus/Input/Blur` 三个入口 |
| 页面横幅 / 版本号 / 硬编码数字 | `room.js` 两处 `500`、各页 `20`、`12`、`16`、多个 TTL | `roomOps.MAX_ROUNDS/MAX_NICK/MAX_NAME`、`constants.PAGE_SIZE/TTL` |
| 房间状态 / 权限的字符串字面量 | `'playing'` / `'ended'` / `'owner'` 散落在 7 个文件 | `roomOps.STATUS` / `roomOps.PERM`（值为原字符串，行为不变） |

### 1.3 结构不合理点（已调整）

1. **`api.js` 1347 行承担六件事**（常量、档案、本机仓、本机动作、云调用、列表分页、二维码）。拆成四层，公开 API 一字不改：
   `store.js`（本机存储）→ `session.js`（登录与档案）→ `cloud.js`（云调用）→ `qr.js`（小程序码）→ `api.js`（业务编排）。
2. **`cloudfunctions/room/index.js` 563 行单文件 if 链**：抽出 `db.js`（集合 / 增删改 / 单次调用复用），动作改成 `HANDLERS` 映射表，`main` 只做「定时任务 → 只读校验 → 分发 → 兜底异常」。
3. **`miniprogram/utils/qrcode.js` 425 行是死代码**：小程序已不再本地画二维码（普通二维码微信扫不进小程序），却仍打进主包。移到 `scripts/qrcode.js` 供预览与测试使用。
4. `pages/index/index.js` 的 `loadRooms({ warm })` 分支永远进不去（热启动判断在 `onShow` 里），删除。
5. `format.shortNick(seat, nick)` 的 `seat` 参数从未使用，去掉并同步 3 处调用。
6. `app.js` 把「云环境就绪」的注释横幅、`[qr] 生成失败`、每次重连都打一条的告警全部移除；只保留真正需要人工介入的启动错误。

### 1.4 清理清单

- **注释**：删除版本更新横幅（`V25`/`V27` 说明）、调试期留的「本版要点」「原来只能数到前 20 条」「旧版 debate」等复盘式注释；保留计分口径、500 局上限、1MB 返回上限、并发与降级这类**约束型**注释。
- **console**：删 `V27 登录刷新` 彩色日志、`云环境 xxx` 信息日志、`[qr]` 失败日志、`云端暂时不可用` 每次重试日志；保留基础库过低 / 未配环境 / 初始化失败 / 云函数版本旧 4 条。
- **死代码**：`loadRooms({warm})`、`history.load({warm})`、`history` 追加时的 `null` 占位与下标补写、`qrcode.js`（移出主包）。
- **废弃存储**：新增 `store.purgeLegacy()`，启动时清 `nc_rooms`（v1 遗留键）；现行键名全部保持不变（`nc_rooms_v2`、`nc_profile`…）。
- **未使用导出**：保留（`pendingCount` / `needProfile` / `setProfile` 等虽页面不直接用，但被测试与诊断脚本依赖，属公开契约）。

### 1.5 不改动项（刻意保留）

- 计分引擎 `scoring.js` 一行未改（`calcHu` / `calcJing` / `calcGang` / `calcRound` 仍是唯一入口，前端、云函数、本机模式都调它）。
- 所有 `.wxml` / `.wxss` 零改动（仅 `mine.wxml` 的版本文案 `V27` → `V1.0.0`）。
- 云函数返回体仍是 `{ ok, msg, data }`（没有改成 `code`，否则已发布客户端全部要跟着改）；`ver` 保留。
- 页面 `data` 字段、事件方法名、`api.*` 公开方法全部保持原样。

---

## 二、重构后目录结构

```
miniprogram/
  app.js                 启动：云初始化、静默登录、扫码入口、断网重连
  pages/
    index/               首页：开桌（起名→房号+码+转发）、房号加入、扫码、进行中
    room/                房间：算分单 + 座位 + 实时同步 + 设置
    history/             历史：全部 / 进行中 / 已结束，游标分页
    records/             单房流水：首屏 20 条 + 触底追加
    mine/                我的：资料卡（登录/退出/改资料）、统计、设置
    rules/               计分规则说明（逐格由引擎实算生成）
    rulesconfig/         房规设置（房间内 / 默认房规）
    privacy/             隐私说明
  templates/
    calc-sheet.wxml      算分单骨架（唯一一份）
    stats-panel.wxml     总数据统计表（唯一一份）
    qr-box.wxml          邀请二维码（首页 / 房间页共用）
  styles/
    calc.wxss            算分单 + 底部结算栏
    stats.wxss           总数据表
  utils/
    constants.js         存储键 / 缓存时效 / 分页大小 / 重连退避
    scoring.js           计分引擎（前后端共用，唯一口径）
    roomOps.js           房间状态纯函数（座位/权限/记局/撤销/迁移，前后端共用）
    store.js             本机存储：房间快照、档案、身份、待上云标记
    session.js           登录态与档案：登录/退出/保存资料/头像自愈
    cloud.js             云调用唯一入口：超时、错误归一、基础设施判定
    cache.js             内存 + storage 两层缓存（TTL）
    guard.js             并发去重 / 冷却窗口 / 超时
    api.js               数据层门面：本机与云端同一套动作 + 列表分页 + 补传
    qr.js                小程序码（缓存/负缓存/去重）+ 房号解析
    qrdraw.js            邀请弹窗的二维码展示与失败重试
    presenter.js         视图组装：名字、总分、流水项、房间卡片
    stats.js             总数据聚合（按座位汇总流水）
    calcMixin.js         算分单交互（表单、精分录入、实时结算）
    sync.js              watch 实时同步 + 3 秒轮询兜底
    format.js            时间 / 正负号 / 昵称截断
    ui.js                toast / loading / 二次确认 / 复制
    nav.js               自定义导航尺寸

cloudfunctions/
  room/
    index.js             动作编排：只读校验 → 分发 → 统一返回体
    db.js                集合常量、findByCode/patchRoom/addMove、单次调用内复用
    paging.js            投影字段、游标、where 组装
    metrics.js           stats/<openid> 汇总文档（增量 + 重建）
    roomOps.js           与 miniprogram/utils 同一份（scripts/sync-shared.js 同步）
    scoring.js           同上
    config.json          定时触发器 keepalive / sweep + wxacode 权限
  login/
    index.js             openid 建档、资料读写、座位昵称回填

scripts/
  sync-shared.js         把 scoring.js / roomOps.js 拷到云函数目录
  qrcode.js              二维码编码器（仅预览与测试使用，不进主包）

preview/                 静态版式预览（真实 WXSS 1rpx=0.5px + 浏览器截图）
test/                    29 套测试（计分 / 数据层 / 云端 / 页面 / 结构自检）
docs/                    架构、性能、本报告
```

**依赖方向（单向，无循环）**

```
constants ─┬─ cache / guard / format
           ├─ cloud ──── session ──┐
           ├─ store ───────────────┤
           ├─ qr ──────────────────┤
scoring ───┴─ roomOps ─────────────┴─ api ── pages
```

---

## 三、变更清单

### 3.1 新增

| 文件 | 说明 |
|---|---|
| `miniprogram/utils/constants.js` | 存储键、TTL、分页、重连退避集中定义 |
| `miniprogram/utils/store.js` | 本机存储层（从 `api.js` 迁出，逻辑不变） |
| `miniprogram/utils/session.js` | 登录与档案（同上） |
| `miniprogram/utils/cloud.js` | 云调用层（吸收 3 处重复的 try/超时/错误判定） |
| `miniprogram/utils/qr.js` | 小程序码 + 房号解析（从 `api.js` 迁出） |
| `cloudfunctions/room/db.js` | 数据库访问层（从 `index.js` 迁出 + 并发安全写） |
| `test/cloud-actions.test.js` | 云函数端到端 26 条断言（内存数据库，含并发场景） |
| `docs/refactor-v1.0.0.md` | 本报告 |

### 3.2 修改

| 文件 | 行数 | 变更 |
|---|---|---|
| `utils/api.js` | 1347 → 727 | 只留业务编排；修列表缓存时序；三处重复的权限/操作人判断改用 `roomOps` |
| `utils/roomOps.js` | +约 30 | 新增 `READONLY_ACTIONS` / `canEdit` / `operatorOf` / `MAX_NICK` / `MAX_NAME` / `STATUS` / `PERM`；硬编码 12/16 改用常量 |
| `utils/calcMixin.js` | 437 | `JING_FIELDS`、`EVENT_KIND`、`blankCell` 提常量/函数；行为不变 |
| `utils/qrdraw.js` | 38 → 57 | 新增 `onError` / `onRetry`，两页共用 |
| `utils/ui.js` | +8 | 新增 `copy()` |
| `utils/format.js` | −1 参 | `shortNick(nick)` |
| `pages/index/index.js` | 293 → 282 | 删死分支；扫码解析改 `api.sceneCode`；二维码三方法走公共实现 |
| `pages/room/room.js` | 542 → 535 | 500 局改 `ops.MAX_ROUNDS`；二维码三方法走公共实现；`nav` 引入统一 |
| `pages/history/history.js` | 187 → 175 | 修追加 `setData`；删 `{warm}` 死参数；`PAGE_SIZE` 取常量 |
| `pages/records/records.js` | — | `PAGE` 取常量；状态判断改用 `ops.STATUS` |
| `pages/mine/mine.js` | 204 → 192 | 档案渲染收敛到 `renderProfile` |
| `pages/rulesconfig/rulesconfig.js` | — | 视图渲染收敛到 `render`；状态判断改用 `ops.STATUS` |
| `pages/mine/mine.wxml` | 1 行 | 版本 `V27` → `V1.0.0` |
| `app.js` | 84 → 79 | 删日志横幅；`purgeLegacy`；scene 解析复用 |
| `cloudfunctions/room/index.js` | 563 → 491 | `HANDLERS` 分发表；`withYou` / `bumpUser` / `bumpAll` / `loadRoom` 统一；记分与撤销并发安全 |
| `cloudfunctions/room/metrics.js` | +6 | `bump` 返回布尔，供重建判断 |
| `cloudfunctions/login/index.js` | — | 注释整理（无逻辑改动） |
| `README.md` / `docs/architecture.md` | — | 目录、模块职责、测试清单、提法（`withTimeout` → `cloud.js`）同步 |

### 3.3 删除 / 迁移

- 删除 `miniprogram/utils/qrcode.js`（→ `scripts/qrcode.js`，主包少 11KB）。
- 删除 `api.js` 内 `withTimeout`、`infraError`、`NICK_KEY/ROOMS_KEY…` 等 8 个常量、`readProfileBackup`、`localCall` 里重复的只读数组与权限判断。
- 删除 `app.js` 4 条调试日志、`api.js` 2 条告警日志。

---

## 四、一致性验证

```bash
# 全量 29 套
for f in test/*.test.js; do node "$f" || echo "FAIL $f"; done
node test/preflight.js
```

| 项 | 结果 |
|---|---|
| 计分（`scoring` / `rules-table` / `stats` / `move-compact`） | 全绿，逐格未变 |
| 数据层（本机 / 云端 / 双写 / 降级 / 挂起 / 切换 / 换机 / 登录） | 全绿 |
| 页面（房间 / 建房 / 扫码 / 历史 / 流水 / 规则 / 冒烟 / 绑定 / 点击） | 全绿 |
| 云函数端到端（`cloud-actions`，26 条） | 全绿，含**并发记分不丢分**、**并发撤销只回滚一次** |
| 共享文件一致性（`shared`） | `roomOps.js` / `scoring.js` 两份字节一致 |
| 编译前自检 | 页面 8、WXML 12、问题 0 |
| 视觉 | `preview/preview.html` 重新生成并截图核对，首页 / 房间 / 总数据 / 历史版式无变化 |

> 测试通过即说明：同样的输入 → 同样的四家增减、同样的流水文案、同样的列表与统计；跨设备、断网、并发场景结果也可复现。

---

## 五、上线步骤

1. `node scripts/sync-shared.js`（已执行；`roomOps.js` 新增了公共函数，必须同步）
2. **整目录**上传部署 `cloudfunctions/room`（新增 `db.js`，只贴 `index.js` 会缺文件）
3. 上传部署 `cloudfunctions/login`（仅注释变更，可与 room 同批发布）
4. 确认 `cloudfunctions/room/config.json` 仍有：`permissions.openapi: ["wxacode.getUnlimited"]`、`keepalive` / `sweep` 两个定时触发器
5. 云开发控制台确认 4 条索引仍在：`rooms(viewOpenids, updatedAt, _id)`、`rooms(code)`、`rooms(updatedAt)`、`rooms(status, updatedAt)`
6. 真机回归（5 分钟）：建桌 → 扫码进房 → 记一局 → 撤销 → 再记 → 结束 → 删除；期间断网一次，看是否提示「离线中」并自动补传

---

## 六、已知限制（本次不动，供后续评估）

1. **整房文档仍包含 `moves`**：500 局约 340KB，仍在云函数 1MB 返回上限内；拆表收益要到「单房上千局」才明显，本次不动。
2. **重复提交同一局**：客户端 `submitting` 已拦；服务端用 `_.inc` + 乐观锁保证不丢分、不重复回滚，但两次「不同时」的成功提交仍会记两局（业务上等同于用户真的记了两次）。若需服务端级幂等，需要给 move 加 `clientId` 字段并去重 —— 属于新增字段，本次不做。
3. **`stats` 汇总是最终一致**：云函数进程被杀等极端情况下可能少加一次，已补「文档缺失即按真实 count 重建」；`recountStats` 动作保留，必要时可在控制台手动触发。
4. **`loadedOnce` 是容器级缓存**：同一容器内并发调用只复用同房号的最新快照，不产生写入差异；若后续引入写后读强一致，需要改为按调用隔离。

---

## 七、封版后修复：邀请小程序码

**现象**：建房后邀请弹窗一直显示「二维码生成失败」。

**原因**（两层）：

1. 云函数 `wxacode` 的错误只取最后一次 `e.message`，三个环境（`release` / `trial` / `develop`）的真实原因被覆盖。
2. 前端 `qr.js` 把错误整段吞掉（`catch` 返回 `null`），云函数的 `msg` 也没往上带 —— 界面只能显示同一句「生成失败」，无从判断是权限、页面不存在还是环境不通。

最终定位：线上日志是 `85412 personal entity not verified`，即**个人主体未完成微信认证**，并非参数或配置问题。

**修复**：

- 云函数保持**单一官方接口**：`wxacode.getUnlimited`，参数固定 `page:'pages/index/index'` + `checkPath:false` + `scene:'c=房号'`，按 `release → trial → develop` 依次尝试；
- 三个环境都失败时，把各环境的错误摘要（`release:xxx | trial:xxx | develop:xxx`）随 `fail` 返回，Console 一行即可定位；
- 前端 `qr.js` 失败时 `console.warn('[NCMJ] 邀请码生成失败：<原因>')`，界面文案与交互完全不变；负缓存（60 秒）与「点这里重试」逻辑保留；
- **不做本地画码**：本地生成的二维码扫出来只是文本，无法进房，与「微信扫一扫直接进房」的目标相悖，因此这条路径刻意不实现。

**自测**：`test/cloud-actions.test.js` 覆盖生成参数（指向首页、关闭页面校验）、已有 `fileID` 复用、三个环境全失败时原因可读。

**部署**：必须**整目录**重传 `cloudfunctions/room`（`config.json` 里 `permissions.openapi: ["wxacode.getUnlimited"]` 要一起上传）；在控制台「云函数 → room → 权限」确认该项已列出，否则会报 openapi 无权限。

**85412 的处置**：`personal entity not verified` 表示个人主体未完成微信认证，属平台限制。按当前决定**不做任何降级改造**（不画本地码、不改邀请弹窗），邀请弹窗在有码前显示「生成失败 / 点这里重试」，转发与房号邀请照常可用。完成微信认证后，重新点一次「邀请」即恢复官方小程序码，代码无需改动。
