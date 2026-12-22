/**
 * 退化守卫（1.11.0，可选，零模型调用）。
 *
 * 社区观察：长会话退化（复读、原地打转）不总与「快满了」同步；等到 75% 才换窗
 * 可能已经把多轮重复带进新窗口。守卫把既有的复读检测（lib/degeneration.js）
 * 接成「提前换窗」信号：只有同时满足
 *   1) 配置开启 degradationGuard；
 *   2) 已完成的 turn 数 ≥ degradationMinTurns（避免短会话误触发）；
 *   3) 当前上下文用量 ≥ degradationUsageFloor × 窗口；
 *   4) 复读检测达到「明显（likely）」；
 * 才把该会话的生效触发比例降到 min(正常比例, degradationTriggerRatio)。
 *
 * 只影响触发线；墙/防抖/最坏模板计价等安全约束全部保留。级别、计数与是否生效
 * 都会写入 HUD/诊断，绝不改会话内容、不调用模型、不编造质量结论。
 * @module dsh-longscroll/guard
 */
import { analyzeDegeneration } from './degeneration.js'

/** 守卫的默认参数（与 config.js 的默认常量保持一致）。 */
export const GUARD_DEFAULTS = Object.freeze({
  enabled: false,
  triggerRatio: 0.6,
  minTurns: 15,
  usageFloor: 0.5,
})

/** 统计已完成的 turn 数（turn/end 事件）。 */
export function countCompletedTurns(events) {
  if (!Array.isArray(events))
    return 0
  let turns = 0
  try {
    for (const event of events) {
      if (event?.type === 'turn/end')
        turns += 1
    }
  } catch { /* counting is best-effort */ }
  return turns
}

/**
 * 计算退化守卫状态。
 * @param {{events?: Array, cfg?: object, usedTokens?: number, contextWindow?: number, ratio?: number}} input
 * @returns {{enabled: boolean, active: boolean, level: string, turns: number, minTurns: number,
 *            usageFraction: number, usageFloor: number, triggerRatio: number, normalRatio: number,
 *            effectiveRatio: number, reason: string}}
 */
export function computeDegradationGuard(input = {}) {
  const cfg = input.cfg ?? {}
  const enabled = cfg.degradationGuard === true
  const triggerRatio = Number.isFinite(cfg.degradationTriggerRatio) ? cfg.degradationTriggerRatio : GUARD_DEFAULTS.triggerRatio
  const minTurns = Number.isFinite(cfg.degradationMinTurns) ? Math.max(0, Math.floor(cfg.degradationMinTurns)) : GUARD_DEFAULTS.minTurns
  const usageFloor = Number.isFinite(cfg.degradationUsageFloor) ? cfg.degradationUsageFloor : GUARD_DEFAULTS.usageFloor
  const normalRatio = typeof input.ratio === 'number' && Number.isFinite(input.ratio) ? input.ratio : (Number.isFinite(cfg.thresholdRatio) ? cfg.thresholdRatio : 0.75)
  const usedTokens = typeof input.usedTokens === 'number' && Number.isFinite(input.usedTokens) ? Math.max(0, input.usedTokens) : 0
  const window = typeof input.contextWindow === 'number' && Number.isFinite(input.contextWindow) ? Math.max(0, input.contextWindow) : 0
  const usageFraction = window > 0 ? Math.min(1, usedTokens / window) : 0
  const turns = countCompletedTurns(input.events)
  let level = 'none'
  if (enabled) {
    try {
      const degeneration = analyzeDegeneration(input.events ?? [])
      level = degeneration?.available === true ? (degeneration.level ?? 'none') : 'none'
    } catch { level = 'none' }
  }
  const mature = turns >= minTurns
  const aboveFloor = usageFraction >= usageFloor
  const active = enabled && mature && aboveFloor && level === 'likely'
  let reason = 'off'
  if (enabled) {
    if (level !== 'likely')
      reason = `degeneration:${level}`
    else if (!mature)
      reason = `immature:${turns}/${minTurns}`
    else if (!aboveFloor)
      reason = `below-floor:${Math.round(usageFraction * 1000) / 10}%<${Math.round(usageFloor * 1000) / 10}%`
    else
      reason = 'active'
  }
  return {
    enabled,
    active,
    level,
    turns,
    minTurns,
    usageFraction: Math.round(usageFraction * 1000) / 1000,
    usageFloor,
    triggerRatio,
    normalRatio,
    effectiveRatio: active ? Math.min(normalRatio, triggerRatio) : normalRatio,
    reason,
  }
}

/** 守卫的一行中文描述（HUD/诊断用）。 */
export function guardLine(guard) {
  const g = guard ?? computeDegradationGuard({})
  if (g.enabled !== true)
    return '退化守卫: 关（开启后，复读明显且会话成熟时提前换窗）'
  const base = `退化守卫: 开 · 复读 ${g.level === 'likely' ? '明显' : g.level === 'watch' ? '关注' : '未发现'} · ${g.turns}/${g.minTurns} 轮 · 用量 ${Math.round(g.usageFraction * 100)}%`
  if (g.active === true)
    return `${base} · 已提前触发线至 ${g.effectiveRatio}（正常 ${g.normalRatio}）`
  if (g.reason.startsWith('immature'))
    return `${base} · 未生效（轮次不足）`
  if (g.reason.startsWith('below-floor'))
    return `${base} · 未生效（用量未到下限）`
  return `${base} · 未触发`
}
