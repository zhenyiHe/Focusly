# Focusly Apifox 接口配置说明

> 依据 `src/services/api.js` 当前实现逆向整理，供 Apifox 建模与云 Mock 联调使用。
> 前端代码本轮未做任何修改。

## 0. 总览：统一响应约定

所有接口（含业务失败）一律返回 **HTTP 200**，统一 JSON 结构：

```json
{ "code": 200, "msg": "success", "data": ... }
```

| 约定 | 说明 | 前端判定逻辑（api.js request()） |
|---|---|---|
| `code` | **数字** `200` 表示成功；其他值表示业务失败 | `body.code !== 200` 严格比较——字符串 `"200"` 也会被判为失败，**必须用数字类型** |
| `msg` | 提示文案，业务失败时展示给用户 | 失败时作为 toast 文案，需可读中文 |
| `data` | 业务数据；列表接口必须是**数组** | 非 JSON 对象的响应体（如 HTML）视为"未接通有效 API"，走本地兜底 |
| HTTP 状态码 | 恒为 200（axios 仅放行 2xx，非 2xx 会走离线兜底而非业务失败路径） | — |

业务失败示例（重复打卡，接口文档原约定）：

```json
{ "code": 500, "msg": "今天已经打过卡了", "data": null }
```

---

## 1. 数据模型（4 个）

### 1.1 TimerConfig 计时器配置

| 字段 | 类型 | 必填 | 约束 | 示例 |
|---|---|---|---|---|
| studyDuration | number | 是 | 整数，最小 1，最大 **180**（分钟） | 25 |
| restDuration | number | 是 | 整数，最小 1，最大 **60**（分钟） | 5 |

```json
{ "studyDuration": 25, "restDuration": 5 }
```

> 超范围值前端会本地 clamp，但接口应按上表校验返回业务失败。

### 1.2 Task 学习任务

| 字段 | 类型 | 必填 | 约束 / 枚举 | 示例 |
|---|---|---|---|---|
| id | string | 是 | 唯一字符串（前端生成时间戳+序号） | `"1787487913001"` |
| content | string | 是 | 去空白后 1 ~ **60** 字符，不可为空 | `"背英语单词 50 个"` |
| description | string | 否 | 0 ~ **160** 字符，未填时为空串 `""` | `"Unit 3 高频词"` |
| status | string | 是 | 枚举：`"0"` 未完成 / `"1"` 已完成（**字符串，禁止数字**） | `"0"` |
| createTime | string | 是 | ISO 8601 | `"2026-08-23T12:00:00.000Z"` |

```json
{
  "id": "1787487913001",
  "content": "背英语单词 50 个",
  "description": "Unit 3 高频词",
  "status": "0",
  "createTime": "2026-08-23T12:00:00.000Z"
}
```

### 1.3 ClockRecord 每日打卡记录

| 字段 | 类型 | 必填 | 约束 | 示例 |
|---|---|---|---|---|
| date | string | 是 | `YYYY-MM-DD`（**本地时区**业务唯一键，一天仅一条） | `"2026-08-23"` |
| studyTime | number | 是 | 最小 0（分钟，当日累计专注快照） | 50 |
| createTime | string | 是 | ISO 8601 | `"2026-08-23T21:30:00.000Z"` |

```json
{ "date": "2026-08-23", "studyTime": 50, "createTime": "2026-08-23T21:30:00.000Z" }
```

### 1.4 StatisticItem 统计条目

| 字段 | 类型 | 必填 | 约束 | 示例 |
|---|---|---|---|---|
| date | string | 是 | `YYYY-MM-DD`，从旧到新排序 | `"2026-08-17"` |
| studyTime | number | 是 | 最小 0（分钟，无记录日补 0） | 45 |

```json
{ "date": "2026-08-17", "studyTime": 45 }
```

---

## 2. 响应模型（7 个）

| 模型 | 结构 | 适用接口 |
|---|---|---|
| TimerConfigResponse | `{ code, msg, data: TimerConfig }` | GET /timer/config |
| TaskResponse | `{ code, msg, data: Task }` | POST /task/add（可回显请求体） |
| TaskListResponse | `{ code, msg, data: Task[] }` | GET /task/list（**data 必须数组**） |
| ClockResponse | `{ code, msg, data: ClockRecord }` | POST /clock/add（可回显请求体） |
| ClockListResponse | `{ code, msg, data: ClockRecord[] }` | GET /clock/list（**data 必须数组**） |
| StatisticListResponse | `{ code, msg, data: StatisticItem[] }` | GET /stat/week、/stat/month（**data 必须数组**） |
| EmptyResponse | `{ code, msg, data: null }` | PUT /timer/config、PUT /task/update、DELETE /task/delete |

> 写操作前端仅校验 `code === 200`，`data` 为 `null`（EmptyResponse）或回显对象均兼容。

---

## 3. 接口清单（10 个）

### 3.1 GET /timer/config — 获取计时器配置

- 参数：无
- 成功响应：

```json
{ "code": 200, "msg": "success", "data": { "studyDuration": 25, "restDuration": 5 } }
```

### 3.2 PUT /timer/config — 保存计时器配置

- 参数：**JSON Body** = TimerConfig

```json
{ "studyDuration": 30, "restDuration": 10 }
```

- 成功响应（EmptyResponse）：

```json
{ "code": 200, "msg": "保存成功", "data": null }
```

### 3.3 GET /task/list — 获取任务列表

- 参数：无
- 成功响应：

```json
{
  "code": 200,
  "msg": "success",
  "data": [
    { "id": "1787487913001", "content": "背英语单词 50 个", "description": "", "status": "0", "createTime": "2026-08-23T12:00:00.000Z" },
    { "id": "1787487913002", "content": "复习高数第三章", "description": "课后习题 1-10", "status": "1", "createTime": "2026-08-23T12:05:00.000Z" }
  ]
}
```

### 3.4 POST /task/add — 新增任务

- 参数：**JSON Body** = 完整 Task 对象（id 由前端生成后随请求发送）

```json
{ "id": "1787487913003", "content": "阅读论文一篇", "description": "", "status": "0", "createTime": "2026-08-23T12:10:00.000Z" }
```

- 成功响应（可回显）：

```json
{ "code": 200, "msg": "新增成功", "data": { "id": "1787487913003", "content": "阅读论文一篇", "description": "", "status": "0", "createTime": "2026-08-23T12:10:00.000Z" } }
```

### 3.5 PUT /task/update — 更新任务

- 参数：**JSON Body** = 完整 Task 对象（含最新 status，按 id 整体替换）

```json
{ "id": "1787487913001", "content": "背英语单词 100 个", "description": "加量", "status": "1", "createTime": "2026-08-23T12:00:00.000Z" }
```

- 成功响应（EmptyResponse）：

```json
{ "code": 200, "msg": "更新成功", "data": null }
```

### 3.6 DELETE /task/delete — 删除任务

- 参数：**Query**：`id`（string，必填）。⚠️ id 在 Query，**不在** Body

```
DELETE /task/delete?id=1787487913001
```

- 成功响应（EmptyResponse）：

```json
{ "code": 200, "msg": "删除成功", "data": null }
```

### 3.7 GET /clock/list — 获取打卡记录

- 参数：无
- 成功响应：

```json
{
  "code": 200,
  "msg": "success",
  "data": [
    { "date": "2026-08-22", "studyTime": 80, "createTime": "2026-08-22T22:00:00.000Z" },
    { "date": "2026-08-23", "studyTime": 50, "createTime": "2026-08-23T21:30:00.000Z" }
  ]
}
```

### 3.8 POST /clock/add — 提交打卡

- 参数：**JSON Body** = ClockRecord

```json
{ "date": "2026-08-23", "studyTime": 50, "createTime": "2026-08-23T21:30:00.000Z" }
```

- 成功响应（可回显）：

```json
{ "code": 200, "msg": "打卡成功", "data": { "date": "2026-08-23", "studyTime": 50, "createTime": "2026-08-23T21:30:00.000Z" } }
```

- 业务失败示例（同日重复打卡，HTTP 仍为 200）：

```json
{ "code": 500, "msg": "今天已经打过卡了", "data": null }
```

### 3.9 GET /stat/week — 近 7 天统计

- 参数：无；data 为 **7 条连续日期**（见第 4 节）

### 3.10 GET /stat/month — 近 30 天统计

- 参数：无；data 为 **30 条连续日期**（见第 5 节）

---

## 4. 周统计：7 条连续日期示例

规则：以"今天"为最新一天，向前推 7 天，**从旧到新**排序，无记录日补 0。
以 2026-08-23 为今天：

```json
{
  "code": 200,
  "msg": "success",
  "data": [
    { "date": "2026-08-17", "studyTime": 45 },
    { "date": "2026-08-18", "studyTime": 0 },
    { "date": "2026-08-19", "studyTime": 80 },
    { "date": "2026-08-20", "studyTime": 25 },
    { "date": "2026-08-21", "studyTime": 0 },
    { "date": "2026-08-22", "studyTime": 120 },
    { "date": "2026-08-23", "studyTime": 50 }
  ]
}
```

---

## 5. 月统计：30 条连续日期的生成规则

静态 Mock 无法动态算日期，示例数据按下述规则手写一份固定示例即可（远端统计仅作**首次运行的演示种子**，本地一旦产生专注记录，前端 `useStats` 会自动改用本地聚合，见第 8 节）。

**生成规则：**

1. 窗口：`今天 - 29 天` 到 `今天`，共 **30 天**；
2. 每条 `date` 为本地时区 `YYYY-MM-DD`（勿用 UTC——东八区 0~8 点会差一天）；
3. 排序：**从旧到新**（与图表横轴方向一致）；
4. `studyTime` = 当日全部专注段分钟数求和；**无记录的日期补 0，不得缺天**；
5. 数量恒为 30 条，跨月时日期自然连续（如 07-25 → 08-23）。

**生成脚本（Apifox 高级 Mock 可直接粘贴到"自定义脚本"）：**

```javascript
// 动态生成最近 30 天统计示例（含少量随机数据）
const data = [];
for (let i = 29; i >= 0; i--) {
  const d = new Date();
  d.setDate(d.getDate() - i);
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  data.push({ date, studyTime: Math.random() < 0.3 ? 0 : Math.floor(Math.random() * 90) + 15 });
}
return { code: 200, msg: 'success', data };
```

（周统计同理，把 `29` 改为 `6` 即可。）

**固定示例首尾片段（07-25 → 08-23，中间逐日连续）：**

```json
{ "code": 200, "msg": "success", "data": [
  { "date": "2026-07-25", "studyTime": 60 },
  { "date": "2026-07-26", "studyTime": 0 },
  "...（27 ~ 08-22 逐日连续，无记录日为 0）...",
  { "date": "2026-08-23", "studyTime": 50 }
] }
```

---

## 6. .env 配置

项目根目录 `.env`（参照 `.env.example`）：

```bash
# Apifox 云 Mock 基础地址：从 Apifox「环境管理 → 云 Mock」复制，
# 形如 https://m1.apifoxmock.com/m1/{项目ID}-{环境ID}-default/api
VITE_API_BASE_URL=https://m1.apifoxmock.com/m1/8738355-8525610-default/api

# 请求超时（毫秒），默认 3000
VITE_API_TIMEOUT=3000
```

**规则：**

1. `VITE_API_BASE_URL` 必须以 `/api` 结尾且**不带尾部斜杠**——这是 Apifox 云 Mock 的固定路径前缀；
2. 前端代码内的请求路径为 `/timer/config`、`/task/add` 等（**均不带** `/api` 前缀），axios 按 `baseURL + path` 拼接：
   `https://m1.apifoxmock.com/m1/.../api` + `/timer/config` = `.../api/timer/config`；
   因此**不会出现 `/api/api` 重复拼接**。历史上曾因 baseURL 误填两段导致过该问题，当前已修正；
3. **不配置** `VITE_API_BASE_URL` 也是受支持的运行形态：请求打到本机 dev 服务器（GET 命中 Vite SPA fallback 返回 HTML、写操作 404），前端自动判定"未接通有效 API"，进入 LocalStorage 纯本地模式；
4. 修改 `.env` 后必须重启 `npm run dev`（Vite 仅在启动时读取环境变量）。

---

## 7. 浏览器 Network 面板验证

打开 DevTools → Network → 过滤 **Fetch/XHR**：

| 操作 | 应看到的请求 | 检查点 |
|---|---|---|
| 刷新页面 | `GET /timer/config`、`GET /task/list`、`GET /clock/list`、`GET /stat/week` 四条并发 | 状态 200；响应体 `code` 为数字 200；列表接口 `data` 为数组 |
| 设置弹窗保存 | `PUT /timer/config` | Request Payload 为 `{ studyDuration, restDuration }` JSON |
| 添加任务 | `POST /task/add` | Payload 为完整 Task JSON（含 id/status/createTime） |
| 勾选/编辑任务 | `PUT /task/update` | Payload 为更新后完整 Task |
| 删除任务 | `DELETE /task/delete?id=xxx` | **id 出现在 Query String，Request Body 为空** |
| 点击打卡 | `POST /clock/add` | Payload 为 `{ date, studyTime, createTime }` |
| 切"近 30 天" | `GET /stat/month` | data 为 30 条连续日期 |

断网（DevTools → Network → Offline）后再操作：请求失败（红色 `net::ERR`），页面顶部出现"离线模式"横幅，写操作入本地 `focusly:pending` 队列；恢复 Online 后 Network 面板可见队列按 FIFO 自动补发的请求。

---

## 8. 特别检查项结论

| 检查项 | 结论 |
|---|---|
| DELETE /task/delete 的 id 是否在 Query | **是**。代码为 `request({ method: 'delete', url: '/task/delete', params: { id } })`，id 走 Query 参数，Body 为空。Apifox 建模时必须把 id 定义在 Query，否则前端删除会 404 |
| code 是否为数字 200 | **是**。`body.code !== 200` 为严格等于比较，`"200"`（字符串）会判定失败。Apifox 示例中 code 字段类型必须是 number |
| 列表 data 是否为数组 | **是**。`/task/list`、`/clock/list`、`/stat/week`、`/stat/month` 的 data 必须是 JSON 数组；`/timer/config` 的 data 必须是对象。类型不符时前端种子机制不生效（页面不崩溃，但拿不到演示数据） |
| VITE_API_BASE_URL 是否会形成 /api/api | **不会**。代码内路径均不带 `/api` 前缀，axios 直接拼接 `baseURL + '/xxx'`。仅需保证 baseURL 以 `/api` 结尾、不含重复段（本仓库历史问题已修正） |
| 普通 Apifox Mock 能否持久化 CRUD | **不能**。云 Mock（m1.apifoxmock.com）是无状态静态 Mock：GET 永远返回固定示例，POST/PUT/DELETE 只回固定成功响应、不落库。因此"POST 添加任务后 GET 列表看不到新任务"是 Mock 特性而非前端 bug。前端已用"本地镜像 + 种子策略"规避（写成功即镜像 LocalStorage；GET 时本地非空则优先本地）。需要真实持久化时改用 Apifox 本地 Mock（数据库模式）或接入真实后端 |

---

## 9. Apifox 建模操作清单

1. 新建项目 →「环境管理」新增环境，添加前置 URL（或直接使用云 Mock 地址）；
2. 「数据模型」依次录入第 1 节 4 个模型 + 第 2 节 7 个响应模型（字段类型/必填/枚举/长度按表格设置）；
3. 「接口管理」按第 3 节创建 10 个接口：方法、路径、Query/Body 参数位置严格对齐；
4. 每个接口「修改文档 → 返回响应」绑定对应响应模型，填入成功示例；POST /clock/add 额外录入重复打卡的业务失败示例（code 500）；
5. 统计两个接口建议用第 5 节自定义脚本动态生成日期；
6. 「自动化测试 → 云 Mock」启用后，将云 Mock URL 填入项目 `.env` 的 `VITE_API_BASE_URL`；
7. 启动 `npm run dev`，按第 7 节逐项在 Network 面板核对。
