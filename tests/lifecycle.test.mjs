import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = await mkdtemp(join(tmpdir(), 'dls-lifecycle-'))
process.env.DSH_HOME = HOME
const STATE_FILE = join(HOME, 'dsh-longscroll', 'engine-state.json')
const LEDGER_FILE = join(HOME, 'dsh-longscroll', 'rollovers.jsonl')

const { apply } = await import('../lib/index.js')
const { __resetRuntimeBridgeForTests, emitRuntime } = await import('../lib/runtime.js')

function readState() {
  return JSON.parse(readFileSync(STATE_FILE, 'utf8'))
}

function ledgerLines() {
  if (!existsSync(LEDGER_FILE)) return []
  return readFileSync(LEDGER_FILE, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
}

function makeHost({ agents = new Map(), measure = { totalTokens: 100, nodes: [] }, webServer = 'ok', throwEffectLabel = null } = {}) {
  const logs = []
  const tools = []
  const commands = []
  const routes = []
  const handlers = {}
  const disposers = []
  const disposed = []
  const effectLabels = []
  const provided = new Map()
  const pushLog = (level) => (...args) => logs.push([level, args.map(String).join(' ')])
  const logger = {
    info: pushLog('info'),
    warn: pushLog('warn'),
    error: pushLog('error'),
    debug: pushLog('debug'),
  }
  const tokenMeter = {
    measure: () => ({ totalTokens: measure.totalTokens, baseline: { kind: 'fake' }, nodes: measure.nodes }),
    estimateMessage: () => 60,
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
  const get = () => undefined
  const track = (tag) => () => { disposed.push(tag) }
  const webServerFace = webServer === 'missing'
    ? undefined
    : {
        register(route) {
          if (webServer === 'throws') throw new Error('route boom')
          routes.push(route)
          return track('route:' + route.path)
        },
      }
  const ctx = {
    logger,
    tokenMeter,
    llm,
    sessionProjections,
    reflect,
    agents: { get: (id) => agents.get(id) },
    sessions: { flush: async () => {} },
    tools: {
      register: (def) => {
        tools.push(def)
        return track('tool:' + def.name)
      },
    },
    commands: {
      register: (def) => {
        commands.push(def)
        return track('command:' + def.name)
      },
    },
    webServer: webServerFace,
    get,
    isolate: () => ({ logger, tokenMeter, llm, sessionProjections, reflect, get }),
    on: (event, handler) => {
      if (handlers[event] === undefined) handlers[event] = []
      handlers[event].push(handler)
      return () => {}
    },
    effect: (fn, label) => {
      effectLabels.push(label)
      if (throwEffectLabel !== null && String(label).includes(throwEffectLabel)) throw new Error('effect boom: ' + label)
      const result = fn()
      if (result === undefined) return () => {}
      if (typeof result === 'function') {
        disposers.push({ label, fn: result })
        return result
      }
      if (typeof result.next === 'function') {
        for (let step = result.next(); !step.done; step = result.next()) {
          if (typeof step.value === 'function') disposers.push({ label, fn: step.value })
          else if (step.value !== undefined) disposers.push({ label, fn: () => {} })
        }
      }
      return () => {}
    },
  }
  const hasHandler = (event) => (handlers[event]?.length ?? 0) > 0
  return { ctx, logs, tools, commands, routes, handlers, hasHandler, disposers, disposed, effectLabels, provided }
}

function resRecorder() {
  return {
    status: null,
    headers: null,
    body: '',
    writeHead(code, headers) { this.status = code; this.headers = headers },
    end(chunk) { this.body = chunk == null ? '' : String(chunk) },
  }
}

async function callRoute(route, { method = 'GET', url = '/dsh-longscroll/state' } = {}) {
  const res = resRecorder()
  await route.handler({ method, url }, res)
  return { status: res.status, headers: res.headers, body: res.body === '' ? null : JSON.parse(res.body) }
}

test('auto=false still mounts tools, command, state route and engine but disarms every automatic handler', async () => {
  const host = makeHost()
  apply(host.ctx, { auto: false })
  assert.deepEqual(host.tools.map((t) => t.name).sort(), ['ctx_history', 'ctx_notes', 'get_context_remaining', 'task_card'])
  assert.equal(host.commands.length, 1)
  assert.deepEqual(host.routes.map((route) => route.path).sort(), ['/dsh-longscroll/handoff', '/dsh-longscroll/resume', '/dsh-longscroll/settings', '/dsh-longscroll/state'])
  assert.equal(host.provided.has('compaction'), true)
  for (const event of ['agent/pre-step', 'agent/request-error', 'system-prompt/assemble', 'session/event']) {
    assert.equal(host.hasHandler(event), false, `${event} must not be armed when auto=false`)
  }
  const state = readState()
  assert.equal(state.auto, false)
  assert.equal(state.engineMounted, true)
  assert.ok(!host.logs.some(([, line]) => line.includes('zero-output recovery armed')))
})

test('auto=true arms all handlers and the zero-output recovery watcher', () => {
  const host = makeHost()
  apply(host.ctx, {})
  assert.deepEqual(host.tools.map((t) => t.name).sort(), ['ctx_history', 'ctx_notes', 'get_context_remaining', 'new_context', 'task_card'])
  for (const event of ['agent/pre-step', 'agent/request-error', 'system-prompt/assemble', 'session/event']) {
    assert.equal(host.hasHandler(event), true, `${event} should be armed when auto=true`)
  }
  assert.ok(host.logs.some(([, line]) => line.includes('zero-output recovery armed')))
})

test('autoContinue=false keeps the rollover/reminder handlers but skips the continuation watcher', () => {
  const host = makeHost()
  apply(host.ctx, { autoContinue: false })
  assert.equal(host.hasHandler('agent/pre-step'), true)
  assert.equal(host.hasHandler('agent/request-error'), true)
  assert.equal(host.hasHandler('system-prompt/assemble'), true)
  assert.equal(host.hasHandler('session/event'), true, 'journal writer listens to session/event')
  assert.equal(host.hasHandler('agent/assistant-stream'), false)
  assert.equal(host.hasHandler('agent/turn-stopping'), false)
  assert.ok(!host.logs.some(([, line]) => line.includes('zero-output recovery armed')))
  assert.equal(readState().continuation.recoveries, 0)
})

test('profiles without a webServer still mount the plugin and skip the button route', () => {
  const host = makeHost({ webServer: 'missing' })
  assert.doesNotThrow(() => apply(host.ctx, {}))
  assert.equal(host.routes.length, 0)
  assert.deepEqual(host.tools.map((t) => t.name).sort(), ['ctx_history', 'ctx_notes', 'get_context_remaining', 'new_context', 'task_card'])
  assert.ok(host.logs.some(([level, line]) => level === 'info' && line.includes('no webServer service')))
  const state = readState()
  assert.equal(state.engineMounted, true)
  assert.equal('stateRouteError' in state, false)
})

test('a throwing webServer.register is contained: tools survive, the route is skipped, and a warning is logged', () => {
  const host = makeHost({ webServer: 'throws' })
  assert.doesNotThrow(() => apply(host.ctx, {}))
  assert.equal(host.routes.length, 0)
  assert.equal(host.tools.length, 5)
  assert.ok(host.logs.some(([level, line]) => level === 'warn' && line.includes('route registration failed')))
  assert.equal('stateRouteError' in readState(), false)
})

test('a synchronous state-route effect failure is captured in engine-state while the rest of the plugin still mounts', () => {
  const host = makeHost({ throwEffectLabel: 'button state route' })
  assert.doesNotThrow(() => apply(host.ctx, {}))
  assert.equal(host.tools.length, 5)
  assert.equal(host.commands.length, 1)
  const state = readState()
  assert.equal(typeof state.stateRouteError, 'string')
  assert.ok(state.stateRouteError.includes('effect boom'))
})

test('the state route enforces GET + sessionId, reports unknown sessions fail-open, and reports a foreign slot holder', async () => {
  const host = makeHost()
  apply(host.ctx, {})
  const route = host.routes.find((candidate) => candidate.path === '/dsh-longscroll/state')
  assert.equal(route.path, '/dsh-longscroll/state')
  assert.equal(route.kind, 'exact')
  assert.deepEqual(await callRoute(route, { method: 'POST', url: '/dsh-longscroll/state?sessionId=x' }), {
    status: 405,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    body: { ok: false, reason: 'method-not-allowed' },
  })
  assert.equal((await callRoute(route, { method: 'GET', url: '/dsh-longscroll/state' })).status, 400)
  assert.deepEqual((await callRoute(route, { method: 'GET', url: '/dsh-longscroll/state' })).body, { ok: false, reason: 'missing-sessionId' })
  assert.deepEqual((await callRoute(route, { method: 'GET', url: '/dsh-longscroll/state?sessionId=unknown' })).body, { ok: false, reason: 'no-live-agent' })

  const occupied = makeHost()
  occupied.provided.set('compaction', {})
  apply(occupied.ctx, {})
  assert.equal(occupied.tools.length, 4)
  assert.equal(occupied.hasHandler('agent/pre-step'), false)
  const response = await callRoute(occupied.routes.find((route) => route.path === '/dsh-longscroll/state'), { method: 'GET', url: '/dsh-longscroll/state?sessionId=any' })
  assert.equal(response.status, 200)
  assert.equal(response.body.ok, true)
  assert.equal(response.body.engineMounted, false)
  assert.equal(response.body.archivable, false)
  assert.equal(response.body.windowNo, null)
  assert.equal(response.body.slotHolder, 'fake-holder')
})

test('disposing every effect removes tool/command/route registrations and unsubscribes the preset telemetry bridge', async () => {
  __resetRuntimeBridgeForTests()
  const host = makeHost()
  apply(host.ctx, {})
  const before = readState()
  const ledgerBefore = ledgerLines().length

  emitRuntime({
    kind: 'rollover',
    info: { generation: 1, trigger: 'manual', sessionId: 'sess-lifecycle-dispose', shadowedEvents: 3, shadowedTokens: 500 },
  })
  const afterEmit = readState()
  assert.equal(afterEmit.rolloverCount, before.rolloverCount + 1)
  const ledgerAfterEmit = ledgerLines()
  assert.equal(ledgerAfterEmit.length, ledgerBefore + 1)
  const lastEntry = ledgerAfterEmit.at(-1)
  assert.equal(lastEntry.kind, 'rollover')
  assert.equal(lastEntry.trigger, 'manual')
  assert.equal(lastEntry.sessionId, 'sess-lifecycle-dispose')
  assert.equal(lastEntry.windowNo, 3)
  assert.equal(lastEntry.shadowedEvents, 3)
  assert.equal(lastEntry.shadowedTokens, 500)

  assert.ok(host.effectLabels.includes('dsh-longscroll: preset telemetry bridge'))
  assert.ok(host.effectLabels.includes('dsh-longscroll: button state route'))
  assert.ok(host.effectLabels.includes('dsh-longscroll: settings route'))
  assert.ok(host.disposers.length >= 7, 'tools + command + route + runtime bridge + engine cleanup effects')

  let failure = null
  for (const { label, fn } of host.disposers) {
    try {
      await fn()
    } catch (error) {
      if (failure === null) failure = { label, error }
    }
  }
  assert.equal(failure, null, failure && `${failure.label}: ${failure.error}`)
  for (const tag of [
    'tool:get_context_remaining',
    'tool:ctx_notes',
    'tool:ctx_history',
    'tool:new_context',
    'command:longscroll',
    'route:/dsh-longscroll/state',
    'route:/dsh-longscroll/settings',
  ]) {
    assert.ok(host.disposed.includes(tag), `${tag} should have been disposed`)
  }

  // After disposal the runtime bridge listener is gone: further preset events
  // must not mutate engine-state or append to the ledger.
  emitRuntime({
    kind: 'rollover',
    info: { generation: 2, trigger: 'pressure', sessionId: 'sess-lifecycle-dispose', shadowedEvents: 1, shadowedTokens: 10 },
  })
  const finalState = readState()
  assert.equal(finalState.rolloverCount, afterEmit.rolloverCount)
  assert.equal(ledgerLines().length, ledgerAfterEmit.length)

  // A failed runtime event after disposal is also harmless; and the bridge can
  // be reused by a fresh host afterwards.
  __resetRuntimeBridgeForTests()
  const fresh = makeHost()
  apply(fresh.ctx, {})
  const freshBase = readState().rolloverCount
  emitRuntime({
    kind: 'rollover',
    info: { generation: 4, trigger: 'pressure', sessionId: 'sess-lifecycle-fresh', shadowedEvents: 2, shadowedTokens: 20 },
  })
  assert.equal(readState().rolloverCount, freshBase + 1)
  assert.equal(ledgerLines().at(-1).windowNo, 6)
  __resetRuntimeBridgeForTests()
})
