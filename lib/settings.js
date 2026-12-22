/**
 * 界面化设置：宿主侧设置路由与纯函数。
 *
 * 客户端（Settings → 长卷 LongScroll）用 GET 读取“当前生效配置 + 默认值 + 只读运行状态”，
 * 用 POST 提交补丁或恢复默认；保存通过 DSH 官方 configEditor.edit 写入 profile patch，
 * 由 Loader 校验并热重载插件。插件自己绝不直接改写 profile 的 cordis.patch.yml。
 * @module dsh-longscroll/settings
 */
import {
  DEFAULT_PROVIDER_THRESHOLDS,
  DEFAULT_THRESHOLD_RATIO,
  DEFAULT_MIN_ADDED_TOKENS,
  DEFAULT_AUTO_CONTINUE,
  DEFAULT_REQUIRE_NOTES,
  DEFAULT_MAX_CONSECUTIVE_RECOVERIES,
  DEFAULT_KEEP_CURRENT_TURN,
  DEFAULT_MAX_NOTES_TOKENS,
  resolveConfig,
} from './config.js'

// 这四个默认值刻意就地镜像 config.js 的同名常量（而不是 import 新导出）：
// 线上插件热更新时，旧模块缓存可能先被新入口复用，跨模块新增命名导出会让
// 链接阶段直接失败并卸载插件；设置模块保持对这些默认值的独立可加载性。
const LOCAL_DEFAULT_CONTINUE_ON_TRUNCATION = false
const LOCAL_DEFAULT_MAX_TRUNCATED_CONTINUES = 2
const LOCAL_DEFAULT_INLINE_NOTES = false
const LOCAL_DEFAULT_THRESHOLD_TOKENS = 0
const LOCAL_DEFAULT_PRUNE_TOOL_RESULTS = false
const LOCAL_DEFAULT_PRUNE_TOOL_RESULTS_OBSERVE = false
const LOCAL_DEFAULT_PRUNE_TOOL_RESULT_MIN_CHARS = 12000
const LOCAL_DEFAULT_PRUNE_TOOL_RESULT_KEEP_RECENT = 3
const LOCAL_DEFAULT_CROSS_SESSION_JOURNAL = true
const LOCAL_DEFAULT_PRUNE_STAGED = false
const LOCAL_DEFAULT_AUTO_RECALL = true
const LOCAL_DEFAULT_AUTO_RECALL_TOPK = 3
const LOCAL_DEFAULT_AUTO_RECALL_MAX_CHARS = 900
const LOCAL_DEFAULT_SHOW_COST_ESTIMATE = false
const LOCAL_DEFAULT_COST_CACHE_READ_PER_M = 0.04
const LOCAL_DEFAULT_COST_CACHE_MISS_PER_M = 2
const LOCAL_DEFAULT_COST_OUTPUT_PER_M = 8
const LOCAL_DEFAULT_DEGRADATION_GUARD = false
const LOCAL_DEFAULT_DEGRADATION_TRIGGER_RATIO = 0.6
const LOCAL_DEFAULT_DEGRADATION_MIN_TURNS = 15
const LOCAL_DEFAULT_DEGRADATION_USAGE_FLOOR = 0.5
const LOCAL_DEFAULT_RETAIN_RECENT_TOKENS = 0
const LOCAL_DEFAULT_WINDOW_TOKENS = {}
const LOCAL_DEFAULT_PRUNE_ENTITY_AWARE = true
const LOCAL_DEFAULT_AUTO_SKELETON_NOTES = false
const LOCAL_DEFAULT_CONTEXT_TAX_WARN_PERCENT = 25

/** 设置路由路径；与按钮状态路由同源注册。 */
export const SETTINGS_ROUTE = '/dsh-longscroll/settings'

/** 允许从界面保存的配置键（`retainRatio` 仅作底层校验，不属于常用设置）。 */
export const SETTINGS_EDITABLE_KEYS = Object.freeze([
  'enabled',
  'auto',
  'thresholdRatio',
  'minAddedTokens',
  'fallbackBufferTokens',
  'maxToolOutputTokens',
  'autoContinue',
  'continueOnTruncation',
  'maxTruncatedContinues',
  'maxConsecutiveRecoveries',
  'requireNotes',
  'inlineNotes',
  'keepCurrentTurn',
  'pinnedConstraints',
  'maxNotesTokens',
  'providerThresholds',
  'routeThresholds',
  'thresholdTokens',
  'notesDir',
  'pruneToolResults',
  'pruneToolResultsObserve',
  'pruneToolResultMinChars',
  'pruneToolResultKeepRecent',
  'crossSessionJournal',
  'pruneStaged',
  'autoRecall',
  'autoRecallTopK',
  'autoRecallMaxChars',
  'showCostEstimate',
  'costCacheReadPerM',
  'costCacheMissPerM',
  'costOutputPerM',
  'degradationGuard',
  'degradationTriggerRatio',
  'degradationMinTurns',
  'degradationUsageFloor',
  'retainRecentTokens',
  'windowTokens',
  'pruneEntityAware',
  'autoSkeletonNotes',
  'contextTaxWarnPercent',
])

const EDITABLE = new Set(SETTINGS_EDITABLE_KEYS)
const MAX_BODY_BYTES = 64 * 1024

/** 出厂默认配置（保存“恢复默认”时写入的最小完整对象；不含 notesDir）。 */
export function settingsDefaults() {
  return {
    enabled: true,
    auto: true,
    thresholdRatio: DEFAULT_THRESHOLD_RATIO,
    minAddedTokens: DEFAULT_MIN_ADDED_TOKENS,
    fallbackBufferTokens: 8192,
    maxToolOutputTokens: 8192,
    providerThresholds: { ...DEFAULT_PROVIDER_THRESHOLDS },
    routeThresholds: {},
    thresholdTokens: LOCAL_DEFAULT_THRESHOLD_TOKENS,
    autoContinue: DEFAULT_AUTO_CONTINUE,
    continueOnTruncation: LOCAL_DEFAULT_CONTINUE_ON_TRUNCATION,
    maxTruncatedContinues: LOCAL_DEFAULT_MAX_TRUNCATED_CONTINUES,
    maxConsecutiveRecoveries: DEFAULT_MAX_CONSECUTIVE_RECOVERIES,
    requireNotes: DEFAULT_REQUIRE_NOTES,
    inlineNotes: LOCAL_DEFAULT_INLINE_NOTES,
    keepCurrentTurn: DEFAULT_KEEP_CURRENT_TURN,
    pinnedConstraints: [],
    maxNotesTokens: DEFAULT_MAX_NOTES_TOKENS,
    pruneToolResults: LOCAL_DEFAULT_PRUNE_TOOL_RESULTS,
    pruneToolResultsObserve: LOCAL_DEFAULT_PRUNE_TOOL_RESULTS_OBSERVE,
    pruneToolResultMinChars: LOCAL_DEFAULT_PRUNE_TOOL_RESULT_MIN_CHARS,
    pruneToolResultKeepRecent: LOCAL_DEFAULT_PRUNE_TOOL_RESULT_KEEP_RECENT,
    crossSessionJournal: LOCAL_DEFAULT_CROSS_SESSION_JOURNAL,
    pruneStaged: LOCAL_DEFAULT_PRUNE_STAGED,
    autoRecall: LOCAL_DEFAULT_AUTO_RECALL,
    autoRecallTopK: LOCAL_DEFAULT_AUTO_RECALL_TOPK,
    autoRecallMaxChars: LOCAL_DEFAULT_AUTO_RECALL_MAX_CHARS,
    showCostEstimate: LOCAL_DEFAULT_SHOW_COST_ESTIMATE,
    costCacheReadPerM: LOCAL_DEFAULT_COST_CACHE_READ_PER_M,
    costCacheMissPerM: LOCAL_DEFAULT_COST_CACHE_MISS_PER_M,
    costOutputPerM: LOCAL_DEFAULT_COST_OUTPUT_PER_M,
    degradationGuard: LOCAL_DEFAULT_DEGRADATION_GUARD,
    degradationTriggerRatio: LOCAL_DEFAULT_DEGRADATION_TRIGGER_RATIO,
    degradationMinTurns: LOCAL_DEFAULT_DEGRADATION_MIN_TURNS,
    degradationUsageFloor: LOCAL_DEFAULT_DEGRADATION_USAGE_FLOOR,
    retainRecentTokens: LOCAL_DEFAULT_RETAIN_RECENT_TOKENS,
    windowTokens: { ...LOCAL_DEFAULT_WINDOW_TOKENS },
    pruneEntityAware: LOCAL_DEFAULT_PRUNE_ENTITY_AWARE,
    autoSkeletonNotes: LOCAL_DEFAULT_AUTO_SKELETON_NOTES,
    contextTaxWarnPercent: LOCAL_DEFAULT_CONTEXT_TAX_WARN_PERCENT,
  }
}

/** GET 返回给表单的当前生效值（默认值已展开，notesDir 为实际生效目录）。 */
export function publicSettingsConfig(cfg, notesRoot) {
  return {
    enabled: cfg.enabled,
    auto: cfg.auto,
    thresholdRatio: cfg.thresholdRatio,
    minAddedTokens: cfg.minAddedTokens,
    fallbackBufferTokens: cfg.fallbackBufferTokens,
    maxToolOutputTokens: cfg.maxToolOutputTokens,
    autoContinue: cfg.autoContinue,
    continueOnTruncation: cfg.continueOnTruncation,
    maxTruncatedContinues: cfg.maxTruncatedContinues,
    maxConsecutiveRecoveries: cfg.maxConsecutiveRecoveries,
    requireNotes: cfg.requireNotes,
    inlineNotes: cfg.inlineNotes,
    keepCurrentTurn: cfg.keepCurrentTurn,
    pinnedConstraints: [...cfg.pinnedConstraints],
    maxNotesTokens: cfg.maxNotesTokens,
    providerThresholds: { ...cfg.providerThresholds },
    routeThresholds: { ...cfg.routeThresholds },
    thresholdTokens: cfg.thresholdTokens,
    notesDir: notesRoot,
    pruneToolResults: cfg.pruneToolResults,
    pruneToolResultsObserve: cfg.pruneToolResultsObserve,
    pruneToolResultMinChars: cfg.pruneToolResultMinChars,
    pruneToolResultKeepRecent: cfg.pruneToolResultKeepRecent,
    crossSessionJournal: cfg.crossSessionJournal,
    pruneStaged: cfg.pruneStaged,
    autoRecall: cfg.autoRecall,
    autoRecallTopK: cfg.autoRecallTopK,
    autoRecallMaxChars: cfg.autoRecallMaxChars,
    showCostEstimate: cfg.showCostEstimate,
    costCacheReadPerM: cfg.costCacheReadPerM,
    costCacheMissPerM: cfg.costCacheMissPerM,
    costOutputPerM: cfg.costOutputPerM,
    degradationGuard: cfg.degradationGuard,
    degradationTriggerRatio: cfg.degradationTriggerRatio,
    degradationMinTurns: cfg.degradationMinTurns,
    degradationUsageFloor: cfg.degradationUsageFloor,
    retainRecentTokens: cfg.retainRecentTokens,
    windowTokens: { ...cfg.windowTokens },
    pruneEntityAware: cfg.pruneEntityAware,
    autoSkeletonNotes: cfg.autoSkeletonNotes,
    contextTaxWarnPercent: cfg.contextTaxWarnPercent,
  }
}

/** 校验补丁形状：必须是普通对象，且只含允许从界面保存的键。 */
export function validateSettingsPatchShape(patch) {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch))
    throw new Error('settings patch 必须是对象')
  for (const key of Object.keys(patch)) {
    if (!EDITABLE.has(key))
      throw new Error(`未知设置项：\`${key}\`（可保存的键：${SETTINGS_EDITABLE_KEYS.join(', ')}）`)
  }
  return patch
}

/**
 * 把补丁合并到当前配置并校验：返回合并后的 raw config。
 * 值 `null` 表示移除该键（目前用于 notesDir 回到默认目录）。
 * 抛出的错误直接给界面展示（由 resolveConfig 点名具体键）。
 */
export function applySettingsPatch(current, patch) {
  const base = typeof current === 'object' && current !== null && !Array.isArray(current) ? current : {}
  const next = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete next[key]
      continue
    }
    if (key === 'pinnedConstraints' && Array.isArray(value)) {
      next[key] = value.map((rule) => (typeof rule === 'string' ? rule.trim() : rule)).filter((rule) => rule !== '')
      continue
    }
    next[key] = value
  }
  resolveConfig(next)
  return next
}

/** 读请求体（JSON），带 64 KiB 上限；错误带 statusCode 便于直接映射成 HTTP 状态。 */
async function readJsonBody(req) {
  const chunks = []
  let size = 0
  if (req !== null && typeof req === 'object' && req.body !== undefined && typeof req[Symbol.asyncIterator] !== 'function') {
    // 测试或已解析中间件：接受现成对象。
    return req.body
  }
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_BODY_BYTES) {
      const error = new Error('请求体过大')
      error.statusCode = 413
      throw error
    }
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '')
    return {}
  try {
    return JSON.parse(text)
  } catch {
    const error = new Error('请求体不是合法 JSON')
    error.statusCode = 400
    throw error
  }
}

function cleanError(error) {
  const message = error instanceof Error ? error.message : String(error)
  return message.slice(0, 500)
}

function safeCall(fn) {
  try {
    return fn()
  } catch {
    return undefined
  }
}

/**
 * 注册设置路由（GET 读取 + POST 保存/恢复默认）。
 *
 * deps.getConfig / getNotesRoot / getState 从插件闭包读取当前生效值；
 * getEntry 返回 `ctx.fiber.entry`，getEditor 返回可选的 `configEditor` 服务。
 * 无 webServer 时跳过；路由注册失败只记日志，不影响插件其余功能。
 */
export function registerSettingsRoute(ctx, deps) {
  let webServer
  try {
    webServer = ctx.webServer
  } catch {
    webServer = undefined
  }
  if (webServer === undefined || typeof webServer.register !== 'function') {
    deps.logger.info('dsh-longscroll: no webServer service in this profile — settings route skipped')
    return
  }
  const respond = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  const view = () => {
    const cfg = deps.getConfig()
    const entry = safeCall(() => deps.getEntry())
    const editor = safeCall(() => deps.getEditor())
    const writable = Boolean(entry && editor && typeof editor.edit === 'function')
    return {
      ok: true,
      route: SETTINGS_ROUTE,
      config: publicSettingsConfig(cfg, deps.getNotesRoot()),
      defaults: settingsDefaults(),
      state: deps.getState(),
      writable,
      ...(writable ? {} : { reason: '当前 profile 未提供 configEditor 或插件 entry，无法从界面保存配置（仍可在 profile 的 cordis.patch.yml 中修改 config）' }),
    }
  }
  const handler = async (req, res) => {
    const method = req.method ?? 'GET'
    if (method === 'GET') {
      try {
        respond(res, 200, view())
      } catch (error) {
        respond(res, 500, { ok: false, error: '读取设置失败：' + cleanError(error) })
      }
      return
    }
    if (method !== 'POST') {
      respond(res, 405, { ok: false, reason: 'method-not-allowed' })
      return
    }
    let body
    try {
      body = await readJsonBody(req)
    } catch (error) {
      respond(res, error.statusCode ?? 400, { ok: false, error: '请求体无效：' + cleanError(error) })
      return
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      respond(res, 400, { ok: false, error: '请求体必须是 JSON 对象' })
      return
    }
    const reset = body.reset === true
    const patch = body.patch
    if (reset && patch !== undefined) {
      respond(res, 400, { ok: false, error: 'reset 与 patch 不能同时提交' })
      return
    }
    if (!reset) {
      if (patch === undefined) {
        respond(res, 400, { ok: false, error: '缺少 patch（或使用 {"reset": true} 恢复默认）' })
        return
      }
      try {
        validateSettingsPatchShape(patch)
      } catch (error) {
        respond(res, 400, { ok: false, error: cleanError(error) })
        return
      }
    }
    const entry = safeCall(() => deps.getEntry())
    const editor = safeCall(() => deps.getEditor())
    if (!entry || !editor || typeof editor.edit !== 'function') {
      respond(res, 503, { ok: false, error: '当前 profile 不支持从界面保存配置（configEditor 或插件 entry 不可用）' })
      return
    }
    try {
      await editor.edit(entry, (current) => {
        if (reset) {
          const defaults = settingsDefaults()
          resolveConfig(defaults)
          return defaults
        }
        return applySettingsPatch(current, patch)
      })
      respond(res, 200, { ok: true, saved: true, reset })
    } catch (error) {
      respond(res, 422, { ok: false, error: cleanError(error) })
    }
  }
  ctx.effect(() => {
    try {
      const dispose = webServer.register({ kind: 'exact', path: SETTINGS_ROUTE, handler })
      deps.logger.info('dsh-longscroll: settings route registered at ' + SETTINGS_ROUTE)
      return typeof dispose === 'function' ? dispose : undefined
    } catch (error) {
      deps.logger.warn('dsh-longscroll: settings route registration failed — ' + (error instanceof Error ? error.message : String(error)))
      return undefined
    }
  }, 'dsh-longscroll: settings route')
}
