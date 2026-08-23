# Focusly 番茄时钟 - 专注学习打卡工具

轻量化单页 Web 应用（SPA）：番茄专注计时、学习任务管理、每日学习打卡、学习数据可视化统计。

## 技术栈

- Vue 3（Composition API）+ Vite 5（要求 Node.js >= 18）
- Axios（接口请求，Mock 优先）
- ECharts（统计图表）
- LocalStorage（本地持久化 / 离线兜底）
- 数据源：Apifox Mock API（基础地址 `/api`，统一响应 `{ code, msg, data }`）

## 快速开始

```bash
# 1. 复制环境变量并确认 Mock 地址
cp .env.example .env

# 2. 安装依赖（若系统 npm 缓存目录无权限，可追加 --cache .npm-cache）
npm install

# 3. 启动开发服务器
npm run dev

# 4. 构建生产包
npm run build
```

## 页面用途与布局结构

页面自上而下分为四个功能区块（最大宽度 960px 居中，桌面端含两组双栏行）：

1. **头部功能区**：应用标题与副标语
2. **双栏行 1（计时 + 进度）**（已完成）：专注/休息模式切换、MM:SS 倒计时、conic-gradient 圆形进度表盘、开始/暂停/重置/设置按钮、设置弹窗（时长校验 1~180 / 1~60 分钟）、计时结束自定义弹窗；专注完整结束自动写入 session 流水（LocalStorage `focusly:sessions`）；右栏为每日打卡（重复拦截、今日专注分钟数实时聚合、最近 14 天日历高亮、连续打卡天数、跨天自动翻转）
3. **学习任务区**（已完成）：内部双栏（左新增表单 | 右任务列表），支持增删改查、完成状态切换（置灰+删除线）、一键清空（确认弹窗）、设为当前专注任务（session 记录 taskId 关联）
4. **双栏行 2（统计 + 指标）**（已完成）：左栏统计图表（时间范围近 7/30 天 × 图表类型柱状/折线/面积/环形双维度切换、远端 /stat 优先 + 本地 sessions 聚合兜底、无记录日补 0、环形图仅显示 studyTime>0 日期、容器尺寸自适应 resize、空状态提示）；右栏四张指标卡（今日专注/今日番茄/连续打卡/累计专注）

## 样式说明

- 全局样式位于 `src/styles/main.css`：CSS 自定义属性统一管理配色、边框、阴影、圆角、过渡与间距档位
- 风格：极简、清新、轻量化学生风，主色 `#4f7cff`（专注蓝）/ `#2fb47c`（休息绿）
- 响应式断点体系（三档）：
  - **桌面 > 850px**：计时+进度双栏（1.15fr/1fr）、任务表单+列表双栏（280px/自适应）、图表+指标卡双栏（1fr/230px）
  - **平板 ≤ 850px**：统计行收单列、指标卡改 2×2 横排、页面内边距与标题收窄
  - **手机 ≤ 640px**：全部主要区域单列，按钮触摸区域 ≥ 44px，列表/图表高度收紧
- 防溢出三件套：`html/body` 禁横向滚动 + Grid `minmax(0,1fr)` + 长文本 `word-break`
- 无障碍：支持 `prefers-reduced-motion`（系统开启"减少动态效果"时压平全部动画）
- 零外部资源：系统字体栈，不加载外部字体与大图片
- 组件级样式使用各 `.vue` 文件的 scoped style

## 异常与离线处理

- **首屏加载**：初始化请求期间显示全局 loading 占位（`bootLoading`），`finally` 兜底保证异常也不卡加载态
- **网络状态**：api.js 将"请求成败 + online/offline 事件"统一上报（`onNetworkChange` 订阅），离线时常驻琥珀色横幅、状态翻转时 toast 提示一次
- **超时/断网降级**：axios 超时（默认 3s，`VITE_API_TIMEOUT` 可配）按网络层失败处理——读走 LocalStorage 兜底，写镜像本地并进入 `focusly:pending` 队列（上限 100 条）
- **网络恢复重放**：`online` 事件或任一请求成功触发 FIFO 重放，仅移除成功（或被远端明确拒绝）的条目，中途再断网保留剩余；单条累计失败 5 次自动丢弃，防止队头永久失败阻塞队列
- **缓存容错**：JSON 损坏/类型不符回退默认值；数组键自动剔除 null 等脏条目（防 v-for 渲染崩溃）
- **防重复提交**：设置保存（`saving`）、打卡（`submitting`）、任务新增（`addSubmitting`）在途时按钮禁用；任务新增成功才清空草稿，失败保留输入；远端响应 data 类型不符时按本地兜底处理
- **提示规范**：所有用户提示均为友好文案，原始异常对象只进 console

## 目录结构

```
src/
├── App.vue               # 根组件：布局编排、四模块接线、专注完成记账、toast/离线横幅/设置弹窗
├── main.js               # 应用入口（挂载根组件 + 全局样式）
├── components/           # 展示组件（哑组件：只渲染 + 上报事件，不持有业务状态）
│   ├── TaskPanel.vue     #   学习任务：新增表单 | 任务列表内部双栏，编辑/删除/清空/设为当前专注
│   ├── ClockPanel.vue    #   每日打卡：今日概览、14 天日历条（已打卡高亮）、打卡按钮
│   └── StatsChart.vue    #   统计看板：7/30 天 × 柱/折/面/环双维度切换，ECharts 生命周期管理
├── composables/          # 组合函数（模块级单例状态 + 领域逻辑，组件外唯一数据源）
│   ├── useTimer.js       #   计时状态机：绝对截止时间锚定（防漂移）、start/pause/reset/switchMode
│   ├── useTasks.js       #   任务 CRUD：远端优先 / 离线镜像，status "0"/"1"，当前专注任务
│   ├── useClock.js       #   每日打卡：本地日期键、30 秒心跳跨天翻转、连续天数、session 记账
│   └── useStats.js       #   统计服务：远端 /stat 优先，本地 sessions 聚合兜底，请求序号防乱序
├── services/
│   ├── api.js            # 接口层：远端优先 + 本地兜底（cacheKey/mirror/fallback/queue 四机制）
│   └── storage.js        # 存储层：LocalStorage 唯一入口，四条容错底线（损坏回退默认值等）
├── utils/
│   └── date.js           # 日期工具：本地时区日期键（formatLocalDate）与 ISO 时间戳
└── styles/
    └── main.css          # 全局样式：设计变量（颜色/边框/阴影档位）+ 页面骨架 + 响应式断点
```

## 环境变量（Apifox Mock）

项目根目录 `.env`（参照 `.env.example` 复制）：

```bash
# Apifox 云 Mock 基础地址：环境管理 → 云 Mock 复制，形如
# https://m1.apifoxmock.com/m1/{项目ID}-{环境ID}-default/api
VITE_API_BASE_URL=https://m1.apifoxmock.com/m1/8738355-8525610-default/api

# 请求超时（毫秒），默认 3000
VITE_API_TIMEOUT=3000
```

- 地址必须以 `/api` 结尾且不带尾斜杠；代码内请求路径均不带 `/api` 前缀（axios 拼接，不会出现 `/api/api`）
- **不配置** `VITE_API_BASE_URL` 也是受支持形态：前端自动进入 LocalStorage 纯本地模式（离线横幅常驻）
- 修改 `.env` 后须重启 `npm run dev`（Vite 仅启动时读取）
- 10 个接口的数据模型、参数位置与响应示例详见 [docs/apifox-api-setup.md](docs/apifox-api-setup.md)

## LocalStorage 数据项

存储键统一 `focusly:` 前缀，由 `storage.js` 收口管理（业务代码不直接操作 localStorage）：

| 键 | 类型 | 说明 |
|---|---|---|
| `focusly:config` | object | 计时器配置 `{ studyDuration, restDuration }`（分钟，默认 25/5） |
| `focusly:tasks` | array | 任务列表：`{ id, content, description, status, createTime }`，status 为字符串 `"0"`/`"1"` |
| `focusly:clocks` | array | 打卡记录：`{ date, studyTime, createTime }`，date（本地时区 YYYY-MM-DD）为唯一键，一天一条 |
| `focusly:sessions` | array | 专注流水（纯本地，无远端契约）：`{ id, date, minutes, taskId, createTime }`，统计聚合的数据源 |
| `focusly:pending` | array | 离线待同步操作队列：`{ type, payload, attempts?, createTime }`，上限 100 条，恢复网络后 FIFO 重放 |

容错：JSON 损坏 / 类型不符自动回退默认值；数组键剔除 null 脏条目；写入失败（配额满）不崩溃。

## 构建命令

```bash
npm run dev     # 开发服务器（http://localhost:5173）
npm run build   # 生产构建 → dist/（ECharts 打包后 chunk 约 700KB，gzip 后约 250KB）
npm run preview # 本地预览生产构建
```

## 已知限制

- **Apifox 云 Mock 无持久化**：GET 永远返回固定示例，写操作只回固定成功响应。前端以"本地为空才采纳远端快照（种子）+ 写操作镜像本地"规避——刷新不丢数据，但远端不会有真实累积。需要真持久化请接入真实后端或 Apifox 本地 Mock（数据库模式）
- **业务失败时不掩盖服务端拒绝**：GET 遇 `code≠200` 会返回空数据（如远端返回错误配置时首屏配置区为默认值），属有意设计——降级本地会掩盖服务端故障；生产环境可改为提示后重试
- **ECharts 良性警告**：首屏 `bootLoading` 期间统计容器被 `v-show` 隐藏，图表初始化读到 0 尺寸会在控制台输出一条 `Can't get DOM width or height` 警告；loading 结束后 ResizeObserver 自动恢复，图表显示正常
- **sessions 仅存本地**：专注流水没有对应的远端接口，跨设备不同步（清浏览器数据即丢失，统计与打卡快照将回到空状态）
- **无自动化测试**：现有质量保障依赖构建校验与浏览器场景实测；引入 Vitest 时 `useTimer`（时间锚定）与 `storage.js`（容错）是优先覆盖对象
