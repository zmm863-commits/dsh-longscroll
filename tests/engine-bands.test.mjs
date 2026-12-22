import test from 'node:test'
import assert from 'node:assert/strict'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { RolloverCompactionEngine, windowGeneration } from '../lib/rollover.js'
import { consumeRollover, requestRollover } from '../lib/new-context.js'

const STALE_UUID = 1_700_000_000_000

function makeFakeCtx(totalTokens, { contextWindow = 100_000 } = {}) {
  const listeners = new Map()
  const logs = { info: [], warn: [], debug: [], error: [] }
  const provided = new Map()
  const ctx = {
    listeners,
    logs,
    tokenMeter: { measure: () => ({ totalTokens, baseline: { kind: 'estimated' } }) },
    llm: {
      resolveModelInfo: async () => ({ context: { contextWindow } }),
      stream: async function* () { throw new Error('LLM stream must never be called by the rollover engine') },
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
    isolate: () => ctx,
    on(event, listener) {
      const bucket = listeners.get(event) ?? []
      bucket.push(listener)
      listeners.set(event, bucket)
      return () => {}
    },
  }
  return ctx
}

function makeAgent(events = [], maxTokens, { provider = 'test-provider', model = 'test-model' } = {}) {
  return {
    session: {
      id: 'sess-1',
      seq: events.length,
      snapshotEvents: () => events,
      requestHeader: () => ({ config: { provider, model, ...(maxTokens === undefined ? {} : { maxTokens }) } }),
    },
    options: { provider, model, ...(maxTokens === undefined ? {} : { maxTokens }) },
  }
}

function patchCompactIfNeeded(fn) {
  const original = BasicCompactionEngine.prototype.compactIfNeeded
  const calls = []
  BasicCompactionEngine.prototype.compactIfNeeded = async function patched(...args) {
    calls.push(args)
    return fn(...args)
  }
  return {
    calls,
    restore() { BasicCompactionEngine.prototype.compactIfNeeded = original },
  }
}

function makeEngine(ctx, overrides = {}) {
  const pending = new WeakSet()
  const calls = { rollover: [], refused: [], degraded: [], evaluate: [], skip: [], foreign: [] }
  const cfg = {
    thresholdRatio: overrides.thresholdRatio ?? 0.85,
    fallbackBufferTokens: overrides.fallbackBufferTokens ?? 1000,
    minAddedTokens: overrides.minAddedTokens ?? 0,
    auto: overrides.auto ?? true,
    logger: ctx.logger,
    onRollover: (info) => calls.rollover.push(info),
    onRolloverRefused: (info) => calls.refused.push(info),
    onBudgetDegraded: (failureCount) => calls.degraded.push(failureCount),
    onEvaluate: (info) => calls.evaluate.push(info),
    onSkip: (info) => calls.skip.push(info),
    onForeignCompaction: (info) => calls.foreign.push(info),
    ...(overrides.thresholdFor ? { thresholdFor: overrides.thresholdFor } : {}),
    ...(overrides.thresholdTokens !== undefined ? { thresholdTokens: overrides.thresholdTokens } : {}),
    requireNotes: overrides.requireNotes ?? false,
    keepCurrentTurn: overrides.keepCurrentTurn ?? true,
    pinnedConstraints: overrides.pinnedConstraints ?? [],
    ...(overrides.hasNotes ? { hasNotes: overrides.hasNotes } : {}),
    ...(overrides.lastNoteWrittenAt ? { lastNoteWrittenAt: overrides.lastNoteWrittenAt } : {}),
  }
  const engine = new RolloverCompactionEngine(ctx, { thresholdRatio: cfg.thresholdRatio, auto: cfg.auto }, cfg, pending)
  return { engine, pending, calls }
}

test('quiet band: below threshold returns null without delegating', async () => {
  const ctx = makeFakeCtx(10_000)
  const { engine, calls } = makeEngine(ctx)
  const patch = patchCompactIfNeeded(async () => null)
  try {
    const result = await engine.compactIfNeeded(makeAgent(), 'pressure', undefined)
    assert.equal(result, null)
    assert.equal(patch.calls.length, 0)
    assert.equal(calls.skip.at(-1).reason, 'below threshold')
    assert.equal(calls.skip.at(-1).totalTokens, 10_000)
  } finally {
    patch.restore()
  }
})

test('grace band: reminds once per window generation and does not compact', async () => {
  const ctx = makeFakeCtx(85_500)
  const { engine } = makeEngine(ctx)
  const patch = patchCompactIfNeeded(async () => null)
  try {
    const agent = makeAgent()
    assert.equal(await engine.compactIfNeeded(agent, 'pressure', undefined), null)
    assert.equal(patch.calls.length, 0)
    assert.ok(ctx.logs.info.some((line) => line.includes('grace band entered')))
    ctx.logs.info.length = 0
    await engine.compactIfNeeded(agent, 'pressure', undefined)
    assert.equal(ctx.logs.info.length, 0)
  } finally {
    patch.restore()
  }
})

test('forced band: delegates with context-overflow (zero retention) and books pressure', async () => {
  const ctx = makeFakeCtx(90_000)
  const { engine, calls } = makeEngine(ctx)
  const result = { shadowedSeqs: [0, 1], shadowedTokenCount: 4000 }
  const patch = patchCompactIfNeeded(async () => result)
  try {
    assert.deepEqual(await engine.compactIfNeeded(makeAgent(), 'pressure', undefined), result)
    assert.equal(patch.calls.length, 1)
    assert.equal(patch.calls[0][1], 'context-overflow')
    assert.deepEqual(calls.rollover, [{ generation: 0, trigger: 'pressure', sessionId: 'sess-1', shadowedEvents: 2, shadowedTokens: 4000 }])
  } finally {
    patch.restore()
  }
})

test('per-provider threshold overrides the default band', async () => {
  const ctx = makeFakeCtx(80_000)
  const patch = patchCompactIfNeeded(async () => ({ shadowedSeqs: [0, 1] }))
  try {
    const kiro = makeEngine(ctx, { thresholdFor: (provider) => (provider === 'test-provider' ? 0.75 : 0.85) })
    await kiro.engine.compactIfNeeded(makeAgent(), 'pressure', undefined)
    assert.equal(patch.calls.length, 1)
    patch.calls.length = 0
    const other = makeEngine(makeFakeCtx(80_000), { thresholdFor: (provider) => (provider === 'kiro-vision' ? 0.75 : 0.85) })
    assert.equal(await other.engine.compactIfNeeded(makeAgent(), 'pressure', undefined), null)
    assert.equal(patch.calls.length, 0)
  } finally {
    patch.restore()
  }
})

test('thresholdFor receives the routed model and can select an exact provider/model band', async () => {
  const seen = []
  const ctx = makeFakeCtx(80_000)
  const patch = patchCompactIfNeeded(async () => ({ shadowedSeqs: [0, 1] }))
  try {
    const { engine, calls } = makeEngine(ctx, {
      thresholdFor: (provider, model) => {
        seen.push([provider, model])
        return provider === 'test-provider' && model === 'test-model' ? 0.75 : 0.85
      },
    })
    await engine.compactIfNeeded(makeAgent(), 'pressure', undefined)
    assert.equal(patch.calls.length, 1)
    assert.deepEqual(seen.at(-1), ['test-provider', 'test-model'])
    assert.ok(calls.evaluate.length > 0)
    assert.equal(calls.evaluate.at(-1).model, 'test-model')
  } finally {
    patch.restore()
  }
})

test('thresholdTokens caps the trigger line below the ratio line', async () => {
  const ctx = makeFakeCtx(30_000)
  const patch = patchCompactIfNeeded(async () => ({ shadowedSeqs: [0, 1] }))
  try {
    const withoutCap = makeEngine(ctx, { thresholdRatio: 0.85, fallbackBufferTokens: 1000, minAddedTokens: 0 })
    assert.equal(await withoutCap.engine.compactIfNeeded(makeAgent(), 'pressure', undefined), null)
    assert.equal(patch.calls.length, 0)
    const capped = makeEngine(makeFakeCtx(30_000), {
      thresholdRatio: 0.85,
      fallbackBufferTokens: 1000,
      minAddedTokens: 0,
      thresholdTokens: 25_000,
    })
    assert.ok(await capped.engine.compactIfNeeded(makeAgent(), 'pressure', undefined) !== null)
    assert.equal(patch.calls.length, 1)
    assert.equal(capped.calls.evaluate.at(-1).thresholdTokens, 25_000)
  } finally {
    patch.restore()
  }
})

test('new_context request forces on the overflow fallback and is consumed once', async () => {
  const ctx = makeFakeCtx(10_000)
  const { engine, pending } = makeEngine(ctx)
  let calls = 0
  const patch = patchCompactIfNeeded(async () => {
    calls += 1
    return calls === 1 ? null : { shadowedSeqs: [0, 1] }
  })
  try {
    const agent = makeAgent()
    requestRollover(pending, agent)
    const result = await engine.compactIfNeeded(agent, 'pressure', undefined)
    assert.notEqual(result, null)
    assert.equal(patch.calls.length, 2)
    assert.equal(patch.calls[1][1], 'context-overflow')
    assert.equal(consumeRollover(pending, agent.session), false)
    await engine.compactIfNeeded(agent, 'pressure', undefined)
    assert.equal(patch.calls.length, 2)
  } finally {
    patch.restore()
  }
})

test('refusal keeps the pending request armed and reports every retry', async () => {
  const ctx = makeFakeCtx(10_000)
  const { engine, pending, calls } = makeEngine(ctx)
  const patch = patchCompactIfNeeded(async () => null)
  try {
    const agent = makeAgent()
    requestRollover(pending, agent)
    assert.equal(await engine.compactIfNeeded(agent, 'pressure', undefined), null)
    assert.equal(patch.calls.length, 2)
    assert.equal(pending.has(agent.session), true)
    assert.equal(calls.refused.length, 1)
    assert.match(calls.refused[0].reason, /nothing compactable/)
    await engine.compactIfNeeded(agent, 'pressure', undefined)
    assert.equal(patch.calls.length, 4)
    assert.equal(calls.refused.length, 2)
    assert.equal(pending.has(agent.session), true)
  } finally {
    patch.restore()
  }
})

test('an engine rejection is reported without breaking the step; abort is not a refusal', async () => {
  const ctx = makeFakeCtx(10_000)
  const { engine, pending, calls } = makeEngine(ctx)
  const rejecting = patchCompactIfNeeded(async () => { throw new Error('token-meter surface mismatch') })
  try {
    const agent = makeAgent()
    requestRollover(pending, agent)
    await engine.compactIfNeeded(agent, 'pressure', undefined)
    assert.equal(calls.refused.length, 1)
    assert.match(calls.refused[0].reason, /error: /)
    assert.equal(pending.has(agent.session), true)

    calls.refused.length = 0
    const controller = new AbortController()
    controller.abort()
    await engine.compactIfNeeded(agent, 'pressure', controller.signal)
    assert.equal(calls.refused.length, 0)
    assert.equal(pending.has(agent.session), true)
  } finally {
    rejecting.restore()
  }

  const nonError = makeFakeCtx(10_000)
  const second = makeEngine(nonError)
  const rejectingString = patchCompactIfNeeded(async () => { throw 'plain string rejection' })
  try {
    const agent = makeAgent()
    requestRollover(second.pending, agent)
    await second.engine.compactIfNeeded(agent, 'pressure', undefined)
    assert.match(second.calls.refused[0].reason, /plain string rejection/)
    assert.equal(second.pending.has(agent.session), true)
  } finally {
    rejectingString.restore()
  }
})

test('budget-measurement failures count toward the degraded signal even on the forced path', async () => {
  const ctx = makeFakeCtx(10_000)
  ctx.llm.resolveModelInfo = async () => ({ context: {} })
  const { engine, pending, calls } = makeEngine(ctx)
  const patch = patchCompactIfNeeded(async () => ({ shadowedSeqs: [0, 1] }))
  try {
    const agent = makeAgent()
    requestRollover(pending, agent)
    for (let i = 0; i < 5; i += 1)
      await engine.compactIfNeeded(agent, 'pressure', undefined)
    assert.deepEqual(calls.degraded, [5])
    assert.ok(ctx.logs.warn.some((line) => line.includes('BUDGET OBSERVABILITY DEGRADED')))
  } finally {
    patch.restore()
  }
})

test('reserve-aware threshold fires at the usable wall, not ratio × window', async () => {
  const ctx = makeFakeCtx(70_000)
  const patch = patchCompactIfNeeded(async () => ({ shadowedSeqs: [0, 1], shadowedTokenCount: 60_000 }))
  try {
    const { engine } = makeEngine(ctx, { thresholdRatio: 0.75, minAddedTokens: 0, fallbackBufferTokens: 1000 })
    // 100k window, 30k completion reserve → usable wall is 70k.
    await engine.compactIfNeeded(makeAgent([], 30_000), 'pressure', undefined)
    assert.equal(patch.calls.length, 1)
    assert.equal(patch.calls[0][1], 'context-overflow')
  } finally {
    patch.restore()
  }
  const ctx2 = makeFakeCtx(70_000)
  const patch2 = patchCompactIfNeeded(async () => ({ shadowedSeqs: [0, 1] }))
  try {
    const { engine } = makeEngine(ctx2, { thresholdRatio: 0.75, minAddedTokens: 0 })
    assert.equal(await engine.compactIfNeeded(makeAgent([]), 'pressure', undefined), null)
    assert.equal(patch2.calls.length, 0)
  } finally {
    patch2.restore()
  }
})

test('threshold reserves headroom so a session just below the old wall triggers before the provider socket drops', async () => {
  // Reproduces the 2026-12-22 report: 1M window, 384k completion reserve,
  // 0.75 ratio and fallback 8192 gave an old threshold of 607,808 tokens. A
  // session at 584,368 tokens sat in the [official 550k, 607k] gap and every
  // request to opencode-go eventually closed with UND_ERR_SOCKET.
  const ctx = makeFakeCtx(584_368, { contextWindow: 1_000_000 })
  const patch = patchCompactIfNeeded(async () => ({ shadowedSeqs: [0, 1], shadowedTokenCount: 500_000 }))
  try {
    const { engine, calls } = makeEngine(ctx, { thresholdRatio: 0.75, minAddedTokens: 100_000, fallbackBufferTokens: 8192 })
    await engine.compactIfNeeded(makeAgent([], 384_000), 'pressure', undefined)
    assert.equal(patch.calls.length, 1)
    const measured = calls.evaluate.at(-1)
    assert.equal(measured.thresholdTokens, 542_272)
    assert.ok(measured.thresholdTokens <= 550_464, 'must trigger no later than official compaction headroom wall')
    assert.ok(measured.totalTokens > measured.thresholdTokens)
  } finally {
    patch.restore()
  }
  // The same 584k total but below ratio line in a smaller window still triggers via headroom.
  const quietCtx = makeFakeCtx(70_000, { contextWindow: 100_000 })
  const quietPatch = patchCompactIfNeeded(async () => null)
  try {
    const { engine, calls } = makeEngine(quietCtx, { thresholdRatio: 0.9, minAddedTokens: 0, fallbackBufferTokens: 1000 })
    assert.equal(await engine.compactIfNeeded(makeAgent([], 30_000), 'pressure', undefined), null)
    // usable 70k − 1000 buffer − 10k headroom = 59k; 70k total must trigger.
    assert.equal(calls.skip.some((info) => info.reason === 'below threshold'), false)
  } finally {
    quietPatch.restore()
  }
})

test('anti-churn guard holds back until enough tokens were added, then caps to the band below the wall', async () => {
  const ctx = makeFakeCtx(80_000)
  const patch = patchCompactIfNeeded(async () => ({ shadowedSeqs: [0, 1], shadowedTokenCount: 1000 }))
  try {
    const { engine, calls } = makeEngine(ctx, { thresholdRatio: 0.75, minAddedTokens: 100_000 })
    const agent = makeAgent()
    assert.equal(await engine.compactIfNeeded(agent, 'pressure', undefined), null)
    assert.equal(patch.calls.length, 0)
    assert.match(calls.skip.at(-1).reason, /only 80000 tokens added/)
  } finally {
    patch.restore()
  }

  // A committed switch refreshes the baseline. When the rollover leaves the
  // session above the trigger line (only 1000 tokens were archived from 80k),
  // anti-churn must NOT mask the over-threshold state: the next step triggers
  // again instead of sending an oversized request to the provider.
  const ctx2 = makeFakeCtx(80_000)
  const patch2 = patchCompactIfNeeded(async () => ({ shadowedSeqs: [0, 1], shadowedTokenCount: 1000 }))
  try {
    const { engine, calls } = makeEngine(ctx2, { thresholdRatio: 0.75, minAddedTokens: 5000 })
    const agent = makeAgent()
    await engine.compactIfNeeded(agent, 'pressure', undefined)
    assert.equal(patch2.calls.length, 1)
    await engine.compactIfNeeded(agent, 'pressure', undefined)
    assert.equal(patch2.calls.length, 2)
    assert.equal(calls.skip.some((info) => /only 1000 tokens/.test(String(info.reason))), false)
  } finally {
    patch2.restore()
  }

  // Baseline 50,500 on a 60,000 usable wall: the 100k floor is capped to 8,500 and the switch fires.
  const ctx3 = makeFakeCtx(60_000)
  const patch3 = patchCompactIfNeeded(async () => ({ shadowedSeqs: [0, 1] }))
  const originalNow = BasicCompactionEngine.prototype.compactNow
  BasicCompactionEngine.prototype.compactNow = async () => ({ shadowedSeqs: [0], shadowedTokenCount: 9500 })
  try {
    const { engine, calls } = makeEngine(ctx3, { thresholdRatio: 0.75, minAddedTokens: 100_000, fallbackBufferTokens: 1000 })
    const agent = makeAgent([], 40_000)
    await engine.compactNow(agent, undefined, 'cmd-1')
    await engine.compactIfNeeded(agent, 'pressure', undefined)
    assert.equal(patch3.calls.length, 1)
    assert.equal(patch3.calls[0][1], 'context-overflow')
    assert.equal(calls.skip.some((info) => String(info.reason).includes('anti-churn')), false)
  } finally {
    patch3.restore()
    BasicCompactionEngine.prototype.compactNow = originalNow
  }
})

test('requireNotes delays automatic rollover until notes exist or the usable wall is reached', async () => {
  const ctx = makeFakeCtx(90_000)
  const patch = patchCompactIfNeeded(async () => ({ shadowedSeqs: [0, 1], shadowedTokenCount: 1000 }))
  let noted = false
  try {
    const { engine, calls } = makeEngine(ctx, { thresholdRatio: 0.85, fallbackBufferTokens: 1000, minAddedTokens: 0, requireNotes: true, hasNotes: async () => noted })
    const agent = makeAgent()
    assert.equal(await engine.compactIfNeeded(agent, 'pressure', undefined), null)
    assert.equal(patch.calls.length, 0)
    assert.match(calls.skip.at(-1).reason, /awaiting ctx_notes \(requireNotes\)/)
    assert.ok(ctx.logs.info.some((line) => line.includes('automatic switch held back')))
    ctx.logs.info.length = 0
    await engine.compactIfNeeded(agent, 'pressure', undefined)
    assert.equal(ctx.logs.info.length, 0)
    noted = true
    assert.notEqual(await engine.compactIfNeeded(agent, 'pressure', undefined), null)
    assert.equal(patch.calls.length, 1)
  } finally {
    patch.restore()
  }

  // At the usable wall (100k here) the gate stops blocking: waiting longer would hit the provider wall.
  const ctx2 = makeFakeCtx(100_000)
  const patch2 = patchCompactIfNeeded(async () => ({ shadowedSeqs: [0, 1] }))
  try {
    const { engine } = makeEngine(ctx2, { thresholdRatio: 0.85, fallbackBufferTokens: 1000, minAddedTokens: 0, requireNotes: true, hasNotes: async () => false })
    assert.notEqual(await engine.compactIfNeeded(makeAgent(), 'pressure', undefined), null)
    assert.equal(patch2.calls.length, 1)
  } finally {
    patch2.restore()
  }
})

test('foreign compaction detection adopts baseline history and reports only new foreign summaries', () => {
  const events = [
    { seq: 1, type: 'compaction/summary', data: { summary: [{ type: 'text', text: '## Primary Request and Intent\nold window' }] } },
  ]
  const ctx = makeFakeCtx(0)
  const { engine, calls } = makeEngine(ctx)
  const agent = makeAgent(events)
  engine.noticeForeignCompactions(agent)
  assert.equal(calls.foreign.length, 0)

  events.push({ seq: 2, type: 'compaction/summary', time: STALE_UUID, data: { summary: [{ type: 'text', text: '## Primary Request and Intent\nnew window' }] } })
  engine.noticeForeignCompactions(agent)
  assert.equal(calls.foreign.length, 1)
  assert.equal(calls.foreign[0].count, 2)
  assert.match(calls.foreign[0].snippet, /## Primary Request and Intent/)
  engine.noticeForeignCompactions(agent)
  assert.equal(calls.foreign.length, 1)

  // Our own template is never foreign.
  const own = [
    { seq: 1, type: 'compaction/summary', data: { summary: [{ type: 'text', text: '[longscroll rollover] Context window #2 opened.' }] } },
  ]
  const ctx2 = makeFakeCtx(0)
  const ownEngine = makeEngine(ctx2)
  const ownAgent = makeAgent(own)
  ownEngine.engine.noticeForeignCompactions(ownAgent)
  own.push({ seq: 2, type: 'compaction/summary', data: { summary: [{ type: 'text', text: '[longscroll rollover] Context window #3 opened.' }] } })
  ownEngine.engine.noticeForeignCompactions(ownAgent)
  assert.equal(ownEngine.calls.foreign.length, 0)
})

test('compactNow and rolloverForContinuation book the ops probe only on a committed switch', async () => {
  const ctx = makeFakeCtx(0)
  const { engine, calls } = makeEngine(ctx)
  const originalNow = BasicCompactionEngine.prototype.compactNow
  let current = { compactionId: 'c1', summarySeq: 9, summary: [], shadowedSeqs: [1, 2, 3], shadowedTokenCount: 100 }
  BasicCompactionEngine.prototype.compactNow = async () => current
  try {
    const result = await engine.compactNow(makeAgent(), new AbortController().signal, 'cmd-1')
    assert.notEqual(result, null)
    assert.deepEqual(calls.rollover.at(-1), { generation: 0, trigger: 'manual', sessionId: 'sess-1', shadowedEvents: 3, shadowedTokens: 100 })

    current = null
    assert.equal(await engine.compactNow(makeAgent(), new AbortController().signal, 'cmd-2'), null)
    assert.equal(calls.rollover.length, 1)

    current = { compactionId: 'c2', summarySeq: 11, summary: [], shadowedSeqs: [4], shadowedTokenCount: 50 }
    assert.notEqual(await engine.rolloverForContinuation(makeAgent()), null)
    assert.deepEqual(calls.rollover.at(-1), { generation: 0, trigger: 'continuation', sessionId: 'sess-1', shadowedEvents: 1, shadowedTokens: 50 })

    current = null
    assert.equal(await engine.rolloverForContinuation(makeAgent()), null)
    assert.equal(calls.rollover.length, 2)
  } finally {
    BasicCompactionEngine.prototype.compactNow = originalNow
  }
})

test('basic engine registration (inherited): auto=true registers the automatic listeners', () => {
  const ctx = makeFakeCtx(0)
  makeEngine(ctx, { auto: true })
  assert.equal(ctx.listeners.get('agent/pre-step')?.length, 1)
  assert.equal(ctx.listeners.get('agent/request-error')?.length, 1)
})

test('windowGeneration counts any compaction summary (including historical markers)', () => {
  assert.equal(windowGeneration([{ type: 'compaction/summary' }, { type: 'user/message' }, { type: 'compaction/summary' }]), 2)
})

function makeCurrentTurnFixture({ totalTokens = 90_000, nodeTokens = [10, 40_000, 40_000, 1_000, 1_000], closeTurn = false, regionImpl, engineOverrides = {} } = {}) {
  const events = [
    { seq: 0, type: 'system/message', time: 1, data: {} },
    { seq: 1, type: 'turn/start', time: 2, data: { turn: 1 } },
    { seq: 2, type: 'user/message', time: 3, data: { content: [{ type: 'text', text: 'first turn' }] } },
    { seq: 4, type: 'assistant/message', time: 4, data: { message: { content: [{ type: 'text', text: 'reply' }] } } },
    { seq: 7, type: 'turn/end', time: 5, data: { turn: 1 } },
    { seq: 8, type: 'turn/start', time: 6, data: { turn: 2 } },
    { seq: 9, type: 'user/message', time: 7, data: { content: [{ type: 'text', text: 'current turn' }] } },
    { seq: 11, type: 'tool/result', time: 8, data: { message: { content: [{ type: 'text', text: 'out' }] } } },
  ]
  if (closeTurn)
    events.push({ seq: 12, type: 'turn/end', time: 9, data: { turn: 2 } })
  const surfaceSeqs = [0, 2, 4, 9, 11]
  const nodes = surfaceSeqs.map((seq, index) => ({ seq, tokens: nodeTokens[index] ?? 10 }))
  const ctx = makeFakeCtx(totalTokens)
  ctx.tokenMeter = { measure: () => ({ totalTokens, baseline: { kind: 'estimated' }, nodes }) }
  const { engine, calls } = makeEngine(ctx, { thresholdRatio: 0.85, fallbackBufferTokens: 1000, minAddedTokens: 0, ...engineOverrides })
  const agent = makeAgent(events)
  agent.session.surface = { nodes: surfaceSeqs }
  const regionCalls = []
  engine.compactRegion = regionImpl ?? (async (start, end) => {
    regionCalls.push([start, end])
    return { shadowedSeqs: [2, 4], shadowedTokenCount: 80_000 }
  })
  const patch = patchCompactIfNeeded(async () => ({ shadowedSeqs: [9], shadowedTokenCount: 10, from: 'base-overflow' }))
  return { engine, calls, agent, regionCalls, patch, ctx }
}

test('keepCurrentTurn: forced band archives only before the open turn and keeps the whole current turn', async () => {
  const { engine, calls, agent, regionCalls, patch, ctx } = makeCurrentTurnFixture()
  try {
    const result = await engine.compactIfNeeded(agent, 'pressure', undefined)
    assert.deepEqual(regionCalls, [[2, 4]])
    assert.equal(patch.calls.length, 0)
    assert.equal(result.shadowedTokenCount, 80_000)
    assert.equal(calls.rollover.length, 1)
    assert.equal(calls.rollover[0].trigger, 'pressure')
    assert.equal(calls.rollover[0].shadowedEvents, 2)
    assert.ok(ctx.logs.info.some((line) => line.includes('automatic rollover kept the current turn')))
  } finally {
    patch.restore()
  }
})

test('keepCurrentTurn falls back to base overflow when the retained turn is too large to reduce enough', async () => {
  const { engine, calls, agent, regionCalls, patch } = makeCurrentTurnFixture({ nodeTokens: [10, 10, 10, 10, 10] })
  try {
    const result = await engine.compactIfNeeded(agent, 'pressure', undefined)
    assert.deepEqual(regionCalls, [])
    assert.equal(patch.calls.length, 1)
    assert.equal(patch.calls[0][1], 'context-overflow')
    assert.equal(result.from, 'base-overflow')
    assert.equal(calls.rollover.length, 1)
    assert.equal(calls.rollover[0].trigger, 'pressure')
  } finally {
    patch.restore()
  }
})

test('keepCurrentTurn falls back when compactRegion throws', async () => {
  const { engine, calls, agent, regionCalls, patch, ctx } = makeCurrentTurnFixture({
    regionImpl: async (start, end) => {
      regionCalls.push([start, end])
      throw new Error('not a balanced boundary')
    },
  })
  try {
    const result = await engine.compactIfNeeded(agent, 'pressure', undefined)
    assert.deepEqual(regionCalls, [[2, 4]])
    assert.equal(patch.calls.length, 1)
    assert.equal(result.from, 'base-overflow')
    assert.equal(calls.rollover.length, 1)
    assert.equal(calls.rollover[0].trigger, 'pressure')
    assert.ok(ctx.logs.info.some((line) => line.includes('keep-current-turn range unavailable')))
  } finally {
    patch.restore()
  }
})

test('keepCurrentTurn is skipped for a closed turn and can be disabled by configuration', async () => {
  const closed = makeCurrentTurnFixture({ closeTurn: true })
  try {
    await closed.engine.compactIfNeeded(closed.agent, 'pressure', undefined)
    assert.deepEqual(closed.regionCalls, [])
    assert.equal(closed.patch.calls.length, 1)
  } finally {
    closed.patch.restore()
  }
  const disabled = makeCurrentTurnFixture({ engineOverrides: { keepCurrentTurn: false } })
  try {
    await disabled.engine.compactIfNeeded(disabled.agent, 'pressure', undefined)
    assert.deepEqual(disabled.regionCalls, [])
    assert.equal(disabled.patch.calls.length, 1)
  } finally {
    disabled.patch.restore()
  }
})
