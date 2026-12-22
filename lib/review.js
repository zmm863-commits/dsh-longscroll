/**
 * 换窗复盘（1.11.0，零模型调用）。
 *
 * 把 rollovers.jsonl（append-only 审计账本）里最近若干次换窗整理成可读历史：
 * 每次换窗的触发源、归档条数/token、交接就绪度、自动召回数、相对上一次的
 * 剪枝节省，以及该窗口存续期间（上一次换窗到本次换窗）的用量与缓存命中。
 * 只读文件、只做整数与字符串整理，不调模型、不改会话。
 * @module dsh-longscroll/review
 */
import { readFile } from 'node:fs/promises'

const DEFAULT_REVIEW_LIMIT = 8

function finiteNonNeg(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function usageOf(raw) {
  if (raw === null || typeof raw !== 'object')
    return null
  const cacheReadTokens = finiteNonNeg(raw.cacheReadTokens) ? raw.cacheReadTokens : 0
  const cacheWriteTokens = finiteNonNeg(raw.cacheWriteTokens) ? raw.cacheWriteTokens : 0
  const uncachedInputTokens = finiteNonNeg(raw.uncachedInputTokens) ? raw.uncachedInputTokens : 0
  const outputTokens = finiteNonNeg(raw.outputTokens) ? raw.outputTokens : 0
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

function usageDelta(beforeRaw, afterRaw) {
  const before = usageOf(beforeRaw)
  const after = usageOf(afterRaw)
  if (before === null || after === null)
    return null
  const cacheReadTokens = Math.max(0, after.cacheReadTokens - before.cacheReadTokens)
  const cacheWriteTokens = Math.max(0, after.cacheWriteTokens - before.cacheWriteTokens)
  const uncachedInputTokens = Math.max(0, after.uncachedInputTokens - before.uncachedInputTokens)
  const outputTokens = Math.max(0, after.outputTokens - before.outputTokens)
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

/** 解析 JSONL 文本为有效换窗记录数组（跳过空行/损坏行）。 */
export function parseRolloverLines(text) {
  const out = []
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '')
      continue
    try {
      const entry = JSON.parse(line)
      if (entry !== null && typeof entry === 'object' && !Array.isArray(entry))
        out.push(entry)
    } catch { /* ignore malformed audit lines */ }
  }
  return out
}

/** 读取账本文件（最多解析全部行；文件通常很小）。文件不存在/不可读返回 []。 */
export async function readRolloverLedger(file) {
  try {
    return parseRolloverLines(await readFile(file, 'utf8'))
  } catch {
    return []
  }
}

/**
 * 归一化一条记录并计算相对同一会话上一条的增量。输入按时间先后顺序（旧→新）。
 * @param {Array} entries
 * @param {{sessionId?: string|null, limit?: number}} [options]
 * @returns {Array<object>} 旧→新的复盘行
 */
export function summarizeRolloverRows(entries, { sessionId = null, limit = DEFAULT_REVIEW_LIMIT } = {}) {
  const list = Array.isArray(entries) ? entries : []
  const cap = Number.isInteger(limit) ? Math.max(1, Math.min(50, limit)) : DEFAULT_REVIEW_LIMIT
  const bySession = new Map()
  const rows = []
  for (const entry of list) {
    if (entry === null || typeof entry !== 'object')
      continue
    if (entry.kind !== undefined && entry.kind !== 'rollover')
      continue
    const sid = typeof entry.sessionId === 'string' ? entry.sessionId : null
    if (sessionId !== null && sid !== sessionId)
      continue
    const previous = sid === null ? null : bySession.get(sid) ?? null
    const usage = usageOf(entry.baselineUsage ?? entry.usage)
    const windowUsage = previous !== null && previous.usage !== null && usage !== null ? usageDelta(previous.usage, usage) : null
    const pruneResults = finiteNonNeg(entry.pruneResults) ? Math.round(entry.pruneResults) : null
    const pruneTokens = finiteNonNeg(entry.pruneTokens) ? Math.round(entry.pruneTokens) : null
    const pruneDeltaResults = pruneResults !== null && previous?.pruneResults !== null && previous?.pruneResults !== undefined ? Math.max(0, pruneResults - previous.pruneResults) : null
    const pruneDeltaTokens = pruneTokens !== null && previous?.pruneTokens !== null && previous?.pruneTokens !== undefined ? Math.max(0, pruneTokens - previous.pruneTokens) : null
    const readiness = entry.handoffReadiness !== null && typeof entry.handoffReadiness === 'object'
      ? {
          level: typeof entry.handoffReadiness.level === 'string' ? entry.handoffReadiness.level : null,
          score: finiteNonNeg(entry.handoffReadiness.score) ? entry.handoffReadiness.score : null,
          max: finiteNonNeg(entry.handoffReadiness.max) ? entry.handoffReadiness.max : null,
        }
      : null
    const row = {
      at: typeof entry.ts === 'string' ? entry.ts : null,
      trigger: typeof entry.trigger === 'string' ? entry.trigger : 'unknown',
      sessionId: sid,
      windowNo: Number.isFinite(entry.windowNo) ? entry.windowNo : null,
      shadowedEvents: finiteNonNeg(entry.shadowedEvents) ? entry.shadowedEvents : null,
      shadowedTokens: finiteNonNeg(entry.shadowedTokens) ? entry.shadowedTokens : null,
      readiness,
      recallCount: finiteNonNeg(entry.recallCount) ? Math.round(entry.recallCount) : null,
      pruneResults,
      pruneTokens,
      pruneDeltaResults,
      pruneDeltaTokens,
      windowUsage,
      windowUsageTotalTokens: windowUsage?.totalTokens ?? null,
      windowCacheHitPercent: windowUsage?.cacheHitPercent ?? null,
      windowInputTokens: windowUsage?.inputTokens ?? null,
      windowOutputTokens: windowUsage?.outputTokens ?? null,
    }
    rows.push(row)
    if (sid !== null)
      bySession.set(sid, { usage, pruneResults, pruneTokens })
  }
  return rows.slice(-cap)
}

function fmtTokens(value) {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return '?'
  try { return Math.round(value).toLocaleString('en-US') } catch { return String(Math.round(value)) }
}

/** /longscroll history 的人读回执。 */
export function renderReviewHistory(rows, { sessionId = null } = {}) {
  const list = Array.isArray(rows) ? rows : []
  if (list.length === 0)
    return `长卷换窗复盘：${sessionId ? '当前会话' : '账本'}还没有换窗记录。每次成功换窗会向 rollovers.jsonl 追加一行；HUD 浮层与 /longscroll stats 也可查看当前状态。`
  const lines = [`长卷换窗复盘${sessionId ? `（会话 ${sessionId}）` : ''}：最近 ${list.length} 次换窗（旧→新，来源 rollovers.jsonl）`]
  for (const row of list) {
    const parts = []
    parts.push(`${row.windowNo !== null ? `窗口 #${row.windowNo}` : '窗口 ?'} ← ${row.at ?? '时间未知'} · 触发 ${row.trigger}`)
    if (row.shadowedEvents !== null || row.shadowedTokens !== null)
      parts.push(`归档 ${row.shadowedEvents ?? '?'} 条 / ~${fmtTokens(row.shadowedTokens)} tok`)
    if (row.readiness !== null && row.readiness.level !== null)
      parts.push(`交接就绪度 ${row.readiness.level}${typeof row.readiness.score === 'number' ? ` ${row.readiness.score}/${row.readiness.max ?? 7}` : ''}`)
    if (typeof row.recallCount === 'number')
      parts.push(`自动召回 ${row.recallCount} 个旧窗卡`)
    if (row.windowUsage !== null) {
      parts.push(`本窗存续用量 输入 ${fmtTokens(row.windowInputTokens)}（缓存读 ${fmtTokens(row.windowUsage.cacheReadTokens)} · 命中率 ${row.windowCacheHitPercent === null ? '—' : row.windowCacheHitPercent + '%'}）/ 输出 ${fmtTokens(row.windowOutputTokens)}`)
    } else {
      parts.push('本窗存续用量：暂无更早一条基线（或宿主未上报）')
    }
    if (row.pruneDeltaResults !== null && row.pruneDeltaResults !== undefined)
      parts.push(`剪枝 +${row.pruneDeltaResults} 个结果 / ~${fmtTokens(row.pruneDeltaTokens ?? 0)} tok`)
    else if (row.pruneResults !== null)
      parts.push(`剪枝累计 ${row.pruneResults} 个结果 / ~${fmtTokens(row.pruneTokens ?? 0)} tok`)
    lines.push(`- ${parts.join(' · ')}`)
  }
  lines.push('说明：用量增量来自相邻两次换窗的 provider 上报累计值之差；「本窗存续用量」是上一次换窗后到本次换窗前这一段窗口的用量，不是账单。')
  return lines.join('\n')
}
