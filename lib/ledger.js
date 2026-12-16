/**
 * 换窗审计账本（rollovers.jsonl）：每次成功换窗追加一行结构化记录，
 * 弥补 engine-state.json 只保留「最新聚合」的不足。与 compaction 的完整性
 * 审计思路一致：产物是持久、可被脚本消费的 JSONL，失败绝不影响换窗本身。
 * @module dsh-longscroll/ledger
 */

/**
 * 构造一条账本记录（纯函数，便于测试）。
 * @param {{trigger?: string, generation?: number|null, sessionId?: string, shadowedEvents?: number, shadowedTokens?: number, windowNo?: number|null}} info
 * @param {Date} [now]
 * @returns {object}
 */
export function buildRolloverLedgerEntry(info, now = new Date()) {
  const generation = Number.isFinite(info?.generation) ? info.generation : null
  const windowNo = Number.isFinite(info?.windowNo) ? info.windowNo : (generation === null ? null : generation + 2)
  return {
    kind: 'rollover',
    ts: now.toISOString(),
    trigger: typeof info?.trigger === 'string' ? info.trigger : 'unknown',
    sessionId: typeof info?.sessionId === 'string' ? info.sessionId : null,
    windowNo,
    shadowedEvents: Number.isFinite(info?.shadowedEvents) ? info.shadowedEvents : null,
    shadowedTokens: Number.isFinite(info?.shadowedTokens) ? info.shadowedTokens : null,
  }
}
