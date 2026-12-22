/**
 * 配置解析与校验：加载期强校验、失配即点名报错。
 * @module dsh-longscroll/config
 */
import z from '@deepseek-ai/schemastery'

/**
 * provider 级阈值覆盖：kiro-vision 服务端报错集中在约 70% 之后，沿用 0.75。
 */
export const DEFAULT_PROVIDER_THRESHOLDS = { 'kiro-vision': 0.75 }

/**
 * 默认自动换窗触发比例。0.75 刻意低于宿主官方压缩引擎默认的 0.8：
 * 两个引擎都挂在 pre-step，谁先越线谁动手。
 */
export const DEFAULT_THRESHOLD_RATIO = 0.75
/** 默认防抖下限：距上次换窗新增不足该 token 数不换。 */
export const DEFAULT_MIN_ADDED_TOKENS = 100_000
/** 默认开启零输出截断自愈。 */
export const DEFAULT_AUTO_CONTINUE = true
/** 默认关闭「截断后同轮续写」：它会改变 max-tokens 回合的默认行为，先由用户显式打开。 */
export const DEFAULT_CONTINUE_ON_TRUNCATION = false
/** 单个 turn 内允许的同轮续写次数上限。 */
export const DEFAULT_MAX_TRUNCATED_CONTINUES = 2
/** 默认不强制「写笔记」门禁：保持与原行为一致；开启后自动换窗会等到有笔记或到达可用墙。 */
export const DEFAULT_REQUIRE_NOTES = false
/** 默认只在锚点里放笔记指针；打开后把当前 ctx_notes 原文一并写进交接。 */
export const DEFAULT_INLINE_NOTES = false
/** 默认连续自愈上限。 */
export const DEFAULT_MAX_CONSECUTIVE_RECOVERIES = 2
/** 自动压力换窗默认保留当前整个 turn（不截断进行中的工作）。 */
export const DEFAULT_KEEP_CURRENT_TURN = true
/** 默认不设绝对 token 阈值：0 表示只用比例阈值。 */
export const DEFAULT_THRESHOLD_TOKENS = 0
/** 固定规则：用户可在配置中钉住、每次换窗都写进锚点的硬约束上限。 */
export const MAX_PINNED_RULES = 8
/** 单条固定规则的硬字符上限。 */
export const MAX_PINNED_RULE_CHARS = 240
/** ctx_notes 单次写入的 token 上限（默认 4000；超限拒绝而不是静默截断）。 */
export const DEFAULT_MAX_NOTES_TOKENS = 4000
/** 窗口内工具结果减重（1.8.0）：默认关闭，先在真实使用中按需打开。 */
export const DEFAULT_PRUNE_TOOL_RESULTS = false
/** 只观察候选减重收益、不改写请求（1.9.0）：默认关闭；与 apply 同时开启时 apply 优先。 */
export const DEFAULT_PRUNE_TOOL_RESULTS_OBSERVE = false
/** 单个工具结果达到多少字符才进入减重候选（默认 12000 字符，约 3k token）。 */
export const DEFAULT_PRUNE_TOOL_RESULT_MIN_CHARS = 12000
/** 始终保留最近多少个工具结果不动（默认 3，0–20）。 */
export const DEFAULT_PRUNE_TOOL_RESULT_KEEP_RECENT = 3
/** 分级减重（1.10.0）：接近强制带/溢出时用更深的折叠级别；默认关闭。 */
export const DEFAULT_PRUNE_STAGED = false
/** 跨会话 journal（1.10.0）：同工作区新会话自动注入上一份摘要，默认开启。 */
export const DEFAULT_CROSS_SESSION_JOURNAL = true
/** 推式自动召回（1.11.0）：换窗时用当前窗口最新请求/文件机械召回旧窗卡，默认开启。 */
export const DEFAULT_AUTO_RECALL = true
/** 自动召回最多带几张旧窗卡（0 关闭）。 */
export const DEFAULT_AUTO_RECALL_TOPK = 3
/** 自动召回块硬字符上限（0 关闭）。 */
export const DEFAULT_AUTO_RECALL_MAX_CHARS = 900
/** 换窗经济账（1.11.0）：默认不显示金额，只有用户显式开启才按本地单价估算。 */
export const DEFAULT_SHOW_COST_ESTIMATE = false
/** 默认参考单价（元 / 百万 token，DeepSeek-V4.1-Flash 刊例峰时价；仅估算，不是账单）。 */
export const DEFAULT_COST_CACHE_READ_PER_M = 0.04
export const DEFAULT_COST_CACHE_MISS_PER_M = 2
export const DEFAULT_COST_OUTPUT_PER_M = 8
/** 退化信号提前换窗（1.11.0）：默认关闭；复读「明显」+ 成熟轮次 + 用量下限才生效。 */
export const DEFAULT_DEGRADATION_GUARD = false
export const DEFAULT_DEGRADATION_TRIGGER_RATIO = 0.6
export const DEFAULT_DEGRADATION_MIN_TURNS = 15
export const DEFAULT_DEGRADATION_USAGE_FLOOR = 0.5
/** 换窗时保留最近 N token 原文尾巴（0 = 关闭，保持旧行为）。 */
export const DEFAULT_RETAIN_RECENT_TOKENS = 0
/** 窗口覆盖（1.11.0）：按精确路由 / provider / default 覆盖宿主声明的上下文窗口。 */
export const DEFAULT_WINDOW_TOKENS = {}
/** 实体感知剪枝（1.11.0）：开启后，被后续调用取代的旧结果优先剪，当前轮引用的结果保护。 */
export const DEFAULT_PRUNE_ENTITY_AWARE = true
/** 自动骨架笔记（1.11.0）：笔记缺失/过时时在锚点附机器草稿，默认关闭。 */
export const DEFAULT_AUTO_SKELETON_NOTES = false
/** 上下文税告警阈值（系统 + 工具定义占窗口百分比；0 关闭），默认 25%。 */
export const DEFAULT_CONTEXT_TAX_WARN_PERCENT = 25

/**
 * 某个已路由 provider/model 的有效比例阈值。
 * 优先级：精确 `provider/model` > provider > 全局默认。
 */
/** 换窗阈值的安全余量：与宿主官方压缩的 headroom 对齐（最多 65,536 tokens，或窗口的 10%）。 */
export const ROLLOVER_HEADROOM_TOKENS = 65536

/** 给定上下文窗口，返回触发线前额外保留的安全余量 token 数。 */
export function rolloverHeadroomTokens(contextWindow) {
  const window = Number.isFinite(contextWindow) ? Math.max(0, contextWindow) : 0
  return Math.min(ROLLOVER_HEADROOM_TOKENS, Math.floor(window * 0.1))
}

/**
 * 统一的自动换窗触发线。
 *
 * 与 DSH 官方压缩一致地预留 completion reserve 与 headroom 安全余量：
 *   usableWindow = contextWindow − completionReserve
 *   threshold = min(ratio × contextWindow, usableWindow − fallbackBufferTokens − headroom, thresholdTokens)
 * headroom 取 min(65536, contextWindow × 10%)，避免阈值贴着 provider 可用墙，
 * 给真实路由留出拒绝/慢响应余量；小窗口按比例缩小，避免阈值掉到接近 0。
 */
export function rolloverThresholdTokens({ contextWindow, usableWindow, ratio, fallbackBufferTokens = 0, thresholdTokens = 0 } = {}) {
  const window = Number.isFinite(contextWindow) ? Math.max(0, contextWindow) : 0
  const usable = Number.isFinite(usableWindow) ? Math.max(1, usableWindow) : Math.max(1, window)
  const safeRatio = Number.isFinite(ratio) ? ratio : 1
  const buffer = Number.isFinite(fallbackBufferTokens) ? Math.max(0, fallbackBufferTokens) : 0
  const headroom = rolloverHeadroomTokens(window)
  const wall = Math.max(1, usable - buffer - headroom)
  const cap = Number.isFinite(thresholdTokens) && thresholdTokens > 0 ? thresholdTokens : Infinity
  return Math.min(window * safeRatio, wall, cap)
}

export function thresholdFor(cfg, provider, model) {
  const routeKey = typeof provider === 'string' && provider !== '' && typeof model === 'string' && model !== ''
    ? `${provider}/${model}`
    : undefined
  const route = routeKey === undefined ? undefined : cfg.routeThresholds?.[routeKey]
  const perProvider = provider === undefined ? undefined : cfg.providerThresholds?.[provider]
  return route ?? perProvider ?? cfg.thresholdRatio
}

export const Config = z.object({
  enabled: z.boolean().default(true),
  auto: z.boolean().default(true),
  thresholdRatio: z.number().default(DEFAULT_THRESHOLD_RATIO),
  minAddedTokens: z.number().default(DEFAULT_MIN_ADDED_TOKENS),
  fallbackBufferTokens: z.number().default(8192),
  maxToolOutputTokens: z.number().default(8192),
  notesDir: z.string(),
  providerThresholds: z.dict(z.number()).default({ ...DEFAULT_PROVIDER_THRESHOLDS }),
  routeThresholds: z.dict(z.number()).default({}),
  thresholdTokens: z.number().default(DEFAULT_THRESHOLD_TOKENS),
  autoContinue: z.boolean().default(DEFAULT_AUTO_CONTINUE),
  continueOnTruncation: z.boolean().default(DEFAULT_CONTINUE_ON_TRUNCATION),
  maxTruncatedContinues: z.number().default(DEFAULT_MAX_TRUNCATED_CONTINUES),
  maxConsecutiveRecoveries: z.number().default(DEFAULT_MAX_CONSECUTIVE_RECOVERIES),
  requireNotes: z.boolean().default(DEFAULT_REQUIRE_NOTES),
  inlineNotes: z.boolean().default(DEFAULT_INLINE_NOTES),
  keepCurrentTurn: z.boolean().default(DEFAULT_KEEP_CURRENT_TURN),
  pinnedConstraints: z.array(z.string()).default([]),
  maxNotesTokens: z.number().default(DEFAULT_MAX_NOTES_TOKENS),
  pruneToolResults: z.boolean().default(DEFAULT_PRUNE_TOOL_RESULTS),
  pruneToolResultsObserve: z.boolean().default(DEFAULT_PRUNE_TOOL_RESULTS_OBSERVE),
  pruneToolResultMinChars: z.number().default(DEFAULT_PRUNE_TOOL_RESULT_MIN_CHARS),
  pruneToolResultKeepRecent: z.number().default(DEFAULT_PRUNE_TOOL_RESULT_KEEP_RECENT),
  crossSessionJournal: z.boolean().default(DEFAULT_CROSS_SESSION_JOURNAL),
  pruneStaged: z.boolean().default(DEFAULT_PRUNE_STAGED),
  autoRecall: z.boolean().default(DEFAULT_AUTO_RECALL),
  autoRecallTopK: z.number().default(DEFAULT_AUTO_RECALL_TOPK),
  autoRecallMaxChars: z.number().default(DEFAULT_AUTO_RECALL_MAX_CHARS),
  showCostEstimate: z.boolean().default(DEFAULT_SHOW_COST_ESTIMATE),
  costCacheReadPerM: z.number().default(DEFAULT_COST_CACHE_READ_PER_M),
  costCacheMissPerM: z.number().default(DEFAULT_COST_CACHE_MISS_PER_M),
  costOutputPerM: z.number().default(DEFAULT_COST_OUTPUT_PER_M),
  degradationGuard: z.boolean().default(DEFAULT_DEGRADATION_GUARD),
  degradationTriggerRatio: z.number().default(DEFAULT_DEGRADATION_TRIGGER_RATIO),
  degradationMinTurns: z.number().default(DEFAULT_DEGRADATION_MIN_TURNS),
  degradationUsageFloor: z.number().default(DEFAULT_DEGRADATION_USAGE_FLOOR),
  retainRecentTokens: z.number().default(DEFAULT_RETAIN_RECENT_TOKENS),
  windowTokens: z.dict(z.number()).default({ ...DEFAULT_WINDOW_TOKENS }),
  pruneEntityAware: z.boolean().default(DEFAULT_PRUNE_ENTITY_AWARE),
  autoSkeletonNotes: z.boolean().default(DEFAULT_AUTO_SKELETON_NOTES),
  contextTaxWarnPercent: z.number().default(DEFAULT_CONTEXT_TAX_WARN_PERCENT),
})

/** 允许出现在插件 config 里的全部键（未知键点名报错，不静默忽略）。 */
const KNOWN_KEYS = new Set(['enabled', 'auto', 'thresholdRatio', 'minAddedTokens', 'fallbackBufferTokens', 'maxToolOutputTokens', 'notesDir', 'providerThresholds', 'routeThresholds', 'thresholdTokens', 'autoContinue', 'continueOnTruncation', 'maxTruncatedContinues', 'maxConsecutiveRecoveries', 'retainRatio', 'requireNotes', 'inlineNotes', 'keepCurrentTurn', 'pinnedConstraints', 'maxNotesTokens', 'pruneToolResults', 'pruneToolResultsObserve', 'pruneToolResultMinChars', 'pruneToolResultKeepRecent', 'crossSessionJournal', 'pruneStaged', 'autoRecall', 'autoRecallTopK', 'autoRecallMaxChars', 'showCostEstimate', 'costCacheReadPerM', 'costCacheMissPerM', 'costOutputPerM', 'degradationGuard', 'degradationTriggerRatio', 'degradationMinTurns', 'degradationUsageFloor', 'retainRecentTokens', 'windowTokens', 'pruneEntityAware', 'autoSkeletonNotes', 'contextTaxWarnPercent'])

/** 拒绝未知的配置键：拼错的键被静默忽略比报错更危险。 */
export function assertKnownKeys(config) {
  if (typeof config !== 'object' || config === null || Array.isArray(config))
    throw new Error('dsh-longscroll: plugin config must be a plain object')
  for (const key of Object.keys(config)) {
    if (!KNOWN_KEYS.has(key))
      throw new Error(`dsh-longscroll: unknown config key \`${key}\` (valid keys: ${[...KNOWN_KEYS].join(', ')})`)
  }
}

/** 校验不受信任的插件配置；任何失败都点名具体键。 */
export function resolveConfig(config) {
  const raw = (config ?? {})
  assertKnownKeys(raw)
  const enabled = raw.enabled ?? true
  const auto = raw.auto ?? true
  const thresholdRatio = raw.thresholdRatio ?? DEFAULT_THRESHOLD_RATIO
  const minAddedTokens = raw.minAddedTokens ?? DEFAULT_MIN_ADDED_TOKENS
  const fallbackBufferTokens = raw.fallbackBufferTokens ?? 8192
  const maxToolOutputTokens = raw.maxToolOutputTokens ?? 8192
  const notesDir = raw.notesDir
  const retainRatio = raw.retainRatio
  const providerThresholds = raw.providerThresholds ?? { ...DEFAULT_PROVIDER_THRESHOLDS }
  const routeThresholds = raw.routeThresholds ?? {}
  const thresholdTokens = raw.thresholdTokens ?? DEFAULT_THRESHOLD_TOKENS
  const autoContinue = raw.autoContinue ?? DEFAULT_AUTO_CONTINUE
  const continueOnTruncation = raw.continueOnTruncation ?? DEFAULT_CONTINUE_ON_TRUNCATION
  const maxTruncatedContinues = raw.maxTruncatedContinues ?? DEFAULT_MAX_TRUNCATED_CONTINUES
  const maxConsecutiveRecoveries = raw.maxConsecutiveRecoveries ?? DEFAULT_MAX_CONSECUTIVE_RECOVERIES
  const requireNotes = raw.requireNotes ?? DEFAULT_REQUIRE_NOTES
  const inlineNotes = raw.inlineNotes ?? DEFAULT_INLINE_NOTES
  const keepCurrentTurn = raw.keepCurrentTurn ?? DEFAULT_KEEP_CURRENT_TURN
  const pinnedConstraints = raw.pinnedConstraints ?? []
  const maxNotesTokens = raw.maxNotesTokens ?? DEFAULT_MAX_NOTES_TOKENS
  const pruneToolResults = raw.pruneToolResults ?? DEFAULT_PRUNE_TOOL_RESULTS
  const pruneToolResultsObserve = raw.pruneToolResultsObserve ?? DEFAULT_PRUNE_TOOL_RESULTS_OBSERVE
  const pruneToolResultMinChars = raw.pruneToolResultMinChars ?? DEFAULT_PRUNE_TOOL_RESULT_MIN_CHARS
  const pruneToolResultKeepRecent = raw.pruneToolResultKeepRecent ?? DEFAULT_PRUNE_TOOL_RESULT_KEEP_RECENT
  const crossSessionJournal = raw.crossSessionJournal ?? DEFAULT_CROSS_SESSION_JOURNAL
  const pruneStaged = raw.pruneStaged ?? DEFAULT_PRUNE_STAGED
  const autoRecall = raw.autoRecall ?? DEFAULT_AUTO_RECALL
  const autoRecallTopK = raw.autoRecallTopK ?? DEFAULT_AUTO_RECALL_TOPK
  const autoRecallMaxChars = raw.autoRecallMaxChars ?? DEFAULT_AUTO_RECALL_MAX_CHARS
  const showCostEstimate = raw.showCostEstimate ?? DEFAULT_SHOW_COST_ESTIMATE
  const costCacheReadPerM = raw.costCacheReadPerM ?? DEFAULT_COST_CACHE_READ_PER_M
  const costCacheMissPerM = raw.costCacheMissPerM ?? DEFAULT_COST_CACHE_MISS_PER_M
  const costOutputPerM = raw.costOutputPerM ?? DEFAULT_COST_OUTPUT_PER_M
  const degradationGuard = raw.degradationGuard ?? DEFAULT_DEGRADATION_GUARD
  const degradationTriggerRatio = raw.degradationTriggerRatio ?? DEFAULT_DEGRADATION_TRIGGER_RATIO
  const degradationMinTurns = raw.degradationMinTurns ?? DEFAULT_DEGRADATION_MIN_TURNS
  const degradationUsageFloor = raw.degradationUsageFloor ?? DEFAULT_DEGRADATION_USAGE_FLOOR
  const retainRecentTokens = raw.retainRecentTokens ?? DEFAULT_RETAIN_RECENT_TOKENS
  const windowTokens = raw.windowTokens ?? { ...DEFAULT_WINDOW_TOKENS }
  const pruneEntityAware = raw.pruneEntityAware ?? DEFAULT_PRUNE_ENTITY_AWARE
  const autoSkeletonNotes = raw.autoSkeletonNotes ?? DEFAULT_AUTO_SKELETON_NOTES
  const contextTaxWarnPercent = raw.contextTaxWarnPercent ?? DEFAULT_CONTEXT_TAX_WARN_PERCENT

  if (typeof enabled !== 'boolean')
    throw new Error('dsh-longscroll: `enabled` must be a boolean')
  if (typeof auto !== 'boolean')
    throw new Error('dsh-longscroll: `auto` must be a boolean')
  if (typeof thresholdRatio !== 'number' || !Number.isFinite(thresholdRatio) || thresholdRatio <= 0 || thresholdRatio >= 1) {
    throw new Error(`dsh-longscroll: \`thresholdRatio\` must be a number in (0, 1), got ${String(thresholdRatio)}`)
  }
  if (typeof minAddedTokens !== 'number' || !Number.isInteger(minAddedTokens) || minAddedTokens < 0) {
    throw new Error(`dsh-longscroll: \`minAddedTokens\` must be a non-negative integer, got ${String(minAddedTokens)}`)
  }
  if (typeof fallbackBufferTokens !== 'number' || !Number.isInteger(fallbackBufferTokens) || fallbackBufferTokens < 1) {
    throw new Error(`dsh-longscroll: \`fallbackBufferTokens\` must be a positive integer, got ${String(fallbackBufferTokens)}`)
  }
  if (typeof maxToolOutputTokens !== 'number' || !Number.isInteger(maxToolOutputTokens) || maxToolOutputTokens < 256) {
    throw new Error(`dsh-longscroll: \`maxToolOutputTokens\` must be an integer >= 256, got ${String(maxToolOutputTokens)}`)
  }
  if (notesDir !== undefined && (typeof notesDir !== 'string' || notesDir.length === 0)) {
    throw new Error('dsh-longscroll: `notesDir` must be a non-empty string when provided')
  }
  if (retainRatio !== undefined && (typeof retainRatio !== 'number' || !Number.isFinite(retainRatio) || retainRatio <= 0 || retainRatio >= 1)) {
    throw new Error(`dsh-longscroll: \`retainRatio\` must be a number in (0, 1), got ${String(retainRatio)}`)
  }
  if (retainRatio !== undefined && typeof thresholdRatio === 'number' && retainRatio >= thresholdRatio) {
    throw new Error(`dsh-longscroll: \`retainRatio\` (${retainRatio}) must be less than \`thresholdRatio\` (${thresholdRatio})`)
  }
  if (typeof autoContinue !== 'boolean')
    throw new Error('dsh-longscroll: `autoContinue` must be a boolean')
  if (typeof continueOnTruncation !== 'boolean')
    throw new Error('dsh-longscroll: `continueOnTruncation` must be a boolean')
  if (typeof maxTruncatedContinues !== 'number' || !Number.isInteger(maxTruncatedContinues) || maxTruncatedContinues < 0 || maxTruncatedContinues > 5)
    throw new Error(`dsh-longscroll: \`maxTruncatedContinues\` must be an integer in 0..5, got ${String(maxTruncatedContinues)}`)
  if (typeof requireNotes !== 'boolean')
    throw new Error('dsh-longscroll: `requireNotes` must be a boolean')
  if (typeof inlineNotes !== 'boolean')
    throw new Error('dsh-longscroll: `inlineNotes` must be a boolean')
  if (typeof keepCurrentTurn !== 'boolean')
    throw new Error('dsh-longscroll: `keepCurrentTurn` must be a boolean')
  if (!Array.isArray(pinnedConstraints))
    throw new Error('dsh-longscroll: `pinnedConstraints` must be an array of strings')
  const normalizedPinned = []
  for (const [index, rule] of pinnedConstraints.entries()) {
    if (typeof rule !== 'string' || rule.trim() === '')
      throw new Error(`dsh-longscroll: \`pinnedConstraints[${index}]\` must be a non-empty string`)
    if (rule.trim().length > MAX_PINNED_RULE_CHARS)
      throw new Error(`dsh-longscroll: \`pinnedConstraints[${index}]\` is longer than ${MAX_PINNED_RULE_CHARS} characters`)
    normalizedPinned.push(rule.trim())
  }
  if (normalizedPinned.length > MAX_PINNED_RULES)
    throw new Error(`dsh-longscroll: \`pinnedConstraints\` allows at most ${MAX_PINNED_RULES} rules, got ${normalizedPinned.length}`)
  if (typeof maxNotesTokens !== 'number' || !Number.isInteger(maxNotesTokens) || maxNotesTokens < 100)
    throw new Error(`dsh-longscroll: \`maxNotesTokens\` must be an integer >= 100, got ${String(maxNotesTokens)}`)
  if (typeof pruneToolResults !== 'boolean')
    throw new Error('dsh-longscroll: `pruneToolResults` must be a boolean')
  if (typeof pruneToolResultsObserve !== 'boolean')
    throw new Error('dsh-longscroll: `pruneToolResultsObserve` must be a boolean')
  if (typeof pruneToolResultMinChars !== 'number' || !Number.isInteger(pruneToolResultMinChars) || pruneToolResultMinChars < 512)
    throw new Error(`dsh-longscroll: \`pruneToolResultMinChars\` must be an integer >= 512, got ${String(pruneToolResultMinChars)}`)
  if (typeof pruneToolResultKeepRecent !== 'number' || !Number.isInteger(pruneToolResultKeepRecent) || pruneToolResultKeepRecent < 0 || pruneToolResultKeepRecent > 20)
    throw new Error(`dsh-longscroll: \`pruneToolResultKeepRecent\` must be an integer in 0..20, got ${String(pruneToolResultKeepRecent)}`)
  if (typeof crossSessionJournal !== 'boolean')
    throw new Error('dsh-longscroll: `crossSessionJournal` must be a boolean')
  if (typeof pruneStaged !== 'boolean')
    throw new Error('dsh-longscroll: `pruneStaged` must be a boolean')
  if (typeof autoRecall !== 'boolean')
    throw new Error('dsh-longscroll: `autoRecall` must be a boolean')
  if (typeof autoRecallTopK !== 'number' || !Number.isInteger(autoRecallTopK) || autoRecallTopK < 0 || autoRecallTopK > 5)
    throw new Error(`dsh-longscroll: \`autoRecallTopK\` must be an integer in 0..5, got ${String(autoRecallTopK)}`)
  if (typeof autoRecallMaxChars !== 'number' || !Number.isInteger(autoRecallMaxChars) || autoRecallMaxChars < 0 || autoRecallMaxChars > 6000)
    throw new Error(`dsh-longscroll: \`autoRecallMaxChars\` must be an integer in 0..6000, got ${String(autoRecallMaxChars)}`)
  if (typeof showCostEstimate !== 'boolean')
    throw new Error('dsh-longscroll: `showCostEstimate` must be a boolean')
  for (const [key, value] of [['costCacheReadPerM', costCacheReadPerM], ['costCacheMissPerM', costCacheMissPerM], ['costOutputPerM', costOutputPerM]]) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
      throw new Error(`dsh-longscroll: \`${key}\` must be a non-negative finite number, got ${String(value)}`)
  }
  if (typeof degradationGuard !== 'boolean')
    throw new Error('dsh-longscroll: `degradationGuard` must be a boolean')
  if (typeof degradationTriggerRatio !== 'number' || !Number.isFinite(degradationTriggerRatio) || degradationTriggerRatio <= 0 || degradationTriggerRatio >= 1)
    throw new Error(`dsh-longscroll: \`degradationTriggerRatio\` must be a number in (0, 1), got ${String(degradationTriggerRatio)}`)
  if (typeof degradationMinTurns !== 'number' || !Number.isInteger(degradationMinTurns) || degradationMinTurns < 0 || degradationMinTurns > 1000)
    throw new Error(`dsh-longscroll: \`degradationMinTurns\` must be an integer in 0..1000, got ${String(degradationMinTurns)}`)
  if (typeof degradationUsageFloor !== 'number' || !Number.isFinite(degradationUsageFloor) || degradationUsageFloor < 0 || degradationUsageFloor >= 1)
    throw new Error(`dsh-longscroll: \`degradationUsageFloor\` must be a number in [0, 1), got ${String(degradationUsageFloor)}`)
  if (typeof retainRecentTokens !== 'number' || !Number.isInteger(retainRecentTokens) || retainRecentTokens < 0 || retainRecentTokens > 1_000_000)
    throw new Error(`dsh-longscroll: \`retainRecentTokens\` must be an integer in 0..1000000, got ${String(retainRecentTokens)}`)
  if (typeof windowTokens !== 'object' || windowTokens === null || Array.isArray(windowTokens))
    throw new Error('dsh-longscroll: `windowTokens` must be an object mapping a route/provider/`default` → positive integer token window')
  for (const [key, value] of Object.entries(windowTokens)) {
    if (key !== 'default' && !/^[^/\s]+(?:\/\S+)?$/.test(key))
      throw new Error(`dsh-longscroll: \`windowTokens\` key "${key}" must be "provider/model", "provider", or "default"`)
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1024 || value > 10_000_000)
      throw new Error(`dsh-longscroll: \`windowTokens.${key}\` must be an integer in 1024..10000000, got ${String(value)}`)
  }
  if (typeof pruneEntityAware !== 'boolean')
    throw new Error('dsh-longscroll: `pruneEntityAware` must be a boolean')
  if (typeof autoSkeletonNotes !== 'boolean')
    throw new Error('dsh-longscroll: `autoSkeletonNotes` must be a boolean')
  if (typeof contextTaxWarnPercent !== 'number' || !Number.isFinite(contextTaxWarnPercent) || contextTaxWarnPercent < 0 || contextTaxWarnPercent > 100)
    throw new Error(`dsh-longscroll: \`contextTaxWarnPercent\` must be a number in 0..100, got ${String(contextTaxWarnPercent)}`)
  if (typeof maxConsecutiveRecoveries !== 'number' || !Number.isInteger(maxConsecutiveRecoveries) || maxConsecutiveRecoveries < 1 || maxConsecutiveRecoveries > 5) {
    throw new Error(`dsh-longscroll: \`maxConsecutiveRecoveries\` must be an integer in 1..5, got ${String(maxConsecutiveRecoveries)}`)
  }
  if (typeof providerThresholds !== 'object' || providerThresholds === null || Array.isArray(providerThresholds)) {
    throw new Error('dsh-longscroll: `providerThresholds` must be an object mapping provider id → ratio')
  }
  for (const [provider, ratio] of Object.entries(providerThresholds)) {
    if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) {
      throw new Error(`dsh-longscroll: \`providerThresholds.${provider}\` must be a number in (0, 1), got ${String(ratio)}`)
    }
    if (retainRatio !== undefined && typeof retainRatio === 'number' && retainRatio >= ratio) {
      throw new Error(`dsh-longscroll: \`retainRatio\` (${retainRatio}) must be less than \`providerThresholds.${provider}\` (${ratio})`)
    }
  }
  if (typeof routeThresholds !== 'object' || routeThresholds === null || Array.isArray(routeThresholds)) {
    throw new Error('dsh-longscroll: `routeThresholds` must be an object mapping "provider/model" → ratio')
  }
  for (const [route, ratio] of Object.entries(routeThresholds)) {
    if (!/^[^/\s]+\/\S+$/.test(route)) {
      throw new Error(`dsh-longscroll: \`routeThresholds\` key "${route}" must be an exact "provider/model" route`)
    }
    if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) {
      throw new Error(`dsh-longscroll: \`routeThresholds.${route}\` must be a number in (0, 1), got ${String(ratio)}`)
    }
    if (retainRatio !== undefined && typeof retainRatio === 'number' && retainRatio >= ratio) {
      throw new Error(`dsh-longscroll: \`retainRatio\` (${retainRatio}) must be less than \`routeThresholds.${route}\` (${ratio})`)
    }
  }
  if (typeof thresholdTokens !== 'number' || !Number.isInteger(thresholdTokens) || thresholdTokens < 0) {
    throw new Error(`dsh-longscroll: \`thresholdTokens\` must be a non-negative integer (0 disables the absolute cap), got ${String(thresholdTokens)}`)
  }
  if (thresholdTokens > 0 && thresholdTokens < 256) {
    throw new Error(`dsh-longscroll: \`thresholdTokens\` must be 0 or an integer >= 256, got ${String(thresholdTokens)}`)
  }
  return { enabled, auto, thresholdRatio, minAddedTokens, fallbackBufferTokens, maxToolOutputTokens, notesDir, retainRatio, providerThresholds, routeThresholds, thresholdTokens, autoContinue, continueOnTruncation, maxTruncatedContinues, maxConsecutiveRecoveries, requireNotes, inlineNotes, keepCurrentTurn, pinnedConstraints: normalizedPinned, maxNotesTokens, pruneToolResults, pruneToolResultsObserve, pruneToolResultMinChars, pruneToolResultKeepRecent, crossSessionJournal, pruneStaged, autoRecall, autoRecallTopK, autoRecallMaxChars, showCostEstimate, costCacheReadPerM, costCacheMissPerM, costOutputPerM, degradationGuard, degradationTriggerRatio, degradationMinTurns, degradationUsageFloor, retainRecentTokens, windowTokens, pruneEntityAware, autoSkeletonNotes, contextTaxWarnPercent }
}

/** 粗略字符→token 估算，仅用于工具输出的截断预算。 */
export function estimateTokens(text) {
  return Math.ceil(text.length / 4)
}

/** 按 token 预算在行边界截断，并明确宣告截断原因。 */
export function truncateToTokens(text, budgetTokens, what) {
  const budgetChars = budgetTokens * 4
  if (text.length <= budgetChars)
    return text
  const cut = text.slice(0, budgetChars)
  const lineCut = cut.slice(0, Math.max(cut.lastIndexOf('\n'), budgetChars - 200))
  return `${lineCut}\n…[truncated: ${what} exceeded the ${budgetTokens}-token output budget; narrow your query]`
}
