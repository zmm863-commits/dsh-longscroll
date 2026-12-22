/**
 * dsh-longscroll/engine — 只提供压缩后端的 preset 内入口（engine-only）。
 *
 * 为什么需要它：Web/Desktop 的每个 Agent preset 都隔离自己的 `compaction`
 * 服务，host 层的插件行到不了这些会话；preset 自带的摘要式引擎会先于 host
 * 引擎触发（默认阈值更低），把自动换窗重新变成模型摘要。按 DSH 支持的
 * preset 覆盖机制，`presets/longscroll.patch.yml` 把各 shipped preset 的
 * 压缩组后端换成本入口：
 *  - 这里的实例 **auto:false**：不注册 pre-step/overflow 监听，不注册工具、
 *    提醒、命令、路由或客户端；只提供隔离域里的 `compaction` 服务（例如
 *    preset 内的 /compact 命令走它）。
 *  - 自动压力/溢出换窗仍由 host 层的完整 dsh-longscroll 实例统一驱动（它
 *    能收到 preset 会话的事件），因此不存在两个自动引擎竞速。
 *  - 本实例的成功换窗/拒绝/预算降级通过 lib/runtime.js 的进程级桥回报给
 *    host 实例，写入同一份 engine-state.json 与 rollovers.jsonl。
 * @module dsh-longscroll/engine
 */
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { resolveConfig, thresholdFor } from './config.js'
import { NotesStore } from './notes.js'
import { RolloverCompactionEngine } from './rollover.js'
import { emitRuntime } from './runtime.js'

export const name = 'dsh-longscroll-engine'
// 只依赖压缩后端真正需要的四个服务；preset 隔离域里没有 tools/commands/
// webServer/agents，注入清单必须保持最小。
export const inject = ['llm', 'tokenMeter', 'sessions', 'sessionProjections']
export { Config } from './config.js'

const PLUGIN = 'dsh-longscroll'

export function apply(ctx, config) {
  const cfg = resolveConfig(config)
  if (!cfg.enabled) {
    ctx.logger.info(`${PLUGIN}: preset-scoped backend disabled by configuration (enabled=false)`)
    return
  }
  const notesRoot = cfg.notesDir ?? dshHomePath(`${PLUGIN}/notes`)
  const notes = new NotesStore(notesRoot)
  const providerThresholdFor = (provider, model) => thresholdFor(cfg, provider, model)
  const basicThresholdRatio = Math.min(cfg.thresholdRatio, ...Object.values(cfg.providerThresholds), ...Object.values(cfg.routeThresholds ?? {}))
  let engineCtx = ctx
  try {
    engineCtx = ctx.isolate('toolResultPruner')
  } catch { /* isolation is an optimisation; the backend still works without it */ }
  try {
    const engine = new RolloverCompactionEngine(engineCtx, {
      thresholdRatio: basicThresholdRatio,
      auto: false,
      ...(cfg.retainRatio === undefined ? { retainRatio: Math.min(0.16, basicThresholdRatio / 2) } : { retainRatio: cfg.retainRatio }),
    }, {
      thresholdRatio: cfg.thresholdRatio,
      thresholdFor: providerThresholdFor,
      thresholdTokens: cfg.thresholdTokens,
      fallbackBufferTokens: cfg.fallbackBufferTokens,
      minAddedTokens: cfg.minAddedTokens,
      auto: false,
      keepCurrentTurn: false,
      logger: ctx.logger,
      onRollover: (info) => emitRuntime({ kind: 'rollover', info }),
      onRolloverRefused: (info) => emitRuntime({ kind: 'rollover-refused', info }),
      onBudgetDegraded: (failures) => emitRuntime({ kind: 'budget-degraded', info: { failures } }),
      requireNotes: cfg.requireNotes,
      inlineNotes: cfg.inlineNotes,
      maxNotesTokens: cfg.maxNotesTokens,
      pinnedConstraints: cfg.pinnedConstraints,
      hasNotes: (sessionId) => notes.hasNotes(sessionId),
      lastNoteWrittenAt: (sessionId) => notes.lastWrittenAtMs(sessionId),
      readNotes: (sessionId) => notes.readForHandoff(sessionId, cfg.maxNotesTokens),
      autoRecall: cfg.autoRecall,
      autoRecallTopK: cfg.autoRecallTopK,
      autoRecallMaxChars: cfg.autoRecallMaxChars,
      autoSkeletonNotes: cfg.autoSkeletonNotes,
      retainRecentTokens: cfg.retainRecentTokens,
      windowTokens: cfg.windowTokens,
    }, new WeakSet())
    ctx.effect(() => () => {
      ctx.logger.debug(`${PLUGIN}: preset-scoped engine listeners are fiber-managed and dropped with this plugin`)
    }, `${PLUGIN}: preset-scoped rollover engine`)
    void engine
    ctx.logger.info(`${PLUGIN}: preset-scoped compaction backend ready (engine-only, auto=false; pressure/overflow and tools stay on the host instance)`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/service ["']?compaction["']? has been registered/i.test(message)) {
      ctx.logger.info(`${PLUGIN}: preset-scoped compaction slot already held — backend skipped (${message})`)
      return
    }
    throw error
  }
}
