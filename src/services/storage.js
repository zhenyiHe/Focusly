/* ============================================================
 * LocalStorage 本地存储服务（纯 JS 模块，零 Vue 依赖）
 * ============================================================
 * 职责：浏览器侧持久化的唯一入口。
 * 上层（composables）只允许通过 read / write / enqueue 三个方法
 * 访问本地数据，不允许在业务代码里直接操作 localStorage，
 * 便于统一做键管理、容错与后续维护。
 *
 * 在双层数据方案中的角色：
 *   api.js     → 远端 Mock 通道（静态示例、无记忆）；
 *   storage.js → 本地真实持久化（可信数据源、离线兜底）。
 *
 * 四条防御底线（对应本轮实现要求）：
 *   1. JSON 损坏时返回安全默认值，绝不抛错；
 *   2. 写入失败（配额满 / 隐私模式）返回 false，页面不崩溃；
 *   3. 默认对象 / 数组每次返回全新副本，调用方无法污染；
 *   4. 待同步队列上限 100 条，超出自动丢弃最旧。
 * ============================================================ */

/* ------------------------------------------------------------
 * 键定义表：逻辑名 → 完整存储键 + 默认值工厂 + 类型标记
 *
 * 设计原因：
 *   1. 上层只传短逻辑名（'config'），内部统一映射为
 *      'focusly:xxx' 完整键，避免各处手写前缀产生拼写不一致
 *      的"孤儿键"；
 *   2. 默认值必须是工厂函数而非模块级共享字面量：若返回同一个
 *      对象引用，调用方修改一次后，后续所有 read 都会拿到被
 *      污染的默认值（共享可变状态陷阱），工厂每次生成独立副本
 *      从根上解决此问题；
 *   3. 字段结构与接口文档严格对齐：status 为字符串 "0"/"1"、
 *      date 为 YYYY-MM-DD、createTime 为 ISO 时间、时长为数字。
 * ------------------------------------------------------------ */
const KEYS = {
  /* 计时器配置（对象）：学习 / 休息时长，单位分钟 */
  config: {
    storageKey: 'focusly:config',
    isArray: false,
    createDefault: () => ({ studyDuration: 25, restDuration: 5 }),
  },
  /* 学习任务列表（数组）：id 为时间戳字符串、status 为 "0"/"1" */
  tasks: {
    storageKey: 'focusly:tasks',
    isArray: true,
    createDefault: () => [],
  },
  /* 每日打卡记录（数组）：date 为业务唯一键，同一天仅一条 */
  clocks: {
    storageKey: 'focusly:clocks',
    isArray: true,
    createDefault: () => [],
  },
  /* 专注会话流水（数组）：每完成一段专注记录一条，统计的原始数据 */
  sessions: {
    storageKey: 'focusly:sessions',
    isArray: true,
    createDefault: () => [],
  },
  /* 离线待同步操作队列（数组） */
  pending: {
    storageKey: 'focusly:pending',
    isArray: true,
    createDefault: () => [],
  },
}

/* 可用逻辑名提示文案：未知键时输出，快速定位开发期拼写错误 */
const AVAILABLE_NAMES = Object.keys(KEYS).join(' / ')

/* ------------------------------------------------------------
 * read：读取指定逻辑名的持久化数据
 * @param {string} name 逻辑名（config / tasks / clocks / sessions / pending）
 * @returns {*} 已存储数据；异常时返回全新默认值；未知键返回 null
 *
 * 三层防御设计：
 *   1. 从未写入（getItem 为 null）→ 返回默认副本；
 *   2. JSON 文本损坏（parse 抛错）→ 返回默认副本；
 *   3. 解析成功但类型与定义不符（如数组键被手改成对象、存成
 *      字符串 "null"）→ 视为脏数据回退默认值，防止"半个数据"
 *      流入业务层后触发 undefined 属性访问而崩溃。
 *
 * 注：已存储的正常数据每次 read 都经 JSON.parse 生成全新对象，
 *     多次读取互不影响，天然免疫跨调用污染。
 * ------------------------------------------------------------ */
function read(name) {
  const def = KEYS[name]

  /* 未知逻辑名：属于开发期拼写错误，警告但不中断页面 */
  if (!def) {
    console.warn(`[storage] 未知的存储键 "${name}"，可用键：${AVAILABLE_NAMES}`)
    return null
  }

  try {
    const raw = localStorage.getItem(def.storageKey)

    /* 从未写入或已被手动清空 → 返回全新默认副本 */
    if (raw === null) return def.createDefault()

    const parsed = JSON.parse(raw)

    /* 类型守卫：null 或数组/对象类型不符 → 脏数据回退默认值 */
    if (parsed === null || Array.isArray(parsed) !== def.isArray) {
      console.warn(
        `[storage] "${name}" 存储数据为空或类型异常（期望${def.isArray ? '数组' : '对象'}），已回退默认值`
      )
      return def.createDefault()
    }

    /* 数组键条目净化：剔除 null / 非对象的脏条目。
     * 场景：手工改坏或旧版本残留（如数组里混入 null）——
     * JSON.parse 不会失败、类型守卫只查到"是个数组"，
     * 但脏条目流入业务层后 v-for 渲染 null.xxx 会直接抛错，
     * 必须在此拦截，保证"缓存损坏页面仍可初始化"。 */
    if (def.isArray) {
      const items = parsed.filter((it) => it !== null && typeof it === 'object')
      if (items.length !== parsed.length) {
        console.warn(
          `[storage] "${name}" 含 ${parsed.length - items.length} 条无效条目，已自动剔除`
        )
      }
      return items
    }

    return parsed
  } catch (err) {
    /* JSON 损坏，或隐私模式下 localStorage 访问受限 → 安全默认值 */
    console.warn(`[storage] 读取 "${name}" 失败，已回退默认值：`, err?.message || err)
    return def.createDefault()
  }
}

/* ------------------------------------------------------------
 * write：写入指定逻辑名的数据
 * @param {string} name 逻辑名
 * @param {*} value 任意可 JSON 序列化的值
 * @returns {boolean} true = 成功；false = 失败（调用方据此走降级提示）
 *
 * 设计原因：
 *   localStorage.setItem 在配额溢出（QuotaExceededError）、
 *   隐私模式等场景会同步抛错；若不捕获，异常会沿调用链上抛、
 *   中断整个交互流程（违反"写入失败不能导致页面崩溃"）。
 *   此处捕获并返回布尔值，让调用方用普通 if 分支决定提示策略，
 *   与 api.js"网络错误 → 降级本地"的语义风格保持一致。
 * ------------------------------------------------------------ */
function write(name, value) {
  const def = KEYS[name]

  if (!def) {
    console.warn(`[storage] 未知的存储键 "${name}"，可用键：${AVAILABLE_NAMES}`)
    return false
  }

  try {
    localStorage.setItem(def.storageKey, JSON.stringify(value))
    return true
  } catch (err) {
    console.warn(`[storage] 写入 "${name}" 失败（存储空间可能已满）：`, err?.message || err)
    return false
  }
}

/* ------------------------------------------------------------
 * enqueue：向离线待同步队列追加一条操作记录
 * @param {{ type: string, payload?: object, createTime?: string }} operation
 *   约定结构：type = 操作类型（如 'task/add'、'clock/add'），
 *            payload = 接口请求体，createTime = 入队时间（缺省自动补全）
 * @returns {number|boolean} 成功返回当前队列长度；失败返回 false
 *
 * 设计原因：
 *   1. 网络失败的操作先入队落盘，网络恢复后可按序重放到真实
 *      后端，保留完整工程化语义（静态 Mock 无法真正重放，但
 *      将来切换 json-server / 真实后端时调用方无需改动）；
 *   2. 上限 100 条且超出丢弃最旧：近期操作对同步价值最高，
 *      无限增长的队列会在存储配额本就紧张时进一步加剧写入失败；
 *   3. "何时入队"是策略，由上层 composables 判断网络状态决定；
 *      本模块只负责"存取与裁剪"的机制，职责单一；
 *   4. 内部复用 read / write，自动继承全部容错能力，
 *      队列文件损坏时可自愈为空队列重新开始。
 * ------------------------------------------------------------ */
const MAX_PENDING = 100

function enqueue(operation) {
  /* 轻量校验：防止 undefined / 非对象误入队列污染数据 */
  if (!operation || typeof operation !== 'object' || !operation.type) {
    console.warn('[storage] enqueue 需要 { type, payload } 形式的操作对象')
    return false
  }

  /* 复用 read 的全部容错（损坏自动回退空数组） */
  const queue = read('pending')

  queue.push({
    createTime: new Date().toISOString(), // 缺省补入队时间，便于排序与调试
    ...operation, // 展开在后：调用方显式传入的同名字段优先生效
  })

  /* 超出上限：丢弃最旧，恒定维持 ≤ 100 条 */
  if (queue.length > MAX_PENDING) {
    queue.splice(0, queue.length - MAX_PENDING)
  }

  /* 入队即落盘，刷新页面队列不丢失 */
  return write('pending', queue) ? queue.length : false
}

export { read, write, enqueue }
