/* ============================================================
 * api.js — 接口服务层：Axios 封装 + 双层数据编排
 * ============================================================
 * 四个核心概念（本文件的设计骨架）：
 *
 * cacheKey（缓存键）——"远端快照住在哪个本地键里"
 *   位置概念。GET 成功后把远端数据作为快照写入 storage.js 管理
 *   的对应键（config / tasks / clocks）。作用：首次运行的种子
 *   数据 + 离线时的读取来源。
 *
 * mirror（镜像）——"写操作成功后，把同一变更应用到本地"
 *   一致性机制。POST / PUT / DELETE 远端成功后，同步修改本地
 *   数据，保证本地与用户意图一致。镜像应用的是"请求载荷"而非
 *   远端回显——因为静态 Mock 的回显是固定示例，不是用户真实
 *   数据；接入真实后端后两者等价（id 由客户端生成）。
 *
 * fallback（兜底）——"远端读失败时，从 cacheKey 读本地数据返回"
 *   可用性机制。网络错误 / 超时 / HTTP 异常时：GET 从本地缓存
 *   读数返回，写操作直接落地本地，保证功能可用（需求 5.4）。
 *
 * queue（待同步队列）——"离线写操作的操作日志，恢复后按序重放"
 *   恢复机制。离线写入只改了本地、远端缺这一笔；把操作记入
 *   pending 队列，网络恢复（online 事件 / 任意请求成功）时按
 *   FIFO 顺序重放到远端。注意：队列存的是"操作"不是"数据"。
 *
 * 四者关系：cacheKey 是仓库，mirror 是进货，fallback 是断供时
 * 从仓库取货，queue 是欠账本——恢复供货后按账本补发货。
 * ============================================================ */

import axios from 'axios'
import { read, write, enqueue } from './storage.js'

/* ------------------------------------------------------------
 * Axios 实例：基础地址与超时均来自环境变量
 *
 * 设计原因：未配置 VITE_API_BASE_URL 时 baseURL 为 undefined，
 * 请求退化为相对路径打到本机 dev 服务器（实测：GET 命中 Vite
 * 的 SPA fallback 返回 200 HTML，写操作返回 404）——两种响应
 * 都会在 request() 被判为"未接通有效 API"，自动进入
 * LocalStorage 纯本地模式，恰好等价于接口文档中
 * "日常本地使用（不配置 Mock 地址）"的场景，无需额外开关。
 * ------------------------------------------------------------ */
const instance = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL,
  timeout: Number(import.meta.env.VITE_API_TIMEOUT) || 3000,
})

/* ------------------------------------------------------------
 * 网络状态上报与订阅（离线横幅 / 恢复提示的数据源）
 *
 * 上报点三处，全部基于"传输层事实"而非猜测：
 *   1. request() 收到 HTTP 响应 → 在线（业务失败 code≠200 也算
 *      在线——网络本身是通的）；
 *   2. request() 网络层抛错 → 离线（超时 / 断网 / DNS / HTTP 异常）；
 *   3. window online / offline 事件 → 浏览器连接层信号。
 *
 * 订阅方（App.vue）自行做"状态翻转"去重：连续成功或连续失败
 * 只通知一次，避免每次请求都刷新横幅 / 重复弹 toast。
 * ------------------------------------------------------------ */
const networkListeners = new Set()

function notifyNetwork(online) {
  networkListeners.forEach((cb) => {
    try {
      cb(online)
    } catch (err) {
      console.warn('[api] 网络状态订阅回调执行出错：', err?.message || err)
    }
  })
}

/* 订阅网络状态变化（online: boolean）
 * @returns {Function} 取消订阅函数（组件卸载时调用，防泄漏） */
function onNetworkChange(cb) {
  if (typeof cb === 'function') networkListeners.add(cb)
  return () => networkListeners.delete(cb)
}

/* ------------------------------------------------------------
 * 统一请求入口：所有远端调用都必须经过这里
 *
 * 两类失败在此被区分（后续处理路径完全不同）：
 *   1. 网络层失败：超时 / 断网 / CORS / HTTP 4xx 5xx ——
 *      axios 直接抛错，视为"服务不可用"→ 走 fallback 兜底；
 *   2. 业务层失败：HTTP 200 但 code !== 200（如重复打卡
 *      code:500）→ 抛出带 isBiz 标记的错误 → 如实返回给
 *      上层提示用户，绝不能降级本地（否则会掩盖服务端拒绝）。
 * ------------------------------------------------------------ */
function createBizError(msg) {
  const err = new Error(msg || '响应不符合统一约定')
  err.isBiz = true // 业务失败标记：调用方据此与网络失败区分
  return err
}

async function request(config) {
  let res
  try {
    /* 网络层失败（超时/断网/HTTP异常）在此抛出 AxiosError */
    res = await instance.request(config)
  } catch (err) {
    /* 传输不可用：上报离线信号（离线横幅依据）后原样上抛，
     * 由各资源的 fallback 路径接住并降级本地 */
    notifyNetwork(false)
    throw err
  }

  const body = res.data
  /* 响应不是统一 JSON 结构（如 Vite 的 SPA fallback HTML、
   * 网关错误页）：视为"未接通有效 API"，与网络层失败同路径
   * 处理——上报离线（横幅依据）并抛非业务错误，由各资源
   * fallback 兜底本地。（实测：未配置 baseURL 时 GET 会命中
   * Vite 的 index.html fallback 返回 200 text/html。） */
  if (!body || typeof body !== 'object') {
    notifyNetwork(false)
    throw new Error('响应不是统一 JSON 结构（未接通有效 API）')
  }

  /* 收到有效 API 响应：网络与 API 均可用 → 上报在线信号 +
   * 触发一次待同步队列重放检查 */
  notifyNetwork(true)
  scheduleReplay()

  /* 业务层校验：统一响应 { code, msg, data }，code 必须是数字 200 */
  if (body.code !== 200) {
    throw createBizError(body.msg)
  }
  return body.data
}

/* ------------------------------------------------------------
 * 写操作的"远端调用 + 本地镜像"定义表
 *
 * remote：如何调远端接口（重放队列复用同一份定义，保证离线
 *         补发的请求与在线时完全一致）；
 * mirror：如何把这次变更落到本地（写操作成功后的镜像动作，
 *         也是离线时的兜底动作）。
 *
 * 镜像写入均带幂等保护（按 id / date 查重再写入），防止
 * "镜像 + 重放后再次镜像"等边界场景造成数据重复。
 * ------------------------------------------------------------ */
const OPERATIONS = {
  /* 保存计时器配置：整体覆盖 */
  'config:save': {
    remote: (payload) => request({ method: 'put', url: '/timer/config', data: payload }),
    mirror: (payload) => write('config', payload),
  },
  /* 新增任务：本地列表追加（按 id 查重防重复） */
  'task:add': {
    remote: (payload) => request({ method: 'post', url: '/task/add', data: payload }),
    mirror: (payload) => {
      const list = read('tasks')
      if (!list.some((t) => t.id === payload.id)) list.push(payload)
      write('tasks', list)
    },
  },
  /* 更新任务：按 id 整体替换（发送完整 Task 对象） */
  'task:update': {
    remote: (payload) => request({ method: 'put', url: '/task/update', data: payload }),
    mirror: (payload) => {
      const list = read('tasks')
      const i = list.findIndex((t) => t.id === payload.id)
      if (i === -1) list.push(payload)
      else list[i] = payload
      write('tasks', list)
    },
  },
  /* 删除任务：id 走 Query 参数（DELETE /task/delete?id=xxx） */
  'task:delete': {
    remote: (payload) => request({ method: 'delete', url: '/task/delete', params: { id: payload.id } }),
    mirror: (payload) => {
      write('tasks', read('tasks').filter((t) => t.id !== payload.id))
    },
  },
  /* 提交打卡：按 date（业务唯一键）upsert，一天只保留一条 */
  'clock:add': {
    remote: (payload) => request({ method: 'post', url: '/clock/add', data: payload }),
    mirror: (payload) => {
      const list = read('clocks')
      const i = list.findIndex((r) => r.date === payload.date)
      if (i === -1) list.push(payload)
      else list[i] = payload
      write('clocks', list)
    },
  },
}

/* ------------------------------------------------------------
 * 缓存空判定：GET 成功后是否采纳远端快照的依据
 *
 * 设计原因：静态 Mock 无记忆，GET 永远返回固定示例。若每次
 * GET 成功都覆盖本地，用户在本地产生的变更（新增任务、修改
 * 配置、打卡）会在刷新后被静态示例冲掉，违反需求书"页面刷新、
 * 重启浏览器后数据不丢失"。因此采用"本地为空才采纳快照"的
 * 种子策略：首次运行从远端拿初始数据，之后本地镜像接管。
 * （接入真实后端时，改为总是采纳远端即可，见 fetchResource。）
 * ------------------------------------------------------------ */
const isEmptyCache = {
  /* 配置与出厂默认值一致 → 视为"用户未定制过" */
  config: (c) => c && c.studyDuration === 25 && c.restDuration === 5,
  /* 数组类缓存：空列表即未使用 */
  tasks: (list) => Array.isArray(list) && list.length === 0,
  clocks: (list) => Array.isArray(list) && list.length === 0,
}

/* ------------------------------------------------------------
 * 远端 data 形状校验表（接口契约）：
 * GET 成功后远端 data 必须符合期望类型，否则视为 Mock 配置
 * 错误 / 契约破坏——不采纳为种子、不直接返回，与网络失败
 * 同路径走本地兜底，防止脏数据（如列表接口返回对象）流入
 * 首屏 v-for 渲染。
 * ------------------------------------------------------------ */
const REMOTE_SHAPE_OK = {
  config: (d) => !!d && typeof d === 'object' && !Array.isArray(d),
  tasks: (d) => Array.isArray(d),
  clocks: (d) => Array.isArray(d),
}

/* ------------------------------------------------------------
 * fetchResource：GET 读资源的三步编排
 *   ① 远端优先发起请求（Network 面板可见，满足联调验收）；
 *   ② 成功且本地为空 → 快照同步到本地（种子）；
 *   ③ 失败（网络层 / 契约校验不过）→ fallback 从本地读数返回，标记 offline。
 * ------------------------------------------------------------ */
async function fetchResource(cacheKey, url, isEmpty) {
  try {
    const remote = await request({ method: 'get', url })
    /* 契约校验（A2）：data 类型不符 → 不写种子、不返回远端，
     * 按兜底路径读本地，避免畸形数据污染首屏 */
    const shapeOk = REMOTE_SHAPE_OK[cacheKey]
    if (!shapeOk || !shapeOk(remote)) {
      return { data: read(cacheKey), offline: true, reason: '远端 data 类型不符合接口契约' }
    }
    const local = read(cacheKey)
    if (isEmpty(local)) {
      /* 首次运行：远端快照作为本地种子 */
      write(cacheKey, remote)
      return { data: remote, offline: false }
    }
    /* 本地镜像比静态示例新 → 返回本地，保证刷新不丢数据 */
    return { data: local, offline: false }
  } catch (err) {
    if (err && err.isBiz) {
      /* 业务失败：如实暴露，不用本地数据掩盖 */
      return { data: null, offline: false, reason: err.message }
    }
    /* 网络层失败：LocalStorage 兜底 */
    return { data: read(cacheKey), offline: true, reason: err.message }
  }
}

/* ------------------------------------------------------------
 * writeThrough：写操作的三步编排
 *   ① 远端优先提交；
 *   ② 成功 → mirror 把同一变更落到本地（双向同步）；
 *   ③ 网络失败 → 变更仍落地本地（功能可用）+ 操作入 pending
 *      队列（网络恢复后补交远端）；
 *   ④ 业务失败（code !== 200）→ 不镜像、不入队，如实返回
 *      失败原因（如"今天已经打过卡"，降级会掩盖服务端拒绝）。
 * ------------------------------------------------------------ */
async function writeThrough(type, payload) {
  const op = OPERATIONS[type]
  try {
    await op.remote(payload)
    op.mirror(payload) // 写成功 → 镜像到本地
    return { data: payload, offline: false }
  } catch (err) {
    if (err && err.isBiz) {
      return { data: null, offline: false, reason: err.message }
    }
    /* 网络失败：本地兜底生效 + 记入待同步队列 */
    op.mirror(payload)
    enqueue({ type, payload })
    return { data: payload, offline: true, reason: err.message }
  }
}

/* ------------------------------------------------------------
 * 待同步队列重放：网络恢复后按 FIFO 顺序补交远端
 *
 * 触发时机（双保险）：
 *   1. window 'online' 事件 —— 浏览器明确报告网络恢复；
 *   2. 任意请求成功 —— request() 收到 HTTP 响应即视为网络
 *      可用信号（覆盖"服务端宕机后自行恢复"这种不触发
 *      online 事件的场景）。
 *
 * 重放规则：
 *   - 逐条顺序执行，成功一条移除一条（保持顺序语义）；
 *   - 中途再次断网 → 停止，剩余保留在队列里等下次恢复；
 *   - 业务拒绝（如恢复后远端已存在同日打卡）→ 丢弃该条，
 *     永久重试无意义，只记警告；
 *   - 非业务失败（网络 / HTTP 异常）累计重试 MAX_REPLAY_RETRY
 *     次后丢弃该条——防止"注定失败的操作"（如资源已在远端
 *     被他人删除，真实后端返回 404）永远占据队头阻塞后续；
 *   - 重放只补交远端、不再镜像本地（本地早已生效，避免重复）。
 *
 * 并发防护：replaying 标志在函数入口同步置位，重入直接返回，
 * 保证同一时刻只有一轮重放在跑；期间新增的离线操作会追加到
 * 队尾，收尾时按"移除已重放前缀"的方式持久化，不会误删。
 * ------------------------------------------------------------ */
let replaying = false

/* 单条操作最大重试次数：超过即丢弃（队头阻塞兜底，见上方规则） */
const MAX_REPLAY_RETRY = 5

function scheduleReplay() {
  if (replaying) return
  replaying = true
  replayPending()
    .catch((err) => console.warn('[api] 重放待同步操作失败：', err?.message || err))
    .finally(() => {
      replaying = false
    })
}

async function replayPending() {
  const queue = read('pending')
  if (!queue.length) return

  let done = 0 // 已成功补交（或已丢弃）的操作数
  let headFailed = false // 本轮队头失败（需累加 attempts 后回写）

  for (let i = 0; i < queue.length; i++) {
    const op = queue[i]
    const def = OPERATIONS[op.type]
    if (!def) {
      /* 未知类型（如旧版本残留）：跳过并计数，防止死循环占用队列 */
      done++
      continue
    }
    /* 重试超限（A1）：丢弃该条，避免永久失败的操作阻塞队头 */
    if ((op.attempts || 0) >= MAX_REPLAY_RETRY) {
      done++
      console.warn('[api] 待同步操作重试超限，已丢弃：', op.type)
      continue
    }
    try {
      await def.remote(op.payload)
      done++
    } catch (err) {
      if (err && err.isBiz) {
        /* 远端明确拒绝：丢弃该操作，仅记录 */
        done++
        console.warn('[api] 重放操作被业务拒绝，已丢弃：', op.type, err.message)
      } else {
        /* 网络 / HTTP 失败：停止本轮（后续大概率同样失败），
         * 队头操作 attempts +1，累计超限后由上方分支丢弃 */
        headFailed = true
        break
      }
    }
  }

  if (done > 0 || headFailed) {
    /* 重新读取队列再裁剪：保留重放期间新入队的操作 */
    const current = read('pending')
    const next = current.slice(done)
    /* break 时的队头即本轮失败的操作：累加失败次数后回写 */
    if (headFailed && next.length) {
      next[0] = { ...next[0], attempts: (next[0].attempts || 0) + 1 }
    }
    write('pending', next)
  }
}

/* 浏览器连接层事件监听（模块加载时注册一次，随页面生命周期存续）：
 * online → 上报在线并触发队列重放；offline → 上报离线（横幅出现） */
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    notifyNetwork(true)
    scheduleReplay()
  })
  window.addEventListener('offline', () => notifyNetwork(false))
}

/* ============================================================
 * 对外接口：10 个业务方法 + 1 个手动重放入口
 * 统一返回 { data, offline, reason? }：
 *   data    —— 成功时的数据；业务失败时为 null；
 *              网络失败时为本地兜底数据（读）或操作载荷（写）
 *   offline —— true 表示本次走了本地兜底 / 离线镜像路径
 *   reason  —— 失败原因（业务失败的 msg 或网络错误信息）
 * ============================================================ */

/* 获取计时器配置：GET /timer/config */
function fetchTimerConfig() {
  return fetchResource('config', '/timer/config', isEmptyCache.config)
}

/* 保存计时器配置：PUT /timer/config，入参 TimerConfig */
function saveTimerConfig(config) {
  return writeThrough('config:save', config)
}

/* 获取任务列表：GET /task/list */
function fetchTaskList() {
  return fetchResource('tasks', '/task/list', isEmptyCache.tasks)
}

/* 新增任务：POST /task/add，入参完整 Task 对象 */
function addTask(task) {
  return writeThrough('task:add', task)
}

/* 更新任务：PUT /task/update，入参完整 Task 对象（含最新 status） */
function updateTask(task) {
  return writeThrough('task:update', task)
}

/* 删除任务：DELETE /task/delete?id=xxx（id 走 Query 参数） */
function deleteTask(id) {
  return writeThrough('task:delete', { id: String(id) })
}

/* 读取本地任务镜像：写操作成功后（远端或离线兜底），
 * 上层组合函数用它同步内存列表——保证所有本地访问都
 * 经过本服务层，不散落直接的 localStorage 调用。 */
function getLocalTasks() {
  return read('tasks')
}

/* 获取打卡记录：GET /clock/list */
function fetchClockList() {
  return fetchResource('clocks', '/clock/list', isEmptyCache.clocks)
}

/* 读取本地打卡镜像：打卡提交成功后（远端或离线兜底），
 * 上层组合函数用它同步内存列表。 */
function getLocalClocks() {
  return read('clocks')
}

/* 提交打卡：POST /clock/add，入参 ClockRecord */
function addClock(record) {
  return writeThrough('clock:add', record)
}

/* ------------------------------------------------------------
 * 统计接口：GET /stat/week、GET /stat/month
 *
 * 不做本地缓存与兜底数据——统计是"派生数据"，离线时由上层
 * useStats 用本地打卡记录实时聚合（分层职责：本层只管传输与
 * 缓存，聚合是业务逻辑）。网络失败返回 data: null + offline:
 * true，上层据此切换本地聚合。
 * ------------------------------------------------------------ */
async function fetchStats(url) {
  try {
    const data = await request({ method: 'get', url })
    return { data, offline: false }
  } catch (err) {
    if (err && err.isBiz) {
      return { data: null, offline: false, reason: err.message }
    }
    return { data: null, offline: true, reason: err.message }
  }
}

/* 近 7 天统计：GET /stat/week */
function fetchWeekStats() {
  return fetchStats('/stat/week')
}

/* 近 30 天统计：GET /stat/month */
function fetchMonthStats() {
  return fetchStats('/stat/month')
}

export {
  fetchTimerConfig,
  saveTimerConfig,
  fetchTaskList,
  addTask,
  updateTask,
  deleteTask,
  getLocalTasks,
  fetchClockList,
  getLocalClocks,
  addClock,
  fetchWeekStats,
  fetchMonthStats,
  replayPending, // 手动重放入口（常规流程自动触发，供特殊场景调用）
  onNetworkChange, // 网络状态订阅（离线横幅 / 恢复提示用）
}
