/**
 * 换窗经济账（1.11.0，本地参考价估算，不是账单）。
 *
 * 用宿主上报的累计 tokenUsage 与用户配置的单价（元 / 百万 token）估算：
 *  - 会话累计花费；
 *  - 上次换窗后的新增花费；
 *  - 当前上下文按当前用量每请求的缓存读费用（已缓存时）；
 *  - 换窗后需要重读固定前缀与交接锚点的未命中费用；
 *  - 「换窗回本」需要再发多少个请求（按当前上下文大小）。
 *
 * 全部是本地算术；不读价格网络、不调模型、不改请求。默认关闭（showCostEstimate=false），
 * 开启后 HUD/诊断都带「估算，按本地单价，不是账单」口径。
 * @module dsh-longscroll/cost
 */

function nonNeg(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

/** 默认换窗锚点估算 token（用于重读成本估算的固定项；含交接 + 自动召回/骨架余量）。 */
export const ROLLOVER_ANCHOR_ESTIMATE_TOKENS = 1800

/** 从配置解析单价（元 / 百万 token）。 */
export function resolveCostRates(input = {}) {
  return {
    cacheReadPerM: nonNeg(input.costCacheReadPerM ?? 0.04),
    cacheMissPerM: nonNeg(input.costCacheMissPerM ?? 2),
    outputPerM: nonNeg(input.costOutputPerM ?? 8),
  }
}

function usageOf(raw) {
  const usage = raw !== null && typeof raw === 'object' ? raw : {}
  const cacheReadTokens = nonNeg(usage.cacheReadTokens)
  const cacheWriteTokens = nonNeg(usage.cacheWriteTokens)
  const uncachedInputTokens = nonNeg(usage.uncachedInputTokens)
  const outputTokens = nonNeg(usage.outputTokens)
  const inputTokens = cacheReadTokens + cacheWriteTokens + uncachedInputTokens
  return {
    cacheReadTokens,
    cacheWriteTokens,
    uncachedInputTokens,
    outputTokens,
    inputTokens,
    totalTokens: inputTokens + outputTokens,
    cacheHitPercent: inputTokens > 0 ? Math.round((cacheReadTokens / inputTokens) * 1000) / 10 : null,
  }
}

function costOfUsage(usage, rates) {
  const miss = usage.uncachedInputTokens + usage.cacheWriteTokens
  return usage.cacheReadTokens * rates.cacheReadPerM / 1e6
    + miss * rates.cacheMissPerM / 1e6
    + usage.outputTokens * rates.outputPerM / 1e6
}

/**
 * 计算经济账视图。输入 usage / afterRollover 接受 tokenUsage 原始形状或归一化形状。
 * @param {{usage?: object|null, afterRollover?: object|null, breakdown?: object|null,
 *          usedTokens?: number, contextWindow?: number, rates?: object}} input
 */
export function computeCostView(input = {}) {
  const rates = resolveCostRates(input.rates ?? input)
  const usage = input.usage !== null && typeof input.usage === 'object' ? usageOf(input.usage) : null
  const after = input.afterRollover !== null && typeof input.afterRollover === 'object' ? usageOf(input.afterRollover) : null
  const usedTokens = Math.max(0, nonNeg(input.usedTokens))
  const contextWindow = Math.max(0, nonNeg(input.contextWindow))
  const breakdown = input.breakdown !== null && typeof input.breakdown === 'object' ? input.breakdown : null
  const fixedPrefixTokens = breakdown !== null
    ? Math.max(0, nonNeg(breakdown.systemTokens) + nonNeg(breakdown.toolsTokens))
    : null
  const sessionCost = usage === null ? null : costOfUsage(usage, rates)
  const afterRolloverCost = after === null ? null : costOfUsage(after, rates)
  const currentRequestCacheCost = usedTokens * rates.cacheReadPerM / 1e6
  const currentRequestMissCost = usedTokens * rates.cacheMissPerM / 1e6
  // 换窗后第一次请求要重读固定前缀（系统/工具）与交接锚点；用未命中价估算。
  const rereadTokens = (fixedPrefixTokens === null ? Math.min(8192, usedTokens) : fixedPrefixTokens) + ROLLOVER_ANCHOR_ESTIMATE_TOKENS
  const rolloverFixedCost = rereadTokens * rates.cacheMissPerM / 1e6
  const breakevenRequests = currentRequestCacheCost > 0 && rolloverFixedCost > 0
    ? Math.max(1, Math.ceil(rolloverFixedCost / currentRequestCacheCost))
    : null
  if (usage === null && usedTokens === 0 && fixedPrefixTokens === null)
    return null
  return {
    available: true,
    currency: '¥',
    unit: '元 / 百万 token',
    rates,
    usedTokens,
    contextWindow,
    fixedPrefixTokens,
    rereadTokens,
    sessionCost,
    afterRolloverCost,
    currentRequestCacheCost,
    currentRequestMissCost,
    rolloverFixedCost,
    breakevenRequests,
    sessionUsage: usage,
    afterRolloverUsage: after,
    notes: 'reference prices only — not a provider bill; set rates in Settings → LongScroll',
  }
}

/** 金额格式化：小金额保留两位有效数字，避免把零头显示成 ¥0.00。 */
export function formatCost(value) {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return '—'
  if (value === 0)
    return '¥0'
  if (value < 0.01)
    return `¥${Number(value.toPrecision(2)).toString()}`
  return `¥${value.toFixed(2)}`
}

/** 一行紧凑的 HUD 文案；不可用时返回空串。 */
export function costSummaryLine(cost) {
  if (cost === null || cost === undefined || cost.available !== true)
    return ''
  const parts = []
  if (typeof cost.sessionCost === 'number')
    parts.push(`会话累计 ${formatCost(cost.sessionCost)}`)
  if (typeof cost.afterRolloverCost === 'number')
    parts.push(`换窗后 ${formatCost(cost.afterRolloverCost)}`)
  parts.push(`当前每请求缓存约 ${formatCost(cost.currentRequestCacheCost)}`)
  if (typeof cost.rolloverFixedCost === 'number')
    parts.push(`换窗重读约 ${formatCost(cost.rolloverFixedCost)}`)
  if (typeof cost.breakevenRequests === 'number')
    parts.push(`约 ${cost.breakevenRequests} 个请求回本`)
  return `${parts.join(' · ')}（本地参考价估算，不是账单）`
}

/** 多行详细文案（/longscroll status|stats|history 使用）。 */
export function costDetailLines(cost) {
  if (cost === null || cost === undefined || cost.available !== true)
    return []
  const rates = cost.rates ?? {}
  const usage = cost.sessionUsage
  const lines = [
    `费用估算（本地参考价，不是账单）: 会话累计 ${formatCost(cost.sessionCost)}${typeof cost.afterRolloverCost === 'number' ? ` · 上次换窗后 ${formatCost(cost.afterRolloverCost)}` : ''}`,
    `单价（元/百万 token）: 缓存读 ${rates.cacheReadPerM} · 未命中/缓存写 ${rates.cacheMissPerM} · 输出 ${rates.outputPerM}`,
    `每请求: 当前上下文约 ${cost.usedTokens} tok → 全缓存 ${formatCost(cost.currentRequestCacheCost)} / 全未命中 ${formatCost(cost.currentRequestMissCost)}；换窗固定重读约 ${formatCost(cost.rolloverFixedCost)}（${cost.rereadTokens} tok 估算）${typeof cost.breakevenRequests === 'number' ? ` → 约 ${cost.breakevenRequests} 个请求回本` : ''}`,
  ]
  if (usage !== null && usage.cacheHitPercent !== null)
    lines.push(`缓存口径（会话累计，provider 上报）: 缓存读 ${usage.cacheReadTokens} · 缓存写 ${usage.cacheWriteTokens} · 未缓存 ${usage.uncachedInputTokens} · 输出 ${usage.outputTokens} · 命中率 ${usage.cacheHitPercent}%`)
  return lines
}
