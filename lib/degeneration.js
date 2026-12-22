/**
 * 复读 / 退化只读信号（1.9.x）。
 *
 * 只看最近若干条 assistant/message 的 reasoning / 正文行重复度，给 HUD、诊断
 * 命令一个「疑似复读」提示；不解析、不改写 reasoning，不调用模型、不改请求。
 * 结果只包含计数与比例，不回显任何原文片段。检测基于行级复用（同一句死磕、
 * 少数短句轮换两类）；它不是医学/质量结论，误报时只显示「关注」。
 * @module dsh-longscroll/degeneration
 */

/** 最近查看的 assistant 消息数。 */
export const DEGENERATION_MAX_MESSAGES = 24
/** 本次扫描的最大字符数（从最新消息往前）。 */
export const DEGENERATION_MAX_CHARS = 48_000
/** 单行规范化后的最大长度（超长行截断后比较）。 */
export const DEGENERATION_MAX_LINE_CHARS = 160
/** 触发「关注 / 明显」的阈值。 */
export const DEGENERATION_THRESHOLDS = Object.freeze({
  likelyTopLine: 8,
  likelyTop3Count: 9,
  likelyTop3Ratio: 0.45,
  likelyMinLines: 12,
  watchTopLine: 4,
  watchTop3Count: 5,
  watchTop3Ratio: 0.3,
  watchMinLines: 8,
})

function finiteNonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function contentTextOf(message) {
  const content = message?.content
  if (typeof content === 'string')
    return content
  if (!Array.isArray(content))
    return ''
  const parts = []
  for (const block of content) {
    if (block === null || typeof block !== 'object')
      continue
    if ((block.type === 'reasoning' || block.type === 'text') && typeof block.text === 'string')
      parts.push(block.text)
  }
  return parts.join('\n')
}

function normalizeLine(raw) {
  let line = String(raw ?? '').trim().toLowerCase()
  // 去掉行尾重复标点；保留句内结构，以防把不同句子误并成同一行。
  line = line.replace(/[\s。.!！?？,，;；:：]+$/u, '')
  if (line === '')
    return ''
  // 纯分隔线/代码围栏不参与复读判定。
  if (/^[-=_*~`|\\/]{3,}$/.test(line) || line.startsWith('```'))
    return ''
  return line.length > DEGENERATION_MAX_LINE_CHARS ? line.slice(0, DEGENERATION_MAX_LINE_CHARS) : line
}

/**
 * 从持久事件流分析最近 assistant 推理/正文的重复行。
 * @param {Array} events
 * @param {{maxMessages?: number, maxChars?: number}} [options]
 * @returns {{available: boolean, level: 'none'|'watch'|'likely', messagesScanned: number,
 *            linesScanned: number, topLineCount: number, top3Count: number, top3Ratio: number,
 *            repeatedRatio: number, uniqueLines: number}}
 */
export function analyzeDegeneration(events, options = {}) {
  const empty = {
    available: false,
    level: 'none',
    messagesScanned: 0,
    linesScanned: 0,
    topLineCount: 0,
    top3Count: 0,
    top3Ratio: 0,
    repeatedRatio: 0,
    uniqueLines: 0,
  }
  try {
    if (!Array.isArray(events))
      return empty
    const maxMessages = Number.isFinite(options.maxMessages) ? Math.max(1, Math.floor(options.maxMessages)) : DEGENERATION_MAX_MESSAGES
    const maxChars = Number.isFinite(options.maxChars) ? Math.max(1000, Math.floor(options.maxChars)) : DEGENERATION_MAX_CHARS
    const messages = []
    let chars = 0
    for (let index = events.length - 1; index >= 0 && messages.length < maxMessages; index -= 1) {
      const event = events[index]
      if (event?.type !== 'assistant/message')
        continue
      const text = contentTextOf(event.data?.message ?? event.data)
      if (text.trim() === '')
        continue
      messages.push(text)
      chars += text.length
      if (chars >= maxChars)
        break
    }
    if (messages.length === 0)
      return empty
    const counts = new Map()
    let linesScanned = 0
    let budget = maxChars
    for (let index = messages.length - 1; index >= 0 && budget > 0; index -= 1) {
      let text = messages[index]
      if (text.length > budget)
        text = text.slice(text.length - budget)
      budget -= text.length
      for (const raw of text.split(/\r?\n/)) {
        const line = normalizeLine(raw)
        if (line === '')
          continue
        linesScanned += 1
        counts.set(line, (counts.get(line) ?? 0) + 1)
      }
    }
    if (linesScanned === 0)
      return { ...empty, available: true, messagesScanned: messages.length }
    const sorted = [...counts.values()].sort((a, b) => b - a)
    const topLineCount = sorted[0] ?? 0
    const top3Count = (sorted[0] ?? 0) + (sorted[1] ?? 0) + (sorted[2] ?? 0)
    const top3Ratio = Math.round((top3Count / linesScanned) * 1000) / 1000
    // 仅算超过 1 次的行的重复占比（单次行不算复读）。
    let repeatedLines = 0
    for (const count of counts.values()) {
      if (count > 1)
        repeatedLines += count
    }
    const repeatedRatio = Math.round((repeatedLines / linesScanned) * 1000) / 1000
    const thresholds = DEGENERATION_THRESHOLDS
    let level = 'none'
    if (topLineCount >= thresholds.likelyTopLine
      || (top3Count >= thresholds.likelyTop3Count && top3Ratio >= thresholds.likelyTop3Ratio && linesScanned >= thresholds.likelyMinLines))
      level = 'likely'
    else if (topLineCount >= thresholds.watchTopLine
      || (top3Count >= thresholds.watchTop3Count && top3Ratio >= thresholds.watchTop3Ratio && linesScanned >= thresholds.watchMinLines))
      level = 'watch'
    return {
      available: true,
      level,
      messagesScanned: messages.length,
      linesScanned,
      topLineCount,
      top3Count,
      top3Ratio,
      repeatedRatio,
      uniqueLines: counts.size,
    }
  } catch {
    return empty
  }
}

/** 归一化 HUD 视图里的复读检测结果（只保留计数与级别，绝不带原文）。 */
export function normalizeDegeneration(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const level = source.level === 'likely' || source.level === 'watch' ? source.level : 'none'
  return {
    available: source.available === true,
    level,
    messagesScanned: finiteNonNegative(source.messagesScanned) ? Math.round(source.messagesScanned) : 0,
    linesScanned: finiteNonNegative(source.linesScanned) ? Math.round(source.linesScanned) : 0,
    topLineCount: finiteNonNegative(source.topLineCount) ? Math.round(source.topLineCount) : 0,
    top3Count: finiteNonNegative(source.top3Count) ? Math.round(source.top3Count) : 0,
    top3Ratio: finiteNonNegative(source.top3Ratio) ? source.top3Ratio : 0,
    repeatedRatio: finiteNonNegative(source.repeatedRatio) ? source.repeatedRatio : 0,
    uniqueLines: finiteNonNegative(source.uniqueLines) ? Math.round(source.uniqueLines) : 0,
  }
}
