import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = await mkdtemp(join(tmpdir(), 'dls-host-'))
process.env.DSH_HOME = HOME

const { apply } = await import('../lib/index.js')
const { __resetRuntimeBridgeForTests, emitRuntime } = await import('../lib/runtime.js')

const base = Date.UTC(2026, 11, 15, 10, 0, 0)

function makeHost({ agents = new Map(), measure = { totalTokens: 100, nodes: [] }, estimateMessage = undefined } = {}) {
  const logs = []
  const tools = []
  const commands = []
  const routes = []
  const handlers = {}
  const disposers = []
  const provided = new Map()
  const logger = {
    info: (m) => logs.push(['info', m]),
    warn: (m) => logs.push(['warn', m]),
    error: (m) => logs.push(['error', m]),
    debug: (m) => logs.push(['debug', m]),
  }
  const tokenMeter = {
    measure: () => (typeof measure === 'function' ? measure() : { totalTokens: measure.totalTokens, baseline: { kind: 'fake' }, nodes: measure.nodes }),
    estimateMessage: (message) => (typeof estimateMessage === 'function' ? estimateMessage(message) : 60),
  }
  const llm = {
    resolveModelInfo: async (provider, model, signal) => ({ context: { contextWindow: 10000 }, defaultMaxTokens: 100, provider, model, signal }),
  }
  const sessionProjections = { register: async () => ({ stateOf: () => null }) }
  const reflect = {
    provide(name, instance) {
      if (provided.has(name)) throw new Error(`service "${name}" has been registered at <fake-holder>`)
      provided.set(name, instance)
    },
  }
  const get = (name) => (name === 'toolResultPruner' ? undefined : undefined)
  const ctx = {
    logger,
    tokenMeter,
    llm,
    sessionProjections,
    reflect,
    agents: { get: (id) => agents.get(id) },
    sessions: { flush: async () => {} },
    tools: { register: (def) => { tools.push(def); return () => {} } },
    commands: { register: (def) => { commands.push(def); return () => {} } },
    webServer: { register: (route) => { routes.push(route); return () => {} } },
    get,
    isolate: () => ({
      logger,
      tokenMeter,
      llm,
      sessionProjections,
      reflect,
      get,
    }),
    on: (event, handler) => { handlers[event] = handler; return () => {} },
    effect: (fn) => {
      const result = fn()
      if (result === undefined) return () => {}
      if (typeof result === 'function') { disposers.push(result); return result }
      if (typeof result.next === 'function') {
        for (let step = result.next(); !step.done; step = result.next()) {
          if (typeof step.value === 'function') disposers.push(step.value)
          else if (step.value !== undefined) disposers.push(() => {})
        }
      }
      return () => {}
    },
  }
  return { ctx, logs, tools, commands, routes, handlers, disposers, provided }
}

function resRecorder() {
  const res = {
    status: null,
    headers: null,
    body: '',
    writeHead(code, headers) { this.status = code; this.headers = headers },
    end(chunk) { this.body = chunk == null ? '' : String(chunk) },
  }
  return res
}

test('apply registers tools, command, state route and writes engine-state probe', async () => {
  const host = makeHost()
  apply(host.ctx, {})
  assert.deepEqual(host.tools.map((t) => t.name).sort(), ['ctx_history', 'ctx_notes', 'get_context_remaining', 'new_context', 'task_card'])
  assert.equal(host.commands.length, 1)
  assert.equal(host.commands[0].name, 'longscroll')
  assert.deepEqual(host.routes.map((route) => route.path).sort(), ['/dsh-longscroll/handoff', '/dsh-longscroll/resume', '/dsh-longscroll/settings', '/dsh-longscroll/state'])
  const stateRoute = host.routes.find((route) => route.path === '/dsh-longscroll/state')
  assert.equal(stateRoute.kind, 'exact')
  assert.ok(host.provided.has('compaction'))

  const state = JSON.parse(await readFile(join(HOME, 'dsh-longscroll', 'engine-state.json'), 'utf8'))
  assert.equal(state.plugin, 'dsh-longscroll')
  assert.equal(state.engineMounted, true)
  assert.equal(state.auto, true)
  assert.equal(state.thresholdRatio, 0.75)
  assert.equal(state.notesDir, join(HOME, 'dsh-longscroll', 'notes'))
  assert.equal(state.rolloverCount, 0)
  assert.equal(state.functioning.evaluations, 0)
  assert.ok(host.handlers['agent/pre-step'])
  assert.ok(host.handlers['agent/request-error'])
  assert.ok(host.handlers['system-prompt/assemble'])
  assert.ok(host.handlers['session/event'])
})

test('apply with enabled=false registers only the disabled state route and the settings route', () => {
  const host = makeHost()
  apply(host.ctx, { enabled: false })
  assert.equal(host.tools.length, 0)
  assert.equal(host.commands.length, 0)
  assert.deepEqual(host.routes.map((route) => route.path).sort(), ['/dsh-longscroll/settings', '/dsh-longscroll/state'])
})

test('apply yields politely when the compaction slot is already occupied', async () => {
  const host = makeHost()
  host.provided.set('compaction', {})
  apply(host.ctx, {})
  // new_context is only registered when the rollover engine owns the slot.
  assert.deepEqual(host.tools.map((t) => t.name).sort(), ['ctx_history', 'ctx_notes', 'get_context_remaining', 'task_card'])
  const state = JSON.parse(await readFile(join(HOME, 'dsh-longscroll', 'engine-state.json'), 'utf8'))
  assert.equal(state.engineMounted, false)
  assert.equal(state.slotHolder, 'fake-holder')
})

test('ctx_notes and ctx_history tools work through the registered definitions', async () => {
  const events = [
    { seq: 1, type: 'user/message', time: base, data: { content: [{ type: 'text', text: 'hello' }] } },
    { seq: 2, type: 'compaction/summary', time: base + 1000, data: { summary: [{ type: 'text', text: '[longscroll rollover] Context window #2 opened.' }], shadowedSeqs: [1], shadowedTokenCount: 10 } },
  ]
  const session = { id: 'sess-tools-1', snapshotEvents: () => events, requestHeader: () => ({ config: { provider: 'p', model: 'm' } }) }
  const agent = { session, options: { provider: 'p', model: 'm' } }
  const host = makeHost({ agents: new Map([['sess-tools-1', agent]]) })
  apply(host.ctx, {})
  const byName = Object.fromEntries(host.tools.map((t) => [t.name, t]))
  const exec = { agent, signal: new AbortController().signal }

  assert.ok((await byName.ctx_notes.execute({ action: 'write', content: 'goal: test' }, exec)).includes('notes replaced'))
  assert.ok((await byName.ctx_notes.execute({ action: 'append', title: 't', content: 'more' }, exec)).includes('appended segment #2'))
  assert.ok((await byName.ctx_notes.execute({ action: 'read', segment: 2 }, exec)).includes('more'))
  assert.ok((await byName.ctx_notes.execute({ action: 'search', keyword: 'goal' }, exec)).includes('goal: test'))
  assert.ok((await byName.ctx_notes.execute({ action: 'list' }, exec)).includes('goal: test'))
  await assert.rejects(() => byName.ctx_notes.execute({ action: 'bogus' }, exec), /unknown ctx_notes action/)

  assert.ok((await byName.ctx_history.execute({ action: 'list' }, exec)).includes('window #1: seqs 1–1'))
  assert.ok((await byName.ctx_history.execute({ action: 'read', seqs: [1] }, exec)).includes('hello'))
  assert.ok((await byName.ctx_history.execute({ action: 'search', keyword: 'hello' }, exec)).includes('seq 1'))

  const budgetText = await byName.get_context_remaining.execute({}, exec)
  assert.ok(budgetText.includes('context window: 10000'))
  assert.ok(budgetText.includes('usable input ceiling: 9900 (window − completion reserve 100)'))
  assert.ok(budgetText.includes('safety headroom: 1000 tokens (trigger line also subtracts the 8192-token fallback buffer)'))
  assert.ok(budgetText.includes('rollover threshold: 708 tokens at ratio 0.75; forced band starts 8900'))
  assert.ok(budgetText.includes('rollover engine: mounted'))
  assert.ok(budgetText.includes('window: #2'))
  assert.ok((await byName.new_context.execute({}, exec)).includes('Rollover requested'))
})

test('requireNotes refuses new_context until ctx_notes exists, then allows it', async () => {
  const session = { id: 'sess-notes-gate', snapshotEvents: () => [], requestHeader: () => ({ config: { provider: 'p', model: 'm' } }) }
  const agent = { session, options: { provider: 'p', model: 'm' } }
  const host = makeHost({ agents: new Map([['sess-notes-gate', agent]]) })
  apply(host.ctx, { requireNotes: true })
  const byName = Object.fromEntries(host.tools.map((t) => [t.name, t]))
  const exec = { agent, signal: new AbortController().signal }

  const refused = await byName.new_context.execute({}, exec)
  assert.ok(refused.includes('new_context refused'))
  assert.ok(refused.includes('ctx_notes'))
  await byName.ctx_notes.execute({ action: 'write', content: 'goal: gate' }, exec)
  const ok = await byName.new_context.execute({}, exec)
  assert.ok(ok.includes('Rollover requested'))
  // A second call in the same step reports the already-armed request.
  const again = await byName.new_context.execute({}, exec)
  assert.ok(again.includes('already requested'))
})

test('state route answers with availability and fail-open for unknown sessions', async () => {
  const events = [
    { seq: 1, type: 'system/message', time: base, data: {} },
    { seq: 2, type: 'user/message', time: base + 1000, data: { content: [{ type: 'text', text: 'hello' }] } },
    { seq: 3, type: 'assistant/message', time: base + 2000, data: { message: { content: [{ type: 'text', text: 'reply' }] } } },
  ]
  const session = { id: 'sess-state-1', snapshotEvents: () => events, requestHeader: () => ({ config: { provider: 'p', model: 'm' } }) }
  const agent = { session }
  const host = makeHost({ agents: new Map([['sess-state-1', agent]]), measure: { totalTokens: 100, nodes: [{ seq: 1, tokens: 10 }, { seq: 2, tokens: 900 }, { seq: 3, tokens: 100 }] } })
  apply(host.ctx, {})
  const route = host.routes.find((candidate) => candidate.path === '/dsh-longscroll/state')

  const missing = resRecorder()
  await route.handler({ method: 'GET', url: '/dsh-longscroll/state' }, missing)
  assert.equal(JSON.parse(missing.body).reason, 'missing-sessionId')
  assert.equal(missing.status, 400)

  const post = resRecorder()
  await route.handler({ method: 'POST', url: '/dsh-longscroll/state?sessionId=x' }, post)
  assert.equal(post.status, 405)

  const cold = resRecorder()
  await route.handler({ method: 'GET', url: '/dsh-longscroll/state?sessionId=unknown' }, cold)
  assert.deepEqual(JSON.parse(cold.body), { ok: false, reason: 'no-live-agent' })

  const live = resRecorder()
  await route.handler({ method: 'GET', url: '/dsh-longscroll/state?sessionId=sess-state-1' }, live)
  const body = JSON.parse(live.body)
  assert.equal(body.ok, true)
  assert.equal(body.engineMounted, true)
  assert.equal(body.windowNo, 1)
  assert.equal(typeof body.archivable, 'boolean')
})

test('pre-step pressure evaluation records a skip in engine-state', async () => {
  const events = [
    { seq: 1, type: 'system/message', time: base, data: {} },
    { seq: 2, type: 'user/message', time: base + 1000, data: { content: [{ type: 'text', text: 'hello' }] } },
  ]
  const session = {
    id: 'sess-pressure-1',
    snapshotEvents: () => events,
    requestHeader: () => ({ config: { provider: 'p', model: 'm', maxTokens: 100 } }),
  }
  const agent = { session, options: { provider: 'p', model: 'm', maxTokens: 100 } }
  const host = makeHost({ agents: new Map([['sess-pressure-1', agent]]), measure: { totalTokens: 50, nodes: [] } })
  // 用一个小 buffer，让阈值落在可测范围内。
  apply(host.ctx, { fallbackBufferTokens: 1000, minAddedTokens: 0 })
  const preStep = host.handlers['agent/pre-step']
  let nextCalled = false
  await preStep({ agent, signal: new AbortController().signal }, () => { nextCalled = true })
  assert.equal(nextCalled, true)
  const state = JSON.parse(await readFile(join(HOME, 'dsh-longscroll', 'engine-state.json'), 'utf8'))
  assert.equal(state.functioning.lastSkipReason, 'below threshold')
  assert.equal(state.functioning.lastSkipMeasure.provider, 'p')
  assert.equal(state.functioning.lastSkipMeasure.contextWindow, 10000)
  const ledger = state.functioning.sessions['sess-pressure-1']
  assert.equal(ledger.totalTokens, 50)
  assert.equal(ledger.skipReason, 'below threshold')
})

test('pre-step prunes oversized old tool results before the engine measures, so the rollover is avoided', async () => {
  const big = Array.from({ length: 160 }, (_, i) => `old output line ${i} ${'x'.repeat(80)}`).join('\n')
  let seq = 0
  const events = []
  const surface = []
  const bySeq = new Map()
  function addResult(turn, text) {
    const event = {
      seq: seq++,
      type: 'tool/result',
      time: base + seq * 1000,
      data: { turn, message: { role: 'tool', isError: false, content: [{ type: 'text', text }], source: { callId: `c-${seq}` } } },
    }
    events.push(event)
    bySeq.set(event.seq, event)
    surface.push(event.seq)
  }
  addResult(1, big)
  addResult(2, 'recent small result')
  const session = {
    id: 'sess-prune-1',
    snapshotEvents: () => events.slice(),
    eventAt: (target) => bySeq.get(target),
    deriveEventMessage: (event) => event.data.message,
    surface: { nodes: surface },
    requestHeader: () => ({ config: { provider: 'p', model: 'm', maxTokens: 100 } }),
    append(type, data, meta) {
      const event = { seq: seq++, type, time: base + seq * 1000, data }
      events.push(event)
      bySeq.set(event.seq, event)
      if (type === 'tool/result' && meta?.surfaceOp?.op === 'replace') {
        const index = surface.indexOf(meta.surfaceOp.startSeq)
        if (index >= 0) surface[index] = event.seq
      }
      return event
    },
  }
  const agent = { session, options: { provider: 'p', model: 'm', maxTokens: 100 } }
  const host = makeHost({
    agents: new Map([['sess-prune-1', agent]]),
    measure: () => ({ totalTokens: events.some((event) => event.type === 'compaction/prune') ? 4200 : 5200, baseline: { kind: 'fake' }, nodes: [] }),
    estimateMessage: (message) => Math.ceil((Array.isArray(message?.content) ? message.content.map((block) => block.text ?? '').join('') : '').length / 4),
  })
  apply(host.ctx, {
    auto: true,
    pruneToolResults: true,
    pruneToolResultMinChars: 512,
    pruneToolResultKeepRecent: 1,
    thresholdRatio: 0.5,
    fallbackBufferTokens: 512,
    minAddedTokens: 0,
  })
  const preStep = host.handlers['agent/pre-step']
  let nextCalled = false
  await preStep({ agent, signal: new AbortController().signal }, () => { nextCalled = true })
  assert.equal(nextCalled, true)
  const prunes = events.filter((event) => event.type === 'compaction/prune')
  assert.equal(prunes.length, 1)
  assert.deepEqual(prunes[0].data.shadowedSeqs, [0])
  const replacements = events.filter((event) => event.type === 'tool/result' && event.seq > 1)
  assert.equal(replacements.length, 1)
  const replacementText = replacements[0].data.message.content[0].text
  assert.ok(replacementText.startsWith('[longscroll] pruned tool output'))
  assert.ok(replacementText.includes('ctx_history read seqs=[0]'))
  // The original event is untouched, and the newest tool result was not replaced.
  assert.equal(events[0].data.message.content[0].text, big)
  assert.equal(events.filter((event) => event.type === 'compaction/summary').length, 0)
  const state = JSON.parse(await readFile(join(HOME, 'dsh-longscroll', 'engine-state.json'), 'utf8'))
  assert.equal(state.pruning.configured, true)
  assert.equal(state.pruning.enabled, true)
  assert.equal(state.pruning.passes, 1)
  assert.equal(state.pruning.resultsPruned, 1)
  assert.ok(state.pruning.tokensSavedEstimate > 0)
  assert.equal(state.pruning.lastSessionId, 'sess-prune-1')
  assert.equal(state.rolloverCount, 0, 'engine re-measured below the threshold after pruning and did not roll over')
  // Below-threshold measurements skip before onEvaluate (same semantics as the
  // existing pressure test); the skip probe proves the engine re-measured after pruning.
  assert.equal(state.functioning.evaluations, 0)
  assert.equal(state.functioning.lastSkipReason, 'below threshold')
  assert.equal(state.functioning.lastSkipMeasure.totalTokens, 4200)
})

test('cleanup disposers are registered for every effect', () => {
  const host = makeHost()
  apply(host.ctx, {})
  assert.ok(host.disposers.length > 0)
})


test('maxNotesTokens is enforced, requireNotes gates new_context, and notes can be written in the same call', async () => {
  const session = { id: 'sess-notes-limit', snapshotEvents: () => [], requestHeader: () => ({ config: { provider: 'p', model: 'm' } }) }
  const agent = { session, options: { provider: 'p', model: 'm' } }
  const host = makeHost({ agents: new Map([['sess-notes-limit', agent]]) })
  apply(host.ctx, { requireNotes: true, maxNotesTokens: 120 })
  const byName = Object.fromEntries(host.tools.map((t) => [t.name, t]))
  const exec = { agent, signal: new AbortController().signal }

  const before = await byName.get_context_remaining.execute({}, exec)
  assert.ok(before.includes('notes: absent (requireNotes gate ON — new_context refused; auto rollover waits until the usable wall)'))

  await assert.rejects(
    byName.ctx_notes.execute({ action: 'write', content: 'x'.repeat(2000) }, exec),
    /ctx_notes write refused: content is ~500 tokens, above maxNotesTokens \(120\)/,
  )
  assert.ok((await byName.new_context.execute({}, exec)).includes('new_context refused'))
  const bigNotes = await byName.new_context.execute({ notes: 'y'.repeat(2000) }, exec)
  assert.ok(bigNotes.includes('new_context refused: the notes argument is ~500 tokens, above maxNotesTokens (120)'))
  assert.ok(byName.new_context.parameters !== undefined)

  const ok = await byName.new_context.execute({ notes: 'goal: finish tests; next: run the suite' }, exec)
  assert.ok(ok.includes('Rollover requested'))
  const note = await byName.ctx_notes.execute({ action: 'read' }, exec)
  assert.ok(note.includes('goal: finish tests'))
  const after = await byName.get_context_remaining.execute({}, exec)
  assert.ok(after.includes('notes: present (requireNotes gate ON — open)'))
  assert.ok((await byName.new_context.execute({}, exec)).includes('already requested'))

  await assert.rejects(
    byName.ctx_notes.execute({ action: 'append', title: 'more', content: 'z'.repeat(1200) }, exec),
    /ctx_notes append refused: notes would grow to/,
  )
})

test('ctx_history accepts windows alias, search limit, and archivedOnly through the registered tool', async () => {
  const events = [
    { seq: 1, type: 'user/message', time: 1, data: { content: [{ type: 'text', text: 'needle one' }] } },
    { seq: 2, type: 'user/message', time: 2, data: { content: [{ type: 'text', text: 'needle two' }] } },
    { seq: 3, type: 'user/message', time: 3, data: { content: [{ type: 'text', text: 'needle three' }] } },
  ]
  const session = { id: 'sess-history-tool', snapshotEvents: () => events, requestHeader: () => ({ config: { provider: 'p', model: 'm' } }) }
  const agent = { session, options: { provider: 'p', model: 'm' } }
  const host = makeHost({ agents: new Map([['sess-history-tool', agent]]) })
  apply(host.ctx, {})
  const byName = Object.fromEntries(host.tools.map((t) => [t.name, t]))
  const exec = { agent, signal: new AbortController().signal }

  const windows = await byName.ctx_history.execute({ action: 'windows' }, exec)
  assert.ok(windows.includes('live window: #1'))
  const limited = await byName.ctx_history.execute({ action: 'search', keyword: 'needle', archivedOnly: false, limit: 1 }, exec)
  assert.ok(limited.startsWith('3 hit(s):'))
  assert.ok(limited.includes('showing first 1 of 3 matches'))
  const all = await byName.ctx_history.execute({ action: 'search', keyword: 'needle', archivedOnly: false }, exec)
  assert.ok(all.startsWith('3 hit(s):'))
  await assert.rejects(
    byName.ctx_history.execute({ action: 'search', keyword: 'needle', limit: 0 }, exec),
    /`limit` must be an integer in 1\.\.200/,
  )
})

test('runtime bridge events update engine-state and append rollovers.jsonl', async () => {
  __resetRuntimeBridgeForTests()
  const host = makeHost()
  apply(host.ctx, {})

  emitRuntime({ kind: 'rollover', info: { generation: 2, trigger: 'pressure', sessionId: 'sess-preset', shadowedEvents: 7, shadowedTokens: 1234 } })
  const state = JSON.parse(await readFile(join(HOME, 'dsh-longscroll', 'engine-state.json'), 'utf8'))
  assert.equal(state.rolloverCount, 1)
  assert.equal(state.lastRolloverTrigger, 'pressure')
  assert.equal(state.keepCurrentTurn, true)
  assert.equal(state.pinnedRuleCount, 0)
  assert.equal(state.maxNotesTokens, 4000)

  const lines = (await readFile(join(HOME, 'dsh-longscroll', 'rollovers.jsonl'), 'utf8')).trim().split('\n')
  assert.equal(lines.length, 1)
  const entry = JSON.parse(lines[0])
  assert.equal(entry.kind, 'rollover')
  assert.equal(entry.trigger, 'pressure')
  assert.equal(entry.sessionId, 'sess-preset')
  assert.equal(entry.windowNo, 4)
  assert.equal(entry.shadowedEvents, 7)
  assert.equal(entry.shadowedTokens, 1234)
  assert.ok(!Number.isNaN(Date.parse(entry.ts)))

  emitRuntime({ kind: 'rollover', info: { generation: 3, trigger: 'manual', sessionId: 'sess-preset', shadowedEvents: 2, shadowedTokens: 50 } })
  emitRuntime({ kind: 'rollover-refused', info: { reason: 'test refusal', sessionId: 'sess-preset' } })
  const state2 = JSON.parse(await readFile(join(HOME, 'dsh-longscroll', 'engine-state.json'), 'utf8'))
  assert.equal(state2.rolloverCount, 2)
  assert.equal(state2.lastRolloverTrigger, 'manual')
  assert.equal(state2.lastRolloverRefusedReason, 'test refusal')
  const lines2 = (await readFile(join(HOME, 'dsh-longscroll', 'rollovers.jsonl'), 'utf8')).trim().split('\n')
  assert.equal(lines2.length, 2)
  assert.equal(JSON.parse(lines2[1]).windowNo, 5)
})

test.after(async () => {
  await rm(HOME, { recursive: true, force: true })
})
