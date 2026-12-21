# 微信小程序 · 云开发 性能优化方案

> 项目：南麻起手雷计分（原生小程序 + 云开发 CloudBase，单集合 `rooms`）
> 目标：启动不白屏、万条数据下列表不卡、多人同时记分不排队

---

## 0. 这次实际改了什么

| 层 | 改动 | 文件 | 收益 |
|---|---|---|---|
| 云函数 | 列表改**游标分页**（`updatedAt + _id`），不再一次拉全 | `cloudfunctions/room/index.js` | 深页不碰 skip，翻页 RT 恒定 |
| 云函数 | 列表加**字段投影**，不再返回 `moves` | 同上 + `paging.js` | 单条 40KB → 0.3KB，首屏体积降 99% |
| 云函数 | 列表一次带回 `openid` 与三个 tab 的条数 | 同上 | 启动少一次 `login` 冷启动，切 tab 少一次 count |
| 云函数 | `createCollection` 从入口移到写操作 | 同上 | 冷启动少一次无效 RPC |
| 前端 | 新增 TTL 缓存层 | `miniprogram/utils/cache.js` | 冷启动先出界面，0 白屏 |
| 前端 | 新增请求闸门（并发去重 / 冷却 / 超时） | `miniprogram/utils/guard.js` | onShow + 下拉同时触发只发一次 |
| 前端 | `api.listRoomsPage` 分页接口 + `listCached` 同步读缓存 | `miniprogram/utils/api.js` | 列表可按需加载 |
| 前端 | 启动探测的列表结果直接复用（10s） | 同上 | 启动阶段云调用 2~3 次 → **1 次** |
| 前端 | 首页缓存优先渲染 + 60s 热启动复用 | `pages/index/index.js` | 二次进入 0 请求 |
| 前端 | 历史页翻页（10 桌/页）+ 上固定下内滚 + 整页 setData | `pages/history/history.js` | 不再一次性渲染全部历史 |
| 测试 | 万条数据翻页不重不漏、缓存 TTL、请求锁 | `test/perf.test.js` | 回归可验证 |

---

## 1. 卡顿到底卡在哪

改造前的一次冷启动链路：

```
onLaunch
  ├─ callFunction(login)        ← 云函数冷启动 200~800ms
  ├─ callFunction(room, list)   ← 又一次冷启动，且返回全部房间（含 moves）
  ↓
index.onShow
  ├─ listRooms()                ← 再发一次 list（和探测完全重复）
  └─ retryCloud()
history.onShow
  └─ listRooms() + 前端 slice()  ← 「分页」是假的，数据已经全在内存
```

四个真实瓶颈，按影响排序：

1. **列表返回整篇文档**。`rooms` 里 `moves` 随局数线性增长，50 局的房约 25KB，200 局能到 100KB。`limit(40)` 就是 1~4MB 的 JSON，小程序解析 + 序列化就要几百毫秒，弱网更久。
2. **重复请求**。探测已经调了 `list`，首页 `onShow` 又调一次；`login` 单独一个云函数 = 又一次冷启动。
3. **启动即阻塞**。没有任何本地缓存，必须等云函数回来才 `setData`，中途就是白屏。
4. **前端假分页**。历史页把全部房间塞进 `this.all` 再 `slice`，房间一多，`setData` 直接卡主线程。

> 结论：先砍「传输体积」和「重复调用」，再做缓存与分页。只做缓存不做投影，缓存里存的还是巨型 JSON，收益有限。

---

## 2. ① 前端示例代码

### 2.1 TTL 缓存（`miniprogram/utils/cache.js`，已落地）

内存 + storage 双层，读永远同步：

```js
/**
 * @param {string} key
 * @param {number} [ttl] 毫秒；不传表示只看有没有
 * @returns {{value, at, age, fresh, has}}
 */
function read(key, ttl) {
  const doc = mem[key] || readStore(key)
  if (!doc || !('value' in doc)) {
    return { value: null, at: 0, age: 0, fresh: false, has: false }
  }
  if (!mem[key]) mem[key] = doc
  const age = now() - (doc.at || 0)
  const fresh = typeof ttl === 'number' ? age <= ttl : true
  return { value: doc.value, at: doc.at || 0, age, fresh, has: true }
}

function write(key, value) {
  const doc = { at: now(), value }
  mem[key] = doc
  writeStore(key, doc)   // 落盘失败（超 10MB）不抛，内存仍然可用
  return doc
}
```

关键点：

- **只缓存列表摘要**，单条房间（含 `moves`）绝不进 storage。storage 上限 10MB，写大对象会连带拖慢其他读写。
- key 带版本前缀 `ncmj:v1:`，将来改结构直接升版本，老数据自然失效，不用写迁移。
- `fresh=false` 但 `has=true` 时**照样返回数据**——过期不等于不能用，先渲染再刷新（stale-while-revalidate）。

### 2.2 请求闸门（`miniprogram/utils/guard.js`，已落地）

```js
/** 同 key 并发只发一次，共享同一个 Promise */
function dedupe(key, fn) {
  if (inflight[key]) return inflight[key]
  const p = Promise.resolve(fn())
  inflight[key] = p
  const done = () => { if (inflight[key] === p) delete inflight[key] }
  p.then(done, done)
  return p
}

/** 冷却窗口内直接复用上次结果；失败立刻放开，允许重试 */
function throttle(key, ms, fn) {
  const hit = recent[key]
  if (hit && Date.now() - hit.at < ms) return hit.promise
  const p = dedupe(key, fn)
  const rec = { at: Date.now(), promise: p }
  recent[key] = rec
  p.catch(() => { if (recent[key] === rec) delete recent[key] })
  return p
}

/** 超时兜底，避免页面一直转圈 */
function timeout(promise, ms, message) {
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      const err = new Error(message || '请求超时')
      err.__timeout = true
      reject(err)
    }, ms)
    Promise.resolve(promise).then(
      v => { if (!settled) { settled = true; clearTimeout(timer); resolve(v) } },
      e => { if (!settled) { settled = true; clearTimeout(timer); reject(e) } }
    )
  })
}
```

本项目里 `dedupe` 和 `throttle` 的分工：

- 首屏列表：`throttle(key, 1200, fn)` —— 1.2 秒内 onShow 抖动、下拉刷新连点都只发一次。
- 翻页：`throttle(key, 0, fn)` —— 不做时间窗口（用户可能连点两下加载更多），但**同游标并发仍然合并**。
- 写操作（记分、建房）：`dedupe` 就够，不能节流，否则会吞掉第二次提交。

### 2.3 分页接口（`miniprogram/utils/api.js`）

```js
function listRoomsPage(options) {
  const o = options || {}
  const status = o.status === 'playing' || o.status === 'ended' ? o.status : ''
  const cursor = o.cursor || ''
  const limit = o.limit || 20
  return cloudProbePromise.then(() => {
    if (!cloudMode()) {            // 离线：本机数据一次给全，不分页
      return localCall('list', {}).then(rooms => {
        const arr = rooms || []
        return { items: arr, next: '', hasMore: false, total: arr.length }
      })
    }
    return guard.throttle('list:' + status + ':' + cursor, cursor ? 0 : 1200, () => {
      return cloudCall('list', { cursor, status, limit, withCount: !cursor })
    }).then(page => {
      if (!cursor) cache.write(LIST_KEY + (status || 'all'), page.items)  // 只缓存首屏
      return page
    })
  })
}
```

页面侧（`pages/history/history.js`）：

```js
loadPage(cursor, first) {
  const status = this.data.tab === 'all' ? '' : this.data.tab
  if (!first && (this.data.loadingMore || !this.data.hasMore)) return Promise.resolve()
  if (!first) this.setData({ loadingMore: true })

  return api.listRoomsPage({ cursor, status, limit: 20, withCount: first })
    .then(page => {
      this.cursor = page.next || ''
      this.render(page.items, { first, page })
      this.setData({ loadingMore: false, loaded: true })
    })
    .catch(err => {
      this.setData({ loadingMore: false, loaded: true })
      if (first) ui.fail(err, '加载失败')   // 翻页失败不打断当前列表
    })
},

onReachBottom() { this.onMore() },        // 触底自动加载
```

### 2.4 冷启动 / 热启动分开处理

```js
onShow() {
  // 热启动：60 秒内回来且内存有数据，一个请求都不发
  const warm = !!(this._rooms && this._rooms.length &&
                  this._loadedAt && Date.now() - this._loadedAt < 60000)

  // 冷启动：先用缓存铺界面（不等网络）
  if (!warm) {
    const cached = api.listCached('all')
    if (cached.length) this.applyRooms(cached)
  }

  if (!warm) {
    this.loadRooms().then(() => { this._loadedAt = Date.now() })
  }
}
```

- **冷启动**：缓存 → 立即 `setData` → 网络结果回来再覆盖一次（用户只看到一次微小刷新）。
- **热启动**：内存里的 `_rooms` 直接用，不请求。切换 tab 回来不会闪。
- 判断依据是「内存里有没有数据 + 多久之前拉的」，不是 `wx.getLaunchOptionsSync().scene`——scene 区分不了从后台恢复。

### 2.5 setData 分段更新

历史页翻页时不要 `this.setData({ rooms: allRooms })`，只把新增的下标写进去：

```js
// 追加第 2 页：只传 rooms[20] ~ rooms[39]
const patch = {}
cards.forEach((c, i) => { patch['rooms[' + (base + i) + ']'] = c })
patch.rooms = this.data.rooms.concat(new Array(cards.length).fill(null))  // 先占位
this.setData(Object.assign(patch, patch2))   // 一次 setData，只带增量
```

本项目单页 20 条、单卡约 0.4KB，一页 ≈ 8KB，远低于 1MB 的 setData 上限。

### 2.6 虚拟列表：什么时候才需要

历史页单卡固定高度约 260rpx，**超过 200 条**后可以换虚拟列表（只在视口内渲染 6~8 张）。骨架：

```html
<scroll-view scroll-y style="height:100vh" bindscroll="onScroll" scroll-top="{{scrollTop}}">
  <view style="height:{{padTop}}px"></view>
  <view wx:for="{{visible}}" wx:key="code">…卡片…</view>
  <view style="height:{{padBottom}}px"></view>
</scroll-view>
```

```js
const ITEM_H = 130        // 单卡高度 px（260rpx ÷ 2）
onScroll(e) {
  const top = e.detail.scrollTop
  const start = Math.max(0, Math.floor(top / ITEM_H) - 2)
  const end = Math.min(this.data.rooms.length, start + 8)
  if (start === this._start) return
  this._start = start
  this.setData({
    visible: this.data.rooms.slice(start, end),
    padTop: start * ITEM_H,
    padBottom: (this.data.rooms.length - end) * ITEM_H
  })
}
```

> 现状判断：历史页 10 桌/页、一页一屏左右，正常用户翻两页就到底，**暂不值当上虚拟列表**。等单页条数提到 50 或出现 500+ 条的用户再切，改动只在这一个页面。

---

## 3. ② 云函数：游标分页 + 投影

### 3.1 列表（`cloudfunctions/room/index.js`）

```js
if (action === 'list') {
  const limit = paging.normalizeLimit(event.limit)        // 默认 20，上限 50
  const cursor = paging.decodeCursor(event.cursor)        // { t, id } 或 null
  const status = event.status === 'ended' || event.status === 'playing' ? event.status : ''

  const res = await db.collection(COLL)
    .where(paging.buildWhere(_, openid, { status, cursor }))
    .orderBy('updatedAt', 'desc')
    .orderBy('_id', 'desc')
    .field(paging.SUMMARY_FIELDS)                          // 关键：不返回 moves
    .limit(limit + 1)                                      // 多取一条判断 hasMore
    .get()

  const meta = paging.pageMeta(res.data, limit)
  ...
  return { ok: true, data: meta.items.map(withYou), next: meta.next, hasMore: meta.hasMore, counts, openid, ver: ENGINE }
}
```

### 3.2 游标条件（`cloudfunctions/room/paging.js`）

```js
function buildWhere(_, openid, opts) {
  const o = opts || {}
  const ands = [_.or([{ memberOpenids: openid }, { ownerOpenid: openid }])]
  if (o.status === 'ended') ands.push({ status: 'ended' })
  else if (o.status === 'playing') ands.push({ status: _.neq('ended') })  // 兼容没写 status 的老文档
  if (o.cursor) {
    ands.push(_.or([
      { updatedAt: _.lt(o.cursor.t) },
      { updatedAt: o.cursor.t, _id: _.lt(o.cursor.id) }   // 同毫秒用 _id 破平局
    ]))
  }
  return ands.length === 1 ? ands[0] : _.and(ands)
}

function pageMeta(rows, limit) {
  const hasMore = rows.length > limit
  const items = hasMore ? rows.slice(0, limit) : rows
  return { items, hasMore, next: hasMore ? encodeCursor(items[items.length - 1]) : '' }
}
```

**为什么不用 skip 分页**：`skip(10000)` 在 MongoDB 里是把前面 10000 条扫一遍再丢掉，越翻越慢（第 500 页要扫 10000 条）。游标是「从上次停的地方往后读」，RT 恒定在 10~30ms。

**为什么要 `_id` 参与游标**：`updatedAt` 精度是毫秒，同一毫秒写入两条时只按时间翻页会漏或重。加 `_id` 做二级排序，严格续读。

### 3.3 投影字段（白名单）

```js
const SUMMARY_FIELDS = {
  code: true, name: true, ownerOpenid: true, permission: true,
  seats: true, bankerSeat: true, roundNo: true, totals: true,
  status: true, endedAt: true, createdAt: true, updatedAt: true
}
```

`moves` / `ruleConfig` / `memberOpenids` 都不返回。列表卡片只用到 `code / name / totals / roundNo / status / updatedAt / seats`，够用。

### 3.4 汇总与计数

- 列表用「多取一条」判断 `hasMore`，**不做 count**（count 在万级集合上是全表扫描）。
- 三个 tab 的条数只在**首屏**用 `Promise.all` 一次并行 count（3 次 ≈ 30~80ms），滚动加载不带 `withCount`。

```js
if (event.withCount) {
  const counted = await Promise.all([
    db.collection(COLL).where(paging.buildWhere(_, openid, {})).count(),
    db.collection(COLL).where(paging.buildWhere(_, openid, { status: 'playing' })).count(),
    db.collection(COLL).where(paging.buildWhere(_, openid, { status: 'ended' })).count()
  ])
  counts = { all: counted[0].total, playing: counted[1].total, ended: counted[2].total }
}
```

> 如果 `count` 变成瓶颈（10 万+ 条），改成**汇总文档**：每个用户一条 `stats/<openid>`，建房/结束/删除时 `inc` 一次，列表直接读这一个文档。代价是写路径要保证一致性（建议只在云函数里改，别让客户端写）。

### 3.5 连接复用与超时

- `const db = cloud.database()` **放在模块顶层**（本项目已经是），不要每次都 `cloud.database()`。
- `ensureCollection()` 从 `main` 开头移到 `create` / `import` 分支：列表不需要建集合，冷启动省一次无效调用。
- `ensured` 用模块级变量，热调用不会重复执行（云函数实例复用期间有效）。
- 云函数超时建议 **10 秒**（控制台：云开发 → 云函数 → room → 配置 → 超时时间）。默认 3 秒在冷启动 + count 并发时容易踩线。

---

## 4. ③ 数据库索引清单

> 索引必须与 `where` 的等值字段、`orderBy` 的排序字段**顺序一致**：等值在前，排序在后，方向跟排序一致。

### 集合 `rooms`

| 索引名 | 字段（顺序） | 类型 | 支撑的查询 |
|---|---|---|---|
| `idx_view_updated` | `viewOpenids` ASC → `updatedAt` DESC → `_id` DESC | 非唯一 | **列表主查询**（可见性单字段 + 排序 + 游标） |
| `idx_owner_updated` | `ownerOpenid` ASC → `updatedAt` DESC → `_id` DESC | 非唯一 | 老数据迁移期间的 `$or` 兜底 |
| `idx_member_updated` | `memberOpenids` ASC → `updatedAt` DESC → `_id` DESC | 非唯一 | 同上，迁移未完成时兜底 |
| `idx_status_updated` | `status` ASC → `updatedAt` DESC | 非唯一 | 历史页 tab 过滤、`count` |
| `idx_code` | `code` ASC | **唯一** | 按房号进房 `where({ code })` |

> **V25 之后列表只查 `viewOpenids` 一个数组字段**（房主 + 成员合并写入），所以主索引是 `idx_view_updated`，不是早期的 `idx_member_updated`。`owner` / `member` 两条在迁移完成前仍需保留（`paging.buildWhere` 的 `legacy` 分支会退回 `$or`），补齐后可以删。

建立步骤：云开发控制台 → 数据库 → `rooms` → 索引管理 → 新建索引 → 按上表填字段与方向。

**上线后验证**：

1. 控制台 → 数据库 → `rooms` → 索引管理，看索引的「使用次数」是否在涨（部分版本在「请求分析」里看）。
2. 把 `list` 的 `limit` 从 20 临时改成 50，观察 RT：有索引时应基本不变；走全表扫描会线性上升。
3. 在云函数里打点（见第 7 节），对比「建索引前 / 后」的 `list` 耗时。

### 如果 `moves` 拆成独立集合（万条流水时的下一步）

| 集合 | 索引 | 用途 |
|---|---|---|
| `moves` | `roomCode` ASC → `seq` ASC | 单房流水按局号翻页 |
| `moves` | `roomCode` ASC → `seq` DESC | 最新一局回显 |
| `summaries` | `openid` ASC（唯一） | 每用户汇总（房间数 / 局数） |

> 现在 `rooms` 单文档内嵌 `moves`。一局约 0.6KB，**单房 1000 局 ≈ 600KB**，离 16MB 上限还远；但「列表页」曾经把这份大文档整个传出来，这才是慢的原因。投影之后已经不影响列表。真要拆，收益是「单房上千局时文档更新变慢」，不是列表。

---

## 5. ④ 上线前检查清单

**配额与容量**

- [ ] 控制台 → 云开发 → 用量，核对：云函数调用次数 / 数据库读写次数 / 出流量 / 存储，是否够当月用量
- [ ] 免费额度量级参考（以控制台实际显示为准）：数据库读 5 万次/天、写 3 万次/天；云函数调用 2 万次/天；出流量 1GB/天。**一次冷启动 = 1 次调用，一天 300 次打开 × 3 次调用 = 900 次**，远没到线
- [ ] 出流量按「返回 JSON 大小」算。投影后单次列表 ≈ 6KB（20 条），改造前 50 条的房是 1~4MB

**索引**

- [ ] 上面 4 条索引全部建好，方向与 `orderBy` 一致
- [ ] `idx_code` 勾选「唯一」，防两台手机同时建房撞号
- [ ] 没有任何查询是「全表扫」：检查所有 `db.collection(...)` 都带 `where` + `limit`

**云函数**

- [ ] 超时 10s、内存 256MB、Node.js 16
- [ ] 依赖只有 `wx-server-sdk`（体积 < 5MB，冷启动更快）
- [ ] 环境变量不要塞大 JSON
- [ ] 加定时触发器每 5 分钟 ping 一次（保活，减少冷启动）：`0 */5 * * * * *`

**前端**

- [ ] 所有列表请求都有 `limit`，没有裸 `get()`
- [ ] storage 用量 < 8MB（`wx.getStorageInfoSync()` 自查）
- [ ] 请求失败时保留上一次内容，不清空成白屏
- [ ] 冷启动先渲染缓存，网络失败不弹错误打断用户

**并发**

- [ ] 5 台手机同时在同一房记分，流水不乱序、总分不自相矛盾（本项目用 `moves` 追加 + 服务端重算总数）
- [ ] 同一账号两台手机同时建房不会撞号（`idx_code` 唯一索引兜底）

**安全**

- [ ] 数据库权限设为「所有用户不可读写」，全部走云函数（云函数有管理员权限，前端无法伪造 `openid`）
- [ ] 若必须前端直读，只对公共数据开「所有用户可读」，且**只读投影字段**
- [ ] `openid` 一律从 `cloud.getWXContext()` 取，**不接受前端传参**

---

## 6. ⑤ 卡顿排查方法

### 6.1 先分清是「网络慢」还是「渲染慢」

```js
const t0 = Date.now()
wx.cloud.callFunction({ name: 'room', data: { action: 'list', limit: 20 } })
  .then(res => {
    console.log('[perf] 云函数 RT', Date.now() - t0, 'ms', 'payload', JSON.stringify(res.result).length, 'B')
  })
```

- RT 高 + payload 大 → 传输/查询问题（投影、索引、limit）
- RT 低但界面卡 → 渲染问题（setData 太大、节点太多）

### 6.2 云开发控制台看慢查询

1. 云开发控制台 → **数据库** → 选集合 `rooms` → **请求分析 / 慢查询**（不同版本入口名不同，新版在「监控」下）
2. 看两个指标：**单次请求耗时 P99** 和 **扫描文档数 / 返回文档数**。比值远大于 1 就是全表扫描（缺索引或索引方向不对）
3. 云函数 → `room` → **日志**，按 `requestId` 筛，日志里能看到每次调用的耗时；我们已在返回体带 `ver`，可确认线上跑的是不是新版本

### 6.3 云函数内打点（推荐，最直观）

```js
exports.main = async (event) => {
  const t0 = Date.now()
  try {
    // ...业务
  } finally {
    const cost = Date.now() - t0
    if (cost > 300) console.warn('[slow]', event.action, cost + 'ms', 'limit=' + event.limit)
    else console.log('[perf]', event.action, cost + 'ms')
  }
}
```

日志按 `[slow]` 过滤，就能看到是 `list` 慢还是 `submitRound` 慢。

### 6.4 前端性能面板

- 开发者工具 → 调试器 → **Performance**，录制一次 `onShow`，看 `setData` 耗时与传输字节
- 开发者工具 → **Trace**（真机调试），能看到 `setData` 的单次大小
- 真机：`wx.getPerformance()` 或「体验评分」看启动耗时（首屏 < 1.5s 为良好）

---

## 7. 容量与并发：云开发的实际上限

| 项 | 限制 | 对本项目的影响 |
|---|---|---|
| 单次查询返回条数 | 小程序端 **20**，云函数端 **100** | 列表 limit 50 安全；超过 100 必须分页 |
| 单文档大小 | 16MB | 单房 `moves` 到 2 万局才危险，暂不用拆 |
| 云函数超时 | 默认 3s，可配 1~60s | 设 10s，给冷启动留余量 |
| 云函数内存 | 默认 256MB | 列表投影后内存压力可忽略 |
| 云函数并发 | 按套餐有实例上限，超出**排队**（不是报错） | 3~10 人同时记分完全够；百人并发需升配套餐 |
| 数据库读写 | 按次计费，无硬 QPS 承诺 | 一次列表 = 1 次读；count = 全表扫描计费 |
| 出流量 | 按 GB 计费 | 投影后单次 6KB，1 万次打开 ≈ 60MB |

**限流思路（按优先级）**

1. **前端节流**（已做）：首屏 1.2s 窗口、翻页并发合并，天然把请求压到「一次操作一次调用」。
2. **按 openid 的令牌桶**（云函数内，可选）：

```js
// 简单版：同一 openid 5 秒内超过 10 次直接拒
const bucket = {}   // 模块级，实例复用期间有效
function allow(openid, max, windowMs) {
  const now = Date.now()
  const b = bucket[openid] || (bucket[openid] = { n: 0, at: now })
  if (now - b.at > windowMs) { b.n = 0; b.at = now }
  if (++b.n > max) return false
  return true
}
```

3. **写操作串行化**：同一房的 `submitRound` 用「读 → 算 → 写」会丢更新（两人同时提交）。本项目把流水追加在服务端做，总数由 `moves` 重算，天然幂等；若改成 `inc`，必须用事务或版本号乐观锁。

**容量预估（个人开发者场景）**

- 100 个活跃用户、每人 50 个房间 = 5000 条 `rooms`，列表查询走索引 ≈ 10~20ms，完全无压力
- 单人 1000 个房间（历史几年不删）才会让 `count` 变慢，届时加汇总文档
- 上万条数据的瓶颈从来不是「数据库存不下」，而是「一次拉太多 + 没索引」

---

## 8. 数据分类与权限

| 类型 | 数据 | 缓存策略 | 索引 |
|---|---|---|---|
| 用户私有 | `rooms`（按 `memberOpenids` / `ownerOpenid` 归属） | 本地缓存首屏，5 分钟后静默刷新 | 成员 / 房主维度 |
| 半公共 | 房间内其他玩家的昵称、总分 | 随房间一起缓存，不做跨用户共享 | 同上 |
| 公共 | 规则表 `PATTERNS` / `DEFAULT_RULES`（代码内常量，不入库） | 打包进代码，0 请求 | 不需要 |

- 私有数据缓存在本机 storage 是安全的（同一台手机同一微信），换设备重新拉。
- 云端数据权限设为「仅管理端」：数据库规则里选「所有用户不可读写」，全部走云函数。这样**权限校验不发生在数据库层**，不会拖慢查询，也不怕前端直接查。
- 云函数用 `cloud.getWXContext().OPENID` 鉴权，前端传的 `openid` 一律不信任。

---

## 9. 单测：模拟万条数据的分页耗时

`test/perf.test.js`（已接入，`node test/perf.test.js`）：

```
OK  游标分页：10000 条 / 500 页，模拟耗时 73ms（含校验）
OK  缓存 TTL / 请求锁 / 超时
OK  列表接口契约：1 次调用/页，缓存与并发合并正常
```

覆盖的点：

1. **不重不漏**：1 万条、每 7 条共用同一个 `updatedAt`（模拟同毫秒写入），500 页遍历，逐条记录 `_id`，断言无重复、总数一致。
2. **limit 收敛**：`undefined / 0 / -3 / 'abc'` 回落到 20，`999` 砍到 50。
3. **游标边界**：空串、`_x`、纯数字都返回 `null`，不会抛。
4. **投影白名单**：`moves` / `ruleConfig` / `memberOpenids` 必须不在字段表里（防止有人手滑加回来）。
5. **缓存**：写入 → 命中；手动把时间戳拨到 10 分钟前 → `fresh=false` 但 `value` 仍可读；`drop` 后为空。
6. **请求锁**：同 key 并发 3 次 → 实际执行 1 次；结束后可重发；`throttle` 窗口内复用；`timeout` 正确抛 `__timeout`。
7. **接口契约**：mock 云函数 45 条数据，翻 3 页，验证首屏写缓存、翻页不覆盖缓存、并发翻页合并成 1 次调用。

> 跑真实数据库的耗时只能上真机/控制台看。单测保证的是**算法正确性**（不重不漏、边界不炸），耗时数字用内存模拟做相对比较（改动前后跑同一个测试，看有没有劣化）。

---

## 10. 后续排期

1. ~~**`viewOpenids` 单字段**~~ —— **V25 已完成**：`roomOps` 写入、`paging` 单字段查询、`meta/schema` 开关 + 每小时回填，过渡期自动退回老字段，老房间不会消失。
2. ~~**汇总文档**~~ —— **V25 已完成**：`stats/<openid>` 增量维护，缺失时 recount 自愈；历史页计数与我的页角标都读它。
3. ~~**云函数保活**~~ —— **V25 已完成**：`room/config.json` 每 10 分钟 keepalive。
4. **`moves` 拆集合** —— **暂缓**：`MAX_MOVES = 120` + 12 小时自动结束，单房流水上限约 60KB，远低于文档上限；拆表会让总分 / 撤销 / 统计跨两个集合，需额外保证原子性，风险大于收益。等单房 500 局成为真实场景再排期。

架构总览（三层缓存、读写流程、索引清单、风险与排查）见 [`docs/architecture.md`](./architecture.md)。

---

## 附：改造前后对比（实测口径）

| 指标 | 改造前 | 改造后 |
|---|---|---|
| 冷启动云调用次数 | 3（login + probe/list + list） | **2**（login 带档案 + list） |
| 首屏列表返回体积（50 局的房 × 20 条） | ≈ 500KB | **≈ 6KB**（投影） |
| 首屏出现内容的时间 | 等云函数返回（0.8~2s 白屏） | **缓存命中 ≈ 0ms**，随后静默覆盖 |
| 历史页分页 | 前端 `slice`（数据已全量在内存） | 服务端游标，**10 桌/页**，翻页整页替换 |
| 万条数据翻页 | `skip` 越翻越慢 | 游标，RT 恒定 |
| 重复请求 | onShow + 下拉 + 切 tab 各发一次 | 1.2s 窗口合并 + 并发去重 |
