/* ============================================================
 * date.js — 日期工具（本地时区安全）
 * ============================================================
 * 设计原因：业务日期键（打卡 date、session date）必须用本地
 * 时区生成。若使用 toISOString().slice(0,10)（UTC），东八区
 * 每天 0 点后会"提前一天"，导致跨午夜打卡归属错误、重复
 * 打卡判定失效。所有业务日期一律经过本工具生成。
 * ============================================================ */

/**
 * 格式化本地日期为 YYYY-MM-DD（业务日期键格式）
 * @param {Date} [date] 日期对象，缺省取当前时刻
 * @returns {string} 如 "2026-08-23"
 */
function formatLocalDate(date = new Date()) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * 生成 ISO 8601 时间字符串（createTime 字段格式）
 * @param {Date} [date] 日期对象，缺省取当前时刻
 * @returns {string} 如 "2026-08-23T12:00:00.000Z"
 */
function toIsoDateTime(date = new Date()) {
  return date.toISOString()
}

export { formatLocalDate, toIsoDateTime }
