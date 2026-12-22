import test from 'node:test'
import assert from 'node:assert/strict'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { RolloverCompactionEngine, handoffCheckpointWorstCaseText, tailKeepIndex } from '../lib/rollover.js'
import { windowAvailability } from '../lib/state.js'
import { measureBudget } from '../lib/budget.js'

const base = 1_700_000_000_000
function ev(seq, type, data = {}) {
  return { seq, type, time: base + seq * 1000, data }
}
function msgEvent(seq, text) {
  return ev(seq, 'user/message', { content: [{ type: 'text', text }] })
}
function assistantEvent(seq, text) {
  return ev(seq, 'assistant/message', { message: { content: [{ type: 'text', text }] } })
}
function makeCtx(totalTokens, nodes = null, { contextWindow = 100_000 } = {}) {
  const logs = { info: [], warn: [], debug: [], error: [] }
  const provided = new Map()
  const ctx = {
    logs,
    tokenMeter: { measure: () => ({ totalTokens, baseline: { kind: 'replay' }, ...(nodes === null ? {} : { nodes }) }) },
    llm: {
      resolveModelInfo: async () => ({ context: { contextWindow }, defaultMaxTokens: 0 }),
    },
    logger: {
      info: (m) => logs.info.push(String(m)),
      warn: (m) => logs.warn.push(String(m)),
      debug: (m) => logs.debug.push(String(m)),
      error: (m) => logs.error.push(String(m)),
    },
    reflect: {
      provide(name, instance) {
        if (provided.has(name)) throw new Error(`service "${name}" has been registered at <fake-holder>`)
        provided.set(name, instance)
      },
    },
    sessionProjections: { register: async () => ({ stateOf: () => null }) },
    get: () => undefined,
    isolate() { return ctx },
    on() { return () => {} },
  }
  return ctx
}
function makeAgent(events) {
  const bySeq = new Map(events.map((event) => [event.seq, event]))
  return {
    session: {
      id: 'sess-1',
      seq: events.length,
      snapshotEvents: () => events,
      eventAt: (seq) => bySeq.get(seq),
      requestHeader: () => ({ config: { provider: 'p', model: 'm' } }),
    },
    options: { provider: 'p', model: 'm' },
  }
}
function makeEngine(ctx, cfgOverrides = {}) {
  const calls = { rollover: [], refused: [], degraded: [], evaluate: [], skip: [] }
  const cfg = {
    thresholdRatio: 0.85,
    fallbackBufferTokens: 1000,
    minAddedTokens: 0,
    auto: true,
    logger: ctx.logger,
    onRollover: (info) => calls.rollover.push(info),
    onRolloverRefused: (info) => calls.refused.push(info),
    onBudgetDegraded: (x) => calls.degraded.push(x),
    onEvaluate: (info) => calls.evaluate.push(info),
    onSkip: (info) => calls.skip.push(info),
    thresholdFor: () => 0.85,
    requireNotes: false,
    keepCurrentTurn: false,
    pinnedConstraints: [],
    windowTokens: {},
    ...cfgOverrides,
  }
  const engine = new RolloverCompactionEngine(ctx, { thresholdRatio: cfg.thresholdRatio, auto: cfg.auto }, cfg, new WeakSet())
  return { engine, calls }
}

test('tailKeepIndex keeps at least retainRecentTokens from the tail and returns null when nothing can be compacted', () => {
  const priced = [{ tokens: 500 }, { tokens: 1000 }, { tokens: 3000 }, { tokens: 1500 }, { tokens: 900 }]
  assert.equal(tailKeepIndex(priced, 1, 2400), 3)
  assert.equal(tailKeepIndex(priced, 1, 100), 4)
  assert.equal(tailKeepIndex(priced, 1, 0), null)
  assert.equal(tailKeepIndex(priced, 1, 999_999), null)
  assert.equal(tailKeepIndex(null, 1, 100), null)
})

test('windowAvailability accounts for retainRecentTokens conservatively', () => {
  const events = [
    ev(0, 'system/message'),
    ev(1, 'user/message'),
    ev(2, 'assistant/message'),
    ev(3, 'user/message'),
    ev(4, 'assistant/message'),
  ]
  const priced = [
    { seq: 0, tokens: 500 },
    { seq: 1, tokens: 1000 },
    { seq: 2, tokens: 2000 },
    { seq: 3, tokens: 1500 },
    { seq: 4, tokens: 900 },
  ]
  // Without retention the shadowable mass is 4500; with 2400 retained, the probe keeps one extra node → only 1000.
  assert.equal(windowAvailability(events, priced, 1500).archivable, true)
  assert.equal(windowAvailability(events, priced, 1500, { retainRecentTokens: 2400 }).archivable, false)
  assert.equal(windowAvailability(events, priced, 500, { retainRecentTokens: 2400 }).archivable, true)
  assert.equal(windowAvailability(events, priced, 500, { retainRecentTokens: 999_999 }).archivable, false)
})

test('retainRecentTokens forces the pressure rollover to keep a tail while a round-trip summary is appended', async () => {
  const events = [
    ev(0, 'system/message', {}),
    ev(1, 'turn/start', { turn: 1 }),
    msgEvent(2, 'first turn'),
    assistantEvent(4, 'reply'),
    ev(7, 'turn/end', { turn: 1 }),
    ev(8, 'turn/start', { turn: 2 }),
    msgEvent(9, 'second turn'),
    ev(11, 'tool/result', { message: { content: [{ type: 'text', text: 'out' }] } }),
  ]
  const surfaceSeqs = [0, 2, 4, 9]
  const nodeTokens = [10, 40_000, 40_000, 1_000]
  const nodes = surfaceSeqs.map((seq, index) => ({ seq, tokens: nodeTokens[index] }))
  const ctx = makeCtx(90_000, nodes)
  const { engine, calls } = makeEngine(ctx, {
    keepCurrentTurn: false,
    retainRecentTokens: 500,
    thresholdRatio: 0.85,
  })
  const agent = makeAgent(events)
  agent.session.surface = { nodes: surfaceSeqs, replaceGeneration: 0 }
  const regions = []
  engine.compactRegion = async (start, end) => {
    regions.push([start, end])
    return { shadowedSeqs: [2, 4], shadowedTokenCount: 80_000, summary: [{ type: 'text', text: 'Handoff readiness: READY 6/7 — ok' }] }
  }
  const original = BasicCompactionEngine.prototype.compactIfNeeded
  BasicCompactionEngine.prototype.compactIfNeeded = async () => { throw new Error('base fallback should not be used') }
  try {
    const result = await engine.compactIfNeeded(agent, 'pressure', undefined)
    assert.ok(result)
    // Tail keeps seq 9 (1000 tokens ≥ 500); compacts start..seq 4.
    assert.deepEqual(regions, [[2, 4]])
    assert.equal(calls.rollover.length, 1)
    assert.equal(calls.rollover[0].trigger, 'pressure')
    assert.equal(calls.rollover[0].handoffReadiness.level, 'READY')
    assert.equal(calls.rollover[0].handoffReadiness.score, 6)
    assert.ok(ctx.logs.info.some((line) => line.includes('kept verbatim tail')))
  } finally {
    BasicCompactionEngine.prototype.compactIfNeeded = original
  }
})

test('degradation guard lowers the pressure trigger line and bypasses the anti-churn floor', async () => {
  const events = [
    ...Array.from({ length: 16 }, (_, i) => ev(i, 'turn/end', {})),
    ...Array.from({ length: 4 }, (_, i) => assistantEvent(20 + i, '同一句反复出现\n另一句同样内容\n第三句也一样')),
  ]
  // 70k of 100k window; normal 0.85 → threshold ~? force at; guard ratio 0.6+headroom cap: threshold is min(60k, wall...) and force=threshold+1000, so at 70k it is forced.
  const nodes = null
  const ctx = makeCtx(70_000, nodes)
  const { engine, calls } = makeEngine(ctx, {
    thresholdRatio: 0.85,
    thresholdFor: () => 0.85,
    fallbackBufferTokens: 1000,
    minAddedTokens: 50_000,
    degradationGuard: true,
    degradationTriggerRatio: 0.6,
    degradationMinTurns: 15,
    degradationUsageFloor: 0.5,
  })
  const agent = makeAgent(events)
  agent.session.surface = { nodes: [], replaceGeneration: 0 }
  engine.compactRegion = async () => ({ shadowedSeqs: [0], shadowedTokenCount: 10 })
  const original = BasicCompactionEngine.prototype.compactIfNeeded
  BasicCompactionEngine.prototype.compactIfNeeded = async () => ({ shadowedSeqs: [9], shadowedTokenCount: 10, from: 'base' })
  try {
    const result = await engine.compactIfNeeded(agent, 'pressure', undefined)
    assert.ok(result)
    const evaluated = calls.evaluate.at(-1)
    assert.equal(evaluated.degradationGuard.active, true)
    assert.equal(evaluated.degradationGuard.effectiveRatio, 0.6)
    assert.ok(evaluated.thresholdTokens < 70_000)
    // Even though minAddedTokens=50k and there is no baseline, the guard must not be blocked.
    assert.equal(calls.skip.length, 0)
  } finally {
    BasicCompactionEngine.prototype.compactIfNeeded = original
  }
})

test('summarize adds auto-recall window cards and a clearly marked skeleton when enabled', async () => {
  const events = [
    ev(0, 'system/message', {}),
    msgEvent(1, '修复 auth 中间件的 retry 逻辑'),
    ev(2, 'tool/call', { name: 'read', arguments: JSON.stringify({ file_path: 'src/auth/middleware.js' }) }),
    ev(3, 'tool/result', { message: { role: 'tool', content: [{ type: 'text', text: 'export function authRetry() {}' }] } }),
    ev(4, 'compaction/summary', {
      summary: [{ type: 'text', text: '[longscroll rollover] Context window #2 opened.' }],
      shadowedSeqs: [1, 2, 3],
      shadowedTokenCount: 100,
      shadowedRange: { start: 1, end: 3 },
    }),
    msgEvent(6, 'auth 中间件 retry 测试还是失败'),
    assistantEvent(7, '先检查中间件重试逻辑\n下一步：补充 auth retry 测试'),
    ev(8, 'turn/end', {}),
  ]
  const ctx = makeCtx(5000)
  const { engine } = makeEngine(ctx, {
    autoRecall: true,
    autoRecallTopK: 3,
    autoRecallMaxChars: 900,
    autoSkeletonNotes: true,
    hasNotes: async () => false,
    pinnedConstraints: ['不要改数据库'],
  })
  const result = await engine.summarize(null, makeAgent(events), undefined)
  const text = result.summary[0].text
  assert.equal(result.provider, 'rollover-template')
  assert.equal(result.model, 'none')
  assert.ok(text.includes('Related archived windows (auto-recall'))
  assert.ok(text.includes('old window #1'))
  assert.ok(text.includes('AUTO-SKELETON (machine draft'))
  assert.ok(text.includes('notes were absent'))
  assert.ok(!text.includes('export function authRetry'))
  // Recording via noteRollover parses readiness/recall/skeleton metadata for reviews.
  const recorded = []
  engine.rolloverCfg.onRollover = (info) => recorded.push(info)
  engine.noteRollover(makeAgent(events), 'pressure', { shadowedSeqs: [1, 2], shadowedTokenCount: 100, summary: result.summary })
  assert.equal(recorded.length, 1)
  assert.ok(recorded[0].recallCount >= 1)
  assert.equal(recorded[0].skeleton, true)
  assert.equal(recorded[0].handoffReadiness.level, 'PARTIAL')
})

test('autoRecall=false and autoSkeletonNotes=false keep the anchor free of those blocks and shrink the worst-case probe', async () => {
  const events = [ev(0, 'system/message', {}), msgEvent(1, 'hello'), assistantEvent(2, 'hi')]
  const ctx = makeCtx(1000)
  const { engine } = makeEngine(ctx, { autoRecall: false, autoSkeletonNotes: false, hasNotes: async () => false })
  const result = await engine.summarize(null, makeAgent(events), undefined)
  const text = result.summary[0].text
  assert.ok(!text.includes('Related archived windows'))
  assert.ok(!text.includes('AUTO-SKELETON'))
  const plain = handoffCheckpointWorstCaseText({ autoRecall: false, autoSkeletonNotes: false })
  const withRecall = handoffCheckpointWorstCaseText({ autoRecall: true, autoRecallTopK: 3, autoRecallMaxChars: 900 })
  const withSkeleton = handoffCheckpointWorstCaseText({ autoRecall: false, autoSkeletonNotes: true })
  assert.ok(withRecall.length > plain.length)
  assert.ok(withSkeleton.length > plain.length)
  assert.ok(handoffCheckpointWorstCaseText({ autoRecall: false }).length === plain.length)
})

test('measureBudget supports window overrides and session calibration without a host window', async () => {
  const ctx = {
    tokenMeter: { measure: () => ({ totalTokens: 500, baseline: { kind: 'replay' } }) },
    llm: { resolveModelInfo: async (provider, model) => ({ context: {}, defaultMaxTokens: 50, model }) },
  }
  const agent = {
    session: { id: 's1', snapshotEvents: () => [], requestHeader: () => ({ config: { provider: 'p', model: 'm', maxTokens: 100 } }) },
    options: {},
  }
  // No declared window and no override → explicit error that names the settings remedy.
  await assert.rejects(() => measureBudget(ctx, agent), /windowTokens/)
  const overridden = await measureBudget(ctx, agent, undefined, { windowOverrides: { 'p/m': 2000, p: 3000, default: 4000 } })
  assert.equal(overridden.contextWindow, 2000)
  assert.equal(overridden.declaredWindow, null)
  assert.equal(overridden.windowSource, 'override')
  const provider = await measureBudget(ctx, agent, undefined, { windowOverrides: { p: 3000, default: 4000 } })
  assert.equal(provider.contextWindow, 3000)
  const fallback = await measureBudget(ctx, agent, undefined, { windowOverrides: { default: 4000 } })
  assert.equal(fallback.contextWindow, 4000)
  const calibrated = await measureBudget(ctx, agent, undefined, { windowOverrides: { default: 4000 }, sessionWindowFor: (provider, model, id) => (id === 's1' ? 1500 : undefined) })
  assert.equal(calibrated.contextWindow, 1500)
  assert.equal(calibrated.windowSource, 'calibrated')
})
