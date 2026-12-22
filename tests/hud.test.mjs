import test from 'node:test'
import assert from 'node:assert/strict'
import { BAND_LABELS, buildHudView, computeBand, formatTokens, ledgerLines, notesLine, pruningLine, renderHudStats, renderHudStatus, renderHudWhy } from '../lib/hud.js'

test('computeBand walks quiet -> grace -> forced thresholds', () => {
  assert.equal(computeBand(100, 500, 600), 'quiet')
  assert.equal(computeBand(500, 500, 600), 'grace')
  assert.equal(computeBand(599, 500, 600), 'grace')
  assert.equal(computeBand(600, 500, 600), 'forced')
  assert.equal(computeBand(Number.NaN, 500, 600), 'unknown')
  assert.equal(computeBand(100, Number.NaN, 600), 'unknown')
  assert.equal(formatTokens(1234567), '1,234,567')
  assert.equal(formatTokens(undefined), '?')
})

test('buildHudView normalizes a full snapshot and note states', () => {
  const view = buildHudView({
    version: '1.7.0', provider: 'p', model: 'm', windowNo: 3,
    usedTokens: 52000, contextWindow: 100000, remainingTokens: 48000,
    thresholdTokens: 50000, forceAt: 58192, thresholdRatio: 0.75, archivable: true,
    notes: { present: true, stale: true, eventsAfter: 4, lastWrittenAt: '2026-12-18T00:30:00.000Z' },
    rollover: { count: 2, lastAt: '2026-12-18T01:00:00.000Z', lastTrigger: 'pressure' },
    lastSkip: { reason: 'below threshold', at: '2026-12-18T00:59:00.000Z' },
    auto: true, requireNotes: true, inlineNotes: false, engineMounted: true,
  })
  assert.equal(view.percentUsed, 52)
  assert.equal(view.band, 'grace')
  assert.equal(view.toThreshold, 0)
  assert.equal(view.toForced, 6192)
  assert.equal(view.notes.state, 'stale')
  assert.equal(view.notes.eventsAfter, 4)
  assert.equal(view.archivable, true)
  assert.equal(view.engineMounted, true)
  assert.deepEqual(view.rollover, { count: 2, lastAt: '2026-12-18T01:00:00.000Z', lastTrigger: 'pressure' })
  assert.equal(view.lastSkip.reason, 'below threshold')

  // fresh / absent / unknown inference
  assert.equal(buildHudView({ notes: { present: true, stale: false, lastWrittenAt: 'x' } }).notes.state, 'fresh')
  assert.equal(buildHudView({ notes: { present: false } }).notes.state, 'absent')
  assert.equal(buildHudView({ notes: { present: true, lastWrittenAt: null } }).notes.state, 'unknown')
  assert.equal(buildHudView({}).notes.state, 'unknown')
  assert.equal(buildHudView({ notes: { state: 'fresh' } }).notes.state, 'fresh')
})

test('renderers surface band, thresholds, notes, skips/refusals and zero-model stats', () => {
  const view = buildHudView({
    version: '1.7.0', provider: 'p', model: 'm', windowNo: 3,
    usedTokens: 52000, contextWindow: 100000, remainingTokens: 48000,
    thresholdTokens: 50000, forceAt: 58192, thresholdRatio: 0.75, archivable: true,
    notes: { present: true, stale: true, eventsAfter: 4, lastWrittenAt: '2026-12-18T00:30:00.000Z' },
    rollover: { count: 2, lastAt: '2026-12-18T01:00:00.000Z', lastTrigger: 'pressure' },
    lastSkip: { reason: 'only 10 tokens added since the last switch (< 100000)', at: '2026-12-18T00:59:00.000Z' },
    lastRefusal: { reason: 'forced band: nothing compactable', at: '2026-12-18T00:58:00.000Z' },
    auto: true, requireNotes: true, inlineNotes: false, engineMounted: true,
  })
  const status = renderHudStatus(view)
  assert.ok(status.includes('长卷 LongScroll 状态（v1.7.0） · 窗口 #3'))
  assert.ok(status.includes('已用 52,000 / 100,000 tokens (52%)'))
  assert.ok(status.includes('收尾带'))
  assert.ok(status.includes('笔记: 过时'))
  assert.ok(status.includes('累计 2 次'))
  assert.ok(status.includes('pressure'))
  const why = renderHudWhy(view)
  assert.ok(why.includes('为什么现在换/不换窗'))
  assert.ok(why.includes('处于收尾带'))
  assert.ok(why.includes('requireNotes 门禁已开'))
  assert.ok(why.includes('only 10 tokens added'))
  assert.ok(why.includes('forced band: nothing compactable'))
  assert.ok(why.includes('当前可归档'))
  const quiet = buildHudView({ usedTokens: 100, thresholdTokens: 500, forceAt: 600, contextWindow: 1000, notes: { state: 'absent' }, auto: true, engineMounted: true })
  const quietWhy = renderHudWhy(quiet)
  assert.ok(quietWhy.includes('还差 400 tokens'))
  const autoOff = buildHudView({ usedTokens: 100, thresholdTokens: 500, forceAt: 600, contextWindow: 1000, notes: { state: 'absent' }, auto: false, engineMounted: true })
  assert.ok(renderHudWhy(autoOff).includes('自动换窗已关闭'))
  const forced = buildHudView({ usedTokens: 700, thresholdTokens: 500, forceAt: 600, notes: { state: 'fresh' }, engineMounted: true })
  assert.equal(forced.band, 'forced')
  assert.ok(renderHudWhy(forced).includes('已越过强制带起点'))
  const down = buildHudView({ usedTokens: 0, thresholdTokens: 0, forceAt: 0, contextWindow: 0, engineMounted: false, slotHolder: 'other-engine' })
  assert.ok(renderHudWhy(down).includes('压缩引擎未挂载（槽位由 other-engine 持有）'))

  const stats = renderHudStats({ view, windowsCount: 2, archivedEvents: 9, archivedTokens: 4321, notesSegments: 2, notesTokens: 220 })
  assert.ok(stats.includes('已归档窗口: 2 个'))
  assert.ok(stats.includes('归档事件 9 条'))
  assert.ok(stats.includes('~4,321 tokens'))
  assert.ok(stats.includes('摘要模型调用: 0 次'))
  assert.ok(stats.includes('当前笔记: 2 段'))
  assert.ok(stats.includes('~220 tokens'))
  assert.ok(renderHudStats({}).includes('已归档窗口: 0 个'))
  assert.ok(notesLine({ state: 'stale', eventsAfter: 2, lastWrittenAt: '2026-01-01T00:00:00.000Z' }).includes('2 条活动事件'))
  assert.ok(BAND_LABELS.forced.includes('强制带'))
})

test('pruningLine distinguishes apply, observe-only and disabled modes', () => {
  const base = { passes: 0, resultsPruned: 0, tokensSavedEstimate: 0, lastAt: null, observe: {} }
  assert.ok(pruningLine({ ...base }).startsWith('关（pruneToolResults=false'))
  assert.ok(pruningLine({ ...base, enabled: true }).includes('尚未减重'))
  assert.ok(pruningLine({ ...base, enabled: true, passes: 1, resultsPruned: 2, tokensSavedEstimate: 300 }).includes('已减重 2 个工具结果 / 1 次'))
  assert.equal(
    pruningLine({ ...base, observeEnabled: true, observe: { candidates: 0, tokensWouldSaveEstimate: 0 } }),
    '只观察未改写（达到自动换窗触发线时只统计候选，不改写请求；尚无候选）',
  )
  const observed = pruningLine({ ...base, observeEnabled: true, observe: { passes: 1, candidates: 3, tokensWouldSaveEstimate: 1500, lastAt: '2026-12-21T00:00:00.000Z' } })
  assert.ok(observed.includes('只观察未改写'))
  assert.ok(observed.includes('若开启可减重 3 个工具结果'))
  assert.ok(observed.includes('约 1,500 tokens（估算，尚未应用）'))
  assert.equal(pruningLine({ ...base, observeEnabled: true, observe: { candidates: 0, tokensWouldSaveEstimate: 0 }, enabled: true, resultsPruned: 1, passes: 1, tokensSavedEstimate: 10 }).includes('已减重 1 个工具结果'), true)
})

test('buildHudView carries contextLedger and renderers append its lines', () => {
  const view = buildHudView({
    version: '1.9.0', usedTokens: 52000, contextWindow: 100000, remainingTokens: 48000,
    thresholdTokens: 50000, forceAt: 58192, notes: { state: 'absent' }, engineMounted: true,
    contextLedger: {
      breakdown: { systemTokens: 1200, toolsTokens: 800, messageTokens: 3000 },
      usage: { uncachedInputTokens: 100, cacheReadTokens: 300, cacheWriteTokens: 100, outputTokens: 50, inputTokens: 500, totalTokens: 550, cacheHitPercent: 60 },
      topToolOutputs: [{ seq: 19, toolName: 'read', tokens: 12000, chars: 50000, isError: false }],
      lastRollover: { at: '2026-12-21T00:00:00.000Z', trigger: 'pressure', shadowedEvents: 4, shadowedTokens: 900 },
      afterRollover: { uncachedInputTokens: 10, cacheReadTokens: 90, cacheWriteTokens: 0, outputTokens: 5, inputTokens: 100, totalTokens: 105, cacheHitPercent: 90 },
    },
  })
  assert.equal(view.contextLedger.usage.cacheHitPercent, 60)
  assert.equal(view.contextLedger.topToolOutputs[0].seq, 19)
  const status = renderHudStatus(view)
  assert.ok(status.includes('上下文构成（宿主估算）: 系统 ~1,200 · 工具定义 ~800 · 消息 ~3,000 tokens'))
  assert.ok(status.includes('缓存与用量（provider 上报，会话累计）: 输入 500'))
  assert.ok(status.includes('缓存命中率 60%'))
  assert.ok(status.includes('工具输出 Top（当前窗口，按估算 token）: #19 read ~12,000 tok'))
  assert.ok(status.includes('上次换窗: 2026-12-21T00:00:00.000Z（pressure）· 归档 4 条 / ~900 tokens'))
  assert.ok(status.includes('换窗后新增用量: 输入 100'))
  const stats = renderHudStats({ view, windowsCount: 1, archivedEvents: 4, archivedTokens: 900 })
  assert.ok(stats.includes('上下文构成（宿主估算）'))
  assert.ok(stats.includes('工具输出 Top'))
  const noInput = buildHudView({ contextLedger: { afterRollover: { inputTokens: 0, outputTokens: 0 } }, engineMounted: true, usedTokens: 1, thresholdTokens: 2, forceAt: 3, contextWindow: 10 })
  assert.ok(ledgerLines(noInput.contextLedger).includes('换窗后新增用量: 尚无新的模型请求（或 provider 尚未上报）'))
  assert.deepEqual(ledgerLines(null), [])
})
