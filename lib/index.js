/**
 * dsh-longscroll — 面向 DeepSeek Harness 的零模型调用上下文窗口自动管理。
 *
 * 五个组件，全部在 apply() 内装配，fiber dispose 时一并销毁（生命周期卫生：
 * 无模块级状态、无泄漏监听器）：
 *  1. get_context_remaining — 实时预算可见性
 *  2. ctx_notes             — 逐会话工作笔记（跨换窗存活）
 *  3. ctx_history           — 回查被换窗归档的原始事件
 *  4. new_context           — 模型主动请求新窗口
 *  5. RolloverCompactionEngine — 阈值/溢出/new_context 换窗引擎，配零模型调用
 *     的交接模板与收尾提醒。
 * @module dsh-longscroll
 */
import { mkdirSync, writeFileSync, readFileSync, appendFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { compactCheckpointSource } from '@deepseek-ai/dsh-compaction'
import { CONTEXT_WINDOW_EXCEEDED_CODE } from '@deepseek-ai/dsh-llm'
import { resolveConfig, estimateTokens, thresholdFor, rolloverHeadroomTokens, rolloverThresholdTokens, truncateToTokens } from './config.js'
import { buildHudView, formatTokens, pruningLine, ledgerLines, degenerationLine } from './hud.js'
import { parseSegments } from './notes.js'
import { estimateStepPace } from './pace.js'
import { NotesStore } from './notes.js'
import { SessionArchiveReader, renderWindowListing, sessionEvents } from './history.js'
import { measureBudget, prepareBudget, wrapUpAdvice } from './budget.js'
import { requestRollover, consumeRollover } from './new-context.js'
import { attachReminder } from './reminder.js'
import { RolloverCompactionEngine, windowGeneration, deriveNotesFreshness } from './rollover.js'
import { registerLongscrollCommand } from './command.js'
import { registerStateRoute, registerHandoffRoute, mergeSessionLedger, windowAvailability, framedCheckpointTokenEstimate } from './state.js'
import { ToolResultPruneManager } from './prune.js'
import { ContinuationWatch } from './continue.js'
import { buildRolloverLedgerEntry } from './ledger.js'
import { subscribeRuntime } from './runtime.js'
import { registerSettingsRoute } from './settings.js'
import { buildContextLedger } from './context-ledger.js'
import { analyzeDegeneration } from './degeneration.js'
import { buildHandoverPack, handoverFileName } from './handover.js'
import { TaskCardStore, buildTaskCardView, taskCardView, renderTaskCardText } from './task-card.js'
import { JournalStore, installJournalHooks, buildSessionJournal as buildSessionJournalSafe } from './journal.js'
import { computeCostView, costDetailLines } from './cost.js'
import { computeDegradationGuard, guardLine } from './guard.js'
import { summarizeRolloverRows, readRolloverLedger, renderReviewHistory } from './review.js'
import { ResumeStore, installResumeHooks, registerResumeRoute } from './resume.js'

export const name = 'dsh-longscroll'
// 'webServer' 支撑输入框按钮的可用性路由，'agents' 为该路由解析活跃会话
// （cordis 规则：插件触碰的每个 ctx.<service> 都必须在这里声明——未声明的访问会抛错）。
export const inject = ['tools', 'commands', 'llm', 'tokenMeter', 'sessions', 'sessionProjections', 'webServer', 'agents']
export { Config } from './config.js'

const PLUGIN = 'dsh-longscroll'

/** 从 package.json 读版本号；读不到时返回 unknown（仅用于只读状态展示）。 */
function readPluginVersion() {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version ?? 'unknown'
  } catch {
    return 'unknown'
  }
}
/** 运维探针中两条相同拒绝记录的最小间隔（热路径写节流）。 */
const REFUSAL_STATE_COOLDOWN_MS = 30_000

/** 要求一次带 agent 会话的执行；没有归属会话时工具毫无意义。 */
function requireAgent(exec, toolName) {
  if (!exec.agent)
    throw new Error(`${PLUGIN}: ${toolName} was called without an owning agent session`)
  return exec.agent
}

export function apply(ctx, config) {
  const cfg = resolveConfig(config)
  if (!cfg.enabled) {
    ctx.logger.info(`${PLUGIN}: disabled by configuration (enabled=false) — no tools, no engine`)
    // 停用时仍保留设置路由与一个 disabled 状态路由：用户可以在 Settings 里重新
    // 打开，而不用手改 profile YAML；输入框白猫按钮据 disabled 状态隐藏，不再
    // 成为点了没反应的死按钮。工具、命令、引擎、提醒、自动续跑全部不注册。
    const disabledNotesRoot = cfg.notesDir ?? dshHomePath(`${PLUGIN}/notes`)
    try {
      registerStateRoute(ctx, {
        engineMounted: false,
        slotHolder: null,
        pinnedCount: cfg.pinnedConstraints.length,
        logger: ctx.logger,
        disabled: true,
      })
    } catch (error) {
      ctx.logger.warn(`${PLUGIN}: disabled state route could not be registered — ${error instanceof Error ? error.message : String(error)}`)
    }
    try {
      registerSettingsRoute(ctx, {
        logger: ctx.logger,
        getConfig: () => cfg,
        getNotesRoot: () => disabledNotesRoot,
        getEntry: () => ctx.fiber?.entry,
        getEditor: () => ctx.get('configEditor'),
        getState: () => ({
          version: readPluginVersion(),
          engineMounted: false,
          slotHolder: null,
          disabled: true,
          effectiveThresholds: { default: cfg.thresholdRatio, ...cfg.providerThresholds, ...cfg.routeThresholds },
          rolloverCount: 0,
          lastRolloverAt: null,
          lastRolloverTrigger: null,
          auto: cfg.auto,
          autoContinue: cfg.autoContinue,
          continueOnTruncation: cfg.continueOnTruncation,
          inlineNotes: cfg.inlineNotes,
          keepCurrentTurn: cfg.keepCurrentTurn,
          requireNotes: cfg.requireNotes,
          pinnedRuleCount: cfg.pinnedConstraints.length,
          maxNotesTokens: cfg.maxNotesTokens,
          pruneToolResults: cfg.pruneToolResults,
          pruneToolResultsObserve: cfg.pruneToolResultsObserve,
          pruneToolResultMinChars: cfg.pruneToolResultMinChars,
          pruneToolResultKeepRecent: cfg.pruneToolResultKeepRecent,
          crossSessionJournal: cfg.crossSessionJournal,
          pruneStaged: cfg.pruneStaged,
          pruning: {
            enabled: false,
            observeEnabled: false,
            configured: cfg.pruneToolResults,
            observeConfigured: cfg.pruneToolResultsObserve,
            observe: {
              passes: 0, candidates: 0, tokensWouldSaveEstimate: 0, charsWouldRemove: 0, lastAt: null, lastEntries: [],
            },
          },
          ledgerFile: join(dshHomePath(PLUGIN), 'rollovers.jsonl'),
          notesDir: disabledNotesRoot,
        }),
      })
    } catch (error) {
      ctx.logger.warn(`${PLUGIN}: settings route could not be registered — ${error instanceof Error ? error.message : String(error)}`)
    }
    return
  }

  const notesRoot = cfg.notesDir ?? dshHomePath(`${PLUGIN}/notes`)
  const notes = new NotesStore(notesRoot)
  const taskCards = new TaskCardStore(join(dshHomePath(PLUGIN), 'task-cards'))
  const journalStore = new JournalStore(join(dshHomePath(PLUGIN), 'journal'))
  const pending = new WeakSet()
  // 会话内实测校准（1.11.0）：遇到 CONTEXT_WINDOW_EXCEEDED 后把本会话的有效
  // 窗口收紧到实测上界，只影响本进程内该会话，不写回配置。上限 64 条。
  const sessionCalibratedWindows = new Map()
  const SESSION_WINDOW_LIMIT = 64
  const sessionWindowFor = (provider, model, sessionId) => {
    if (typeof sessionId !== 'string' || sessionId === '')
      return undefined
    const entry = sessionCalibratedWindows.get(sessionId)
    if (entry === undefined)
      return undefined
    if (entry.provider !== provider || entry.model !== model)
      return undefined
    return entry.window
  }
  const setSessionWindowFor = (sessionId, entry) => {
    if (typeof sessionId !== 'string' || sessionId === '')
      return null
    if (entry === null || entry === undefined) {
      sessionCalibratedWindows.delete(sessionId)
      return null
    }
    const window = Number.isFinite(entry.window) ? Math.max(1024, Math.floor(entry.window)) : null
    if (window === null)
      return null
    sessionCalibratedWindows.delete(sessionId)
    sessionCalibratedWindows.set(sessionId, {
      provider: entry.provider,
      model: entry.model,
      window,
      declaredWindow: Number.isFinite(entry.declaredWindow) ? entry.declaredWindow : null,
      observedUpperBound: Number.isFinite(entry.observedUpperBound) ? Math.round(entry.observedUpperBound) : null,
      at: typeof entry.at === 'string' ? entry.at : new Date().toISOString(),
    })
    while (sessionCalibratedWindows.size > SESSION_WINDOW_LIMIT)
      sessionCalibratedWindows.delete(sessionCalibratedWindows.keys().next().value)
    return sessionCalibratedWindows.get(sessionId)
  }
  const windowMeasureOptions = () => ({ windowOverrides: cfg.windowTokens, sessionWindowFor })
  const measureWithOverrides = (agent, signal) => measureBudget(ctx, agent, signal, windowMeasureOptions())

  // ── 引擎（换窗压缩）——谦让式占用槽位 ───────────────────────────────────
  // `compaction` 服务是单槽（dsh-glm 的压缩引擎、kiro、compaction-basic 都挂在
  // 那里）。检测只靠构造期 catch：ctx.get('compaction') 探针本身会强制实例化
  // 一个惰性声明的引擎，在干净 profile 上反而占掉自己的槽位（已在 headless 观察
  // 到——探针是自败的）。构造器的 provide() 与既有持有者冲突时让位，回退到
  // 工具 + 提醒模式。
  let engineMounted = true
  let slotHolder = 'unknown'
  let engine = null
  // 可选的 toolResultPruner 服务是第三方实现，可能落后于运行中的 dsh
  // （旧的副本仍读已移除的 session.events，会在基础压缩内部中断每次换窗）。
  // 换窗归档整窗并从区间选择推导保留，先剪工具输出在这里毫无收益——隔离该服务，
  // 让引擎永不咨询它。
  const engineCtx = ctx.isolate('toolResultPruner')
  // 隔离是整个上下文的影子，所以要证明确实生效——no-op 会把落后的 pruner 悄悄
  // 还回引擎。隔离视图的 get 在不实例化服务时会报 undefined（服务表以 isolate
  // 影子为键），所以正常情形下探针是免费的。
  // 取舍（README 说明）：隔离同时把手动 /longscroll 路径的 pruner 藏了起来，
  // 因此手动路径压缩不先剪枝。
  if (engineCtx.get('toolResultPruner') !== undefined) {
    ctx.logger.warn(`${PLUGIN}: ctx.isolate('toolResultPruner') did not take effect — a lagging pruner can abort rollovers`)
  }
  let lastRefusal = { reason: '', at: 0 }
  let pruneManager = null
  // 统一的换窗记账：host 引擎与 preset 隔离域里 engine-only 实例的遥测都汇入
  // 这里（后者经 lib/runtime.js 进程桥到达），保证 engine-state 与审计账本只有
  // 一个写入口。引用的 runtimeState/writeState/functioning/ledgerFile 都在 apply
  // 稍后才初始化；这些函数只会在插件完成装配后被调用。
  function readProjectionValues(session, keys) {
    try {
      const snapshot = ctx.sessionProjections?.getProjections?.(session, keys)
      const values = snapshot?.values
      return values !== null && typeof values === 'object' ? values : null
    } catch {
      return null
    }
  }
  function readTokenUsageProjection(session) {
    const values = readProjectionValues(session, ['tokenUsage'])
    const raw = values?.tokenUsage
    if (raw === null || raw === undefined || typeof raw !== 'object')
      return null
    return {
      uncachedInputTokens: raw.uncachedInputTokens,
      outputTokens: raw.outputTokens,
      cacheReadTokens: raw.cacheReadTokens,
      cacheWriteTokens: raw.cacheWriteTokens,
    }
  }
  function readContextLedgerFor(session, events) {
    if (session === null || session === undefined)
      return null
    try {
      const values = readProjectionValues(session, ['tokenUsage', 'contextBreakdown'])
      let nodes = null
      try {
        nodes = ctx.tokenMeter?.measure?.(session)?.nodes ?? null
      } catch {
        nodes = null
      }
      const rolloverLedger = runtimeState.rolloverLedger !== null
        && typeof runtimeState.rolloverLedger === 'object'
        && runtimeState.rolloverLedger.sessionId === session.id
        ? runtimeState.rolloverLedger
        : null
      return buildContextLedger({
        breakdown: values?.contextBreakdown,
        usage: values?.tokenUsage,
        baselineUsage: rolloverLedger?.baselineUsage ?? null,
        baselineSessionId: rolloverLedger?.sessionId,
        sessionId: session.id,
        rolloverLedger,
        events,
        nodes,
      })
    } catch {
      return null
    }
  }
  function recordRollover(info) {
    const payload = info ?? {}
    const at = new Date().toISOString()
    let baselineUsage = null
    try {
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : ''
      const live = sessionId === '' ? undefined : ctx.agents?.get?.(sessionId)
      baselineUsage = live?.session ? readTokenUsageProjection(live.session) : null
    } catch {
      baselineUsage = null
    }
    const rolloverLedger = {
      at,
      trigger: typeof payload.trigger === 'string' ? payload.trigger : 'unknown',
      sessionId: typeof payload.sessionId === 'string' ? payload.sessionId : null,
      shadowedEvents: Number.isFinite(payload.shadowedEvents) ? Math.max(0, Math.round(payload.shadowedEvents)) : 0,
      shadowedTokens: Number.isFinite(payload.shadowedTokens) ? Math.max(0, Math.round(payload.shadowedTokens)) : 0,
      baselineUsage,
    }
    let entry = null
    try {
      entry = buildRolloverLedgerEntry({
        ...payload,
        baselineUsage,
        pruneResults: runtimeState.pruning?.resultsPruned,
        pruneTokens: runtimeState.pruning?.tokensSavedEstimate,
      })
    } catch {
      entry = null
    }
    try {
      writeState({
        rolloverCount: runtimeState.rolloverCount + 1,
        lastRolloverAt: at,
        lastRolloverTrigger: payload.trigger ?? 'unknown',
        rolloverLedger,
        ...(entry !== null ? { recentRollovers: [...(Array.isArray(runtimeState.recentRollovers) ? runtimeState.recentRollovers : []), entry].slice(-20) } : {}),
      })
    } catch { /* observability must never break a rollover */ }
    try {
      mkdirSync(dirname(ledgerFile), { recursive: true })
      appendFileSync(ledgerFile, `${JSON.stringify(entry ?? buildRolloverLedgerEntry(payload))}\n`, 'utf8')
    } catch (error) {
      ctx.logger.warn(`${PLUGIN}: could not append rollovers.jsonl: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  function recordRolloverRefusal(info) {
    // 无法提交的请求会在每步重试，相同的拒绝合并记录，而不是每次都重写探针。
    const now = Date.now()
    if (info.reason === lastRefusal.reason && now - lastRefusal.at < REFUSAL_STATE_COOLDOWN_MS)
      return
    lastRefusal = { reason: info.reason, at: now }
    const at = new Date(now).toISOString()
    // 拒绝是解释「已在墙上方却仍不换窗」的唯一信号；按会话保留，免得被另一个
    // 会话的写入抹掉。
    const refused = functioning()
    refused.sessions = mergeSessionLedger(refused.sessions, info.sessionId, { at, refusal: info.reason })
    writeState({ lastRolloverRefusedAt: at, lastRolloverRefusedReason: info.reason, functioning: { ...refused } })
  }
  function recordPruning(info) {
    try {
      const pruning = runtimeState.pruning
      const entries = Array.isArray(info?.entries) ? info.entries : []
      if (info?.observe === true) {
        const observed = pruning.observe ?? {
          passes: 0,
          candidates: 0,
          charsWouldRemove: 0,
          tokensWouldSaveEstimate: 0,
          lastAt: null,
          lastSessionId: null,
          lastTrigger: null,
          lastWindowNo: null,
          lastEntries: [],
        }
        observed.passes += 1
        observed.candidates += Number.isFinite(info?.resultsPruned) ? info.resultsPruned : entries.length
        observed.charsWouldRemove += Number.isFinite(info?.charsRemoved) ? info.charsRemoved : 0
        observed.tokensWouldSaveEstimate += Number.isFinite(info?.tokensSavedEstimate) ? info.tokensSavedEstimate : 0
        observed.lastAt = typeof info?.at === 'string' ? info.at : new Date().toISOString()
        observed.lastSessionId = typeof info?.sessionId === 'string' ? info.sessionId : null
        observed.lastTrigger = typeof info?.trigger === 'string' ? info.trigger : null
        observed.lastWindowNo = Number.isFinite(info?.windowNo) ? info.windowNo : null
        observed.lastEntries = entries.slice(0, 8).map((entry) => ({
          originalSeq: entry.originalSeq ?? null,
          toolName: entry.toolName ?? null,
          charsBefore: entry.charsBefore ?? null,
          charsAfter: entry.charsAfter ?? null,
          savedTokens: entry.savedTokens ?? null,
          kind: entry.kind ?? null,
          level: entry.level ?? 1,
        }))
        pruning.observe = observed
        writeState({ pruning: { ...pruning } })
        return
      }
      pruning.passes += 1
      pruning.resultsPruned += Number.isFinite(info?.resultsPruned) ? info.resultsPruned : entries.length
      pruning.charsRemoved += Number.isFinite(info?.charsRemoved) ? info.charsRemoved : 0
      pruning.tokensSavedEstimate += Number.isFinite(info?.tokensSavedEstimate) ? info.tokensSavedEstimate : 0
      pruning.lastAt = typeof info?.at === 'string' ? info.at : new Date().toISOString()
      pruning.lastSessionId = typeof info?.sessionId === 'string' ? info.sessionId : null
      pruning.lastMode = typeof info?.mode === 'string' ? info.mode : null
      pruning.lastTrigger = typeof info?.trigger === 'string' ? info.trigger : null
      pruning.lastWindowNo = Number.isFinite(info?.windowNo) ? info.windowNo : null
      pruning.lastMeasuredSavings = typeof info?.tokensBefore === 'number' && typeof info?.tokensAfter === 'number'
        ? Math.max(0, info.tokensBefore - info.tokensAfter)
        : null
      pruning.lastEntries = entries.slice(0, 8).map((entry) => ({
        originalSeq: entry.originalSeq ?? null,
        replacementSeq: entry.replacementSeq ?? null,
        toolName: entry.toolName ?? null,
        charsBefore: entry.charsBefore ?? null,
        charsAfter: entry.charsAfter ?? null,
        savedTokens: entry.savedTokens ?? null,
        kind: entry.kind ?? null,
        level: entry.level ?? 1,
      }))
      writeState({ pruning: { ...pruning } })
    } catch (error) {
      ctx.logger.warn(`${PLUGIN}: could not record pruning telemetry: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  function recordBudgetDegraded(failures) {
    writeState({ budgetDegraded: true, budgetConsecutiveFailures: failures })
  }
  // 陈旧的 vendored kernel（0.1.x）把检查点框成 {kind:'plugin'}，会话格式 v4 会
  // 在 append 时拒绝——每次换窗都中断整个回合。在这种内核上拒绝挂载引擎，
  // 而不是弄坏会话。
  const checkpointKind = compactCheckpointSource('probe').kind
  const staleKernel = checkpointKind === 'plugin'
  if (staleKernel) {
    engineMounted = false
    slotHolder = 'stale kernel'
    ctx.logger.error(`${PLUGIN}: the loaded @deepseek-ai/dsh-compaction frames checkpoints as kind "plugin" (retired by session format v4) — rollover engine NOT mounted. Remove the vendored @deepseek-ai packages from this plugin's node_modules so the host kernel is used.`)
  }
  // 压力带按 provider 设门；basic 在 super.compactIfNeeded 内部会重新校验自己的
  // 单一阈值，所以传给它的是最低的那个，否则低于默认值的 provider 覆盖会被否决。
  // 1.9.x：每会话临时阈值覆盖（Map，进程内有效，不写配置）；解析顺序：
  // 本会话临时覆盖 > routeThresholds > providerThresholds > thresholdRatio。
  const sessionThresholds = new Map()
  const SESSION_THRESHOLD_LIMIT = 64
  const providerThresholdFor = (provider, model, sessionId) => {
    const override = typeof sessionId === 'string' ? sessionThresholds.get(sessionId) : undefined
    return typeof override === 'number' ? override : thresholdFor(cfg, provider, model)
  }
  const sessionThresholdOf = (sessionId) => (typeof sessionId === 'string' ? sessionThresholds.get(sessionId) ?? null : null)
  function setSessionThresholdFor(sessionId, value) {
    if (typeof sessionId !== 'string' || sessionId === '')
      throw new Error(`${PLUGIN}: session threshold requires a live session id`)
    if (value === null || value === undefined) {
      sessionThresholds.delete(sessionId)
    } else {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value >= 1)
        throw new Error(`${PLUGIN}: session threshold must be a number in (0, 1)`)
      sessionThresholds.delete(sessionId)
      sessionThresholds.set(sessionId, value)
      while (sessionThresholds.size > SESSION_THRESHOLD_LIMIT)
        sessionThresholds.delete(sessionThresholds.keys().next().value)
    }
    try {
      writeState({ sessionThresholdOverrides: Object.fromEntries(sessionThresholds) })
    } catch { /* state probe must never break the command */ }
    return sessionThresholds.get(sessionId) ?? null
  }
  const basicThresholdRatio = Math.min(cfg.thresholdRatio, ...Object.values(cfg.providerThresholds), ...Object.values(cfg.routeThresholds ?? {}))
  let observeEvaluate = () => {}
  let observeSkip = () => {}
  let observeForeign = () => {}
  if (!staleKernel) try {
    // 显式给 base 一个低于有效阈值的 retainRatio：base 自带默认 0.16，用户若把
    // thresholdRatio 设得低于 0.16（如 0.05 做测试/小窗口），不传会让 base 校验
    // 直接抛错、整个插件装不起来。本引擎的换窗路径不使用 base 留尾，值只过校验。
    engine = new RolloverCompactionEngine(engineCtx, { thresholdRatio: basicThresholdRatio, auto: false, ...(cfg.retainRatio === undefined ? { retainRatio: Math.min(0.16, basicThresholdRatio / 2) } : { retainRatio: cfg.retainRatio }) }, {
      thresholdRatio: cfg.thresholdRatio,
      thresholdFor: providerThresholdFor,
      thresholdTokens: cfg.thresholdTokens,
      fallbackBufferTokens: cfg.fallbackBufferTokens,
      minAddedTokens: cfg.minAddedTokens,
      auto: cfg.auto,
      logger: ctx.logger,
      onEvaluate: (info) => observeEvaluate(info),
      onSkip: (info) => observeSkip(info),
      onForeignCompaction: (info) => observeForeign(info),
      onRollover: (info) => recordRollover(info),
      onRolloverRefused: (info) => recordRolloverRefusal(info),
      onBudgetDegraded: (failures) => recordBudgetDegraded(failures),
      keepCurrentTurn: cfg.keepCurrentTurn,
      pinnedConstraints: cfg.pinnedConstraints,
      requireNotes: cfg.requireNotes,
      inlineNotes: cfg.inlineNotes,
      maxNotesTokens: cfg.maxNotesTokens,
      hasNotes: (sessionId) => notes.hasNotes(sessionId),
      lastNoteWrittenAt: (sessionId) => notes.lastWrittenAtMs(sessionId),
      readNotes: (sessionId) => notes.readForHandoff(sessionId, cfg.maxNotesTokens),
      autoRecall: cfg.autoRecall,
      autoRecallTopK: cfg.autoRecallTopK,
      autoRecallMaxChars: cfg.autoRecallMaxChars,
      autoSkeletonNotes: cfg.autoSkeletonNotes,
      retainRecentTokens: cfg.retainRecentTokens,
      degradationGuard: cfg.degradationGuard,
      degradationTriggerRatio: cfg.degradationTriggerRatio,
      degradationMinTurns: cfg.degradationMinTurns,
      degradationUsageFloor: cfg.degradationUsageFloor,
      windowTokens: cfg.windowTokens,
      sessionWindowFor,
    }, pending)
    // basic 的构造器在当前 fiber 上注册监听；给需要显式 dispose 的宿主暴露一个防御性清理。
    ctx.effect(() => () => {
      ctx.logger.debug(`${PLUGIN}: engine listeners are fiber-managed and dropped with this plugin`)
    }, `${PLUGIN}: rollover engine`)
    void engine
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const holderMatch = /has been registered at <([^>]+)>/.exec(message)
    if (/service ["']?compaction["']? has been registered/i.test(message)) {
      engineMounted = false
      slotHolder = holderMatch?.[1] ?? 'another compaction engine'
    } else {
      throw error
    }
  }
  if (!engineMounted && !staleKernel) {
    ctx.logger.info(`${PLUGIN}: compaction slot occupied by ${slotHolder} — mounting tools + reminder only; rollover engine skipped (free the slot to enable it, see README)`)
  }

  // ── 在原始上下文上接自动压力/溢出监听 ──────────────────────────────────
  // basic 自己的监听注册在构造 ctx（isolate('toolResultPruner') 的影子）上，
  // 在活宿主上收不到 agent 生命周期事件（探针证实 2026-10-18：97% 用量的 pre-step
  // 从未到达 compactIfNeeded）。所以 basic 以 auto: false 运行，由本插件在
  // 原始 ctx 上接线（确实收得到 agent 事件——提醒用的同一 ctx）。
  if (engineMounted && engine && cfg.auto) {
    const overflowRetries = new WeakMap()
    // 1.8.0 窗口内工具结果减重：只在 auto + 本引擎接管压缩时启用；在引擎测量
    // 之前替换旧的大工具结果，让引擎随后看到的预算读数已经变小；若仍超线，
    // 引擎照常整窗换窗。
    if (cfg.pruneToolResults === true || cfg.pruneToolResultsObserve === true) {
      try {
        pruneManager = new ToolResultPruneManager({
          cfg,
          logger: ctx.logger,
          tokenMeter: ctx.tokenMeter,
          thresholdFor: providerThresholdFor,
          measure: (agent, signal) => measureWithOverrides(agent, signal),
          onPruned: (info) => recordPruning(info),
        })
      } catch (error) {
        pruneManager = null
        ctx.logger.warn(`${PLUGIN}: tool-result pruning unavailable — ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    ctx.on('agent/pre-step', async (payload, next) => {
      const { agent, signal } = payload
      if (!agent || signal?.aborted)
        return next()
      if (pruneManager !== null && !pending.has(agent.session)) {
        try {
          await pruneManager.maybePrune(agent, { signal })
        } catch (error) {
          ctx.logger.warn(`${PLUGIN}: tool-result pruning failed; leaving the window untouched — ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      try {
        const result = await engine.compactIfNeeded(agent, 'pressure', signal)
        if (result !== null)
          ctx.logger.info(`${PLUGIN}: step pressure rollover committed for ${agent.session.id}`)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        ctx.logger.warn(`${PLUGIN}: step compaction failed: ${message}; continuing the turn`)
      }
      // 官方引擎（或宿主引擎）抢先压缩时失配即报错：沉默正是过去「它在工作吗？」
      // 无解的全部原因。
      try {
        engine.noticeForeignCompactions(agent)
      } catch { /* probe must never break the step */ }
      return next()
    })
    ctx.on('agent/status', (payload) => {
      if (payload.status === 'idle' && payload.agent)
        overflowRetries.delete(payload.agent)
    })
    ctx.on('agent/request-error', async (payload, next) => {
      const { agent, failure, signal } = payload
      if (!agent || !failure || failure.code !== CONTEXT_WINDOW_EXCEEDED_CODE || signal?.aborted)
        return next()
      // 实测校准（1.11.0）：provider 已经用 CONTEXT_WINDOW_EXCEEDED 拒绝了这一次请求，
      // 当前测得的总量就是该路由实际容量的一个上界。把它收紧为本会话的有效窗口
      // （×0.95 留余量），后续阈值/提示/HUD 立即采用；不改配置文件、不跨会话传播。
      try {
        const budget = await measureWithOverrides(agent, signal)
        if (budget.windowSource !== 'calibrated' && Number.isFinite(budget.totalTokens) && budget.totalTokens > 0 && Number.isFinite(budget.contextWindow)) {
          const calibrated = Math.max(1024, Math.floor(Math.min(budget.contextWindow, budget.totalTokens) * 0.95))
          if (calibrated < budget.contextWindow) {
            const record = setSessionWindowFor(agent.session.id, {
              provider: budget.provider,
              model: budget.model,
              window: calibrated,
              declaredWindow: budget.declaredWindow,
              observedUpperBound: budget.totalTokens,
              at: new Date().toISOString(),
            })
            if (record !== null) {
              const key = `${budget.provider}/${budget.model}`
              const previous = runtimeState.windowCalibration !== null && typeof runtimeState.windowCalibration === 'object' ? runtimeState.windowCalibration : {}
              const next = { ...previous, [key]: { ...record, sessionId: agent.session.id } }
              const keys = Object.keys(next)
              while (keys.length > 8)
                delete next[keys.shift()]
              writeState({ windowCalibration: next })
              ctx.logger.warn(`${PLUGIN}: context overflow observed at ~${Math.round(budget.totalTokens)} tokens — calibrated this session's window from ${budget.contextWindow} to ${calibrated} (declared ${budget.declaredWindow ?? 'unknown'}; set windowTokens in settings to persist a route override)`)
            }
          }
        }
      } catch { /* calibration is best-effort; never block the overflow retry */ }
      const retries = overflowRetries.get(agent) ?? 0
      if (retries >= 1)
        return next()
      let result
      try {
        result = await engine.compactIfNeeded(agent, 'context-overflow', signal)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        ctx.logger.warn(`${PLUGIN}: context-overflow compaction failed: ${message}; preserving the original request error`)
        return next()
      }
      if (result === null || result === undefined)
        return next()
      overflowRetries.set(agent, retries + 1)
      return { kind: 'retry' }
    })
    ctx.logger.info(`${PLUGIN}: automatic pressure/overflow wiring registered on the raw context`)
  }

  // ── 命令：/longscroll（100% 无损换窗）──────────────────────────────
  registerLongscrollCommand(ctx, {
    engine: engineMounted ? engine : null,
    slotHolder: engineMounted ? slotHolder : undefined,
    logger: ctx.logger,
    // 换窗后回执的「剩余预算」建议行；它跑在引擎的隔离上下文上（pruner 阴影
    // 与预算测量无关），绝不能弄坏回执。
    prepareRemaining: async (agent) => {
      try {
        return await prepareBudget(engineCtx, agent, undefined, windowMeasureOptions())
      } catch {
        return null
      }
    },
    hasNotes: (sessionId) => notes.hasNotes(sessionId),
    lastNoteWrittenAt: (sessionId) => notes.lastWrittenAtMs(sessionId),
    queueNote: '已排队：当前任务还在运行，等本会话空闲后自动换窗。',
    // 只读诊断子命令（/longscroll status|why|stats|notes）：与 HUD 路由共享
    // 同一份视图构造，不触发任何换窗或状态写入。
    getHudView: (agent) => hudSnapshot(agent),
    getHistorySummary: (agent) => historySummaryFor(agent),
    getReviewHistory: (agent, limit) => reviewHistoryFor(agent, limit),
    getNotesDisplay: (agent) => notesDisplayFor(agent),
    buildHandover: (agent) => buildHandoverFor(agent),
    writeHandover: (agent, pack) => writeHandoverFor(agent, pack),
    getTaskCard: (agent) => readTaskCardFor(agent?.session).then((card) => taskCardView(card)),
    getJournal: (agent) => readJournalFor(agent?.session),
    setSessionThreshold: (sessionId, value) => setSessionThresholdFor(sessionId, value),
  })

  // ── 按钮状态路由：输入框按钮的语义化可用性 ────────────────────────────
  // 活跃窗口没有可归档内容时按钮保持惰性（刚换过窗、全新会话）——正是命令回执
  // 所说的「没什么可换」。在无 webServer 的 profile 上跳过并记录 info 行；
  // 客户端 fail-open。
  let stateRouteError = null
  try {
    registerStateRoute(ctx, {
      engineMounted,
      slotHolder: engineMounted ? undefined : slotHolder,
      pinnedCount: cfg.pinnedConstraints.length,
      inlineNotes: cfg.inlineNotes,
      maxNotesTokens: cfg.maxNotesTokens,
      autoRecall: cfg.autoRecall,
      autoRecallTopK: cfg.autoRecallTopK,
      autoRecallMaxChars: cfg.autoRecallMaxChars,
      autoSkeletonNotes: cfg.autoSkeletonNotes,
      retainRecentTokens: cfg.retainRecentTokens,
      getHud: (_sessionId, agent, routeInfo) => hudSnapshot(agent, routeInfo),
      logger: ctx.logger,
    })
  } catch (error) {
    stateRouteError = (error instanceof Error ? error.stack ?? error.message : String(error)).slice(0, 2000)
  }
  try {
    registerHandoffRoute(ctx, {
      getHandoverPack: (agent) => buildHandoverFor(agent),
      logger: ctx.logger,
    })
  } catch (error) {
    ctx.logger.warn(`${PLUGIN}: handoff route unavailable — ${error instanceof Error ? error.message : String(error)}`)
  }

  const pkgVersion = readPluginVersion()

  // ── 状态探针：持久、人类可检的运行时状态 ──────────────────────────────
  // 「dsh-longscroll 到底在不在工作？」的运维面——随时读取
  // <dsh home>/dsh-longscroll/engine-state.json。它是活记录：启动时的挂载
  // 决策、随会话推进的换窗计数、测量持续失败时的 budgetDegraded 标志。
  const stateFile = join(dshHomePath(PLUGIN), 'engine-state.json')
  const ledgerFile = join(dirname(stateFile), 'rollovers.jsonl')
  const runtimeState = {
    plugin: PLUGIN,
    version: pkgVersion,
    engineMounted: false,
    slotHolder: null,
    auto: cfg.auto,
    thresholdRatio: cfg.thresholdRatio,
    providerThresholds: cfg.providerThresholds,
    routeThresholds: cfg.routeThresholds,
    sessionThresholdOverrides: {},
    thresholdTokens: cfg.thresholdTokens,
    effectiveThresholds: { default: cfg.thresholdRatio, ...cfg.providerThresholds, ...cfg.routeThresholds },
    minAddedTokens: cfg.minAddedTokens,
    fallbackBufferTokens: cfg.fallbackBufferTokens,
    pruneToolResults: cfg.pruneToolResults,
    pruneToolResultsObserve: cfg.pruneToolResultsObserve,
    pruneToolResultMinChars: cfg.pruneToolResultMinChars,
    pruneToolResultKeepRecent: cfg.pruneToolResultKeepRecent,
    pruneStaged: cfg.pruneStaged,
    autoRecall: cfg.autoRecall,
    autoRecallTopK: cfg.autoRecallTopK,
    autoRecallMaxChars: cfg.autoRecallMaxChars,
    showCostEstimate: cfg.showCostEstimate,
    degradationGuard: cfg.degradationGuard,
    retainRecentTokens: cfg.retainRecentTokens,
    windowTokens: cfg.windowTokens,
    pruneEntityAware: cfg.pruneEntityAware,
    autoSkeletonNotes: cfg.autoSkeletonNotes,
    contextTaxWarnPercent: cfg.contextTaxWarnPercent,
    notesDir: notesRoot,
    ledgerFile,
    keepCurrentTurn: cfg.keepCurrentTurn,
    pinnedRuleCount: cfg.pinnedConstraints.length,
    maxNotesTokens: cfg.maxNotesTokens,
    rolloverCount: 0,
    lastRolloverAt: null,
    lastRolloverTrigger: null,
    rolloverLedger: null,
    recentRollovers: [],
    windowCalibration: {},
    lastRolloverRefusedAt: null,
    lastRolloverRefusedReason: null,
    budgetDegraded: false,
    budgetConsecutiveFailures: 0,
    // 「自动带到底在看吗？」——不靠探针版也能回答：每次评估与跳过都落在这里
    // （合并写入）。
    functioning: {
      evaluations: 0,
      lastMeasure: null,
      lastSkipAt: null,
      lastSkipReason: null,
      foreignCompactions: [],
      lastForeignCompactionAt: null,
      // 逐会话账本：上面那个单一全局槽位曾让一个会话的写入抹掉另一个会话的证据
      // （2026-11-03 诊断）。
      sessions: {},
    },
    continuation: {
      recoveries: 0,
      truncatedContinues: 0,
      lastRecoveryAt: null,
      lastAction: null,
      giveUps: 0,
      lastGiveUpAt: null,
      lastGiveUpReason: null,
    },
    // 1.8.0：窗口内工具结果减重的累计遥测。enabled 表示当前配置下管理器确实
    // 已挂上（auto + 本引擎接管压缩 + 开关打开）；configured 只记录开关值。
    pruning: {
      enabled: pruneManager !== null && cfg.pruneToolResults === true,
      observeEnabled: pruneManager !== null && cfg.pruneToolResultsObserve === true && cfg.pruneToolResults !== true,
      configured: cfg.pruneToolResults === true,
      observeConfigured: cfg.pruneToolResultsObserve === true,
      stagedConfigured: cfg.pruneStaged === true,
      passes: 0,
      resultsPruned: 0,
      charsRemoved: 0,
      tokensSavedEstimate: 0,
      lastAt: null,
      lastSessionId: null,
      lastMode: null,
      lastTrigger: null,
      lastWindowNo: null,
      lastMeasuredSavings: null,
      lastEntries: [],
      observe: {
        passes: 0,
        candidates: 0,
        charsWouldRemove: 0,
        tokensWouldSaveEstimate: 0,
        lastAt: null,
        lastSessionId: null,
        lastTrigger: null,
        lastWindowNo: null,
        lastEntries: [],
      },
    },
    armedAt: new Date().toISOString(),
  }
  const writeState = (patch) => {
    try {
      Object.assign(runtimeState, patch)
      // 全新 DSH_HOME 还没有插件目录；少了 mkdir 探针写入会 ENOENT，运维面就
      // 永远悄无声息地不出现。
      mkdirSync(dirname(stateFile), { recursive: true })
      writeFileSync(stateFile, `${JSON.stringify(runtimeState, null, 2)}\n`, 'utf8')
    } catch (error) {
      ctx.logger.warn(`${PLUGIN}: could not write engine-state.json: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  writeState({ engineMounted, slotHolder: engineMounted ? null : slotHolder, ...(stateRouteError !== null ? { stateRouteError } : {}) })

  // ── HUD / 诊断视图的宿主数据源 ──────────────────────────────────────────
  // 状态路由每 4–6 秒轮询一次，诊断命令偶发调用。两者共用同一份确定性
  // 视图：预算测量 + 笔记新鲜度 + 运行账本。任何单项探针失败都只降级该
  // 字段，不抛错到请求路径；预算测量失败（无法解析模型窗口）时返回 null，
  // 路由省略 hud、命令给出可读错误。
  async function hudSnapshot(agent, routeInfo = {}) {
    const session = agent?.session
    const sessionId = session?.id
    if (typeof sessionId !== 'string' || sessionId === '')
      return null
    const budget = await measureWithOverrides(agent)
    const events = sessionEvents(session)
    const sessionOverride = sessionThresholdOf(sessionId)
    const globalRatio = thresholdFor(cfg, budget.provider, budget.model)
    const normalRatio = sessionOverride ?? globalRatio
    let guard
    try {
      guard = computeDegradationGuard({
        events,
        cfg: {
          degradationGuard: cfg.degradationGuard,
          degradationTriggerRatio: cfg.degradationTriggerRatio,
          degradationMinTurns: cfg.degradationMinTurns,
          degradationUsageFloor: cfg.degradationUsageFloor,
          thresholdRatio: cfg.thresholdRatio,
        },
        usedTokens: budget.totalTokens,
        contextWindow: budget.contextWindow,
        ratio: normalRatio,
      })
    } catch {
      guard = undefined
    }
    const ratio = guard !== undefined ? guard.effectiveRatio : normalRatio
    const completionReserve = budget.completionReserve ?? 0
    const usableWall = Math.max(1, budget.contextWindow - completionReserve)
    const thresholdTokens = rolloverThresholdTokens({ contextWindow: budget.contextWindow, usableWindow: usableWall, ratio, fallbackBufferTokens: cfg.fallbackBufferTokens, thresholdTokens: cfg.thresholdTokens })
    const forceAt = thresholdTokens + cfg.fallbackBufferTokens
    let notesInput = { state: 'unknown', present: null, stale: false, eventsAfter: 0, lastWrittenAt: null }
    try {
      const present = await notes.hasNotes(sessionId)
      if (!present) {
        notesInput = { state: 'absent', present: false, stale: false, eventsAfter: 0, lastWrittenAt: null }
      } else {
        const lastNoteAtMs = await notes.lastWrittenAtMs(sessionId)
        if (lastNoteAtMs === null || !Number.isFinite(lastNoteAtMs)) {
          notesInput = { state: 'unknown', present: true, stale: false, eventsAfter: 0, lastWrittenAt: null }
        } else {
          const freshness = deriveNotesFreshness(events, lastNoteAtMs)
          notesInput = {
            state: freshness.stale ? 'stale' : 'fresh',
            present: true,
            stale: freshness.stale,
            eventsAfter: freshness.eventsAfter,
            lastWrittenAt: new Date(lastNoteAtMs).toISOString(),
          }
        }
      }
    } catch { /* notes probe is best effort; keep unknown */ }
    const sessionLedger = runtimeState.functioning?.sessions?.[sessionId] ?? {}
    const lastSkip = typeof sessionLedger.skipReason === 'string' && sessionLedger.skipReason !== ''
      ? { reason: sessionLedger.skipReason, at: sessionLedger.at ?? null }
      : null
    const lastRefusal = typeof sessionLedger.refusal === 'string' && sessionLedger.refusal !== ''
      ? { reason: sessionLedger.refusal, at: sessionLedger.at ?? null }
      : null
    let archivable = routeInfo?.archivable
    if (typeof archivable !== 'boolean') {
      try {
        const pricedNodes = ctx.tokenMeter?.measure(session)?.nodes ?? null
        const framed = framedCheckpointTokenEstimate(ctx.tokenMeter?.estimateMessage?.bind(ctx.tokenMeter), {
          pinnedCount: cfg.pinnedConstraints.length,
          inlineNotes: cfg.inlineNotes,
          maxNotesTokens: cfg.maxNotesTokens,
          autoRecall: cfg.autoRecall,
          autoRecallTopK: cfg.autoRecallTopK,
          autoRecallMaxChars: cfg.autoRecallMaxChars,
          autoSkeletonNotes: cfg.autoSkeletonNotes,
        })
        archivable = windowAvailability(events, pricedNodes, framed, { retainRecentTokens: cfg.retainRecentTokens }).archivable
      } catch {
        archivable = false
      }
    }
    let contextLedger = null
    try {
      contextLedger = readContextLedgerFor(session, events)
    } catch {
      contextLedger = null
    }
    let degeneration
    try {
      degeneration = analyzeDegeneration(events)
    } catch {
      degeneration = undefined
    }
    let taskCard = null
    try {
      taskCard = taskCardView(await readTaskCardFor(session))
    } catch {
      taskCard = null
    }
    let cost = null
    if (cfg.showCostEstimate === true) {
      try {
        cost = computeCostView({
          usage: contextLedger?.usage ?? null,
          afterRollover: contextLedger?.afterRollover ?? null,
          breakdown: contextLedger?.breakdown ?? null,
          usedTokens: budget.totalTokens,
          contextWindow: budget.contextWindow,
          rates: cfg,
        })
      } catch {
        cost = null
      }
    }
    let review = null
    try {
      const rows = summarizeRolloverRows(runtimeState.recentRollovers ?? [], { sessionId, limit: 5 })
      if (rows.length > 0)
        review = { rows }
    } catch {
      review = null
    }
    return buildHudView({
      version: pkgVersion,
      provider: budget.provider,
      model: budget.model,
      windowNo: typeof routeInfo?.windowNo === 'number' ? routeInfo.windowNo : windowGeneration(events) + 1,
      usedTokens: budget.totalTokens,
      contextWindow: budget.contextWindow,
      declaredWindow: budget.declaredWindow,
      windowSource: budget.windowSource,
      remainingTokens: budget.remaining,
      thresholdTokens,
      forceAt,
      thresholdRatio: ratio,
      thresholdNormalRatio: normalRatio,
      thresholdOverride: sessionOverride !== null,
      thresholdGlobalRatio: globalRatio,
      guard,
      notes: notesInput,
      rollover: {
        count: runtimeState.rolloverCount,
        lastAt: runtimeState.lastRolloverAt,
        lastTrigger: runtimeState.lastRolloverTrigger,
      },
      pruning: runtimeState.pruning,
      contextLedger,
      degeneration,
      cost,
      review,
      contextTaxWarnPercent: cfg.contextTaxWarnPercent,
      taskCard,
      lastSkip,
      lastRefusal,
      auto: cfg.auto,
      requireNotes: cfg.requireNotes,
      inlineNotes: cfg.inlineNotes,
      engineMounted: runtimeState.engineMounted,
      slotHolder: runtimeState.slotHolder,
      archivable,
    })
  }

  /** /longscroll stats 的归档统计（与 ctx_history 同一读取器）。 */
  async function historySummaryFor(agent) {
    const session = agent?.session
    const reader = new SessionArchiveReader(sessionEvents(session), cfg.maxToolOutputTokens)
    const windows = reader.listWindows()
    let notesSegments = null
    let notesTokens = null
    try {
      const raw = await notes.readRaw(session.id)
      notesSegments = parseSegments(raw).length
      notesTokens = estimateTokens(raw)
    } catch { /* stats degrade to archive numbers only */ }
    return {
      windowsCount: windows.length,
      archivedEvents: windows.reduce((sum, window) => sum + window.shadowedSeqs.length, 0),
      archivedTokens: reader.archivedTokenCount(),
      notesSegments,
      notesTokens,
    }
  }

  /** `/longscroll history [n]`：最近换窗复盘（持久账本，按当前会话过滤）。 */
  async function reviewHistoryFor(agent, limit) {
    const rawSessionId = agent?.session?.id
    const sessionId = typeof rawSessionId === 'string' && rawSessionId !== '' ? rawSessionId : null
    const entries = await readRolloverLedger(ledgerFile)
    const want = Number.isInteger(limit) ? Math.max(1, Math.min(50, limit)) : 8
    const rows = summarizeRolloverRows(entries, { sessionId, limit: want })
    return { text: renderReviewHistory(rows, { sessionId }), rows }
  }

  /** /longscroll notes 的人读视图（先状态摘要，再规范态笔记正文）。 */
  async function notesDisplayFor(agent) {
    const session = agent?.session
    const sessionId = session?.id
    const raw = typeof sessionId === 'string' ? await notes.readRaw(sessionId) : ''
    const segments = parseSegments(raw)
    const events = sessionEvents(session)
    let stamp = '（无笔记）'
    if (segments.length > 0) {
      let lastNoteAtMs = null
      try { lastNoteAtMs = await notes.lastWrittenAtMs(sessionId) } catch { lastNoteAtMs = null }
      const freshness = deriveNotesFreshness(events, lastNoteAtMs)
      stamp = `${segments.length} 段 · ~${estimateTokens(raw)} tokens · ${lastNoteAtMs === null ? '新鲜度未知' : freshness.stale ? `过时（其后 ${freshness.eventsAfter} 条活动事件）` : '新鲜'}`
    }
    if (segments.length === 0)
      return { text: `ctx_notes · ${stamp}\n\n(notes are empty — write ctx_notes before the next rollover)` }
    const body = await notes.read(sessionId, undefined, cfg.maxToolOutputTokens)
    return { text: `ctx_notes · ${stamp}\n\n${body}` }
  }

  /** 读取每会话显式任务卡并叠加机械基线；任何磁盘/解析异常都退回纯机械视图。 */
  async function readTaskCardFor(session) {
    const sessionId = session?.id
    if (typeof sessionId !== 'string' || sessionId === '')
      return null
    const events = sessionEvents(session)
    let explicit = null
    try {
      explicit = await taskCards.readExplicit(sessionId)
    } catch {
      explicit = null
    }
    return buildTaskCardView({
      events,
      explicit,
      updatedAt: typeof explicit?.updatedAt === 'string' ? explicit.updatedAt : null,
      updatedBy: typeof explicit?.updatedBy === 'string' ? explicit.updatedBy : null,
    })
  }

  /** `/longscroll journal` 的人读视图：当前会话摘要 + 上一会话注入源。 */
  async function readJournalFor(session) {
    const sessionId = session?.id
    if (typeof sessionId !== 'string' || sessionId === '')
      return { text: '(journal unavailable: no session)' }
    const events = sessionEvents(session)
    const card = await readTaskCardFor(session)
    let raw = ''
    try { raw = await notes.readRaw(sessionId) } catch { raw = '' }
    let lastNoteAtMs = null
    try { lastNoteAtMs = await notes.lastWrittenAtMs(sessionId) } catch { lastNoteAtMs = null }
    let text = ''
    try {
      const built = buildSessionJournalSafe({ events, taskCard: card, notesRaw: raw, lastNoteAtMs, sessionId, now: Date.now() })
      text = built.markdown
    } catch (error) {
      return { text: `(journal unavailable: ${error instanceof Error ? error.message : String(error)})` }
    }
    const lines = []
    lines.push(`current journal (${text.length} chars; written on turn/end when auto && crossSessionJournal):`)
    lines.push(text)
    try {
      const cwd = session?.header?.cwd
      if (typeof cwd === 'string' && cwd !== '') {
        const previous = journalStore.latestBefore(cwd, {
          beforeMs: Number.isFinite(session?.header?.createdAt) ? session.header.createdAt : Date.now(),
          excludeSessionId: sessionId,
        })
        if (previous !== null)
          lines.push('', `previous journal available to a new session: session ${previous.sessionId} · ${previous.updatedAt} · ${String(previous.markdown ?? '').length} chars`)
        else
          lines.push('', 'previous journal for a new session: none (within 7 days and created before this session)')
      }
    } catch { /* previous-source probe is optional */ }
    return { text: lines.join('\n') }
  }

  /** 零模型交接单：读取当前事件流与 ctx_notes，组装可编辑的六段任务书。 */
  async function buildHandoverFor(agent) {
    const session = agent?.session
    const sessionId = session?.id
    if (typeof sessionId !== 'string' || sessionId === '')
      return null
    const events = sessionEvents(session)
    let raw = ''
    try {
      raw = await notes.readRaw(sessionId)
    } catch {
      raw = ''
    }
    let lastNoteAtMs = null
    try {
      lastNoteAtMs = await notes.lastWrittenAtMs(sessionId)
    } catch {
      lastNoteAtMs = null
    }
    let windowNo = null
    try {
      windowNo = windowGeneration(events) + 1
    } catch {
      windowNo = null
    }
    let taskCard = null
    try {
      taskCard = taskCardView(await readTaskCardFor(session))
    } catch {
      taskCard = null
    }
    return buildHandoverPack({
      events,
      notesRaw: typeof raw === 'string' ? raw : '',
      lastNoteAtMs,
      pinnedConstraints: cfg.pinnedConstraints,
      sessionId,
      windowNo,
      taskCard,
    })
  }

  /** 把交接单写入 DSH_HOME 私有目录；仅由用户显式 `/longscroll handoff --write` 触发。 */
  async function writeHandoverFor(agent, pack) {
    if (pack === null || pack === undefined || typeof pack.markdown !== 'string')
      throw new Error('交接单内容为空，未写入')
    const dir = join(dshHomePath(PLUGIN), 'handoffs')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const parsed = typeof pack.generatedAt === 'string' ? Date.parse(pack.generatedAt) : NaN
    const file = join(dir, handoverFileName(agent?.session?.id, Number.isFinite(parsed) ? parsed : Date.now()))
    writeFileSync(file, pack.markdown, { encoding: 'utf8', mode: 0o600 })
    return file
  }

  // preset 隔离域内的 engine-only 实例（lib/engine.js）经进程级桥上报换窗/拒绝，
  // 统一写入 host 实例的 engine-state 与 rollovers.jsonl 审计账本。
  try {
    ctx.effect(() => subscribeRuntime((event) => {
      if (event?.kind === 'rollover')
        recordRollover(event.info)
      else if (event?.kind === 'rollover-refused')
        recordRolloverRefusal(event.info)
      else if (event?.kind === 'budget-degraded')
        recordBudgetDegraded(event.info?.failures ?? 0)
    }), `${PLUGIN}: preset telemetry bridge`)
  } catch (error) {
    ctx.logger.warn(`${PLUGIN}: preset telemetry bridge could not be registered — ${error instanceof Error ? error.message : String(error)}`)
  }

  // ── 界面化设置路由：Settings → 长卷 LongScroll ─────────────────────────────
  // 读取当前生效配置/默认值/只读运行状态；POST 通过 DSH 官方 configEditor.edit
  // 写入 profile patch（插件自己不改写 cordis.patch.yml），由 Loader 校验并热重载。
  try {
    registerSettingsRoute(ctx, {
      logger: ctx.logger,
      getConfig: () => cfg,
      getNotesRoot: () => notesRoot,
      getEntry: () => ctx.fiber?.entry,
      getEditor: () => ctx.get('configEditor'),
      getState: () => ({
        version: runtimeState.version,
        engineMounted: runtimeState.engineMounted,
        slotHolder: runtimeState.slotHolder,
        effectiveThresholds: runtimeState.effectiveThresholds,
        rolloverCount: runtimeState.rolloverCount,
        lastRolloverAt: runtimeState.lastRolloverAt,
        lastRolloverTrigger: runtimeState.lastRolloverTrigger,
        auto: cfg.auto,
        autoContinue: cfg.autoContinue,
        continueOnTruncation: cfg.continueOnTruncation,
        inlineNotes: cfg.inlineNotes,
        keepCurrentTurn: cfg.keepCurrentTurn,
        requireNotes: cfg.requireNotes,
        pinnedRuleCount: cfg.pinnedConstraints.length,
        maxNotesTokens: cfg.maxNotesTokens,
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
        degradationGuard: cfg.degradationGuard,
        retainRecentTokens: cfg.retainRecentTokens,
        windowTokens: cfg.windowTokens,
        pruneEntityAware: cfg.pruneEntityAware,
        autoSkeletonNotes: cfg.autoSkeletonNotes,
        contextTaxWarnPercent: cfg.contextTaxWarnPercent,
        pruning: {
          ...runtimeState.pruning,
        },
        ledgerFile,
        notesDir: notesRoot,
      }),
    })
  } catch (error) {
    ctx.logger.warn(`${PLUGIN}: settings route could not be registered — ${error instanceof Error ? error.message : String(error)}`)
  }

  // 合并式可观测性：pre-step 每步都触发，所以评估最多每 30s 写一次，跳过在原因
  // 变化时立即记（两者都能在 engine-state.json 里读到）。
  let lastEvaluationWriteAt = 0
  const functioning = () => runtimeState.functioning
  observeEvaluate = (info) => {
    const now = Date.now()
    const seen = functioning()
    seen.evaluations = seen.evaluations + 1
    const at = new Date(now).toISOString()
    // provider/model 让一个陈旧路由目标可审计：2026-11-05 的事故（options 说 1M，
    // 真实路由 272k）在这里本可以看到。
    seen.lastMeasure = { at, provider: info.provider, ...(info.model === undefined ? {} : { model: info.model }), totalTokens: info.totalTokens, contextWindow: info.contextWindow, thresholdTokens: Math.round(info.thresholdTokens), completionReserve: info.completionReserve, usableWindow: info.usableWindow }
    seen.sessions = mergeSessionLedger(seen.sessions, info.sessionId, {
      at,
      totalTokens: info.totalTokens,
      contextWindow: info.contextWindow,
      thresholdTokens: Math.round(info.thresholdTokens),
      usableWindow: info.usableWindow,
    })
    if (now - lastEvaluationWriteAt < 30_000)
      return
    lastEvaluationWriteAt = now
    writeState({ functioning: { ...seen } })
  }
  observeSkip = (info) => {
    const seen = functioning()
    const at = new Date().toISOString()
    const next = {
      ...seen,
      lastSkipAt: at,
      lastSkipReason: info.reason,
      lastSkipMeasure: { provider: info.provider, ...(info.model === undefined ? {} : { model: info.model }), totalTokens: info.totalTokens, contextWindow: info.contextWindow, thresholdTokens: Math.round(info.thresholdTokens), completionReserve: info.completionReserve, usableWindow: info.usableWindow },
      sessions: mergeSessionLedger(seen.sessions, info.sessionId, {
        at,
        totalTokens: info.totalTokens,
        contextWindow: info.contextWindow,
        thresholdTokens: Math.round(info.thresholdTokens),
        usableWindow: info.usableWindow,
        skipReason: info.reason,
      }),
    }
    if (seen.lastSkipReason === info.reason && typeof seen.lastSkipAt === 'string' && Date.now() - Date.parse(seen.lastSkipAt) < 30_000) {
      runtimeState.functioning = next
      return
    }
    writeState({ functioning: next })
  }
  observeForeign = (info) => {
    const seen = functioning()
    const list = Array.isArray(seen.foreignCompactions) ? seen.foreignCompactions : []
    const at = info.at === null ? null : new Date(info.at).toISOString()
    const next = { ...seen, foreignCompactions: [...list, { at, count: info.count, snippet: info.snippet }].slice(-5), lastForeignCompactionAt: at ?? new Date().toISOString() }
    writeState({ functioning: next })
    ctx.logger.warn(`${PLUGIN}: a compaction this plugin did not author was committed in the session (${info.count} foreign so far) — another compaction engine (the official dsh-compaction-basic with auto enabled, or a host engine) won the pre-step race; see engine-state.json『functioning.foreignCompactions』`)
  }

  // ── 输出预算截断自愈（零输出 + 可选部分截断同轮续写）──────────────────
  // max-tokens 回合的 assistant 消息既无正文也无工具调用 = 不可用的答案：宿主
  // 解除 goal 且不重试，会话死到人敲「继续」。机械地把它救回来。
  // 打开 continueOnTruncation 后，有可见输出的被截断回合也会在 turn-stopping
  // 用 agent.steer() 同轮续写（详见 lib/continue.js）。
  if (engineMounted && engine && cfg.auto && (cfg.autoContinue || cfg.continueOnTruncation)) {
    const activeEngine = engine
    const goals = () => {
      try {
        const service = ctx.get('goals')
        return service
      } catch {
        // 没有 dsh-goal 的 profile 只是没有 goal 服务；消息路径覆盖它们。
        return undefined
      }
    }
    const continuation = runtimeState.continuation
    const recordContinuation = (patch) => {
      Object.assign(continuation, patch)
      writeState({ continuation: { ...continuation } })
    }
    const watch = new ContinuationWatch({
      logger: ctx.logger,
      maxConsecutiveRecoveries: cfg.maxConsecutiveRecoveries,
      autoContinue: cfg.autoContinue,
      continueOnTruncation: cfg.continueOnTruncation,
      maxTruncatedContinues: cfg.maxTruncatedContinues,
      agents: ctx.agents,
      goals,
      measure: async (agent) => {
        try {
          const budget = await measureWithOverrides(agent)
          return { totalTokens: budget.totalTokens, usableWindow: budget.usableWindow }
        } catch {
          return null
        }
      },
      rollover: async (agent) => {
        const result = await activeEngine.rolloverForContinuation(agent)
        if (result === null)
          return null
        try {
          return windowGeneration(sessionEvents(agent.session)) + 1
        } catch {
          return null
        }
      },
      flush: async (agent) => {
        await ctx.sessions.flush(agent.session)
      },
      onRecovered: (info) => {
        recordContinuation({
          recoveries: continuation.recoveries + 1,
          lastRecoveryAt: new Date().toISOString(),
          lastAction: `${info.action}${info.rollover === null ? '' : ` after window #${info.rollover}`}`,
        })
      },
      onGaveUp: (info) => {
        recordContinuation({
          giveUps: continuation.giveUps + 1,
          lastGiveUpAt: new Date().toISOString(),
          lastGiveUpReason: `${info.sessionId}: ${info.reason}`.slice(0, 300),
        })
      },
      onTruncatedContinue: (info) => {
        recordContinuation({
          truncatedContinues: continuation.truncatedContinues + 1,
          lastRecoveryAt: new Date().toISOString(),
          lastAction: `truncated-continue:${info.attempt}/${info.max}`,
        })
      },
    })
    ctx.on('session/event', (session, event) => {
      if (session === undefined)
        return
      try {
        watch.observe(session, event)
      } catch (error) {
        ctx.logger.warn(`${PLUGIN}: continuation watcher failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    })
    if (cfg.continueOnTruncation) {
      ctx.on('agent/assistant-stream', (payload) => {
        try {
          watch.observeStreamFrame(payload?.agent, payload?.frame)
        } catch (error) {
          ctx.logger.warn(`${PLUGIN}: truncated-continuation stream watcher failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      })
      ctx.on('agent/turn-stopping', (payload) => {
        try {
          watch.onTurnStopping(payload)
        } catch (error) {
          ctx.logger.warn(`${PLUGIN}: truncated-continuation boundary watcher failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      })
    }
    ctx.logger.info(`${PLUGIN}: ${cfg.autoContinue ? `zero-output recovery armed (maxConsecutiveRecoveries=${cfg.maxConsecutiveRecoveries})` : 'zero-output recovery disabled'}${cfg.continueOnTruncation ? `; truncated continuation armed (maxTruncatedContinues=${cfg.maxTruncatedContinues})` : ''}`)
  }

  const getBudget = (session) => {
    // measureBudget 期望 AgentLike 并读 agent.session——把裸 Session 传进去会测出
    // undefined 并在 meter 内抛 "Invalid value used as weak map key"，悄悄杀死
    // 每一次提醒遍历。注册表里有活 agent 时解析活 agent：裸 { session } 没有
    // agent options，第一份请求头之前的每次提醒遍历都会因「无法解析被路由模型」
    // 失败。
    const id = session.id
    let agent
    if (typeof id === 'string') {
      try {
        const live = ctx.agents?.get?.(id)
        if (live !== undefined && live.session !== undefined)
          agent = live
      } catch { /* registry probe is best-effort; the bare session still measures when it can */ }
    }
    return measureWithOverrides(agent ?? { session })
  }
  const reminderObserved = { briefed: 0, tiers: 0, grace: 0, noBudgetSessions: 0, passFailures: 0, lastPassFailure: '' }
  let lastFailureWriteAt = 0
  if (cfg.auto) {
    attachReminder(ctx, {
      fallbackBufferTokens: cfg.fallbackBufferTokens,
      thresholdRatio: cfg.thresholdRatio,
      thresholdFor: providerThresholdFor,
      thresholdTokens: cfg.thresholdTokens,
      getBudget,
      getWindowGeneration: (() => {
        let warned = false
        return (session) => {
          try {
            return windowGeneration(sessionEvents(session))
          } catch (error) {
            // 让提醒遍历活着（briefing 与分级提醒共享它的 try 块），只告警一次，
            // 而不是每组装一次 prompt 都告警。
            if (!warned) {
              warned = true
              ctx.logger.warn(`${PLUGIN}: window generation unavailable — ${error.message}`)
            }
            return 0
          }
        }
      })(),
      onObservation: (observation) => {
        switch (observation.kind) {
          case 'briefed':
            reminderObserved.briefed += 1
            break
          case 'tier':
            reminderObserved.tiers += 1
            break
          case 'grace':
            reminderObserved.grace += 1
            break
          case 'no-budget':
            reminderObserved.noBudgetSessions += 1
            break
          case 'pass-failed': {
            reminderObserved.passFailures += 1
            reminderObserved.lastPassFailure = observation.reason.slice(0, 200)
            // 持续失败的遍历否则会在每个组装好的 prompt 上重写状态文件——合并为
            // 每 30s 一次写入。
            const now = Date.now()
            if (now - lastFailureWriteAt < 30_000)
              return
            lastFailureWriteAt = now
            break
          }
        }
        writeState({ reminderObserved: { ...reminderObserved } })
      },
      logger: ctx.logger,
      pluginName: PLUGIN,
    })
  }


  // ── 跨会话 journal：turn/end 写入，同工作区新会话首次提示注入一次 ───────────
  if (cfg.auto && cfg.crossSessionJournal !== false) {
    try {
      const journalHooks = installJournalHooks(ctx, {
        store: journalStore,
        logger: ctx.logger,
        getContext: async (session) => {
          const sessionId = session?.id
          if (typeof sessionId !== 'string' || sessionId === '')
            return null
          const events = sessionEvents(session)
          let explicit = null
          try { explicit = await taskCards.readExplicit(sessionId) } catch { explicit = null }
          const taskCard = buildTaskCardView({
            events,
            explicit,
            updatedAt: typeof explicit?.updatedAt === 'string' ? explicit.updatedAt : null,
            updatedBy: typeof explicit?.updatedBy === 'string' ? explicit.updatedBy : null,
          })
          let notesRaw = ''
          try { notesRaw = await notes.readRaw(sessionId) } catch { notesRaw = '' }
          let lastNoteAtMs = null
          try { lastNoteAtMs = await notes.lastWrittenAtMs(sessionId) } catch { lastNoteAtMs = null }
          return { events, taskCard, notesRaw: typeof notesRaw === 'string' ? notesRaw : '', lastNoteAtMs }
        },
      })
      ctx.effect(() => () => journalHooks.dispose(), `${PLUGIN}: cross-session journal`)
    } catch (error) {
      ctx.logger.warn(`${PLUGIN}: cross-session journal could not be armed — ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // ── 在新会话继续（1.11.0，用户显式点击）：暂存交接单 + 新会话首提示注入一次 ──
  let resumeStore = null
  try {
    resumeStore = new ResumeStore(join(dshHomePath(PLUGIN), 'resume'))
    registerResumeRoute(ctx, { store: resumeStore, logger: ctx.logger })
    if (cfg.auto) {
      const resumeHooks = installResumeHooks(ctx, { store: resumeStore, logger: ctx.logger })
      ctx.effect(() => () => resumeHooks.dispose(), `${PLUGIN}: pending resume injection`)
    }
  } catch (error) {
    ctx.logger.warn(`${PLUGIN}: resume-in-new-session support unavailable — ${error instanceof Error ? error.message : String(error)}`)
  }

  // ── 工具：get_context_remaining ──────────────────────────────────────────
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'get_context_remaining',
    description: '查询当前会话剩余 token 预算 / Get remaining context-window tokens for this session',
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(_args, exec) {
      const agent = requireAgent(exec, 'get_context_remaining')
      const budget = await measureWithOverrides(agent, exec.signal)
      const advice = wrapUpAdvice(budget.remaining, cfg.fallbackBufferTokens)
      let events = null
      try { events = sessionEvents(agent.session) } catch { events = null }
      const globalRatio = thresholdFor(cfg, budget.provider, budget.model)
      const sessionOverride = sessionThresholdOf(agent.session.id)
      const normalRatio = sessionOverride ?? globalRatio
      let guard
      if (events !== null) {
        try {
          guard = computeDegradationGuard({
            events,
            cfg: {
              degradationGuard: cfg.degradationGuard,
              degradationTriggerRatio: cfg.degradationTriggerRatio,
              degradationMinTurns: cfg.degradationMinTurns,
              degradationUsageFloor: cfg.degradationUsageFloor,
              thresholdRatio: cfg.thresholdRatio,
            },
            usedTokens: budget.totalTokens,
            contextWindow: budget.contextWindow,
            ratio: normalRatio,
          })
        } catch { guard = undefined }
      }
      const ratio = guard !== undefined ? guard.effectiveRatio : normalRatio
      const completionReserve = budget.completionReserve ?? 0
      const usableWall = budget.usableWindow ?? Math.max(1, budget.contextWindow - completionReserve)
      const thresholdTokens = rolloverThresholdTokens({ contextWindow: budget.contextWindow, usableWindow: usableWall, ratio, fallbackBufferTokens: cfg.fallbackBufferTokens, thresholdTokens: cfg.thresholdTokens })
      const forceAt = thresholdTokens + cfg.fallbackBufferTokens
      const band = budget.totalTokens >= forceAt ? 'forced' : budget.totalTokens >= thresholdTokens ? 'grace' : 'quiet'
      const lines = [
        `total: ${budget.totalTokens} tokens`,
        `context window: ${budget.contextWindow}${budget.windowSource === 'override' || budget.windowSource === 'calibrated' ? ` (declared ${budget.declaredWindow ?? 'unknown'}; source ${budget.windowSource})` : ''}`,
        `remaining: ${budget.remaining}`,
        `measurement baseline: ${budget.baselineKind}`,
        ...(advice ? [`advice: ${advice}`] : []),
        `usable input ceiling: ${usableWall} (window − completion reserve ${completionReserve})`,
        `safety headroom: ${rolloverHeadroomTokens(budget.contextWindow)} tokens (trigger line also subtracts the ${cfg.fallbackBufferTokens}-token fallback buffer)`,
        `rollover threshold: ${Math.round(thresholdTokens)} tokens at ratio ${ratio}${sessionOverride !== null ? ` (session override; global ${globalRatio})` : ''}${guard !== undefined && guard.enabled ? ` · degradation guard ${guard.active ? `ACTIVE (${guard.reason}; normal ${normalRatio})` : `armed (${guard.reason}; normal ${normalRatio})`}` : ''}; forced band starts ${Math.round(forceAt)}`,
        `pressure band: ${band} (${formatTokens(budget.totalTokens)} used; ${formatTokens(Math.max(0, thresholdTokens - budget.totalTokens))} to threshold; ${formatTokens(Math.max(0, forceAt - budget.totalTokens))} to forced band)`,
        `rollover engine: ${engineMounted ? 'mounted' : `unavailable (compaction slot held by ${slotHolder ?? 'another engine'})`}`,
        `window pruning: ${pruningLine(runtimeState.pruning)}`,
      ]
      // 窗口号 / 节奏估算是导航信息：宿主读不到事件流时只丢这两行，不弄坏预算读数。
      try {
        if (events === null)
          throw new Error('events unavailable')
        lines.push(`window: #${windowGeneration(events) + 1}`)
        const pace = estimateStepPace(events)
        if (pace !== null) {
          const stepsLeft = Math.max(0, Math.floor((thresholdTokens - budget.totalTokens) / pace.tokensPerStep))
          lines.push(`pace: ~${Math.round(pace.tokensPerStep)} tokens/step over the last ${pace.steps} step(s) → ~${stepsLeft} step(s) until the automatic rollover threshold`)
        }
        const ledger = readContextLedgerFor(agent.session, events)
        if (ledger !== null) {
          const ledgerText = ledgerLines(ledger, { contextWindow: budget.contextWindow, contextTaxWarnPercent: cfg.contextTaxWarnPercent })
          if (ledgerText.length > 0)
            lines.push('context ledger:', ...ledgerText)
          if (cfg.showCostEstimate === true) {
            const cost = computeCostView({
              usage: ledger.usage,
              afterRollover: ledger.afterRollover,
              breakdown: ledger.breakdown,
              usedTokens: budget.totalTokens,
              contextWindow: budget.contextWindow,
              rates: cfg,
            })
            lines.push(...costDetailLines(cost))
          }
        }
        const degeneration = analyzeDegeneration(events)
        if (degeneration.available)
          lines.push(degenerationLine(degeneration))
        if (guard !== undefined)
          lines.push(guardLine(guard))
      } catch { /* orientation is best effort by contract */ }
      try {
        const noted = await notes.hasNotes(agent.session.id)
        const gate = cfg.requireNotes
          ? (noted ? ' (requireNotes gate ON — open)' : ' (requireNotes gate ON — new_context refused; auto rollover waits until the usable wall)')
          : ''
        lines.push(`notes: ${noted ? 'present' : 'absent'}${gate}`)
      } catch { /* notes probe is best effort by contract */ }
      return lines.join('\n')
    },
  })), `${PLUGIN}: get_context_remaining`)

  // ── 工具：ctx_notes ──────────────────────────────────────────────────────
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'ctx_notes',
    description: '会话工作笔记（跨压缩存活）：list/read/search/write/append / Session working notes that survive compaction',
    parameters: {
      action: { type: 'string', required: true, description: 'write | append | read | search | list' },
      content: { type: 'string', description: 'write/append 的正文' },
      title: { type: 'string', description: 'append 的段标题' },
      segment: { type: 'number', description: 'read 的段号（1 起）' },
      keyword: { type: 'string', description: 'search 的关键词' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const agent = requireAgent(exec, 'ctx_notes')
      const sessionId = agent.session.id
      const max = cfg.maxToolOutputTokens
      switch (args.action) {
        case 'write': {
          if (typeof args.content !== 'string' || args.content.trim() === '')
            throw new Error(`${PLUGIN}: ctx_notes write requires non-empty \`content\``)
          const writeTokens = estimateTokens(args.content)
          if (writeTokens > cfg.maxNotesTokens)
            throw new Error(`${PLUGIN}: ctx_notes write refused: content is ~${writeTokens} tokens, above maxNotesTokens (${cfg.maxNotesTokens}); merge or trim the notes (move long details into project files and reference them) and retry`)
          await notes.write(sessionId, args.content)
          return `notes replaced (1 segment; ~${estimateTokens(args.content)} tokens). Keep goal/decisions/next-steps and where details live.`
        }
        case 'append': {
          if (typeof args.content !== 'string' || args.content.trim() === '')
            throw new Error(`${PLUGIN}: ctx_notes append requires non-empty \`content\``)
          const raw = await notes.readRaw(sessionId)
          const projected = estimateTokens(`${raw.trimEnd()}\n${args.content}`)
          if (projected > cfg.maxNotesTokens)
            throw new Error(`${PLUGIN}: ctx_notes append refused: notes would grow to ~${projected} tokens, above maxNotesTokens (${cfg.maxNotesTokens}); use ctx_notes write with a merged summary or trim before appending`)
          const index = await notes.append(sessionId, args.title ?? '', args.content)
          return `appended segment #${index}${args.title ? ` (${args.title})` : ''}`
        }
        case 'read':
          return notes.read(sessionId, args.segment, max)
        case 'search': {
          if (typeof args.keyword !== 'string')
            throw new Error(`${PLUGIN}: ctx_notes search requires \`keyword\``)
          return notes.search(sessionId, args.keyword, max)
        }
        case 'list': {
          const markdown = await notes.read(sessionId, undefined, max)
          return markdown
        }
        default:
          throw new Error(`${PLUGIN}: unknown ctx_notes action ${JSON.stringify(String(args.action))} (valid: write|append|read|search|list)`)
      }
    },
  })), `${PLUGIN}: ctx_notes`)

  // ── 工具：ctx_history ────────────────────────────────────────────────────
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'ctx_history',
    description: '回查被 rollover 归档的原始会话内容（含每窗卡片）/ Recall original events archived by rollover (window cards, read seqs, BM25-ranked search with filters)',
    parameters: {
      action: { type: 'string', required: true, description: 'list（别名 windows） | read | search' },
      seqs: { type: 'array', description: 'read 的事件 seq 列表' },
      keyword: { type: 'string', description: 'search 的关键词（空格分词，全部词项命中；BM25 排序）' },
      archivedOnly: { type: 'boolean', description: 'search 是否仅搜已归档内容（默认 true）' },
      limit: { type: 'number', description: 'search 最多返回的命中条数（1..200，默认 50）；总数仍会完整统计' },
      window: { type: 'number', description: 'search 过滤：只看某个归档窗口编号（1 起，见 list）' },
      tool: { type: 'string', description: 'search 过滤：只看提到该工具名的事件（如 bash / read）' },
      file: { type: 'string', description: 'search 过滤：只看提到该路径片段的事件' },
      errors: { type: 'boolean', description: 'search 过滤：只看工具错误结果（isError 或错误文本）' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const agent = requireAgent(exec, 'ctx_history')
      const reader = new SessionArchiveReader(sessionEvents(agent.session), cfg.maxToolOutputTokens)
      switch (args.action) {
        case 'list':
        case 'windows': {
          const listing = renderWindowListing(reader.listWindows(), reader.windowCards())
          return truncateToTokens(listing, cfg.maxToolOutputTokens, 'ctx_history list')
        }
        case 'read': {
          if (!Array.isArray(args.seqs) || args.seqs.length === 0)
            throw new Error(`${PLUGIN}: ctx_history read requires non-empty \`seqs\` (run action=list first)`)
          return reader.readSeqs(args.seqs)
        }
        case 'search': {
          if (typeof args.keyword !== 'string')
            throw new Error(`${PLUGIN}: ctx_history search requires \`keyword\``)
          const limit = args.limit === undefined ? 50 : args.limit
          if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 200)
            throw new Error(`${PLUGIN}: ctx_history search \`limit\` must be an integer in 1..200`)
          const filters = {}
          if (args.window !== undefined) {
            if (typeof args.window !== 'number' || !Number.isInteger(args.window) || args.window < 1)
              throw new Error(`${PLUGIN}: ctx_history search \`window\` must be a positive integer (see action=list)`)
            filters.window = args.window
          }
          if (args.tool !== undefined) {
            if (typeof args.tool !== 'string' || args.tool.trim() === '')
              throw new Error(`${PLUGIN}: ctx_history search \`tool\` must be a non-empty string`)
            filters.tool = args.tool
          }
          if (args.file !== undefined) {
            if (typeof args.file !== 'string' || args.file.trim() === '')
              throw new Error(`${PLUGIN}: ctx_history search \`file\` must be a non-empty string`)
            filters.file = args.file
          }
          if (args.errors !== undefined) {
            if (typeof args.errors !== 'boolean')
              throw new Error(`${PLUGIN}: ctx_history search \`errors\` must be a boolean`)
            filters.errors = args.errors
          }
          return reader.search(args.keyword, args.archivedOnly ?? true, limit, filters)
        }
        default:
          throw new Error(`${PLUGIN}: unknown ctx_history action ${JSON.stringify(String(args.action))} (valid: list|windows|read|search)`)
      }
    },
  })), `${PLUGIN}: ctx_history`)

  // ── 工具：task_card（任务卡 / 工作图）────────────────────────────────────
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'task_card',
    description: '任务卡/工作图：读取或更新本会话的目标、验收标准、约束、已完成、未完成、死路与下一步（get/set/patch/clear；仅本会话，零模型）/ Session task card (working graph): goal, acceptance, constraints, done, pending, dead ends, next step.',
    parameters: {
      action: { type: 'string', required: true, description: 'get | set | patch | clear' },
      goal: { type: 'string', description: '目标（最多 600 字符；空字符串清除显式值）' },
      acceptance: { type: 'string', description: '验收标准（最多 800 字符）' },
      nextStep: { type: 'string', description: '下一步（最多 400 字符）' },
      constraints: { type: 'array', description: '用户约束列表（最多 8 项，每项 ≤240 字符）' },
      done: { type: 'array', description: '已完成项列表（最多 12 项）' },
      pending: { type: 'array', description: '未完成项列表（最多 12 项）' },
      deadEnds: { type: 'array', description: '死路/近期失败（最多 8 项）' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const agent = requireAgent(exec, 'task_card')
      const sessionId = agent.session.id
      const action = typeof args.action === 'string' ? args.action : ''
      const fields = {}
      for (const key of ['goal', 'acceptance', 'nextStep', 'constraints', 'done', 'pending', 'deadEnds']) {
        if (Object.prototype.hasOwnProperty.call(args, key) && args[key] !== undefined)
          fields[key] = args[key]
      }
      if (action === 'get')
        return renderTaskCardText(await readTaskCardFor(agent.session))
      if (action === 'clear') {
        await taskCards.writeExplicit(sessionId, {}, { replace: true, by: 'model' })
        return renderTaskCardText(await readTaskCardFor(agent.session))
      }
      if (action !== 'set' && action !== 'patch')
        throw new Error(`${PLUGIN}: unknown task_card action ${JSON.stringify(String(action))} (valid: get|set|patch|clear)`)
      if (Object.keys(fields).length === 0)
        throw new Error(`${PLUGIN}: task_card ${action} requires at least one field (goal|acceptance|nextStep|constraints|done|pending|deadEnds); use clear to reset`)
      await taskCards.writeExplicit(sessionId, fields, { replace: action === 'set', by: 'model' })
      return renderTaskCardText(await readTaskCardFor(agent.session))
    },
  })), `${PLUGIN}: task_card`)

  // ── 工具：new_context ────────────────────────────────────────────────────
  if (engineMounted && cfg.auto) {
    ctx.effect(() => ctx.tools.register(defineTool({
      name: 'new_context',
      description: '请求开启全新上下文窗口（本步完成后生效）/ Request a fresh context window; takes effect after this step. Optional `notes` writes/replaces ctx_notes first in the same call.',
      parameters: {
        notes: { type: 'string', description: '可选：请求换窗前把交接笔记（完整替换 ctx_notes）写好——一次调用完成写笔记 + 换窗' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: String(value) }],
      },
      async execute(args, exec) {
        const agent = requireAgent(exec, 'new_context')
        if (typeof args?.notes === 'string' && args.notes.trim() !== '') {
          const noteTokens = estimateTokens(args.notes)
          if (noteTokens > cfg.maxNotesTokens)
            return `new_context refused: the notes argument is ~${noteTokens} tokens, above maxNotesTokens (${cfg.maxNotesTokens}); trim the notes and retry`
          try {
            await notes.write(agent.session.id, args.notes)
          } catch (error) {
            return `new_context refused: could not write ctx_notes — ${error instanceof Error ? error.message : String(error)}`
          }
        }
        if (cfg.requireNotes) {
          // 可选写前门禁：没有交接笔记就不发新窗口，让模型先把状态落进 ctx_notes。
          const noted = await notes.hasNotes(agent.session.id).catch(() => true)
          if (!noted) {
            return 'new_context refused: this session has no ctx_notes yet. Write your handoff state with ctx_notes (goal / decisions / next steps / where details live) first, then call new_context again.'
          }
        }
        if (consumeRollover(pending, agent.session)) {
          return 'a rollover was already requested for this step'
        }
        return requestRollover(pending, agent)
      },
    })), `${PLUGIN}: new_context`)
  } else {
    ctx.logger.info(`${PLUGIN}: auto=false — new_context tool not registered (rollover happens only via /compact)`)
  }

  // 失配即报错的自检：模型目标必须能惰性解析，但坏掉的 tokenMeter 服务应该
  // 现在就浮出，而不是等到第一次工具调用。
  if (typeof ctx.tokenMeter?.measure !== 'function') {
    throw new Error(`${PLUGIN}: ctx.tokenMeter.measure is unavailable — the token-meter plugin must be loaded`)
  }
  ctx.logger.info(`${PLUGIN}: armed (auto=${cfg.auto}, thresholdRatio=${cfg.thresholdRatio}, providerThresholds=${JSON.stringify(cfg.providerThresholds)}, buffer=${cfg.fallbackBufferTokens} tokens, notes at ${notesRoot})`)
}
