/**
 * 上下文账本（1.9.0）：把宿主已有的投影与表面计量整理成 HUD / 命令可读的
 * 只读小账：上下文构成、会话累计缓存/用量、当前窗口工具输出 Top、上次换窗
 * 及换窗后的用量增量。
 *
 * 不调用模型、不改会话、不读文件；所有数值都来自宿主上报或已有估算，并在
 * 文案里标明口径（估算 / provider 上报）。所有函数对异常形状降级为 null 或
 * 空数组，绝不抛错到 HUD 轮询路径。
 * @module dsh-longscroll/context-ledger
 */

function finiteNonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function num(value) {
  return finiteNonNegative(value) ? value : 0
}

function hasAnyNumber(raw, keys) {
  return raw !== null && typeof raw === 'object' && keys.some((key) => finiteNonNegative(raw[key]))
}

/** 把宿主 tokenUsage 投影归一化；无有效数字时返回 null。 */
export function normalizeUsage(raw) {
  if (!hasAnyNumber(raw, ['uncachedInputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']))
    return null
  const uncachedInputTokens = num(raw.uncachedInputTokens)
  const outputTokens = num(raw.outputTokens)
  const cacheReadTokens = num(raw.cacheReadTokens)
  const cacheWriteTokens = num(raw.cacheWriteTokens)
  const inputTokens = uncachedInputTokens + cacheReadTokens + cacheWriteTokens
  return {
    uncachedInputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    inputTokens,
    totalTokens: inputTokens + outputTokens,
    cacheHitPercent: inputTokens > 0 ? Math.round((cacheReadTokens / inputTokens) * 1000) / 10 : null,
  }
}

/** 把 contextBreakdown 投影归一化；无有效数字时返回 null。 */
export function normalizeBreakdown(raw) {
  if (!hasAnyNumber(raw, ['systemTokens', 'toolsTokens', 'messageTokens']))
    return null
  return {
    systemTokens: num(raw.systemTokens),
    toolsTokens: num(raw.toolsTokens),
    messageTokens: num(raw.messageTokens),
    totalTokens: num(raw.systemTokens) + num(raw.toolsTokens) + num(raw.messageTokens),
  }
}

/** 两次累计用量之差（换窗后新增用量）；任一端缺失时返回 null。 */
export function usageDelta(beforeRaw, afterRaw) {
  const before = normalizeUsage(beforeRaw)
  const after = normalizeUsage(afterRaw)
  if (before === null || after === null)
    return null
  const delta = {
    uncachedInputTokens: Math.max(0, after.uncachedInputTokens - before.uncachedInputTokens),
    outputTokens: Math.max(0, after.outputTokens - before.outputTokens),
    cacheReadTokens: Math.max(0, after.cacheReadTokens - before.cacheReadTokens),
    cacheWriteTokens: Math.max(0, after.cacheWriteTokens - before.cacheWriteTokens),
  }
  const inputTokens = delta.uncachedInputTokens + delta.cacheReadTokens + delta.cacheWriteTokens
  return {
    ...delta,
    inputTokens,
    totalTokens: inputTokens + delta.outputTokens,
    cacheHitPercent: inputTokens > 0 ? Math.round((delta.cacheReadTokens / inputTokens) * 1000) / 10 : null,
  }
}

function contentTextChars(content) {
  if (!Array.isArray(content))
    return 0
  let chars = 0
  for (const block of content) {
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
      chars += Array.from(block.text).length
  }
  return chars
}

function normalizeToolOutput(entry) {
  if (entry === null || typeof entry !== 'object')
    return null
  const tokens = finiteNonNegative(entry.tokens) ? Math.round(entry.tokens) : 0
  const chars = finiteNonNegative(entry.chars) ? Math.round(entry.chars) : 0
  return {
    seq: Number.isFinite(entry.seq) ? entry.seq : null,
    toolName: typeof entry.toolName === 'string' && entry.toolName !== '' ? entry.toolName : null,
    tokens,
    chars,
    isError: entry.isError === true,
  }
}

/**
 * 当前表面里按计价 token 排序的工具结果 Top（来自 tokenMeter.measure().nodes
 * 与持久事件；只读）。没有工具结果时返回空数组。
 */
export function collectTopToolOutputs(events, nodes, limit = 5) {
  try {
    if (!Array.isArray(nodes) || !Array.isArray(events) || nodes.length === 0)
      return []
    const bySeq = new Map()
    const toolNames = new Map()
    for (const event of events) {
      if (event === null || typeof event !== 'object' || !Number.isFinite(event.seq))
        continue
      bySeq.set(event.seq, event)
      if (event.type === 'tool/call' && typeof event.data?.name === 'string') {
        const callId = event.data?.callId
        if (callId !== undefined && callId !== null)
          toolNames.set(String(callId), event.data.name)
      }
    }
    const found = []
    for (const node of nodes) {
      if (node === null || typeof node !== 'object' || !Number.isFinite(node.seq))
        continue
      const event = bySeq.get(node.seq)
      if (event === undefined || event?.type !== 'tool/result')
        continue
      const message = event.data?.message
      const callId = message?.source?.callId ?? event.data?.callId
      const toolName = callId !== undefined && callId !== null
        ? toolNames.get(String(callId)) ?? (typeof event.data?.toolName === 'string' ? event.data.toolName : null)
        : (typeof event.data?.toolName === 'string' ? event.data.toolName : null)
      found.push({
        seq: node.seq,
        toolName,
        tokens: finiteNonNegative(node.tokens) ? node.tokens : 0,
        chars: contentTextChars(message?.content),
        isError: message?.isError === true || event.data?.isError === true,
      })
    }
    const max = Math.max(1, Math.min(20, Number.isFinite(limit) ? Math.floor(limit) : 5))
    return found.sort((a, b) => (b.tokens - a.tokens) || (a.seq - b.seq)).slice(0, max).map(normalizeToolOutput)
  } catch {
    return []
  }
}

/**
 * 组装 HUD 用的上下文账本。输入由宿主侧读取，本函数只归一化与降级。
 * @param {{breakdown?: object, usage?: object, baselineUsage?: object, baselineSessionId?: string,
 *          sessionId?: string, rolloverLedger?: object, events?: Array, nodes?: Array}} input
 */
export function buildContextLedger(input = {}) {
  try {
    const breakdown = normalizeBreakdown(input.breakdown)
    const usage = normalizeUsage(input.usage)
    const topToolOutputs = collectTopToolOutputs(input.events, input.nodes, 5)
    const rollover = input.rolloverLedger !== null && typeof input.rolloverLedger === 'object'
      ? input.rolloverLedger
      : null
    const lastRollover = rollover === null || typeof rollover.at !== 'string'
      ? null
      : {
          at: rollover.at,
          trigger: typeof rollover.trigger === 'string' ? rollover.trigger : null,
          shadowedEvents: finiteNonNegative(rollover.shadowedEvents) ? Math.round(rollover.shadowedEvents) : 0,
          shadowedTokens: finiteNonNegative(rollover.shadowedTokens) ? Math.round(rollover.shadowedTokens) : 0,
        }
    let afterRollover = null
    if (rollover !== null && typeof input.sessionId === 'string' && rollover.sessionId === input.sessionId && usage !== null)
      afterRollover = usageDelta(rollover.baselineUsage, usage)
    if (breakdown === null && usage === null && topToolOutputs.length === 0 && lastRollover === null)
      return null
    return {
      breakdown,
      usage,
      topToolOutputs,
      lastRollover,
      afterRollover,
      sources: {
        composition: breakdown === null ? 'unavailable' : 'host-projection (heuristic)',
        usage: usage === null ? 'unavailable' : 'host-projection (provider-reported)',
        topToolOutputs: topToolOutputs.length === 0 ? 'unavailable' : 'token-meter surface (estimated)',
      },
    }
  } catch {
    return null
  }
}

/** 供 HUD 输入深拷贝用：已是普通 JSON，原样返回（调用方已归一化）。 */
export function normalizeContextLedger(raw) {
  if (raw === null || raw === undefined || typeof raw !== 'object')
    return null
  // 防御性截出已知字段，避免把任意输入带进客户端视图。
  const top = Array.isArray(raw.topToolOutputs) ? raw.topToolOutputs.map(normalizeToolOutput).filter(Boolean).slice(0, 5) : []
  const breakdown = raw.breakdown === null || raw.breakdown === undefined
    ? null
    : {
        systemTokens: num(raw.breakdown.systemTokens),
        toolsTokens: num(raw.breakdown.toolsTokens),
        messageTokens: num(raw.breakdown.messageTokens),
        totalTokens: num(raw.breakdown.totalTokens),
      }
  const usageShape = (value) => {
    if (value === null || value === undefined || typeof value !== 'object')
      return null
    return {
      uncachedInputTokens: num(value.uncachedInputTokens),
      outputTokens: num(value.outputTokens),
      cacheReadTokens: num(value.cacheReadTokens),
      cacheWriteTokens: num(value.cacheWriteTokens),
      inputTokens: num(value.inputTokens),
      totalTokens: num(value.totalTokens),
      cacheHitPercent: Number.isFinite(value.cacheHitPercent) ? value.cacheHitPercent : null,
    }
  }
  const last = raw.lastRollover !== null && typeof raw.lastRollover === 'object'
    ? {
        at: typeof raw.lastRollover.at === 'string' ? raw.lastRollover.at : null,
        trigger: typeof raw.lastRollover.trigger === 'string' ? raw.lastRollover.trigger : null,
        shadowedEvents: num(raw.lastRollover.shadowedEvents),
        shadowedTokens: num(raw.lastRollover.shadowedTokens),
      }
    : null
  return {
    breakdown,
    usage: usageShape(raw.usage),
    topToolOutputs: top,
    lastRollover: last,
    afterRollover: usageShape(raw.afterRollover),
    sources: raw.sources !== null && typeof raw.sources === 'object'
      ? {
          composition: typeof raw.sources.composition === 'string' ? raw.sources.composition : 'unavailable',
          usage: typeof raw.sources.usage === 'string' ? raw.sources.usage : 'unavailable',
          topToolOutputs: typeof raw.sources.topToolOutputs === 'string' ? raw.sources.topToolOutputs : 'unavailable',
        }
      : { composition: 'unavailable', usage: 'unavailable', topToolOutputs: 'unavailable' },
  }
}
