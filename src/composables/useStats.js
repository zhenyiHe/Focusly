/* ============================================================
 * useStats — 数据统计服务（Composition API）
 * ============================================================
 * 职责：
 *   1. 周视图（近 7 天）/ 月视图（近 30 天）统计序列；
 *   2. 数据来源编排：远端 /stat/week、/stat/month 优先，
 *      请求失败（网络层）时降级为本地 sessions 聚合；
 *   3. 聚合规则：按日期求和 studyTime、无记录日期补 0、
 *      日期从旧到新排序（与接口文档统计契约一致）。
 *
 * 设计要点：
 *   - 远端统计是静态 Mock 示例，"本地有真实数据"时远端值
 *     没有参考意义。因此降级判定不依赖网络成败，而是看
 *     "本地 sessions 是否非空"：非空 → 直接本地聚合（真实
 *     数据优先）；为空 → 采纳远端演示数据（首次运行的
 *     种子展示）。这同时天然满足"请求失败时本地聚合"。
 *   - 图表数据是派生视图：依赖 sessions（响应式），
 *     新增专注/打卡后无需任何刷新动作即自动重算。
 * ============================================================ */

import { ref, computed } from 'vue'
import * as dataApi from '../services/api.js'
import { formatLocalDate } from '../utils/date.js'
/* 复用 useClock 的响应式 sessions：专注记账后 chartData
 * 自动重算（图表无需任何刷新动作即联动更新） */
import { useClock } from './useClock.js'

/* -------------------- 模块级单例状态 -------------------- */
const statsView = ref('week')       // 当前统计视图：'week' | 'month'
const remoteData = ref(null)        // 远端统计快照（离线时为 null）
const loading = ref(false)          // 统计加载中标志
const lastReason = ref('')          // 最近一次降级原因（调试用）

/* 视图参数表：天数与对应远端接口 */
const VIEW_DEFS = {
  week: { days: 7, fetch: () => dataApi.fetchWeekStats() },
  month: { days: 30, fetch: () => dataApi.fetchMonthStats() },
}

/* -------------------- 本地聚合 -------------------- */

/* 复用 useClock 的单例 sessions（响应式 ref）：
 * useStats 与 useClock 共享同一份数据，recordSession 推入
 * 新记录时，依赖它的 chartData 自动重算 */
const { sessions } = useClock()

/* 从 sessions 生成长度 days 的统计序列：
 *   - 日期窗口：今天往前 days 天，从旧到新；
 *   - 每日 studyTime = sessions 中 date 匹配记录的 minutes 求和；
 *   - 无记录日期补 0（保证横轴连续，图表不失真）。
 * 返回 [{ date, studyTime }]，结构与 StatisticItem[] 对齐。 */
function aggregateFromSessions(days) {
  /* 预聚合：date → 分钟和（一次遍历建索引，窗口内查询 O(1)）。
   * 读 sessions.value（响应式）：computed 中调用即建立依赖 */
  const sumByDate = {}
  for (const s of sessions.value) {
    const m = Number(s.minutes) || 0
    sumByDate[s.date] = (sumByDate[s.date] || 0) + m
  }
  const list = []
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date()
    d.setDate(d.getDate() - i)
    const dateStr = formatLocalDate(d)
    list.push({ date: dateStr, studyTime: sumByDate[dateStr] || 0 })
  }
  return list
}

/* 本地 sessions 是否为空（决定远端数据是否被采纳）：
 * 经由响应式 sessions 判定，记账后远端演示数据让位于真实数据 */
function hasLocalData() {
  return sessions.value.length > 0
}

/* -------------------- 派生状态 -------------------- */

/* 当前视图的图表数据：
 * 优先级：本地 sessions 非空 → 本地聚合（真实数据）；
 *        否则 → 远端快照（演示数据）；
 *        两者皆无 → 空数组（触发空状态提示）。
 * computed 依赖 statsView / remoteData → 切换视图、
 * 远端返回后自动重算。 */
const chartData = computed(() => {
  if (hasLocalData()) {
    /* 本地有真实专注流水：始终以本地聚合为准 */
    return aggregateFromSessions(VIEW_DEFS[statsView.value].days)
  }
  /* 本地为空：展示远端演示数据（离线时 remoteData 为 null → 空状态） */
  if (Array.isArray(remoteData.value)) {
    return remoteData.value
  }
  return []
})

/* 图表是否有有效数据（需求 11 空状态判定的数据源）：
 * 有一条 studyTime > 0 即视为有效。 */
const hasData = computed(() => chartData.value.some((item) => (Number(item.studyTime) || 0) > 0))

/* -------------------- 加载与切换 -------------------- */

/* 请求序号（C1 响应乱序守卫）：快速切换视图时两个请求并发，
 * 先发起的响应可能后到达——仅"最后发起"的请求允许写回
 * remoteData / 收尾 loading，防止旧响应覆盖新视图的数据。 */
let requestSeq = 0

/* 请求远端统计：按当前视图调用 /stat/week 或 /stat/month。
 * 网络失败不报错——降级路径由 chartData 兜底。 */
async function loadStats() {
  const def = VIEW_DEFS[statsView.value]
  const mySeq = ++requestSeq
  loading.value = true
  try {
    const res = await def.fetch()
    if (mySeq !== requestSeq) return // 已被更新的请求取代：丢弃本响应
    if (res.offline) {
      /* 网络层失败：记录原因，remoteData 置空走本地聚合 */
      remoteData.value = null
      lastReason.value = res.reason || '网络不可用'
    } else if (res.data) {
      remoteData.value = res.data
      lastReason.value = ''
    } else {
      /* 业务失败（code≠200）：同网络失败处理 */
      remoteData.value = null
      lastReason.value = res.reason || '统计接口业务失败'
    }
  } finally {
    /* 仅当前最新请求可收尾 loading（旧请求不提前关闭新请求的加载态） */
    if (mySeq === requestSeq) loading.value = false
  }
}

/* 切换视图：week / month。切换后重新请求远端（另一视图的
 * 接口尚未请求过），图表数据经 computed 自动更新。 */
async function switchView(view) {
  if (view !== 'week' && view !== 'month') return
  if (statsView.value === view) return
  statsView.value = view
  await loadStats()
}

/* -------------------- 组合函数入口 -------------------- */

function useStats() {
  return {
    /* 响应式状态 */
    statsView,   // 'week' | 'month'
    chartData,   // 当前视图图表数据 [{ date, studyTime }]
    hasData,     // 是否有有效数据（空状态判定）
    loading,     // 加载中
    lastReason,  // 最近降级原因（调试）
    /* 操作 */
    loadStats,   // 拉取远端统计（App.vue 挂载时调用）
    switchView,  // 切换周/月视图
  }
}

export { useStats }
