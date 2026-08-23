<script setup>
// ============================================================
// ClockPanel — 每日学习打卡（展示组件：哑组件）
// 职责：渲染打卡概览 + 14 天日历条 + 打卡按钮，
// 所有数据经 props 下发，打卡操作经 emit 上报，
// 由 App.vue 驱动 useClock。
// ============================================================

defineProps({
  /* 最近 14 天视图：{ date, day, weekday, isToday, clocked }[] */
  recentDays: { type: Array, default: () => [] },
  /* 连续打卡天数 */
  streak: { type: Number, default: 0 },
  /* 今日累计专注分钟数（sessions 实时聚合） */
  todayStudyTime: { type: Number, default: 0 },
  /* 今日是否已打卡（true 时按钮禁用） */
  hasClockedToday: { type: Boolean, default: false },
  /* 打卡记录加载中（加载中禁用按钮，防止列表未就绪时误打卡） */
  loading: { type: Boolean, default: false },
  /* 打卡提交中（防连击） */
  submitting: { type: Boolean, default: false },
})

/* 打卡操作上报：App.vue 调用 useClock.punch() 并处理提示 */
const emit = defineEmits(['punch'])
</script>

<template>
  <section class="clock-card">
    <!-- 区块标题 + 连续打卡天数徽标 -->
    <header class="panel-head">
      <h2 class="panel-title">每日打卡</h2>
      <span class="streak-badge" :class="{ none: streak === 0 }">
        连续打卡 {{ streak }} 天
      </span>
    </header>

    <!-- 今日概览：累计专注分钟数（专注完成即实时增长） -->
    <p class="today-summary">
      今日已专注 <strong>{{ todayStudyTime }}</strong> 分钟
    </p>

    <!-- 最近 14 天日历条：7 列 × 2 行，已打卡日期高亮 -->
    <div class="days-grid">
      <div
        v-for="d in recentDays"
        :key="d.date"
        class="day-cell"
        :class="{ clocked: d.clocked, today: d.isToday }"
        :title="d.date + (d.clocked ? ' · 已打卡' : '')"
      >
        <span class="day-weekday">{{ d.weekday }}</span>
        <span class="day-num">{{ d.day }}</span>
      </div>
    </div>

    <!-- 打卡按钮：已打卡禁用并显示"今日已打卡"（需求 5） -->
    <button
      class="punch-btn"
      :disabled="hasClockedToday || submitting || loading"
      @click="emit('punch')"
    >
      {{ submitting ? '提交中…' : hasClockedToday ? '今日已打卡' : '打卡' }}
    </button>
  </section>
</template>

<style scoped>
/* ===== 卡片容器 ===== */
.clock-card {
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
}
.panel-title {
  font-size: 16px;
  color: var(--color-text);
}

/* 连续打卡徽标：主色胶囊；为 0 时灰色弱化 */
.streak-badge {
  font-size: 12px;
  color: var(--color-primary);
  background: var(--color-primary-light);
  border-radius: 999px;
  padding: 4px 12px;
  font-weight: 600;
}
.streak-badge.none {
  color: var(--color-text-sub);
  background: #f0f3f8;
  font-weight: 400;
}

/* 今日概览 */
.today-summary {
  margin: 0;
  font-size: 13px;
  color: var(--color-text-sub);
}
.today-summary strong {
  color: var(--color-text);
  font-size: 16px;
  font-variant-numeric: tabular-nums;
}

/* ===== 14 天日历条（7 列 × 2 行） ===== */
.days-grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr); /* 固定 7 列，天然两行成两周 */
  gap: 6px;
}
.day-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  padding: 6px 0;
  border-radius: 8px;
  background: #f0f3f8;
  border: 1.5px solid transparent;
  transition: background 0.2s, color 0.2s, border-color 0.2s;
}
.day-weekday {
  font-size: 10px;
  color: var(--color-text-sub);
}
.day-num {
  font-size: 13px;
  color: var(--color-text);
  font-variant-numeric: tabular-nums;
}
/* 已打卡日期：主色浅底高亮（需求 8） */
.day-cell.clocked {
  background: var(--color-primary-light);
}
.day-cell.clocked .day-num {
  color: var(--color-primary);
  font-weight: 700;
}
.day-cell.clocked .day-weekday {
  color: var(--color-primary);
}
/* 今天：主色描边环（无论是否已打卡都可辨识"今天"位置） */
.day-cell.today {
  border-color: var(--color-primary);
}

/* ===== 打卡按钮 ===== */
.punch-btn {
  width: 100%;
  border: none;
  border-radius: 12px;
  padding: 13px;
  font-size: 15px;
  background: var(--color-primary);
  color: #fff;
  cursor: pointer;
  transition: transform 0.15s, box-shadow 0.15s, background 0.2s;
}
.punch-btn:hover:not(:disabled) {
  transform: translateY(-1px);
  box-shadow: 0 4px 12px rgba(79, 124, 255, 0.3);
}
.punch-btn:active:not(:disabled) {
  transform: scale(0.98);
}
/* 已打卡 / 提交中 / 加载中：置灰禁用（需求 5） */
.punch-btn:disabled {
  background: #cfd6e2;
  color: #f6f8fb;
  cursor: not-allowed;
}

/* ===== 手机（≤ 640px）：日历格收紧 + 按钮高度下限 ===== */
@media (max-width: 640px) {
  .clock-card {
    padding: 16px;
  }
  .days-grid {
    gap: 4px;
  }
  .day-cell {
    padding: 5px 0;
    border-radius: 6px;
  }
  .day-num {
    font-size: 12px;
  }
  /* 打卡按钮高度下限（需求 10）：当前约 50px，锁定不低于 48px */
  .punch-btn {
    min-height: 48px;
  }
}
</style>
