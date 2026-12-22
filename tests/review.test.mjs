import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  parseRolloverLines,
  readRolloverLedger,
  renderReviewHistory,
  summarizeRolloverRows,
} from '../lib/review.js'
import { buildRolloverLedgerEntry } from '../lib/ledger.js'

const usage = (cacheRead, cacheWrite, uncached, output) => ({ cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite, uncachedInputTokens: uncached, outputTokens: output })

test('parseRolloverLines skips malformed lines', () => {
  const entries = parseRolloverLines('{"kind":"rollover","trigger":"pressure"}\nnot json\n\n{"kind":"rollover","trigger":"manual"}\n')
  assert.equal(entries.length, 2)
  assert.equal(entries[1].trigger, 'manual')
  assert.deepEqual(parseRolloverLines(''), [])
})

test('readRolloverLedger returns [] when the ledger is missing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dls-review-'))
  try {
    assert.deepEqual(await readRolloverLedger(join(dir, 'missing.jsonl')), [])
    await writeFile(join(dir, 'r.jsonl'), '{"kind":"rollover","trigger":"pressure","sessionId":"s1"}\n', 'utf8')
    const entries = await readRolloverLedger(join(dir, 'r.jsonl'))
    assert.equal(entries.length, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('summarizeRolloverRows computes per-window usage deltas, cache hit, prune deltas and filters session', () => {
  const entries = [
    { kind: 'rollover', ts: '2026-12-22T00:00:00.000Z', trigger: 'pressure', sessionId: 's1', windowNo: 2, shadowedEvents: 10, shadowedTokens: 500, handoffReadiness: { level: 'PARTIAL', score: 4, max: 7 }, recallCount: 2, pruneResults: 0, pruneTokens: 0, baselineUsage: usage(0, 0, 0, 0) },
    { kind: 'rollover', ts: '2026-12-22T01:00:00.000Z', trigger: 'manual', sessionId: 's1', windowNo: 3, shadowedEvents: 12, shadowedTokens: 800, handoffReadiness: { level: 'READY', score: 6, max: 7 }, recallCount: 1, pruneResults: 3, pruneTokens: 1200, baselineUsage: usage(7000, 1000, 2000, 500) },
    { kind: 'rollover', ts: '2026-12-22T01:05:00.000Z', trigger: 'pressure', sessionId: 'other', windowNo: 2, shadowedEvents: 1, shadowedTokens: 10 },
    { kind: 'rollover', ts: '2026-12-22T02:00:00.000Z', trigger: 'pressure', sessionId: 's1', windowNo: 4, shadowedEvents: 20, shadowedTokens: 2000, pruneResults: 3, pruneTokens: 1200, baselineUsage: usage(17000, 2000, 4000, 1500) },
  ]
  const rows = summarizeRolloverRows(entries, { sessionId: 's1', limit: 10 })
  assert.equal(rows.length, 3)
  assert.equal(rows[0].windowNo, 2)
  assert.equal(rows[0].windowUsage, null)
  assert.equal(rows[0].recallCount, 2)
  assert.deepEqual(rows[0].readiness, { level: 'PARTIAL', score: 4, max: 7 })
  // Window 3 row: usage since previous rollover = totals of window 2.
  assert.equal(rows[1].windowUsage.totalTokens, 10500)
  assert.equal(rows[1].windowCacheHitPercent, 70)
  assert.equal(rows[1].pruneDeltaResults, 3)
  assert.equal(rows[1].pruneDeltaTokens, 1200)
  // Window 4 row: delta since row 2 = cacheRead 10000, cacheWrite 1000, uncached 2000, output 1000.
  assert.equal(rows[2].windowUsage.cacheReadTokens, 10000)
  assert.equal(rows[2].windowCacheHitPercent, 76.9)
  assert.equal(rows[2].pruneDeltaResults, 0)
  // Limit keeps the newest rows.
  const limited = summarizeRolloverRows(entries, { sessionId: 's1', limit: 2 })
  assert.deepEqual(limited.map((row) => row.windowNo), [3, 4])
  // No session filter includes all sessions, isolated deltas per session.
  const all = summarizeRolloverRows(entries, { limit: 10 })
  assert.equal(all.length, 4)
  const other = all.find((row) => row.sessionId === 'other')
  assert.equal(other.windowUsage, null)
})

test('renderReviewHistory renders compact Chinese rows and an empty-state message', () => {
  const rows = summarizeRolloverRows([
    { kind: 'rollover', ts: '2026-12-22T00:00:00.000Z', trigger: 'pressure', sessionId: 's1', windowNo: 2, shadowedEvents: 10, shadowedTokens: 500, handoffReadiness: { level: 'PARTIAL', score: 4, max: 7 }, recallCount: 2, pruneResults: 0, pruneTokens: 0, baselineUsage: usage(0, 0, 0, 0) },
    { kind: 'rollover', ts: '2026-12-22T01:00:00.000Z', trigger: 'manual', sessionId: 's1', windowNo: 3, shadowedEvents: 12, shadowedTokens: 800, handoffReadiness: { level: 'READY', score: 6, max: 7 }, recallCount: 1, pruneResults: 2, pruneTokens: 900, baselineUsage: usage(7000, 1000, 2000, 500) },
  ], { sessionId: 's1' })
  const text = renderReviewHistory(rows, { sessionId: 's1' })
  assert.ok(text.includes('最近 2 次换窗'))
  assert.ok(text.includes('窗口 #2 ← 2026-12-22T00:00:00.000Z · 触发 pressure'))
  assert.ok(text.includes('归档 10 条 / ~500 tok'))
  assert.ok(text.includes('交接就绪度 PARTIAL 4/7'))
  assert.ok(text.includes('自动召回 2 个旧窗卡'))
  assert.ok(text.includes('命中率 70%'))
  assert.ok(text.includes('剪枝 +2 个结果 / ~900 tok'))
  assert.ok(text.includes('不是账单'))
  assert.ok(renderReviewHistory([], {}).includes('还没有换窗记录'))
})

test('buildRolloverLedgerEntry carries optional review fields only when provided', () => {
  const baseEntry = buildRolloverLedgerEntry({ trigger: 'pressure', sessionId: 's', shadowedEvents: 1, shadowedTokens: 2 }, new Date(0))
  assert.deepEqual(Object.keys(baseEntry).sort(), ['kind', 'sessionId', 'shadowedEvents', 'shadowedTokens', 'trigger', 'ts', 'windowNo'])
  const rich = buildRolloverLedgerEntry({
    trigger: 'pressure',
    sessionId: 's',
    recallCount: 2,
    handoffReadiness: { level: 'READY', score: 7, max: 7 },
    pruneResults: 3,
    pruneTokens: 900,
    skeleton: true,
    baselineUsage: usage(1, 2, 3, 4),
  }, new Date(0))
  assert.equal(rich.recallCount, 2)
  assert.deepEqual(rich.handoffReadiness, { level: 'READY', score: 7, max: 7 })
  assert.equal(rich.pruneResults, 3)
  assert.equal(rich.pruneTokens, 900)
  assert.equal(rich.skeleton, true)
  assert.deepEqual(rich.baselineUsage, { cacheReadTokens: 1, cacheWriteTokens: 2, uncachedInputTokens: 3, outputTokens: 4 })
})
