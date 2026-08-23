<script setup>
// ============================================================
// TaskPanel — 学习任务清单（展示组件：哑组件）
// 职责：渲染任务列表 + 上报用户操作，不持有业务状态、
// 不调用接口——所有数据经 props 下发，操作经 emit 上报
// （新增提交为异步函数 prop，组件可感知提交结果），
// 由 App.vue 统一驱动 useTasks。
// ============================================================
import { ref, reactive } from 'vue'

const props = defineProps({
  /* 任务列表：Task[]（含 id/content/description/status/createTime） */
  taskList: { type: Array, default: () => [] },
  /* 当前专注任务 ID：用于列表内高亮标识 */
  currentTaskId: { type: String, default: null },
  /* 列表加载中标志 */
  loading: { type: Boolean, default: false },
  /* 新增任务提交函数（异步，返回 { ok, error? }）：
   * 用函数 prop 替代事件上报——组件可 await 提交结果，实现
   * "在途禁用防重复提交 + 失败保留草稿"（其余操作仍走 emit） */
  addTask: { type: Function, default: null },
})

/* 操作上报（App.vue 监听并调用 useTasks 对应方法） */
const emit = defineEmits([
  'toggle',     // toggle(task)
  'update',     // update({ id, content, description })
  'remove',     // remove(id)
  'clear-all',  // clear-all()（App.vue 先确认再执行）
  'focus',      // focus(task) 把任务设为当前专注任务
])

/* ---------------- 新增表单（组件私有草稿态） ---------------- */
const draft = reactive({ content: '', description: '' })
const addSubmitting = ref(false) // 新增提交中标志（在途禁用防连击）

/* 提交新增：await 父级提交函数——成功才清空草稿，失败保留
 * 用户输入（错误提示由上层 toast 统一展示）。
 * 空名称同样照常提交，由上层校验给出同一套文案。 */
async function submitAdd() {
  if (addSubmitting.value || !props.addTask) return
  const content = draft.content.trim()
  const description = draft.description.trim()
  addSubmitting.value = true
  try {
    const res = await props.addTask({ content, description })
    if (!res || res.ok) {
      /* 成功：清空输入框，便于连续录入 */
      draft.content = ''
      draft.description = ''
    }
  } finally {
    addSubmitting.value = false
  }
}

/* ---------------- 编辑状态（同一时间只编辑一条） ---------------- */
const editing = reactive({
  id: null,          // 正在编辑的任务 id（null = 无编辑态）
  content: '',
  description: '',
})

/* 进入编辑：把任务内容拷入编辑草稿 */
function startEdit(task) {
  editing.id = task.id
  editing.content = task.content
  editing.description = task.description || ''
}

/* 取消编辑：丢弃草稿（不校验、不发请求） */
function cancelEdit() {
  editing.id = null
}

/* 保存编辑：空内容仍发 emit，由上层校验提示（保证错误文案一致） */
function submitEdit() {
  emit('update', {
    id: editing.id,
    content: editing.content.trim(),
    description: editing.description.trim(),
  })
  /* 成功与否由 App.vue 决定：失败时保持编辑态由上层控制，
   * 此处先关闭——校验失败的错误信息经 toast 展示 */
  editing.id = null
}

/* 清空全部：先弹出确认（需求 9），确认后才 emit */
const showClearConfirm = defineModel('showClearConfirm', { type: Boolean, default: false })
function askClearAll() {
  showClearConfirm.value = true
}
</script>

<template>
  <section class="task-card">
    <!-- 区块标题 -->
    <header class="panel-head">
      <h2 class="panel-title">学习任务</h2>
      <!-- 一键清空（有任务时才显示） -->
      <button v-if="taskList.length" class="link-danger" @click="askClearAll">
        清空全部
      </button>
    </header>

    <!-- 内部双栏（需求 3）：左表单 | 右列表，窄屏自动堆叠 -->
    <div class="task-layout">
      <!-- 左栏：新增表单（名称必填 + 描述选填） -->
      <form class="task-form" @submit.prevent="submitAdd">
        <input
          v-model="draft.content"
          class="task-input"
          type="text"
          placeholder="要专注完成的学习任务…"
          maxlength="60"
        />
        <input
          v-model="draft.description"
          class="task-input desc"
          type="text"
          placeholder="简要描述（可选）"
          maxlength="160"
        />
        <button class="btn btn-add" type="submit" :disabled="addSubmitting">
          {{ addSubmitting ? '添加中…' : '添加' }}
        </button>
      </form>

      <!-- 右栏：加载中 / 空状态 / 任务列表 -->
      <div class="task-list-col">
        <!-- 加载中占位 -->
        <p v-if="loading" class="task-empty">加载中…</p>

        <!-- 空状态 -->
        <p v-else-if="!taskList.length" class="task-empty">暂无任务，先添加一个吧</p>

        <!-- 任务列表 -->
        <ul v-else class="task-list">
          <li
            v-for="task in taskList"
            :key="task.id"
            class="task-item"
            :class="{ done: task.status === '1', editing: editing.id === task.id, current: task.id === currentTaskId }"
          >
            <!-- ===== 查看态 ===== -->
            <template v-if="editing.id !== task.id">
              <!-- 完成状态切换（点击勾选框） -->
              <button
                class="task-check"
                :aria-label="task.status === '1' ? '标记为未完成' : '标记为已完成'"
                @click="emit('toggle', task)"
              >
                {{ task.status === '1' ? '✓' : '' }}
              </button>

              <!-- 任务主体：名称 + 描述 -->
              <div class="task-body">
                <p class="task-content">{{ task.content }}</p>
                <p v-if="task.description" class="task-desc">{{ task.description }}</p>
              </div>

              <!-- 当前专注标识 -->
              <span v-if="task.id === currentTaskId" class="task-current">专注中</span>

              <!-- 操作区 -->
              <div class="task-ops">
                <button
                  v-if="task.status !== '1' && task.id !== currentTaskId"
                  class="link-btn"
                  title="设为当前专注任务"
                  @click="emit('focus', task)"
                >
                  专注
                </button>
                <button class="link-btn" @click="startEdit(task)">编辑</button>
                <button class="link-danger" @click="emit('remove', task.id)">删除</button>
              </div>
            </template>

            <!-- ===== 编辑态 ===== -->
            <form v-else class="task-edit-form" @submit.prevent="submitEdit">
              <input v-model="editing.content" class="task-input" type="text" maxlength="60" placeholder="任务名称" />
              <input v-model="editing.description" class="task-input desc" type="text" maxlength="160" placeholder="描述（可选）" />
              <div class="task-ops">
                <button class="link-btn" type="button" @click="cancelEdit">取消</button>
                <button class="btn btn-add small" type="submit">保存</button>
              </div>
            </form>
          </li>
        </ul>
      </div>
    </div>

    <!-- ===== 清空确认弹窗（自定义，不用 confirm） ===== -->
    <Transition name="modal">
      <div v-if="showClearConfirm" class="modal-mask" @click.self="showClearConfirm = false">
        <div class="modal-card">
          <h3 class="modal-title">清空全部任务</h3>
          <p class="modal-text">将删除全部 {{ taskList.length }} 个任务，此操作不可恢复，确定继续吗？</p>
          <div class="modal-actions">
            <button class="btn btn-ghost" @click="showClearConfirm = false">取消</button>
            <button class="btn btn-danger" @click="emit('clear-all'); showClearConfirm = false">确定清空</button>
          </div>
        </div>
      </div>
    </Transition>
  </section>
</template>

<style scoped>
/* ===== 卡片容器 ===== */
.task-card {
  background: var(--color-card);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-card);
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: var(--gap-card);
}
.panel-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.panel-title {
  font-size: 16px;
  color: var(--color-text);
}

/* ===== 内部双栏布局（需求 3）：左表单 280px | 右列表自适应 ===== */
.task-layout {
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr); /* minmax(0,1fr) 允许列表内容收缩换行 */
  gap: 18px;
  align-items: start;
}

/* ===== 新增表单：左栏纵排（桌面双栏形态下垂直堆叠） ===== */
.task-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.task-input {
  width: 100%;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  padding: 9px 12px;
  font-size: 14px;
  outline: none;
  transition: border-color var(--transition-base);
}
.task-input:focus {
  border-color: var(--color-primary);
}
.btn-add {
  background: var(--color-primary);
  color: #fff;
  border: none;
  border-radius: var(--radius-sm);
  padding: 10px 20px;
  font-size: 14px;
  min-height: 44px; /* 触摸目标 ≥ 44px：基础样式全断点生效 */
  cursor: pointer;
  transition: transform var(--transition-fast), box-shadow var(--transition-fast);
}
.btn-add:disabled {
  opacity: 0.6;
  cursor: not-allowed;
  transform: none;
}
.btn-add:hover {
  transform: translateY(-1px);
  box-shadow: 0 4px 10px rgba(79, 124, 255, 0.3);
}
.btn-add:active {
  transform: scale(0.96);
}
.btn-add.small {
  padding: 8px 14px;
  font-size: 13px;
}

/* ===== 列表 ===== */
.task-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  /* 列表较长时右栏内滚动，不把页面撑过长 */
  max-height: 420px;
  overflow-y: auto;
}
.task-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--color-border-light);
  border-radius: 10px;
  transition: border-color var(--transition-base), background var(--transition-base);
}
.task-item:hover {
  border-color: #c9d6f0;
  background: var(--color-hover-bg);
}
/* 当前专注任务：主色描边高亮 */
.task-item.current {
  border-color: var(--color-primary);
  background: var(--color-primary-light);
}
/* 编辑态：虚线框提示 */
.task-item.editing {
  border-style: dashed;
  border-color: var(--color-primary);
}

/* 完成勾选框 */
.task-check {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  margin-top: 2px;
  border: 1.5px solid #c3cddd;
  border-radius: 6px;
  background: #fff;
  color: #fff;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  transition: background 0.2s, border-color 0.2s;
}
.task-check:hover {
  border-color: var(--color-primary);
}
.task-item.done .task-check {
  background: var(--color-primary);
  border-color: var(--color-primary);
}

/* 任务主体 */
.task-body {
  flex: 1;
  min-width: 0; /* 允许长文本截断 */
}
.task-content {
  margin: 0;
  font-size: 14px;
  color: var(--color-text);
  word-break: break-all;
  transition: color 0.2s;
}
.task-desc {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--color-text-sub);
  word-break: break-all;
}
/* 已完成任务：置灰 + 删除线（需求 5） */
.task-item.done .task-content {
  color: var(--color-done);
  text-decoration: line-through;
}
.task-item.done .task-desc {
  color: var(--color-done);
  text-decoration: line-through;
}

/* 当前专注徽标 */
.task-current {
  flex-shrink: 0;
  margin-top: 1px;
  font-size: 11px;
  color: var(--color-primary);
  background: #fff;
  border: 1px solid var(--color-primary);
  border-radius: 999px;
  padding: 2px 8px;
}

/* 操作按钮区 */
.task-ops {
  flex-shrink: 0;
  display: flex;
  gap: 4px;
  align-items: center;
}
/* 文字链接按钮：触摸目标 ≥ 44px 作为基础样式全断点生效
 * （兼顾平板与笔记本触屏；桌面行高略增可接受） */
.link-btn,
.link-danger {
  border: none;
  background: none;
  font-size: 12px;
  cursor: pointer;
  padding: 6px 8px;
  min-height: 44px;
  display: inline-flex;
  align-items: center;
  border-radius: var(--radius-sm);
  transition: background var(--transition-fast), color var(--transition-fast);
}
.link-btn {
  color: var(--color-text-sub);
}
.link-btn:hover {
  color: var(--color-primary);
  background: var(--color-primary-light);
}
.link-danger {
  color: var(--color-danger);
}
.link-danger:hover {
  background: var(--color-danger-light);
}

/* 编辑表单 */
.task-edit-form {
  flex: 1;
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}

/* 空状态 / 加载中 */
.task-empty {
  margin: 0;
  text-align: center;
  color: var(--color-text-sub);
  font-size: 13px;
  padding: 18px 0;
}

/* ===== 清空确认弹窗 ===== */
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
  padding: 22px;
  width: min(340px, 100%);
  display: flex;
  flex-direction: column;
  gap: 14px;
  box-shadow: 0 12px 40px rgba(15, 23, 42, 0.18);
}
.modal-title {
  font-size: 16px;
  color: var(--color-text);
  margin: 0;
}
.modal-text {
  font-size: 13px;
  color: var(--color-text-sub);
  line-height: 1.7;
  margin: 0;
}
.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}
.btn-ghost {
  background: var(--color-card);
  color: var(--color-text);
  border: 1px solid #dfe5ee;
  border-radius: 8px;
  padding: 8px 16px;
  font-size: 13px;
  cursor: pointer;
  transition: background 0.15s;
}
.btn-ghost:hover {
  background: #f4f6fa;
}
.btn-danger {
  background: #e5484d;
  color: #fff;
  border: none;
  border-radius: 8px;
  padding: 8px 16px;
  font-size: 13px;
  cursor: pointer;
  transition: transform 0.15s, box-shadow 0.15s;
}
.btn-danger:hover {
  transform: translateY(-1px);
  box-shadow: 0 4px 10px rgba(229, 72, 77, 0.3);
}
.btn-danger:active {
  transform: scale(0.96);
}

/* ===== 弹窗过渡 ===== */
.modal-enter-active,
.modal-leave-active {
  transition: opacity 0.22s ease;
}
.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}

/* ===== 手机（≤ 640px）：内部双栏收单列（需求 6） ===== */
@media (max-width: 640px) {
  .task-card {
    padding: 16px;
  }
  /* 表单与列表上下堆叠：表单不再挤占列表宽度 */
  .task-layout {
    grid-template-columns: 1fr;
    gap: 14px;
  }
  /* 添加按钮全宽：单列形态下更易点按（高度由基础样式保证 44px） */
  .btn-add {
    width: 100%;
  }
  /* 列表高度上限收紧：手机屏幕纵向空间宝贵 */
  .task-list {
    max-height: 320px;
  }
  /* 勾选框同步放大，便于点选 */
  .task-check {
    width: 24px;
    height: 24px;
  }
}
</style>
