import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildContextLedger,
  collectTopToolOutputs,
  normalizeBreakdown,
  normalizeContextLedger,
  normalizeUsage,
  usageDelta,
} from '../lib/context-ledger.js'

const usage = (uncached, cacheRead, cacheWrite, output) => ({ uncachedInputTokens: uncached, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite, outputTokens: output })

test('normalizeUsage and usageDelta compute cache shares only from valid reported numbers', () => {
  assert.equal(normalizeUsage(null), null)
  assert.equal(normalizeUsage({}), null)
  assert.equal(normalizeUsage({ uncachedInputTokens: 'x' }), null)
  assert.deepEqual(normalizeUsage(usage(100, 300, 100, 50)), {
    uncachedInputTokens: 100, outputTokens: 50, cacheReadTokens: 300, cacheWriteTokens: 100,
    inputTokens: 500, totalTokens: 550, cacheHitPercent: 60,
  })
  assert.equal(normalizeUsage(usage(0, 0, 0, 0)).cacheHitPercent, null)
  const delta = usageDelta(usage(100, 200, 20, 10), usage(160, 500, 60, 40))
  assert.equal(delta.uncachedInputTokens, 60)
  assert.equal(delta.cacheReadTokens, 300)
  assert.equal(delta.cacheWriteTokens, 40)
  assert.equal(delta.outputTokens, 30)
  assert.equal(delta.inputTokens, 400)
  assert.equal(delta.totalTokens, 430)
  assert.equal(delta.cacheHitPercent, 75)
  assert.equal(usageDelta(null, usage(1, 1, 1, 1)), null)
  // A shrunken counter (corrupt/reset log) never yields a negative delta.
  assert.equal(usageDelta(usage(100, 0, 0, 0), usage(50, 0, 0, 0)).uncachedInputTokens, 0)
})

test('normalizeBreakdown validates host estimates', () => {
  assert.equal(normalizeBreakdown(null), null)
  assert.equal(normalizeBreakdown({ systemTokens: 'no' }), null)
  assert.deepEqual(normalizeBreakdown({ systemTokens: 10, toolsTokens: 20, messageTokens: 30 }), {
    systemTokens: 10, toolsTokens: 20, messageTokens: 30, totalTokens: 60,
  })
  assert.deepEqual(normalizeBreakdown({ messageTokens: 7 }), { systemTokens: 0, toolsTokens: 0, messageTokens: 7, totalTokens: 7 })
})

test('collectTopToolOutputs ranks only tool/result surface nodes and maps tool names', () => {
  const events = [
    { seq: 1, type: 'tool/call', data: { name: 'read', callId: 'c1' } },
    { seq: 2, type: 'tool/result', data: { message: { content: [{ type: 'text', text: 'abcd' }], source: { callId: 'c1' } } } },
    { seq: 3, type: 'tool/call', data: { name: 'bash', callId: 'c2' } },
    { seq: 4, type: 'tool/result', data: { message: { isError: true, content: [{ type: 'text', text: 'é'.repeat(100) }], source: { callId: 'c2' } } } },
    { seq: 5, type: 'user/message', data: { content: [{ type: 'text', text: 'hello' }] } },
    { seq: 6, type: 'tool/result', data: { message: { content: [{ type: 'text', text: 'unpriced' }] } } },
  ]
  const nodes = [{ seq: 1, tokens: 999 }, { seq: 2, tokens: 12 }, { seq: 4, tokens: 500 }, { seq: 5, tokens: 800 }]
  const top = collectTopToolOutputs(events, nodes, 2)
  assert.deepEqual(top, [
    { seq: 4, toolName: 'bash', tokens: 500, chars: 100, isError: true },
    { seq: 2, toolName: 'read', tokens: 12, chars: 4, isError: false },
  ])
  assert.deepEqual(collectTopToolOutputs(null, nodes), [])
  assert.deepEqual(collectTopToolOutputs(events, null), [])
  assert.deepEqual(collectTopToolOutputs([{ seq: 1, type: 'tool/result', data: { message: { content: [{ type: 'image' }] } } }], [{ seq: 1, tokens: 5 }]), [
    { seq: 1, toolName: null, tokens: 5, chars: 0, isError: false },
  ])
})

test('buildContextLedger assembles read-only composition, usage, tool ranking and rollover delta', () => {
  const events = [
    { seq: 2, type: 'tool/call', data: { name: 'read', callId: 'c1' } },
    { seq: 3, type: 'tool/result', data: { message: { content: [{ type: 'text', text: 'x'.repeat(80) }], source: { callId: 'c1' } } } },
  ]
  const ledger = buildContextLedger({
    breakdown: { systemTokens: 100, toolsTokens: 50, messageTokens: 250 },
    usage: usage(60, 300, 40, 30),
    rolloverLedger: {
      at: '2026-12-20T01:00:00.000Z', trigger: 'pressure', sessionId: 's1',
      shadowedEvents: 4, shadowedTokens: 900, baselineUsage: usage(100, 200, 20, 10),
    },
    sessionId: 's1', events, nodes: [{ seq: 3, tokens: 25 }],
  })
  assert.deepEqual(ledger.breakdown, { systemTokens: 100, toolsTokens: 50, messageTokens: 250, totalTokens: 400 })
  assert.equal(ledger.usage.cacheHitPercent, 75)
  assert.deepEqual(ledger.topToolOutputs, [{ seq: 3, toolName: 'read', tokens: 25, chars: 80, isError: false }])
  assert.deepEqual(ledger.lastRollover, { at: '2026-12-20T01:00:00.000Z', trigger: 'pressure', shadowedEvents: 4, shadowedTokens: 900 })
  assert.equal(ledger.afterRollover.inputTokens, 120)
  assert.equal(ledger.afterRollover.outputTokens, 20)
  assert.equal(ledger.afterRollover.cacheHitPercent, 83.3)
  assert.equal(ledger.sources.composition, 'host-projection (heuristic)')
  assert.equal(ledger.sources.usage, 'host-projection (provider-reported)')

  // A rollover from another session must not be attributed to this session.
  const other = buildContextLedger({ usage: usage(1, 1, 1, 1), rolloverLedger: { at: 'x', sessionId: 'other', baselineUsage: usage(0, 0, 0, 0) }, sessionId: 's1' })
  assert.equal(other.afterRollover, null)
  assert.equal(other.lastRollover.at, 'x')
  // No usable data degrades to null rather than throwing.
  assert.equal(buildContextLedger({}), null)
  assert.equal(buildContextLedger({ breakdown: 'bad', usage: 'bad', events: 'bad', nodes: 'bad' }), null)
})

test('normalizeContextLedger strips unknown fields and sanitizes malformed nested data', () => {
  assert.equal(normalizeContextLedger(null), null)
  const clean = normalizeContextLedger({
    breakdown: { systemTokens: 5, toolsTokens: 2, extra: 'drop' },
    usage: { inputTokens: 9, unknown: 'drop' },
    topToolOutputs: [{ seq: 1, token: 4, tokens: 7, toolName: 'bash', extra: true }],
    lastRollover: { at: 't', trigger: 'manual', shadowedEvents: 2, shadowedTokens: 20 },
    afterRollover: null,
    extra: 'drop',
  })
  assert.deepEqual(Object.keys(clean).sort(), ['afterRollover', 'breakdown', 'lastRollover', 'sources', 'topToolOutputs', 'usage'])
  assert.equal('extra' in clean, false)
  assert.equal('extra' in clean.breakdown, false)
  assert.equal('unknown' in clean.usage, false)
  assert.equal('extra' in clean.topToolOutputs[0], false)
  const malformed = normalizeContextLedger({ topToolOutputs: 'nope', breakdown: null, usage: null, lastRollover: 'no' })
  assert.deepEqual(malformed.topToolOutputs, [])
  assert.equal(malformed.breakdown, null)
  assert.equal(malformed.lastRollover, null)
})
