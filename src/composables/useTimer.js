/* ============================================================
 * useTimer — 番茄专注计时状态机（Composition API）
 * ============================================================
 * 核心设计：时间锚定（Timestamp Anchoring）
 *   倒计时的时间依据不是"定时器触发了多少次"，而是开始/恢复
 *   那一刻记录的绝对截止时间戳 deadline。每次刷新用
 *   deadline - Date.now() 反推真实剩余秒数：
 *
 *     remaining = Math.ceil((deadline - Date.now()) / 1000)
 *
 *   setInterval(250ms) 只负责"采样刷新显示"，不负责计时本身。
 *   即使定时器被浏览器节流（后台标签页最低可至 1 次/分钟）、
 *   跳帧、延迟，恢复后的第一次刷新立即追平真实时间——
 *   时间真相在 deadline，不在定时器。
 *
 * 为什么刷新频率设为 250ms，显示仍按秒变化？
 *   1. 显示值本质是连续时间的一维投影：display 取
 *      ceil(毫秒/1000)，只有在跨越整秒边界时才会变化，
 *      与采样频率无关——采样再快，一秒内也只变一次；
 *   2. 不用 1000ms：定时器回调需经事件循环排队，实际间隔
 *      恒大于设定值，秒切换会平均迟到数百毫秒；后台节流时
 *      直接停摆，回来瞬间跳变多秒，观感像"卡了"；
 *   3. 250ms 过采样的意义：把"秒跳变"的最大视觉延迟压缩到
 *      1/4 秒以内，人眼无感；这是"显示及时性"与"CPU 开销"
 *      的平衡点（更高频如 rAF/16ms 对秒级显示是纯浪费）；
 *   4. 后台被深度节流也没关系：deadline 未变，回前台第一次
 *      tick 反推出的 remaining 立即正确，天然免疫漂移。
 *
 * 状态机：
 *   idle(running=false) --start--> running --到期--> finish
 *        ^                  |                        |
 *        |                pause                        |
 *        +----reset--------+----reset（finish 后自动切模式）
 *   finish 语义：回调 onComplete(刚结束的模式)，然后切换
 *   study<->rest 并恢复新模式满时长，但不自动开始（需求 4/5）。
 * ============================================================ */

import { ref, reactive, computed, getCurrentScope, onScopeDispose } from 'vue'

/* -------------------- 常量 -------------------- */

/* tick 采样间隔（毫秒），设计依据见文件头注释 */
const TICK_INTERVAL = 250

/* 模式常量：study = 专注学习，rest = 休息 */
const STUDY = 'study'
const REST = 'rest'

/* 时长合法范围（与接口文档字段规则一致）：
   studyDuration 1~180 分钟，restDuration 1~60 分钟 */
const DURATION_RULES = {
  [STUDY]: { min: 1, max: 180, fallback: 25 },
  [REST]: { min: 1, max: 60, fallback: 5 },
}

/* -------------------- 模块级单例状态 --------------------
 * 设计原因：整个应用只有一个计时器实例。state 定义在模块
 * 作用域，保证多处调用 useTimer() 拿到同一份状态（根组件、
 * 表盘组件共享），避免状态分叉；非 Vue 环境直接导入也不初始化
 * 多套定时器。
 * ------------------------------------------------------- */
const mode = ref(STUDY)            // 当前模式：study / rest
const running = ref(false)         // 是否计时中
const remaining = ref(25 * 60)     // 剩余秒数（逻辑与显示的唯一出口）
const segmentTotal = ref(25 * 60)  // 本段总时长（progress 的分母）
const config = reactive({          // 计时配置（供 UI 双向绑定）
  studyDuration: 25,
  restDuration: 5,
})

/* 非响应式内部变量：deadline 与 tickerId 不参与渲染，
 * 用普通变量避免响应式追踪开销 */
let deadline = 0     // 绝对截止时间戳（时间锚点）
let tickerId = null  // setInterval 句柄（单例句柄是防叠加的关键）

/* 完成回调集合：Set 天然去重，同一回调重复注册只生效一次 */
const completeCallbacks = new Set()

/* -------------------- 内部工具 -------------------- */

/* 取指定模式的配置时长（秒）；非法配置回退默认值 */
function durationOf(targetMode) {
  const rule = DURATION_RULES[targetMode]
  const minutes =
    targetMode === STUDY ? config.studyDuration : config.restDuration
  /* clamp 到合法范围并取整：容错由本模块统一兜底，
   * 上层（UI 表单校验）负责给出用户提示 */
  const value = Number(minutes)
  if (!Number.isFinite(value)) return rule.fallback * 60
  const clamped = Math.min(rule.max, Math.max(rule.min, Math.round(value)))
  return clamped * 60
}

/* 秒数 → "HH:MM:SS" 表盘显示格式（需求：时分秒实时展示） */
function formatDisplay(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return [h, m, sec]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}

/* -------------------- 派生状态 -------------------- */

/* 完成进度 0~1：分母用"本段开始时的总时长"而非实时配置，
 * 保证运行中修改配置不会导致进度环跳变 */
const progress = computed(() => {
  if (segmentTotal.value <= 0) return 0
  const ratio = (segmentTotal.value - remaining.value) / segmentTotal.value
  /* 边界裁剪：防止暂停瞬间取整产生的微小越界（如 1.0001） */
  return Math.min(1, Math.max(0, ratio))
})

/* 表盘显示文本 */
const display = computed(() => formatDisplay(remaining.value))

/* -------------------- 核心方法 --------------------
 * 用户点名的五个方法：start / pause / reset / tick / stopTicker
 * 逐个设计说明见各方法注释。
 * -------------------------------------------------- */

/* stopTicker：停掉采样定时器（唯一清理出口）
 *
 * 设计原因：
 *   1. "唯一出口"是防叠加的根基——启动前、暂停、重置、结束、
 *      作用域销毁全部走这里清理，任何路径都不会遗漏；
 *   2. clearInterval 前判空 + 清理后置 null：句柄回到已知
 *      初态，start 便能用"tickerId 是否为 null"做幂等判断；
 *   3. 只停定时器、不动 remaining / running：职责单一，
 *      调用方自行决定停表后状态如何迁移。
 */
function stopTicker() {
  if (tickerId !== null) {
    clearInterval(tickerId)
    tickerId = null
  }
}

/* tick：采样刷新（setInterval 的回调，只做两件事）
 *
 * 设计原因：
 *   1. 反推剩余：remaining = ceil((deadline - now) / 1000)。
 *      用 ceil 而非 round：ceil 在 deadline 时刻恰好归零，
 *      全程显示"满时长 → 0"严格递减不跳变；round 会在
 *      最后 0.5 秒提前显示 0；
 *   2. 到期判定：diffMs <= 0 立即 finish。注意判定依据是
 *      绝对时间而非"remaining 减到 0"，即使本轮回调被节流
 *      迟到数秒，判定依然精确；
 *   3. 本函数不持有任何"每秒减 1"的计数逻辑——它只是观察者，
 *      就算被调用一万次，算出的剩余时间也一样（幂等）。
 */
function tick() {
  const diffMs = deadline - Date.now()
  if (diffMs <= 0) {
    finish()
    return
  }
  remaining.value = Math.ceil(diffMs / 1000)
}

/* start：开始 / 从暂停点恢复
 *
 * 设计原因：
 *   1. 防叠加双保险：入口处 running 检查挡住重复调用；
 *      启动前再执行一次 stopTicker 兜底，保证任何异常路径
 *      残留的旧定时器被清掉——两道闸缺一不可，只靠 running
 *      标志无法防御"状态与句柄不同步"的历史脏状态；
 *   2. deadline 重算 = now + remaining：暂停恢复时 remaining
 *      是暂停瞬间的精确快照，因此恢复不会偷时间也不会送时间；
 *   3. 满时长启动与暂停恢复是同一条代码路径，无需区分。
 */
function start() {
  /* 已在运行：幂等忽略（连点"开始"不会加速计时） */
  if (running.value) return
  /* 无可计时间（配置为 0 的保护）：不启动 */
  if (remaining.value <= 0) return
  /* 保险清理：确保任何情况下都只有一个定时器在跑 */
  stopTicker()
  /* 锚定绝对截止时刻 —— 全模块的时间真相来源 */
  deadline = Date.now() + remaining.value * 1000
  tickerId = setInterval(tick, TICK_INTERVAL)
  running.value = true
}

/* pause：暂停（冻结在按下瞬间的精确剩余）
 *
 * 设计原因：
 *   1. 先读后停：暂停瞬间先反推一次 remaining 再停表。
 *      若只是停掉定时器，remaining 会停留在最后一次 tick
 *      （最旧 250ms 前）的值，长期反复暂停会累积误差；
 *   2. 暂停瞬间恰好到期（diffMs <= 0）也按 finish 处理，
 *      保证"到期必回调 onComplete"语义无死角；
 *   3. deadline 作废（下次 start 会重算），不保留脏锚点。
 */
function pause() {
  if (!running.value) return
  const diffMs = deadline - Date.now()
  stopTicker()
  running.value = false
  if (diffMs <= 0) {
    finish() // 边界：暂停瞬间恰好到期
  } else {
    remaining.value = Math.ceil(diffMs / 1000)
  }
}

/* reset：重置当前模式到满时长
 *
 * 设计原因：
 *   1. stopTicker + running=false + remaining=满时长，
 *      回到"待命"初态；对 idle / running / paused 状态调用
 *      均安全（幂等）；
 *   2. segmentTotal 同步刷新：progress 分母回到本段满值；
 *   3. 不切换模式：重置只影响"当前这一段"。
 */
function reset() {
  stopTicker()
  running.value = false
  remaining.value = durationOf(mode.value)
  segmentTotal.value = remaining.value
}

/* finish：本段到期处理（内部方法，由 tick / pause 触发）
 *
 * 流程设计（对应需求 4/5/6）：
 *   1. 停表并置 idle；
 *   2. 回调 onComplete(刚结束的模式)——回调在状态迁移完成
 *      后触发，回调内部若调用 reset/start 等方法也安全；
 *      try-catch 包裹防止单个回调异常炸掉后续流程；
 *   3. 切换模式（study→rest / rest→study）并恢复新模式
 *      满时长，但不自动 start——"结束后提醒进入下一阶段"
 *      的自动续跑交给上层决策（需求明确不自动开始）。
 */
function finish() {
  stopTicker()
  running.value = false
  remaining.value = 0 // 短暂归零，同步代码内立即被覆盖，UI 不会渲染出 0
  const finishedMode = mode.value
  /* 本段实际完成的分钟数：必须在覆盖 segmentTotal 之前取值。
   * 运行中修改配置不打断本段（applyConfig 仅在非运行时改剩余），
   * 因此 segmentTotal 就是本段真实满时长，记账精确无歧义。 */
  const completedMinutes = Math.round(segmentTotal.value / 60)
  /* 切换到对立模式并待命 */
  mode.value = finishedMode === STUDY ? REST : STUDY
  remaining.value = durationOf(mode.value)
  segmentTotal.value = remaining.value
  /* 通知订阅方：专注/休息完成（如打卡累计、提示弹层）。
   * 第二参数为本段完成分钟数，供上层生成 session 记录。 */
  completeCallbacks.forEach((cb) => {
    try {
      cb(finishedMode, completedMinutes)
    } catch (err) {
      console.error('[useTimer] onComplete 回调执行出错：', err)
    }
  })
}

/* -------------------- 对外扩展方法 -------------------- */

/* switchMode：手动切换模式（切换后停止计时并恢复该模式满时长）
 *
 * 设计原因：手动切换语义上等于"放弃当前段、进入新段"，
 * 因此切换 = 设定 mode + reset，不保留上一段的剩余时间。
 */
function switchMode(target) {
  if (target !== STUDY && target !== REST) return
  mode.value = target
  reset()
}

/* applyConfig：应用新配置（供"保存时长设置"调用）
 *
 * 设计原因：
 *   1. clamp 容错在 durationOf 内完成，此处只更新配置源；
 *   2. 仅在未运行时把新时长反映到当前段（改配置通常意味着
 *      "按新设置重新开始"）；运行中不打断本段——正在专注的
 *      人不应被设置变更强制清零，新配置在本段结束/重置后
 *      自然生效。
 */
function applyConfig(next = {}) {
  if (next.studyDuration !== undefined) {
    config.studyDuration = Number(next.studyDuration)
  }
  if (next.restDuration !== undefined) {
    config.restDuration = Number(next.restDuration)
  }
  if (!running.value) {
    remaining.value = durationOf(mode.value)
    segmentTotal.value = remaining.value
  }
}

/* -------------------- 组合函数入口 -------------------- */

/* useTimer：返回计时器的响应式状态与操作方法
 *
 * @param {Object} [options]
 * @param {Function} [options.onComplete] 段结束回调，
 *   参数一为刚结束的模式（'study' | 'rest'），
 *   参数二为本段完成的分钟数（整数）；Set 存储，
 *   重复传入同一函数只注册一次。
 */
function useTimer(options = {}) {
  const cb = options.onComplete
  if (typeof cb === 'function') {
    completeCallbacks.add(cb)
  }

  /* 组件卸载 / 作用域销毁时的清理：
   * 1. 停掉定时器：防止组件销毁后定时器仍在后台空转
   *    （内存泄漏 + 幽灵回调）；
   * 2. 移除本作用域注册的 onComplete 回调：回调存在模块级
   *    Set 中，不随组件销毁而消失——开发期 HMR 重挂载或
   *    组件卸载再挂载时，旧回调会残留并重复触发（如专注
   *    时长被重复累计），必须一并清理。
   * getCurrentScope 判断保证在非组件上下文（如单元测试）
   * 调用时不会警告。 */
  if (getCurrentScope()) {
    onScopeDispose(() => {
      if (typeof cb === 'function') {
        completeCallbacks.delete(cb)
      }
      stopTicker()
    })
  }

  return {
    /* 响应式状态 */
    mode, // 当前模式 'study' | 'rest'
    running, // 是否计时中
    remaining, // 剩余秒数（数字）
    progress, // 完成进度 0~1
    display, // 表盘文本 "HH:MM:SS"
    config, // 配置对象（studyDuration / restDuration，分钟）
    /* 操作方法 */
    start,
    pause,
    reset,
    switchMode,
    applyConfig,
  }
}

export { useTimer }
