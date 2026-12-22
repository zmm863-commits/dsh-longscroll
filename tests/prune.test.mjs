import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveConfig } from '../lib/config.js'
import {
  MIN_SAVED_TOKENS,
  PRUNE_LEVELS,
  PRUNE_MARKER_START,
  ToolResultPruneManager,
  buildPruneMarker,
  computePruneTargetChars,
  contentText,
  isPrunedContent,
  isPrunedText,
  measureTextChars,
  planPruneCandidates,
  pruneContentBlocks,
  pruneLevelForPressure,
  summarizeToolText,
} from '../lib/prune.js'

const blocks = (text) => [{ type: 'text', text }]

function bigLines(label, count = 160) {
  return Array.from({ length: count }, (_, i) => `${label} line ${i} ${'x'.repeat(80)}`).join('\n')
}

test('marker and target budget helpers', () => {
  const marker = buildPruneMarker(42, 12345)
  assert.ok(marker.startsWith(PRUNE_MARKER_START))
  assert.ok(marker.includes('original seq 42'))
  assert.ok(marker.includes('12,345 chars'))
  assert.ok(marker.includes('ctx_history read seqs=[42]'))
  assert.equal(isPrunedText('[longscroll] pruned tool output x'), true)
  assert.equal(isPrunedText('ordinary text'), false)
  assert.equal(isPrunedText(null), false)
  assert.equal(isPrunedText('[longscroll] pruned tool output (original seq 7'), true)
  assert.equal(isPrunedContent(blocks(marker)), true)
  assert.equal(isPrunedContent([{ type: 'image', data: 'x' }, ...blocks(marker)]), true)
  assert.equal(computePruneTargetChars(0), 1200)
  assert.equal(computePruneTargetChars(3000), 1200)
  assert.equal(computePruneTargetChars(12000), 3600)
  assert.equal(computePruneTargetChars(100000), 8000)
  assert.equal(computePruneTargetChars(-5), 1200)
  assert.equal(measureTextChars(blocks('😀ab')), 3)
  assert.equal(contentText([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }]), 'a\nb')
})

test('JSON pruning produces a key/value outline, preserves non-text blocks, and meets the never-worse gate', () => {
  const payload = JSON.stringify({
    status: 'ok',
    error: null,
    message: 'all good',
    items: Array.from({ length: 120 }, (_, i) => ({ id: i, name: `item-${i}`, blob: 'z'.repeat(200) })),
  })
  const original = [{ type: 'image', data: 'keep-me' }, ...blocks(payload)]
  const result = pruneContentBlocks(original, { seq: 42, toolName: 'fetch', minChars: 512 })
  assert.ok(result)
  assert.equal(result.kind, 'json')
  assert.equal(result.charsBefore, measureTextChars(original))
  assert.ok(result.charsAfter < result.charsBefore)
  assert.ok(result.text.startsWith(PRUNE_MARKER_START))
  assert.ok(result.text.includes('original seq 42'))
  assert.ok(result.text.includes('ctx_history read seqs=[42]'))
  assert.ok(result.text.includes('object keys: status, error, message, items'))
  assert.ok(result.text.includes('status: "ok"'))
  assert.ok(result.text.includes('items: Array(120); first: {id, name, blob}'))
  assert.ok(result.text.length <= computePruneTargetChars(result.charsBefore))
  assert.equal(result.content.length, 2)
  assert.deepEqual(result.content[0], { type: 'image', data: 'keep-me' })
  assert.equal(result.content[1].type, 'text')
  assert.ok(result.content[1].text.startsWith(PRUNE_MARKER_START))
  // Already-pruned blocks are never pruned again.
  assert.equal(pruneContentBlocks(result.content, { seq: 43, minChars: 1 }), null)
})

test('log pruning keeps error/failure lines, test summaries, head and tail within the budget', () => {
  const lines = []
  for (let i = 0; i < 400; i += 1) {
    if (i % 40 === 0) lines.push(`Error: failure at module ${i}`)
    else lines.push(`info line ${i} ${'y'.repeat(30)}`)
  }
  lines.push('Test Files  2 failed | 3 passed (5)')
  lines.push('Tests  4 failed | 18 passed (22)')
  lines.push('Duration  2.31s')
  const result = pruneContentBlocks(blocks(lines.join('\n')), { seq: 77, toolName: 'bash', minChars: 512 })
  assert.ok(result)
  assert.equal(result.kind, 'log')
  assert.ok(result.text.includes('type: log · tool bash'))
  assert.ok(result.text.includes('Error: failure at module 0'))
  assert.ok(result.text.includes('Error: failure at module 360'))
  assert.ok(result.text.includes('Test Files  2 failed | 3 passed (5)'))
  assert.ok(result.text.includes('Tests  4 failed | 18 passed (22)'))
  assert.ok(result.text.includes('first lines:'))
  assert.ok(result.text.includes('last lines:'))
  assert.ok(!result.text.includes('info line 200 '), 'middle filler should not survive')
  assert.ok(result.charsAfter < result.charsBefore)
  assert.ok(result.text.length <= computePruneTargetChars(result.charsBefore) + 200)
})

test('table pruning preserves the header and failed rows; code pruning keeps an intentional skeleton', () => {
  const table = '| id | name | status |\n| --- | --- | --- |\n' + Array.from({ length: 100 }, (_, i) => `| ${i} | item-${i} | ${i % 7 === 0 ? 'failed' : 'ok'} |`).join('\n')
  const tableResult = pruneContentBlocks(blocks(table), { seq: 88, toolName: 'query', minChars: 512 })
  assert.ok(tableResult)
  assert.equal(tableResult.kind, 'table')
  assert.ok(tableResult.text.includes('header: | id | name | status |'))
  assert.ok(tableResult.text.includes('rows: 100'))
  assert.ok(tableResult.text.includes('| 7 | item-7 | failed |'))
  assert.ok(tableResult.text.includes('row(s) omitted'))
  assert.ok(tableResult.charsAfter < tableResult.charsBefore)

  const code = [
    'import { x } from "./x.js"',
    ...Array.from({ length: 120 }, (_, i) => `  const filler${i} = "${'z'.repeat(60)}"`),
    'export function loadConfig() {',
    ...Array.from({ length: 120 }, (_, i) => `  return "${'q'.repeat(60)}" // ${i}`),
    '}',
    'export class ConfigLoader {}',
  ].join('\n')
  const codeResult = pruneContentBlocks(blocks(code), { seq: 99, toolName: 'read', minChars: 512 })
  assert.ok(codeResult)
  assert.equal(codeResult.kind, 'code')
  assert.ok(codeResult.text.includes('declaration/symbol skeleton:'))
  assert.ok(codeResult.text.includes('export function loadConfig() {'))
  assert.ok(codeResult.text.includes('export class ConfigLoader {}'))
  // The first lines here are all top-level symbols, so the skeleton already covers
  // them; the tail section still adds non-symbol closing/return lines.
  assert.ok(codeResult.text.includes('last lines:'))
  assert.ok(codeResult.charsAfter < codeResult.charsBefore)
})

test('generic text preserves error lines and head/tail; edge inputs never throw or worsen', () => {
  const prose = Array.from({ length: 300 }, (_, i) => `prose line ${i} ${'m'.repeat(60)}`).join('\n') + '\nException: boom at line 7\n'
  const result = pruneContentBlocks(blocks(prose), { seq: 5, minChars: 512 })
  assert.ok(result)
  assert.equal(result.kind, 'text')
  assert.ok(result.text.includes('Exception: boom at line 7'))
  assert.ok(result.text.includes('first lines:') && result.text.includes('last lines:'))
  assert.ok(result.charsAfter < result.charsBefore)
  assert.equal(pruneContentBlocks(null, { minChars: 1 }), null)
  assert.equal(pruneContentBlocks([], { minChars: 1 }), null)
  assert.equal(pruneContentBlocks([{ type: 'image', data: 'x' }], { minChars: 1 }), null)
  assert.equal(pruneContentBlocks(blocks('short'), { minChars: 512 }), null)
  assert.equal(pruneContentBlocks(blocks('x'.repeat(600)), { seq: 1, minChars: 512 }), null, 'target larger than original must never make output bigger')
  assert.doesNotThrow(() => summarizeToolText('{bad json', { budgetChars: 100 }))
  assert.equal(summarizeToolText('', { budgetChars: 100 }), '')
})

test('planPruneCandidates keeps recent results, skips errors/pruned/small, and prioritizes old then large', () => {
  const items = [
    { seq: 1, chars: 9000, turn: 1 },
    { seq: 2, chars: 100000, turn: 1 },
    { seq: 3, chars: 5000, turn: 2, isError: true },
    { seq: 4, chars: 20000, turn: 2 },
    { seq: 5, chars: 20000, turn: 2, alreadyPruned: true },
    { seq: 6, chars: 200, turn: 2 },
    { seq: 7, chars: 50000, turn: 2 },
    { seq: 8, chars: 8000, turn: 2 },
  ]
  const ordered = planPruneCandidates(items, { keepRecent: 1, minChars: 1000, currentTurn: 2 })
  // keepRecent protects seq 8; old turns come first (largest first); current-turn large next.
  assert.deepEqual(ordered.map((item) => item.seq), [2, 1, 7, 4])
  // With keepRecent=0 the small-but-eligible seq 8 joins the current-turn group;
  // errors, already-pruned and below-threshold entries are still excluded.
  const noKeep = planPruneCandidates(items, { keepRecent: 0, minChars: 1000, currentTurn: 2 })
  assert.deepEqual(noKeep.map((item) => item.seq), [2, 1, 7, 4, 8])
  assert.equal(noKeep.some((item) => [3, 5, 6].includes(item.seq)), false)
})

function fakeSession(entries, { extraEvents = [] } = {}) {
  let seq = 0
  const events = []
  const surface = []
  const bySeq = new Map()
  for (const entry of entries) {
    const event = { seq: seq++, type: 'tool/result', time: 1_700_000_000_000 + seq * 1000, ...entry }
    events.push(event)
    bySeq.set(event.seq, event)
    surface.push(event.seq)
  }
  // Give extra events higher seqs than the tool results; they are log-only.
  const extras = extraEvents.map((entry) => ({ seq: seq++, time: 1_700_000_000_000 + seq * 1000, ...entry }))
  events.push(...extras)
  const appendCalls = []
  let failOnAppend = false
  return {
    id: 's-prune',
    events,
    surface: { nodes: surface },
    appendCalls,
    setFailOnAppend(value) { failOnAppend = value },
    snapshotEvents: () => events.slice(),
    eventAt: (target) => bySeq.get(target),
    deriveEventMessage: (event) => event.data.message,
    append(type, data, meta) {
      appendCalls.push({ type, data, meta })
      if (failOnAppend)
        throw new Error('append rejected')
      const event = { seq: seq++, type, time: 1_700_000_000_000 + seq * 1000, data }
      events.push(event)
      bySeq.set(event.seq, event)
      if (type === 'tool/result' && meta?.surfaceOp?.op === 'replace') {
        const index = surface.indexOf(meta.surfaceOp.startSeq)
        if (index >= 0)
          surface[index] = event.seq
      }
      return event
    },
  }
}

function toolResultEvent(turn, text, { callId = `call-${turn}-${Math.random()}`, isError = false } = {}) {
  return {
    data: {
      turn,
      step: 1,
      message: {
        role: 'tool',
        isError,
        content: [{ type: 'text', text }],
        source: { callId, toolName: 'bash' },
      },
    },
  }
}

function makeMeter() {
  return {
    estimateMessage(message) {
      return Math.ceil(contentText(message?.content).length / 4)
    },
    measure(session) {
      let total = 0
      for (const seq of session.surface.nodes) {
        const event = session.eventAt(seq)
        if (event?.type === 'tool/result')
          total += Math.ceil(contentText(event.data.message.content).length / 4)
      }
      return { totalTokens: total }
    },
  }
}

function makeManager({ entries, extraEvents = [], cfgOverrides = {}, budget, meter = makeMeter() }) {
  const session = fakeSession(entries, { extraEvents })
  const cfg = resolveConfig({
    pruneToolResults: true,
    pruneToolResultMinChars: 512,
    pruneToolResultKeepRecent: 1,
    thresholdRatio: 0.5,
    fallbackBufferTokens: 1000,
    auto: true,
    ...cfgOverrides,
  })
  const logs = []
  const infos = []
  const logger = { info: (message) => logs.push(['info', message]), warn: (message) => logs.push(['warn', message]), error: (message) => logs.push(['error', message]), debug() {} }
  const manager = new ToolResultPruneManager({
    cfg,
    logger,
    tokenMeter: meter,
    measure: async () => budget ?? { provider: 'p', model: 'm', totalTokens: 10500, contextWindow: 20000, remaining: 9500, usableWindow: 20000, completionReserve: 0 },
    onPruned: (info) => infos.push(info),
  })
  return { manager, session, logs, infos, meter, cfg }
}

test('manager prunes old oversized tool results before the pressure line, in protocol order, and skips recent/error entries', async () => {
  const oldLarge = bigLines('old', 160)
  const currentLarge = bigLines('current', 160)
  const recent = bigLines('recent', 160)
  const errorText = bigLines('error', 160)
  const entries = [
    { data: { ...toolResultEvent(1, oldLarge).data, message: { ...toolResultEvent(1, oldLarge).data.message, source: { callId: 'c1' } } } },
    { data: { ...toolResultEvent(1, errorText, { isError: true, callId: 'c2' }).data } },
    { data: { ...toolResultEvent(2, currentLarge).data, message: { ...toolResultEvent(2, currentLarge).data.message, source: { callId: 'c3' } } } },
    { data: { ...toolResultEvent(2, recent).data, message: { ...toolResultEvent(2, recent).data.message, source: { callId: 'c4' } } } },
  ]
  const extraEvents = [{ type: 'tool/call', data: { name: 'bash', arguments: '{}', callId: 'c1' } }]
  const { manager, session, logs, infos } = makeManager({ entries, extraEvents, cfgOverrides: { pruneToolResultKeepRecent: 2 } })
  const agent = { session }
  const info = await manager.maybePrune(agent, { signal: new AbortController().signal })
  assert.ok(info)
  assert.equal(info.resultsPruned, 1)
  assert.equal(info.entries[0].originalSeq, 0, 'oldest turn is pruned before the current-turn result because the target is met')
  assert.equal(info.entries[0].toolName, 'bash')
  assert.equal(info.entries[0].kind, 'log')
  assert.ok(info.entries[0].savedTokens >= MIN_SAVED_TOKENS)
  assert.ok(info.tokensSavedEstimate > 0)
  assert.ok(info.charsRemoved > 0)
  assert.equal(info.mode, 'pressure')
  assert.equal(info.trigger, 'pressure')
  assert.equal(info.sessionId, 's-prune')
  assert.equal(info.entries[0].replacementSeq > 0, true)
  const pruneEvents = session.events.filter((event) => event.type === 'compaction/prune')
  assert.equal(pruneEvents.length, 1)
  assert.deepEqual(pruneEvents[0].data.shadowedSeqs, [0])
  assert.deepEqual(pruneEvents[0].data.shadowedRange, { start: 0, end: 0 })
  assert.equal(typeof pruneEvents[0].data.shadowedTokenCount, 'number')
  const replacement = session.events.find((event) => event.seq === info.entries[0].replacementSeq)
  assert.equal(replacement.type, 'tool/result')
  assert.equal(contentText(replacement.data.message.content).startsWith(PRUNE_MARKER_START), true)
  assert.equal(isPrunedContent(replacement.data.message.content), true)
  // Event order: the prune shadow-price event precedes its replacement.
  const eventSeq = (event) => event.seq
  assert.ok(eventSeq(pruneEvents[0]) < replacement.seq)
  // Original event remains untouched and on disk.
  assert.equal(session.events[0].data.message.content[0].text, oldLarge)
  // Errors and the most recent tool result were not replaced.
  const replacedOriginals = info.entries.map((entry) => entry.originalSeq)
  assert.equal(replacedOriginals.includes(1), false)
  assert.equal(replacedOriginals.includes(3), false)
  assert.equal(infos.length, 1)
  assert.deepEqual(infos[0].resultsPruned, 1)
  assert.ok(logs.some(([level, message]) => level === 'info' && message.includes('pruned 1 old tool result')))
  // A second pass must not re-prune the replacement / already-pruned node.
  const second = await manager.maybePrune(agent, {})
  assert.equal(second === null, true)
})

test('manager skips below threshold, disabled config, missing surface/measures, and aborted signals', async () => {
  const entries = [{ data: toolResultEvent(1, bigLines('old', 160)).data }]
  const below = makeManager({ entries, budget: { provider: 'p', model: 'm', totalTokens: 4999, contextWindow: 20000, remaining: 15000, usableWindow: 20000, completionReserve: 0 } })
  assert.equal(await below.manager.maybePrune({ session: below.session }, {}), null)
  assert.equal(below.session.appendCalls.length, 0)

  const disabled = makeManager({ entries, cfgOverrides: { pruneToolResults: false } })
  assert.equal(await disabled.manager.maybePrune({ session: disabled.session }, {}), null)

  const noSurface = makeManager({ entries })
  const stripped = { ...noSurface.session, surface: undefined }
  assert.equal(await noSurface.manager.maybePrune({ session: stripped }, {}), null)
  const noMeasure = makeManager({ entries })
  noMeasure.manager.measure = null
  assert.equal(await noMeasure.manager.maybePrune({ session: noMeasure.session }, {}), null)

  const aborted = makeManager({ entries })
  const signal = new AbortController().signal
  signal.throwIfAborted = () => { throw new Error('aborted') }
  Object.defineProperty(signal, 'aborted', { value: true })
  assert.equal(await aborted.manager.maybePrune({ session: aborted.session }, { signal }), null)
  assert.equal(aborted.session.appendCalls.length, 0)
})

test('manager Never-worse gate and append failures leave the session untouched or fail safe', async () => {
  const entries = [{ data: toolResultEvent(1, bigLines('old', 160)).data }]
  const constantMeter = { estimateMessage: () => 500, measure: () => ({ totalTokens: 10500 }) }
  const { manager, session, infos, logs } = makeManager({ entries, meter: constantMeter })
  assert.equal(await manager.maybePrune({ session }, {}), null)
  assert.equal(session.appendCalls.length, 0)
  assert.equal(infos.length, 0)

  const failing = makeManager({ entries: [
    { data: toolResultEvent(1, bigLines('old-fail', 160)).data },
    { data: toolResultEvent(2, bigLines('recent-fail', 160)).data },
  ] })
  failing.session.setFailOnAppend(true)
  const result = await failing.manager.maybePrune({ session: failing.session }, {})
  assert.equal(result, null)
  assert.ok(failing.logs.some(([level, message]) => level === 'warn' && message.includes('prune aborted')))
  assert.ok(failing.logs.some(([level, message]) => level === 'warn' && message.includes('prune aborted')))
  // The step survives even if a malformed session makes a probe throw.
  const malformed = { surface: { nodes: [0] }, append: () => {}, snapshotEvents: () => { throw new Error('boom') } }
  assert.equal(await manager.maybePrune({ session: malformed }, {}), null)
})

test('manager prunes current-turn results after older ones and reports progress in telemetry', async () => {
  const entries = [
    { data: { ...toolResultEvent(1, bigLines('older-small', 80)).data } },
    { data: { ...toolResultEvent(2, bigLines('newer-huge', 400)).data } },
    { data: { ...toolResultEvent(2, bigLines('recent', 160)).data } },
  ]
  // Require enough savings that both eligible nodes must be pruned.
  const { manager, session } = makeManager({
    entries,
    cfgOverrides: { pruneToolResultKeepRecent: 1, pruneToolResultMinChars: 512 },
    budget: { provider: 'p', model: 'm', totalTokens: 14000, contextWindow: 20000, remaining: 6000, usableWindow: 20000, completionReserve: 0 },
  })
  const info = await manager.maybePrune({ session }, {})
  assert.ok(info)
  assert.equal(info.entries.length, 2)
  assert.deepEqual(info.entries.map((entry) => entry.originalSeq), [0, 1], 'older turn first, then current-turn huge result')
  assert.ok(info.tokensSavedEstimate > 0)
  assert.equal(typeof info.tokensBefore, 'number')
  assert.equal(typeof info.tokensAfter, 'number')
  assert.ok(indicateThreshold(info))
  function indicateThreshold(value) {
    return value.thresholdTokens > 0 && value.targetTokens <= value.thresholdTokens
  }
})

test('observe mode reports candidates and would-be savings without mutating the session; apply wins when both are on', async () => {
  const entries = [
    { data: { ...toolResultEvent(1, bigLines('old', 160)).data } },
    { data: { ...toolResultEvent(2, bigLines('recent', 160)).data } },
  ]
  const observe = makeManager({
    entries,
    cfgOverrides: { pruneToolResults: false, pruneToolResultsObserve: true, pruneToolResultKeepRecent: 1 },
  })
  assert.equal(observe.manager.enabled(), true)
  const info = await observe.manager.maybePrune({ session: observe.session }, {})
  assert.ok(info)
  assert.equal(info.observe, true)
  assert.equal(info.resultsPruned, 1)
  assert.equal(info.entries[0].originalSeq, 0)
  assert.equal(info.entries[0].replacementSeq, null)
  assert.equal(info.entries[0].toolName, null)
  assert.ok(info.entries[0].savedTokens >= MIN_SAVED_TOKENS)
  assert.equal(observe.session.appendCalls.length, 0, 'observe never appends events')
  assert.equal(observe.session.events.length, 2, 'observe leaves the log unchanged')
  assert.equal(observe.session.surface.nodes.length, 2, 'observe leaves the surface unchanged')
  assert.equal(observe.infos.length, 1)
  assert.ok(observe.logs.some(([level, message]) => level === 'info' && message.includes('would prune 1 old tool result')))

  // Both flags on: apply is the active mode, not a double pass.
  const both = makeManager({
    entries,
    cfgOverrides: { pruneToolResults: true, pruneToolResultsObserve: true, pruneToolResultKeepRecent: 1 },
  })
  const applied = await both.manager.maybePrune({ session: both.session }, {})
  assert.ok(applied)
  assert.equal(applied.observe, false)
  assert.equal(applied.entries[0].replacementSeq > 0, true)
  assert.ok(both.session.appendCalls.length >= 2)

  // Observe still respects the threshold and never invents candidates on an empty surface.
  const below = makeManager({
    entries,
    cfgOverrides: { pruneToolResults: false, pruneToolResultsObserve: true, pruneToolResultKeepRecent: 1 },
    budget: { provider: 'p', model: 'm', totalTokens: 5000, contextWindow: 20000, remaining: 15000, usableWindow: 20000, completionReserve: 0 },
  })
  assert.equal(await below.manager.maybePrune({ session: below.session }, {}), null)
  assert.equal(below.session.appendCalls.length, 0)
})

test('staged pruning: deeper levels fold smaller, tag the marker, and derive from pressure bands', () => {
  assert.deepEqual(resolveConfig({}).pruneStaged, false)
  assert.equal(resolveConfig({ pruneStaged: true }).pruneStaged, true)
  assert.throws(() => resolveConfig({ pruneStaged: 'yes' }), /pruneStaged/)
  assert.ok(PRUNE_LEVELS[2].maxChars < PRUNE_LEVELS[1].maxChars)
  assert.ok(PRUNE_LEVELS[3].fraction < PRUNE_LEVELS[2].fraction)
  assert.equal(computePruneTargetChars(100000, 1), 8000)
  assert.equal(computePruneTargetChars(100000, 2), 4000)
  assert.equal(computePruneTargetChars(100000, 3), 1500)
  assert.equal(computePruneTargetChars(1000, 3), 400)
  assert.equal(pruneLevelForPressure(8000, 7500, 9000), 1)
  assert.equal(pruneLevelForPressure(8300, 7500, 9000), 2)
  assert.equal(pruneLevelForPressure(9000, 7500, 9000), 3)
  assert.equal(pruneLevelForPressure(7900, 7500, 9000, { overflow: true }), 3)
  const lines = []
  for (let i = 0; i < 300; i += 1) {
    lines.push(`Tests ${i} passed in ${i}ms ${'x'.repeat(20)}`)
    lines.push(`line ${i} ${'y'.repeat(40)}`)
  }
  const original = blocks(lines.join('\n'))
  const l1 = pruneContentBlocks(original, { seq: 7, toolName: 'bash', minChars: 512, level: 1 })
  const l2 = pruneContentBlocks(original, { seq: 7, toolName: 'bash', minChars: 512, level: 2 })
  const l3 = pruneContentBlocks(original, { seq: 7, toolName: 'bash', minChars: 512, level: 3 })
  assert.ok(l1 && l2 && l3)
  assert.equal(l1.level, 1)
  assert.equal(l2.level, 2)
  assert.equal(l3.level, 3)
  assert.ok(l3.charsAfter < l2.charsAfter && l2.charsAfter < l1.charsAfter)
  assert.ok(l2.text.startsWith(PRUNE_MARKER_START) && l2.text.includes(' · L2'))
  assert.ok(l3.text.startsWith(PRUNE_MARKER_START) && l3.text.includes(' · L3'))
  assert.ok(isPrunedText(l3.text))
  assert.ok(l3.text.includes('original seq 7'))
  assert.ok(l3.text.includes('ctx_history read seqs=[7]'))
})
