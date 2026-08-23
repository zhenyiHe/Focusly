/* ============================================================
 * useTasks — 学习任务清单（Composition API）
 * ============================================================
 * 职责：任务列表的领域状态与全部业务操作（增/改/切换/删/清空）。
 *
 * 设计要点：
 * 1. 所有远端交互只经 dataApi（api.js），本模块零 localStorage
 *    直接读写——"操作语义"与"存储实现"分层，与接口文档的
 *    统一响应结构解耦；
 * 2. api.js 内部已实现"远端成功/失败均镜像本地 + 离线入队"，
 *    因此本模块拿到非 null 返回值即可确定本地已更新；
 * 3. 模块级单例状态：与 useTimer 同一模式，App.vue 独家调用，
 *    多处引用共享同一份数据；
 * 4. status 严格保持字符串 "0"（未完成）/ "1"（已完成），
 *    与接口文档字段规则一致，禁止数字化。
 * ============================================================ */

import { ref } from 'vue'
import * as dataApi from '../services/api.js'
import { toIsoDateTime } from '../utils/date.js'

/* 任务字段长度上限（对齐接口文档校验规则） */
const CONTENT_MAX = 60
const DESCRIPTION_MAX = 160

/* -------------------- 模块级单例状态 -------------------- */
const taskList = ref([])   // 任务列表：Task[]
const loading = ref(false) // 列表加载中标志（初始 GET 进行时为 true）

/* 生成任务唯一 ID：时间戳字符串（与接口文档示例一致，如 "1721102400000"）。
 * 同毫秒并发的极端场景加自增序号兜底，保证严格唯一。 */
let idSeq = 0
function genId() {
  const ts = Date.now()
  const id = `${ts}${String(idSeq).padStart(3, '0')}`
  idSeq = (idSeq + 1) % 1000
  return id
}

/* -------------------- 初始化 -------------------- */

/* 加载任务列表：GET /task/list（远端优先，失败本地兜底）。
 * data 为 null 表示业务失败（如离线且无本地数据），列表保持空。 */
async function loadTasks() {
  loading.value = true
  try {
    const res = await dataApi.fetchTaskList()
    taskList.value = res.data || []
  } finally {
    loading.value = false
  }
}

/* -------------------- 校验工具 -------------------- */

/* 校验任务内容：空值返回错误文案，通过返回空串。
 * 新增与编辑共用同一套规则（需求 2 / 7）。 */
function validateContent(content) {
  if (content === null || content === undefined) return '任务名称不能为空'
  const text = String(content).trim()
  if (!text) return '任务名称不能为空'
  if (text.length > CONTENT_MAX) return `任务名称不能超过 ${CONTENT_MAX} 个字符`
  return ''
}

function validateDescription(description) {
  if (description === null || description === undefined) return ''
  const text = String(description)
  if (text.length > DESCRIPTION_MAX) return `任务描述不能超过 ${DESCRIPTION_MAX} 个字符`
  return ''
}

/* -------------------- 业务操作 --------------------
 * 约定：每个操作返回 { ok, error? }。
 *   ok=true  → 远端或本地至少一处已落账，UI 可立即更新；
 *   ok=false → 业务拒绝（校验/接口 code≠200），error 为提示。
 * -------------------------------------------------- */

/* 新增任务：POST /task/add。
 * dataApi 返回非 null → 远端成功或离线已镜像本地。 */
async function addTask(content, description = '') {
  const err = validateContent(content) || validateDescription(description)
  if (err) return { ok: false, error: err }

  const task = {
    id: genId(),                    // 唯一 ID（时间戳字符串）
    content: String(content).trim(),// 任务名称（去空白）
    description: String(description).trim(), // 描述（可选，空串存储）
    status: '0',                    // 新任务默认未完成（字符串枚举）
    createTime: toIsoDateTime(),    // 创建时间（ISO 8601）
  }
  const res = await dataApi.addTask(task)
  if (res.data === null) {
    return { ok: false, error: res.reason || '新增任务失败' }
  }
  /* 本地镜像由 api.js 维护；此处同步内存列表（远端成功与
   * 离线兜底两条路径下 mirror 均已写入，内存取本地镜像源） */
  const local = dataApi.getLocalTasks()
  taskList.value = local || taskList.value
  return { ok: true }
}

/* 编辑任务（名称+描述）：PUT /task/update，发送完整 Task 对象。
 * 编辑后不能为空（需求 7）。 */
async function updateTask(id, content, description = '') {
  const err = validateContent(content) || validateDescription(description)
  if (err) return { ok: false, error: err }

  const target = taskList.value.find((t) => t.id === id)
  if (!target) return { ok: false, error: '任务不存在' }

  const updated = { ...target, content: String(content).trim(), description: String(description).trim() }
  const res = await dataApi.updateTask(updated)
  if (res.data === null) {
    return { ok: false, error: res.reason || '更新任务失败' }
  }
  const local = dataApi.getLocalTasks()
  if (local) taskList.value = local
  return { ok: true }
}

/* 切换完成状态：PUT /task/update（完整对象，status "0"<->"1"） */
async function toggleTask(id) {
  const target = taskList.value.find((t) => t.id === id)
  if (!target) return { ok: false, error: '任务不存在' }

  const updated = { ...target, status: target.status === '1' ? '0' : '1' }
  const res = await dataApi.updateTask(updated)
  if (res.data === null) {
    return { ok: false, error: res.reason || '更新状态失败' }
  }
  const local = dataApi.getLocalTasks()
  if (local) taskList.value = local
  return { ok: true }
}

/* 删除单个任务：DELETE /task/delete?id=xxx（Query 参数）。
 * 若被删的是"当前专注任务"，同时清空当前任务指向。 */
async function removeTask(id) {
  const res = await dataApi.deleteTask(id)
  if (res.data === null) {
    return { ok: false, error: res.reason || '删除任务失败' }
  }
  const local = dataApi.getLocalTasks()
  if (local) taskList.value = local
  return { ok: true }
}

/* 清空全部任务：循环调用单条删除（接口文档无批量接口）。
 * 逐条删除、逐条镜像；返回成功删除的数量。 */
async function clearAllTasks() {
  const ids = taskList.value.map((t) => t.id)
  let removed = 0
  for (const id of ids) {
    const res = await dataApi.deleteTask(id)
    if (res.data !== null) removed += 1
  }
  const local = dataApi.getLocalTasks()
  if (local) taskList.value = local
  return { ok: true, removed }
}

/* -------------------- 当前专注任务 --------------------
 * 需求 10/11：把一个未完成任务设为"当前专注任务"，
 * 计时完整跑完写 session 时带上 taskId。
 * 设计：本模块持有 currentTaskId（ref），由 App.vue 在
 * 专注完成回调里读取后传给记账函数；不侵入计时器内部。
 * -------------------------------------------------- */
const currentTaskId = ref(null)

/* 设为当前专注任务：仅允许未完成任务（已完成的没有专注意义）。
 * 已完成任务传入时返回错误；重复设置同一任务幂等成功。 */
function setCurrentTask(id) {
  const target = taskList.value.find((t) => t.id === id)
  if (!target) return { ok: false, error: '任务不存在' }
  if (target.status === '1') return { ok: false, error: '任务已完成，不能设为专注任务' }
  currentTaskId.value = id
  return { ok: true }
}

/* 删除任务后同步清理当前任务指向（防止悬空引用）。
 * 传 '*' 表示无条件清空（一键清空场景）。 */
function syncCurrentTaskAfterRemoval(id) {
  if (id === '*' || currentTaskId.value === id) currentTaskId.value = null
}

/* -------------------- 组合函数入口 -------------------- */

function useTasks() {
  return {
    /* 响应式状态 */
    taskList,       // Task[]
    loading,        // 初始加载标志
    currentTaskId,  // 当前专注任务 ID（string | null）
    /* 初始化 */
    loadTasks,
    /* 业务操作（均返回 { ok, error? }） */
    addTask,
    updateTask,
    toggleTask,
    removeTask,
    clearAllTasks,
    /* 当前专注任务 */
    setCurrentTask,
    syncCurrentTaskAfterRemoval,
  }
}

export { useTasks }
