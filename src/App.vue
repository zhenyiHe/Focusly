<script setup>
// ============================================================
// 根组件：编排计时器 + 学习任务 + 每日打卡 + 统计看板
// 职责：四区 UI 接线、专注完成时记账（session 含任务关联）
// ============================================================
import { ref, reactive, computed, onMounted, onBeforeUnmount } from 'vue'
import { useTimer } from './composables/useTimer.js'
import { useTasks } from './composables/useTasks.js'
import { useClock } from './composables/useClock.js'
import { useStats } from './composables/useStats.js'
import { fetchTimerConfig, saveTimerConfig, onNetworkChange } from './services/api.js'
import TaskPanel from './components/TaskPanel.vue'
import ClockPanel from './components/ClockPanel.vue'
import StatsChart from './components/StatsChart.vue'

/* ---------------- 轻量全局提示（toast） ---------------- */
const noticeMsg = ref('')
let noticeTimer = null
/* 临时提示：自动 2.6 秒后消失。
 * 每次调用先清掉旧定时器再设新的——连续 toast 不会被
 * 前一条的旧定时器提前关闭（需求 9）。 */
function notify(msg) {
  noticeMsg.value = msg
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => (noticeMsg.value = ''), 2600)
}

/* ---------------- 网络状态（需求 5/7） ----------------
 * api.js 把"请求成败 / online / offline 事件"统一上报到这里；
 * 仅状态翻转时更新横幅并提示一次——连续失败不重复打扰。 */
const networkOnline = ref(true)
const offNetworkChange = onNetworkChange((online) => {
  if (networkOnline.value === online) return
  networkOnline.value = online
  notify(online ? '网络已恢复，离线操作正在自动同步' : '网络不可用，已切换为本地模式')
})

/* ---------------- 首屏加载状态（需求 1） ----------------
 * 初始化请求期间为 true：主内容区隐藏、显示加载占位，
 * 避免"空数据一闪而过"；finally 兜底，请求异常也不会卡死。 */
const bootLoading = ref(true)

/* 卸载清理：toast 定时器 + 网络订阅（需求 10，防泄漏） */
onBeforeUnmount(() => {
  clearTimeout(noticeTimer)
  offNetworkChange()
})

/* ---------------- 每日打卡模块接入 ----------------
 * session 记账已迁移至 useClock.recordSession：只有"完整跑完"
 * 的专注段才写入（useTimer 的 onComplete 仅在自然到期时触发）。
 * 记账数据结构：{ id, date, minutes, taskId, createTime }，
 * 其中 taskId 来自 useTasks 的当前专注任务。 */
const clock = useClock()
const {
  recentDays,      // 最近 14 天视图（含高亮标记）
  streak,          // 连续打卡天数
  todayStudyTime,  // 今日累计专注分钟数（实时聚合）
  hasClockedToday, // 今日是否已打卡
  today,           // 今日本地日期（心跳驱动，指标卡派生用）
  sessions,        // 专注流水（指标卡派生用，纯只读）
  loading: clockLoading,
  submitting: clockSubmitting,
} = clock

/* ---------------- 统计指标卡（纯展示派生，不改业务逻辑） ----------------
 * 今日番茄数：今日完成的专注段数量（sessions 中 date === today）
 * 累计专注：全部专注流水分钟求和（历史总投入） */
const todayPomodoros = computed(
  () => sessions.value.filter((s) => s.date === today.value).length
)
const totalMinutes = computed(() =>
  sessions.value.reduce((sum, s) => sum + (Number(s.minutes) || 0), 0)
)

/* 打卡事件处理：调用 useClock.punch() 并转为用户提示。
 * 重复打卡 / 业务失败的友好提示由 punch 返回并在此展示。 */
async function handlePunch() {
  const res = await clock.punch()
  if (!res.ok) notify(res.error)
  else notify(`打卡成功！今日专注 ${clock.todayStudyTime.value} 分钟`)
}

/* ---------------- 统计看板模块接入 ----------------
 * 图表数据由 useStats 编排（远端 /stat 优先，本地 sessions
 * 聚合兜底），StatsChart 只经 props 接收数据（哑组件）。 */
const stats = useStats()
const {
  statsView,   // 'week' | 'month'
  chartData,   // [{ date, studyTime }]
  hasData,     // 是否有有效数据（空状态判定）
  loading: statsLoading,
} = stats

/* 图表类型状态（需求 5）：'bar' | 'line' | 'area' | 'pie'。
 * 由 App.vue 持有（纯 UI 偏好，不持久化），StatsChart 经
 * type prop 接收（需求 6），与时间范围 view 正交。 */
const chartType = ref('bar')
function handleSwitchType(t) {
  chartType.value = t
}

/* ---------------- 学习任务模块接入 ---------------- */
const tasks = useTasks()
const { taskList, loading: taskLoading, currentTaskId } = tasks

/* 任务操作事件处理：调用 useTasks 并把结果转为用户提示 */
async function handleTaskAdd(payload) {
  const res = await tasks.addTask(payload.content, payload.description)
  if (!res.ok) notify(res.error)
  return res // 返回结果供 TaskPanel await：成功清草稿 / 失败保留输入
}

async function handleTaskUpdate(payload) {
  const res = await tasks.updateTask(payload.id, payload.content, payload.description)
  if (!res.ok) notify(res.error)
}

async function handleTaskToggle(task) {
  const res = await tasks.toggleTask(task.id)
  if (!res.ok) notify(res.error)
}

async function handleTaskRemove(id) {
  const res = await tasks.removeTask(id)
  if (!res.ok) notify(res.error)
  else {
    /* 被删任务若是当前专注任务，同步清理指向（防悬空） */
    tasks.syncCurrentTaskAfterRemoval(id)
  }
}

/* 清空全部（TaskPanel 弹窗已确认过）：逐条删除 + 提示结果 */
async function handleTaskClearAll() {
  const res = await tasks.clearAllTasks()
  tasks.syncCurrentTaskAfterRemoval('*') // 全清后当前任务必然失效
  notify(`已清空 ${res.removed} 个任务`)
}

/* 设为当前专注任务 */
function handleTaskFocus(task) {
  const res = tasks.setCurrentTask(task.id)
  if (!res.ok) notify(res.error)
  else notify(`已将「${task.content}」设为当前专注任务`)
}

/* ---------------- 计时器接入 ---------------- */
/* 结束弹窗状态：mode = 刚结束的模式，minutes = 本段分钟数 */
const finishInfo = reactive({ mode: 'study', minutes: 0 })
const showFinish = ref(false)

const timer = useTimer({
  /* 段结束回调：专注完成 → 记 session（含当前任务关联）+ 弹窗；休息完成 → 弹窗 */
  onComplete(finishedMode, minutes) {
    finishInfo.mode = finishedMode
    finishInfo.minutes = minutes
    if (finishedMode === 'study') {
      clock.recordSession(minutes, currentTaskId.value)
    }
    showFinish.value = true
  },
})
/* 解构暴露给模板：顶层 ref/computed 在模板中自动解包 */
const { mode, running, remaining, progress, config } = timer

/* MM:SS 倒计时文本：分钟位不封顶两位（最长 180 分钟） */
const mmss = computed(() => {
  const s = Math.max(0, remaining.value)
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
})

/* 表盘状态副标语：计时中 / 已暂停 / 待命中 */
const statusText = computed(() => {
  if (running.value) return '计时中'
  return progress.value > 0 ? '已暂停' : '待命中'
})

/* 初始加载：并行拉取计时配置 / 任务列表 / 打卡记录（Mock 优先 / 本地兜底），
 * 同步装载本地专注流水（今日专注分钟数的数据源）。
 * finally 收尾 bootLoading：即使出现未预期异常，页面也不会
 * 永久卡在加载态（需求 1）。离线提示由网络状态订阅统一负责。 */
onMounted(async () => {
  clock.loadSessions()
  try {
    const [configRes] = await Promise.all([
      fetchTimerConfig(),
      tasks.loadTasks(),
      clock.loadClockList(),
      stats.loadStats(), // 近 7 天统计（Mock 优先 / sessions 聚合兜底）
    ])
    if (configRes.data) timer.applyConfig(configRes.data)
  } finally {
    bootLoading.value = false
  }
})

/* ---------------- 设置弹窗 ----------------
 * configDraft 是编辑草稿：打开弹窗时从生效配置拷贝一份，
 * 校验通过并保存成功后才写回（详见本轮交付说明）。 */
const showSettings = ref(false)
const configDraft = reactive({ studyDuration: 25, restDuration: 5 })
const configError = ref('')
const saving = ref(false)

/* 打开设置：草稿与生效配置同步（未保存的修改随取消丢弃）
 * 注意：config 是 reactive 对象（非 ref），直接访问属性即可 */
function openSettings() {
  configDraft.studyDuration = config.studyDuration
  configDraft.restDuration = config.restDuration
  configError.value = ''
  showSettings.value = true
}

/* 单字段校验：空值 / 非数字 / 负数 / 非整数 / 超范围 分别给出明确提示 */
function validateField(value, min, max, label) {
  if (value === '' || value === null || value === undefined) return `${label}不能为空`
  const n = Number(value)
  if (Number.isNaN(n)) return `${label}必须是数字`
  if (n < 0) return `${label}不能为负数`
  if (!Number.isInteger(n)) return `${label}必须是整数分钟`
  if (n < min) return `${label}不能小于 ${min} 分钟`
  if (n > max) return `${label}不能超过 ${max} 分钟`
  return ''
}

/* 保存配置：校验 → 调 API（Mock 优先/本地兜底）→ 应用并重置计时 */
async function saveSettings() {
  const err =
    validateField(configDraft.studyDuration, 1, 180, '专注时长') ||
    validateField(configDraft.restDuration, 1, 60, '休息时长')
  configError.value = err
  if (err) return

  const payload = {
    studyDuration: Number(configDraft.studyDuration),
    restDuration: Number(configDraft.restDuration),
  }
  saving.value = true
  const res = await saveTimerConfig(payload) // PUT /timer/config（失败自动本地兜底）
  saving.value = false

  timer.applyConfig(payload) // 新配置生效
  timer.reset() // 并重置计时（需求 8）
  showSettings.value = false
  notify(res.offline ? '网络不可用，配置已保存到本地' : '配置已保存')
}

/* ---------------- 结束弹窗 ---------------- */
/* startNext = true：关闭弹窗并立即开始下一段（模式已由计时器切换好） */
function confirmFinish(startNext) {
  showFinish.value = false
  if (startNext) timer.start()
}
</script>

<template>
  <!-- 页面整体容器：Flex 纵向布局 -->
  <div class="app">
    <!-- 头部功能区 -->
    <header class="app-header">
      <h1 class="app-title">番茄时钟</h1>
      <p class="app-subtitle">Focusly · 专注学习打卡工具</p>
    </header>

    <!-- 轻量提示条（保存结果 / 离线状态） -->
    <Transition name="toast">
      <div v-if="noticeMsg" class="toast">{{ noticeMsg }}</div>
    </Transition>

    <!-- 离线提示横幅（需求 5）：远端不可用时常驻可见 -->
    <div v-if="!networkOnline" class="offline-banner" role="status">
      离线模式 · 数据已保存在本地，联网后自动同步
    </div>

    <main class="app-main">
      <!-- 首屏加载占位（需求 1）：初始化请求期间显示，避免空数据闪烁 -->
      <div v-if="bootLoading" class="boot-loading" role="status" aria-live="polite">
        <span class="boot-spinner" aria-hidden="true"></span>
        <p class="boot-text">正在加载数据…</p>
      </div>

      <!-- ===== 双栏行 1：计时器 + 今日进度（需求 2） ===== -->
      <div v-show="!bootLoading" class="row row-timer">
        <!-- ========== 计时区 ========== -->
        <section class="timer-card" :data-mode="mode">
          <!-- 模式切换（分段控件） -->
          <div class="mode-switch">
            <button
              class="mode-btn"
              :class="{ active: mode === 'study' }"
              @click="timer.switchMode('study')"
            >
              专注模式
            </button>
            <button
              class="mode-btn"
              :class="{ active: mode === 'rest' }"
              @click="timer.switchMode('rest')"
            >
              休息模式
            </button>
          </div>

          <!-- 圆形进度表盘：conic-gradient 按 --p 百分比绘制进度弧 -->
          <div class="dial" :style="{ '--p': (progress * 100).toFixed(2) }">
            <div class="dial-center">
              <p class="dial-mode">{{ mode === 'study' ? '专注学习' : '好好休息' }}</p>
              <p class="dial-time">{{ mmss }}</p>
              <p class="dial-status">{{ statusText }}</p>
            </div>
          </div>

          <!-- 操作按钮 -->
          <div class="timer-controls">
            <button class="btn btn-main" @click="running ? timer.pause() : timer.start()">
              {{ running ? '暂停' : '开始' }}
            </button>
            <button class="btn btn-ghost" @click="timer.reset()">重置</button>
            <button class="btn btn-ghost" @click="openSettings">设置</button>
          </div>
        </section>

        <!-- ========== 每日打卡区（作为右栏"今日进度"） ========== -->
        <ClockPanel
          :recent-days="recentDays"
          :streak="streak"
          :today-study-time="todayStudyTime"
          :has-clocked-today="hasClockedToday"
          :loading="clockLoading"
          :submitting="clockSubmitting"
          @punch="handlePunch"
        />
      </div>

      <!-- ========== 学习任务区（组件内部：表单 | 列表 双栏） ========== -->
      <TaskPanel
        v-show="!bootLoading"
        :task-list="taskList"
        :current-task-id="currentTaskId"
        :loading="taskLoading"
        :add-task="handleTaskAdd"
        @toggle="handleTaskToggle"
        @update="handleTaskUpdate"
        @remove="handleTaskRemove"
        @clear-all="handleTaskClearAll"
        @focus="handleTaskFocus"
      />

      <!-- ===== 双栏行 2：统计图表 + 指标卡片（需求 4） ===== -->
      <div v-show="!bootLoading" class="row row-stats">
        <!-- ========== 数据统计区 ========== -->
        <StatsChart
          :data="chartData"
          :view="statsView"
          :type="chartType"
          :has-data="hasData"
          :loading="statsLoading"
          @switch-view="stats.switchView"
          @switch-type="handleSwitchType"
        />

        <!-- ========== 统计指标卡：今日专注 / 番茄数 / 连续打卡 / 累计 ========== -->
        <aside class="metric-col" aria-label="专注指标">
          <div class="metric-card">
            <span class="metric-label">🍅 今日专注</span>
            <span class="metric-value">
              {{ todayStudyTime }}<i>分钟</i>
            </span>
          </div>
          <div class="metric-card">
            <span class="metric-label">⏱ 今日番茄</span>
            <span class="metric-value">
              {{ todayPomodoros }}<i>个</i>
            </span>
          </div>
          <div class="metric-card">
            <span class="metric-label">🔥 连续打卡</span>
            <span class="metric-value">
              {{ streak }}<i>天</i>
            </span>
          </div>
          <div class="metric-card">
            <span class="metric-label">📚 累计专注</span>
            <span class="metric-value">
              {{ totalMinutes }}<i>分钟</i>
            </span>
          </div>
        </aside>
      </div>
    </main>

    <!-- ========== 设置弹窗 ========== -->
    <Transition name="modal">
      <div v-if="showSettings" class="modal-mask" @click.self="showSettings = false">
        <div class="modal-card">
          <h2 class="modal-title">计时设置</h2>
          <label class="field">
            <span class="field-label">专注时长（1 ~ 180 分钟）</span>
            <input
              v-model.number="configDraft.studyDuration"
              type="text"
              inputmode="numeric"
              placeholder="如 25"
            />
          </label>
          <label class="field">
            <span class="field-label">休息时长（1 ~ 60 分钟）</span>
            <input
              v-model.number="configDraft.restDuration"
              type="text"
              inputmode="numeric"
              placeholder="如 5"
            />
          </label>
          <!-- 校验错误提示（红色文字） -->
          <p v-if="configError" class="field-error">{{ configError }}</p>
          <div class="modal-actions">
            <button class="btn btn-ghost" :disabled="saving" @click="showSettings = false">
              取消
            </button>
            <button class="btn btn-main" :disabled="saving" @click="saveSettings">
              {{ saving ? '保存中…' : '保存' }}
            </button>
          </div>
        </div>
      </div>
    </Transition>

    <!-- ========== 计时结束弹窗（自定义组件，替代 alert） ========== -->
    <Transition name="modal">
      <div v-if="showFinish" class="modal-mask">
        <div class="modal-card finish-card" :data-mode="finishInfo.mode">
          <h2 class="modal-title">
            {{ finishInfo.mode === 'study' ? '专注完成' : '休息结束' }}
          </h2>
          <p class="finish-desc">
            {{
              finishInfo.mode === 'study'
                ? `本轮专注 ${finishInfo.minutes} 分钟，已记录学习时长，休息一下吧！`
                : '休息完毕，准备好开始下一轮专注了吗？'
            }}
          </p>
          <div class="modal-actions">
            <button class="btn btn-ghost" @click="confirmFinish(false)">稍后再说</button>
            <button class="btn btn-main" @click="confirmFinish(true)">
              {{ finishInfo.mode === 'study' ? '开始休息' : '开始专注' }}
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
/* ===== 首屏加载占位（需求 1） ===== */
.boot-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 72px 0;
  color: var(--color-text-sub);
  font-size: 14px;
}
.boot-text {
  margin: 0;
}
/* 纯 CSS 旋转指示器：零图片资源；reduced-motion 下由全局规则压平 */
.boot-spinner {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 3px solid var(--color-track);
  border-top-color: var(--color-primary);
  animation: boot-spin 0.8s linear infinite;
}
@keyframes boot-spin {
  to {
    transform: rotate(360deg);
  }
}

/* ===== 离线提示横幅（需求 5）：浅琥珀色警示，不抢主视觉 ===== */
.offline-banner {
  text-align: center;
  font-size: 13px;
  color: var(--color-warn);
  background: var(--color-warn-light);
  border: 1px solid rgba(161, 98, 7, 0.22);
  border-radius: var(--radius-md);
  padding: 8px 14px;
}

/* ===== 双栏行布局 ===== */
/* 行 1：计时器 + 今日进度 —— 计时器略宽（表盘是视觉主体） */
.row-timer {
  grid-template-columns: 1.15fr 1fr;
}
/* 行 2：统计图表 + 指标卡 —— 图表为主，指标卡固定窄栏纵排 */
.row-stats {
  grid-template-columns: 1fr 230px;
}

/* ===== 统计指标卡（需求 4）：右栏纵排四张小卡 ===== */
.metric-col {
  display: flex;
  flex-direction: column;
  gap: var(--gap-card);
}
.metric-card {
  flex: 1; /* 等分高度，与左栏图表底边对齐 */
  background: var(--color-card);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-card);
  padding: 14px 18px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
}
.metric-label {
  font-size: 12px;
  color: var(--color-text-sub);
}
.metric-value {
  font-size: 24px;
  font-weight: 700;
  color: var(--color-text);
  font-variant-numeric: tabular-nums; /* 等宽数字，数值变化不抖动 */
  line-height: 1.3;
}
.metric-value i {
  font-style: normal;
  font-size: 12px;
  font-weight: 400;
  color: var(--color-text-sub);
  margin-left: 4px;
}

/* ===== 计时卡片：模式色变量按 data-mode 切换（不同而统一的配色） ===== */
.timer-card {
  --mode-color: var(--color-primary);
  background: var(--color-card);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-card);
  padding: 28px 20px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center; /* 双栏行内垂直居中，与右栏等高对齐 */
  gap: 22px;
}
/* 休息模式：主色切换为清新绿（同一饱和度/明度体系，保持风格统一） */
.timer-card[data-mode='rest'] {
  --mode-color: var(--color-rest);
}

/* ===== 模式切换（分段控件） ===== */
.mode-switch {
  display: flex;
  background: #eef1f7;
  border-radius: 999px;
  padding: 4px;
}
.mode-btn {
  border: none;
  background: transparent;
  padding: 8px 22px;
  min-height: 44px; /* 触摸目标 ≥ 44px（含平板触屏区间） */
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  font-size: 14px;
  color: var(--color-text-sub);
  cursor: pointer;
  transition: color 0.2s, background 0.2s, box-shadow 0.2s;
}
.mode-btn:hover {
  color: var(--color-text);
}
.mode-btn.active {
  background: var(--color-card);
  color: var(--mode-color);
  font-weight: 600;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
}

/* ===== 圆形表盘：conic-gradient 进度环 =====
 * --p 为进度百分比（0~100），由模板内联绑定实时更新；
 * 内圈用 ::before 遮盖出环形轨道效果。 */
.dial {
  --p: 0;
  position: relative;
  width: min(260px, 68vw); /* 移动端防溢出：取视口 68% 与 260px 的较小值 */
  aspect-ratio: 1;
  border-radius: 50%;
  background: conic-gradient(var(--mode-color) calc(var(--p) * 1%), #e6ebf5 0);
  display: grid;
  place-items: center;
}
/* 内圈白色圆盘：留出 13px 进度环 */
.dial::before {
  content: '';
  position: absolute;
  inset: 13px;
  border-radius: 50%;
  background: var(--color-card);
  box-shadow: inset 0 2px 8px rgba(46, 63, 87, 0.05);
}
.dial-center {
  position: relative;
  z-index: 1; /* 置于 ::before 之上 */
  text-align: center;
}
.dial-mode {
  font-size: 13px;
  color: var(--mode-color);
  letter-spacing: 1px;
}
.dial-time {
  /* clamp 随视口缩放；tabular-nums 等宽数字防抖动 */
  font-size: clamp(40px, 12vw, 56px);
  font-weight: 700;
  color: var(--color-text);
  font-variant-numeric: tabular-nums;
  line-height: 1.15;
}
.dial-status {
  font-size: 12px;
  color: var(--color-text-sub);
}

/* ===== 操作按钮（hover 悬浮 + 按压缩放反馈） ===== */
.timer-controls {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  justify-content: center;
}
.btn {
  border: none;
  border-radius: 10px;
  padding: 11px 26px;
  font-size: 15px;
  min-height: 44px; /* 触摸目标 ≥ 44px：基础样式全断点生效 */
  cursor: pointer;
  transition: transform 0.15s ease, box-shadow 0.15s ease, opacity 0.15s;
}
.btn:hover {
  transform: translateY(-1px);
  box-shadow: 0 4px 12px rgba(46, 63, 87, 0.14);
}
.btn:active {
  transform: translateY(0) scale(0.96);
}
.btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
  transform: none;
  box-shadow: none;
}
/* 主按钮：颜色跟随当前模式色（弹窗场景回退主蓝） */
.btn-main {
  background: var(--mode-color, var(--color-primary));
  color: #fff;
  min-width: 96px;
}
.btn-ghost {
  background: var(--color-card);
  color: var(--color-text);
  border: 1px solid #dfe5ee;
}

/* ===== 弹窗（遮罩 + 卡片 + 过渡动画） ===== */
.modal-mask {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.45);
  display: grid;
  place-items: center;
  padding: 16px;
  z-index: 50;
}
.modal-card {
  background: var(--color-card);
  border-radius: 16px;
  padding: 24px;
  width: min(360px, 100%);
  box-shadow: 0 12px 40px rgba(15, 23, 42, 0.18);
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.modal-title {
  font-size: 18px;
  color: var(--color-text);
}
/* 结束弹窗按钮色指向"下一段"的模式色：study 结束 → 开始休息（绿） */
.finish-card[data-mode='study'] {
  --mode-color: var(--color-rest);
}
.finish-card[data-mode='rest'] {
  --mode-color: var(--color-primary);
}
.finish-desc {
  font-size: 14px;
  color: var(--color-text-sub);
  line-height: 1.7;
}

/* ===== 设置表单 ===== */
.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.field-label {
  font-size: 13px;
  color: var(--color-text-sub);
}
.field input {
  border: 1px solid #dfe5ee;
  border-radius: 8px;
  padding: 10px 12px;
  font-size: 15px;
  outline: none;
  width: 100%;
  transition: border-color 0.2s;
}
.field input:focus {
  border-color: var(--color-primary);
}
.field-error {
  color: #e5484d;
  font-size: 13px;
  margin: 0;
}
.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 4px;
}

/* ===== 提示条（toast） ===== */
.toast {
  position: fixed;
  top: 18px;
  left: 50%;
  transform: translateX(-50%);
  background: rgba(28, 36, 52, 0.92);
  color: #fff;
  font-size: 13px;
  padding: 9px 18px;
  border-radius: var(--radius-full);
  z-index: 60;
  box-shadow: 0 6px 18px rgba(15, 23, 42, 0.25);
  /* 长提示允许换行（防横向溢出），限制最大宽度 */
  max-width: min(88vw, 480px);
  white-space: normal;
  word-break: break-all;
  text-align: center;
}

/* ===== 弹窗/toast 过渡动画 ===== */
.modal-enter-active,
.modal-leave-active {
  transition: opacity 0.22s ease;
}
.modal-enter-active .modal-card,
.modal-leave-active .modal-card {
  transition: transform 0.22s ease;
}
.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}
.modal-enter-from .modal-card,
.modal-leave-to .modal-card {
  transform: scale(0.94);
}
.toast-enter-active,
.toast-leave-active {
  transition: opacity 0.25s, transform 0.25s;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translate(-50%, -8px);
}

/* ===== 响应式断点 ===== */
/* ---- 平板（≤ 850px）：统计行收为单列，指标卡改为 2×2 横排 ---- */
@media (max-width: 850px) {
  .row-stats {
    grid-template-columns: 1fr; /* 图表全宽在上 */
  }
  /* 指标卡改横排网格：2 列两行（平板纵向空间充裕） */
  .metric-col {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
  }
}

/* ---- 手机（≤ 640px）：全部双栏行收为单列（需求 6）；
 * 按钮触摸高度已由基础样式统一保证 44px，此处不再重复 ---- */
@media (max-width: 640px) {
  .row-timer {
    grid-template-columns: 1fr;
  }
  .timer-card {
    padding: 22px 14px;
  }
  .modal-card {
    padding: 20px;
  }
  .metric-value {
    font-size: 20px;
  }
}
</style>
