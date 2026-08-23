<script setup>
// ============================================================
// StatsChart — 数据统计看板（展示组件：哑组件）
// 职责：
//   1. 只通过 props 接收数据与图表类型，零业务逻辑；
//   2. ECharts 实例生命周期：init → watch 重绘 → dispose；
//   3. 容器尺寸变化自动 resize（ResizeObserver）；
//   4. 空数据时显示空状态提示。
// 图表类型（type prop，与时间范围 view 正交）：
//   bar 柱状图 / line 折线图 / area 面积图 / pie 环形分布图
// ECharts 按需注册（需求 12）：仅引入用到的模块
//   （bar/line/pie 图表 + grid/tooltip/legend 组件 + Canvas
//   渲染器），未注册的模块不进打包产物。
// ============================================================
import { ref, watch, onMounted, onBeforeUnmount } from 'vue'
import * as echarts from 'echarts/core'
import { BarChart, LineChart, PieChart } from 'echarts/charts'
import { GridComponent, TooltipComponent, LegendComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

/* 按需注册：本轮新增 PieChart（环形图），其余沿用 */
echarts.use([BarChart, LineChart, PieChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer])

const props = defineProps({
  /* 图表数据：[{ date: 'YYYY-MM-DD', studyTime: number }] */
  data: { type: Array, default: () => [] },
  /* 时间范围视图：'week' | 'month'（决定数据窗口，不决定图表类型） */
  view: { type: String, default: 'week' },
  /* 图表类型：'bar' | 'line' | 'area' | 'pie'（需求 6） */
  type: { type: String, default: 'bar' },
  /* 是否有有效数据（false 时显示空状态） */
  hasData: { type: Boolean, default: false },
  /* 加载中标志 */
  loading: { type: Boolean, default: false },
})

/* 操作上报：切换时间范围 / 切换图表类型（状态由 App.vue 持有） */
const emit = defineEmits(['switch-view', 'switch-type'])

/* 图表类型选项（模板渲染类型选择按钮） */
const TYPE_OPTIONS = [
  { value: 'bar', label: '柱状' },
  { value: 'line', label: '折线' },
  { value: 'area', label: '面积' },
  { value: 'pie', label: '环形' },
]

/* 图表容器 DOM 引用：ECharts init 的挂载目标。
 * 用普通 ref 而非响应式包装（实例是命令式对象，
 * 递归代理白白消耗性能且可能干扰内部逻辑）。 */
const chartEl = ref(null)

/* ECharts 实例句柄：普通变量即可，不需要响应式 */
let chartInstance = null

/* 尺寸观察器句柄 */
let resizeObserver = null

/* -------------------- 配置与渲染 -------------------- */

/* 饼图调色板：主色领衔的多日期分片配色（超出的日期循环取色） */
const PIE_COLORS = [
  '#4f7cff', '#22b8a6', '#f5a623', '#9b6dff', '#ff7a9e',
  '#38c3e0', '#8ac926', '#f2715e', '#6c8bd8', '#c9a227',
]

/* 直角坐标系配置（bar / line / area 共用骨架）：
 * 三者共享坐标轴与提示框，仅 series 形态不同 */
function buildCartesianOption(data, view, type) {
  const dates = data.map((d) => d.date)
  const values = data.map((d) => Number(d.studyTime) || 0)
  let series
  if (type === 'bar') {
    /* 柱状图：离散对比最直观 */
    series = {
      type: 'bar',
      data: values,
      barMaxWidth: 26,
      itemStyle: { color: '#4f7cff', borderRadius: [4, 4, 0, 0] },
    }
  } else {
    /* 折线图与面积图同骨架：面积图追加渐变填充 */
    series = {
      type: 'line',
      data: values,
      smooth: true,
      symbol: 'circle',
      symbolSize: 5,
      lineStyle: { color: '#4f7cff', width: 2 },
      itemStyle: { color: '#4f7cff' },
      /* 面积图专属：主色 25% 透明度向下渐隐 */
      ...(type === 'area'
        ? {
            areaStyle: {
              color: {
                type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
                colorStops: [
                  { offset: 0, color: 'rgba(79,124,255,0.25)' },
                  { offset: 1, color: 'rgba(79,124,255,0.02)' },
                ],
              },
            },
          }
        : {}),
    }
  }
  return {
    /* 提示框：hover 显示日期与时长 */
    tooltip: {
      trigger: 'axis',
      formatter: (params) => {
        const p = params[0]
        return `${p.axisValue}<br/>专注 <b>${p.value}</b> 分钟`
      },
    },
    grid: { left: 44, right: 16, top: 30, bottom: 30 },
    xAxis: {
      type: 'category',
      data: dates,
      /* 横轴标签抽样：30 天全显标签会重叠，
       * interval:'auto' 自动抽稀；7 天全显不重叠 */
      axisLabel: {
        interval: 'auto',
        fontSize: 10,
        color: '#8a94a6',
        formatter: (val) => val.slice(5), // 只显示 MM-DD
      },
      axisLine: { lineStyle: { color: '#dfe5ee' } },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value',
      name: '分钟',
      nameTextStyle: { color: '#8a94a6', fontSize: 10 },
      axisLabel: { color: '#8a94a6', fontSize: 10 },
      splitLine: { lineStyle: { color: '#eef1f7' } },
    },
    series: [series],
  }
}

/* 环形分布图配置（需求 8/9/10） */
function buildPieOption(data, view) {
  const isMonth = view === 'month'
  /* 只展示 studyTime > 0 的日期（需求 8）：
   * 0 值日期没有分布意义，全部过滤掉 */
  const items = data
    .filter((d) => (Number(d.studyTime) || 0) > 0)
    .map((d) => ({ name: d.date, value: Number(d.studyTime) || 0 }))
  return {
    color: PIE_COLORS,
    tooltip: {
      trigger: 'item',
      /* 需求 9：展示日期、分钟数与占比（percent 由 ECharts 计算） */
      formatter: (p) =>
        `${p.name}<br/>专注 <b>${p.value}</b> 分钟<br/>占比 <b>${p.percent}%</b>`,
    },
    legend: {
      /* 30 天模式下图例可滚动（需求 10）：type:'scroll'
       * 翻页式图例，条目超宽时自动出现翻页箭头；
       * 7 天切片少且有外置标签，图例冗余不显示 */
      show: isMonth,
      type: 'scroll',
      bottom: 0,
      left: 'center',
      icon: 'circle',
      itemWidth: 8,
      itemHeight: 8,
      itemGap: 10,
      textStyle: { fontSize: 10, color: '#8a94a6' },
      formatter: (name) => name.slice(5), // 图例仅显示 MM-DD
      pageIconSize: 10,
      pageTextStyle: { fontSize: 10, color: '#8a94a6' },
    },
    series: [
      {
        type: 'pie',
        radius: ['44%', '68%'],                    // 内外半径 → 环形
        center: ['50%', isMonth ? '44%' : '50%'],  // 有图例时上移避让
        data: items,
        /* 周视图少量切片：外置标签显示日期与占比；
         * 月视图切片多：关闭标签，信息由图例 + Tooltip 承载 */
        label: isMonth
          ? { show: false }
          : {
              fontSize: 10,
              color: '#8a94a6',
              formatter: (p) => `${p.name.slice(5)}\n${p.percent}%`,
            },
        labelLine: { show: !isMonth, length: 6, length2: 8 },
        emphasis: {
          itemStyle: { shadowBlur: 10, shadowColor: 'rgba(0,0,0,0.15)' },
        },
      },
    ],
  }
}

/* 配置入口：按类型分派（饼图无坐标轴，结构互不兼容） */
function buildOption(data, view, type) {
  return type === 'pie' ? buildPieOption(data, view) : buildCartesianOption(data, view, type)
}

/* 渲染/重绘：数据 / 视图 / 类型变化后调用（需求 7）。
 * notMerge:true 整体替换配置——柱状图有坐标轴、饼图有
 * legend/center，合并模式会残留旧结构的坐标轴与系列，
 * 类型切换必须全量替换（代价是丢失增量动画，可接受）。 */
function renderChart() {
  if (!chartInstance || !props.data.length) return
  chartInstance.setOption(buildOption(props.data, props.view, props.type), { notMerge: true })
}

/* -------------------- 生命周期 --------------------
 * 完整时序：mount 时 init（容器已入 DOM）→ 立即首帧渲染 →
 * RO 观察容器；此后数据/类型变化经 watch 重绘；卸载时先断开
 * RO 再 dispose。三处"为什么"：
 *   1. init 必须在 onMounted（而非 setup 顶层）：echarts.init
 *      需要测量容器尺寸，setup 时刻容器尚未挂载，宽度为 0；
 *   2. ResizeObserver 而非 window.resize：容器宽度由 Grid
 *      布局决定（父栏宽变化、双栏收单列都不触发 window 事件
 *      除非视口变化），RO 直接观察容器本身，任何来源的尺寸
 *      变化都能捕获；
 *   3. watch flush:'post'：等 DOM 更新完成后再 setOption，
 *      避免在容器新旧尺寸交替的中间态渲染。
 * 已知良性现象：bootLoading 期间本组件被 v-show 隐藏，
 * init 读到 0 尺寸会打一条 ECharts 警告，loading 结束后
 * RO 触发 resize 自动恢复（见 README 已知限制）。 */
onMounted(() => {
  /* 初始化实例（容器此时已在 DOM 中）并立即渲染首帧 */
  chartInstance = echarts.init(chartEl.value)
  renderChart()

  /* 容器尺寸监听：响应式布局下容器宽度随视口变化，
   * ECharts 画布尺寸在 init 时固定，必须显式 resize */
  resizeObserver = new ResizeObserver(() => {
    if (chartInstance) chartInstance.resize()
  })
  resizeObserver.observe(chartEl.value)
})

/* 数据 / 视图 / 类型变化 → 自动重绘（需求 7）。
 * flush: 'post' 确保在 DOM 更新后执行（容器尺寸就绪）。 */
watch(
  () => [props.data, props.view, props.type],
  () => renderChart(),
  { deep: false, flush: 'post' }
)

onBeforeUnmount(() => {
  /* 清理顺序：先断开观察器，再销毁图表实例（防止泄漏） */
  if (resizeObserver) {
    resizeObserver.disconnect()
    resizeObserver = null
  }
  if (chartInstance) {
    chartInstance.dispose()
    chartInstance = null
  }
})
</script>

<template>
  <section class="stats-card">
    <!-- 头部：标题 + 控制区（时间范围 + 图表类型） -->
    <header class="panel-head">
      <h2 class="panel-title">专注统计</h2>
      <div class="panel-controls">
        <!-- 时间范围切换（状态在 useStats） -->
        <div class="seg-switch" role="group" aria-label="统计范围">
          <button
            class="seg-btn"
            :class="{ active: view === 'week' }"
            @click="emit('switch-view', 'week')"
          >
            近 7 天
          </button>
          <button
            class="seg-btn"
            :class="{ active: view === 'month' }"
            @click="emit('switch-view', 'month')"
          >
            近 30 天
          </button>
        </div>
        <!-- 图表类型切换（状态在 App.vue，需求 5/6） -->
        <div class="seg-switch" role="group" aria-label="图表类型">
          <button
            v-for="t in TYPE_OPTIONS"
            :key="t.value"
            class="seg-btn"
            :class="{ active: type === t.value }"
            @click="emit('switch-type', t.value)"
          >
            {{ t.label }}
          </button>
        </div>
      </div>
    </header>

    <!-- 加载中占位 -->
    <p v-if="loading" class="stats-empty">统计加载中…</p>

    <!-- 空状态提示：无任何有效数据时显示（空数据不进图表渲染，天然不报错） -->
    <div v-else-if="!hasData" class="stats-empty">
      <p class="stats-empty-icon">🌱</p>
      <p class="stats-empty-text">还没有专注记录，完成第一个番茄钟后这里会长出数据</p>
    </div>

    <!-- 图表容器：高度固定（宽度 100% 自适应） -->
    <div v-show="hasData" ref="chartEl" class="chart-box"></div>
  </section>
</template>

<style scoped>
/* ===== 卡片容器 ===== */
.stats-card {
  background: var(--color-card);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-card);
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.panel-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap; /* 窄屏时控制区整体换行到标题下方 */
  gap: 8px;
}
/* 需求 11：标题禁止收缩——空间不足时由控制区换行，
 * 而不是压缩标题文字 */
.panel-title {
  font-size: 16px;
  color: var(--color-text);
  flex-shrink: 0;
}
/* 控制区：两个分段选择器并排，可整体换行 */
.panel-controls {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

/* 分段选择器（时间范围与图表类型共用同一套样式） */
.seg-switch {
  display: flex;
  background: #eef1f7;
  border-radius: 999px;
  padding: 3px;
}
.seg-btn {
  border: none;
  background: transparent;
  padding: 6px 12px;
  min-height: 44px; /* 触摸目标 ≥ 44px：基础样式全断点生效（含平板触屏） */
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  font-size: 12px;
  color: var(--color-text-sub);
  cursor: pointer;
  transition: color 0.2s, background 0.2s;
}
.seg-btn.active {
  background: var(--color-card);
  color: var(--color-primary);
  font-weight: 600;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
}

/* 图表容器：固定高度 + 宽度自适应（resize 的观察对象） */
.chart-box {
  width: 100%;
  height: 260px;
}

/* 空状态 */
.stats-empty {
  height: 260px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--color-text-sub);
  font-size: 13px;
  margin: 0;
}
.stats-empty-icon {
  font-size: 34px;
  margin: 0;
}
.stats-empty-text {
  margin: 0;
  padding: 0 20px;
  text-align: center;
  line-height: 1.7;
}

/* ===== 手机（≤ 640px）：控制区换行 + 触摸区域加大 ===== */
@media (max-width: 640px) {
  .stats-card {
    padding: 16px;
  }
  .chart-box,
  .stats-empty {
    height: 220px; /* 手机纵向空间宝贵，图表高度收紧 */
  }
  /* 控制区占满一行：两个选择器两端对齐，放不下自动换行
   * （分段按钮触摸高度已由基础样式保证 44px，不再重复设置） */
  .panel-controls {
    width: 100%;
    justify-content: space-between;
  }
}
</style>
