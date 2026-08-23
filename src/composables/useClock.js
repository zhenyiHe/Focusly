/* ============================================================
 * useClock — 每日学习打卡（Composition API）
 * ============================================================
 * 职责：
 *   1. 打卡记录（clocks）的加载与提交（经 dataApi，远端优先）；
 *   2. 专注流水（sessions）的本地记账——sessions 是纯本地数据
 *      （接口文档的 10 个端点中没有 sessions），因此直接经
 *      storage.js 存取，这与任务模块"必须走 dataApi"不同：
 *      有远端契约的数据走 api.js，纯本地数据走 storage.js；
 *   3. 今日累计专注分钟数（由 sessions 实时聚合）；
 *   4. 最近 14 天打卡视图、连续打卡天数、重复打卡拦截。
 *
 * 日期安全（关键约束）：
 *   业务日期键一律用 formatLocalDate（本地时区 getFullYear/
 *   getMonth/getDate）。绝不用 new Date().toISOString().slice(0,10)
 *   ——toISOString() 永远返回 UTC 时间，东八区每天 0:00~8:00
 *   之间 UTC 日期还是"昨天"，会导致打卡归属错误日期、重复
 *   打卡判定失效、连续天数计算错乱（详见交付说明）。
 * ============================================================ */

import { ref, computed, getCurrentScope, onScopeDispose } from 'vue'
import * as dataApi from '../services/api.js'
import { read, write } from '../services/storage.js'
import { formatLocalDate, toIsoDateTime } from '../utils/date.js'

/* -------------------- 模块级单例状态 -------------------- */
const clockList = ref([])    // 打卡记录：ClockRecord[]
const sessions = ref([])     // 专注流水：{ id, date, minutes, taskId, createTime }[]
const loading = ref(false)   // 打卡记录加载中标志
const submitting = ref(false) // 打卡提交中标志（防重复提交）

/* -------------------- 时间心跳 --------------------
 * 设计原因：today 必须随真实时间翻转（跨午夜保持打开的页面，
 * 次日按钮应自动恢复可打卡状态）。但 Date.now() 不是响应式
 * 数据，computed 不会因时间流逝而重算——用一个 30 秒心跳
 * 刷新 now，使 today / 最近14天 / 连续天数 等派生状态在
 * 跨天时自动重算。30 秒粒度对"天"级业务足够，开销可忽略。
 * -------------------------------------------------- */
const now = ref(Date.now())
let heartbeatId = null

function startHeartbeat() {
  /* 幂等启动：已有心跳则不重复创建 */
  if (heartbeatId !== null) return
  heartbeatId = setInterval(() => {
    now.value = Date.now()
  }, 30 * 1000)
}

function stopHeartbeat() {
  if (heartbeatId !== null) {
    clearInterval(heartbeatId)
    heartbeatId = null
  }
}

/* 今日本地日期（YYYY-MM-DD）：由心跳驱动，跨天自动翻转 */
const today = computed(() => formatLocalDate(new Date(now.value)))

/* -------------------- 派生状态 -------------------- */

/* 今日累计专注分钟数：sessions 中 date === today 的记录求和。
 * 依赖 sessions（响应式）与 today（心跳驱动），专注完成记账后
 * 立即自动刷新（需求 2）。 */
const todayStudyTime = computed(() =>
  sessions.value
    .filter((s) => s.date === today.value)
    .reduce((sum, s) => sum + (Number(s.minutes) || 0), 0)
)

/* 今日是否已打卡：重复打卡判定的唯一依据（本地时区日期键比对） */
const hasClockedToday = computed(() =>
  clockList.value.some((r) => r.date === today.value)
)

/* 最近 14 天日期视图（旧 → 新）：
 * 每项含日期键、几号、星期、是否今天、是否已打卡，
 * 供 ClockPanel 渲染高亮日历条。依赖 clockList 与心跳——
 * 新增打卡后无需刷新页面即自动更新（需求 11）。 */
const recentDays = computed(() => {
  const clockedDates = new Set(clockList.value.map((r) => r.date))
  const WEEKDAY = ['日', '一', '二', '三', '四', '五', '六']
  const list = []
  for (let i = 13; i >= 0; i--) {
    const d = new Date(now.value)
    d.setDate(d.getDate() - i)
    const dateStr = formatLocalDate(d)
    list.push({
      date: dateStr,                      // 业务日期键
      day: d.getDate(),                   // 几号
      weekday: WEEKDAY[d.getDay()],       // 星期（中文）
      isToday: dateStr === today.value,   // 是否今天
      clocked: clockedDates.has(dateStr), // 是否已打卡（高亮依据）
    })
  }
  return list
})

/* 连续打卡天数：
 * 从今天往回数连续已打卡的天数；今天尚未打卡时从昨天开始
 * 计算（需求 10）——昨天的连续成果不因"今天还没打"而清零。
 * 例：昨天+前天已打卡、今天未打 → 连续 2 天；再打今天 → 3 天。 */
const streak = computed(() => {
  const clockedDates = new Set(clockList.value.map((r) => r.date))
  const cursor = new Date(now.value)
  /* 今天未打卡：起点回退一天（允许从昨天起算） */
  if (!clockedDates.has(formatLocalDate(cursor))) {
    cursor.setDate(cursor.getDate() - 1)
  }
  /* 向 past 逐日推进，遇到未打卡的日期即中断 */
  let count = 0
  while (clockedDates.has(formatLocalDate(cursor))) {
    count += 1
    cursor.setDate(cursor.getDate() - 1)
  }
  return count
})

/* -------------------- 初始化 -------------------- */

/* 加载打卡记录：GET /clock/list（远端优先，失败本地兜底） */
async function loadClockList() {
  loading.value = true
  try {
    const res = await dataApi.fetchClockList()
    clockList.value = res.data || []
  } finally {
    loading.value = false
  }
}

/* 加载专注流水：纯本地数据，同步读取（挂载时调用一次） */
function loadSessions() {
  sessions.value = read('sessions')
}

/* -------------------- 专注流水记账 --------------------
 * 由 App.vue 在"完整跑完的专注段"结束时调用（useTimer 的
 * onComplete）。写内存（响应式，面板立即刷新）+ 写本地（持久化）。
 * 注意 date 用实时 new Date() 生成的本地日期键——比 30 秒
 * 心跳的 today 更新鲜，避免午夜瞬间记账落到旧日期。
 * -------------------------------------------------- */
function recordSession(minutes, taskId = null) {
  sessions.value.push({
    id: String(Date.now()),                  // 唯一 ID：时间戳字符串
    date: formatLocalDate(new Date()),       // 业务日期键（本地时区）
    minutes: Number(minutes) || 0,           // 本段专注分钟数
    taskId,                                  // 关联任务 ID（可空）
    createTime: toIsoDateTime(),             // 记账时刻（ISO 时间戳）
  })
  write('sessions', sessions.value)
}

/* -------------------- 打卡 --------------------
 * 提交今日打卡：POST /clock/add（远端优先 / 离线入队兜底）。
 * 三重防线防重复：
 *   1. submitting 标志——拦截"提交中"的连击；
 *   2. hasClockedToday 预判——已打卡直接返回友好提示（需求 6）；
 *   3. 远端业务失败（Mock 的 code:500 重复打卡示例）如实返回。
 * 记录字段：date（今日本地日期）、studyTime（点击时刻的当日
 * 累计专注分钟数快照）、createTime（ISO 时间戳）。
 * -------------------------------------------------- */
async function punch() {
  /* 防连击：上一次提交还在途 */
  if (submitting.value) {
    return { ok: false, error: '正在提交打卡，请稍候' }
  }
  /* 重复打卡拦截：友好提示（按钮已禁用，此处兜底程序化调用） */
  if (hasClockedToday.value) {
    return { ok: false, error: '今天已经打过卡啦，明天再继续吧' }
  }

  const record = {
    date: formatLocalDate(new Date()), // 实时生成本地日期键（非心跳缓存值）
    studyTime: todayStudyTime.value,   // 当日累计专注分钟数（快照）
    createTime: toIsoDateTime(),       // 打卡时刻
  }

  submitting.value = true
  try {
    const res = await dataApi.addClock(record)
    if (res.data === null) {
      /* 业务失败（如远端判定重复打卡）：如实提示，不落本地 */
      return { ok: false, error: res.reason || '打卡失败，请稍后重试' }
    }
    /* 远端成功或离线兜底：本地镜像已由 api.js 维护（按 date upsert），
     * 此处同步内存列表 → 14 天视图 / 连续天数 / 按钮状态自动刷新 */
    const local = dataApi.getLocalClocks()
    if (local) clockList.value = local
    return { ok: true }
  } finally {
    submitting.value = false
  }
}

/* -------------------- 组合函数入口 -------------------- */

function useClock() {
  /* 启动时间心跳，并在作用域销毁（组件卸载）时清理，
   * 防止定时器泄漏（与 useTimer 同一套防护模式） */
  startHeartbeat()
  if (getCurrentScope()) {
    onScopeDispose(stopHeartbeat)
  }

  return {
    /* 响应式状态 */
    clockList,        // ClockRecord[]
    sessions,         // 专注流水（useStats 聚合统计的数据源）
    today,            // 今日本地日期 YYYY-MM-DD（心跳驱动）
    todayStudyTime,   // 今日累计专注分钟数（sessions 实时聚合）
    hasClockedToday,  // 今日是否已打卡
    recentDays,       // 最近 14 天视图（含高亮标记）
    streak,           // 连续打卡天数
    loading,          // 记录加载中
    submitting,       // 打卡提交中
    /* 初始化 */
    loadClockList,    // GET /clock/list
    loadSessions,     // 本地读取专注流水
    /* 业务操作 */
    punch,            // 提交打卡（返回 { ok, error? }）
    recordSession,    // 专注完成记账（App.vue 的 onComplete 调用）
  }
}

export { useClock }
