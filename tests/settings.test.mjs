import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = await mkdtemp(join(tmpdir(), 'dls-settings-'))
process.env.DSH_HOME = HOME

const { apply } = await import('../lib/index.js')
const {
  SETTINGS_ROUTE,
  SETTINGS_EDITABLE_KEYS,
  settingsDefaults,
  publicSettingsConfig,
  validateSettingsPatchShape,
  applySettingsPatch,
  registerSettingsRoute,
} = await import('../lib/settings.js')
const { DEFAULT_MIN_ADDED_TOKENS, DEFAULT_THRESHOLD_RATIO } = await import('../lib/config.js')

function makeEditor(current = {}) {
  const state = { current, next: undefined, entry: undefined, calls: 0, reject: null }
  return {
    state,
    edit: async (entry, change) => {
      state.calls += 1
      state.entry = entry
      if (state.reject !== null) throw new Error(state.reject)
      state.next = change(state.current, {})
    },
  }
}

function makeHost({ editor, entry = { id: 'dsh-longscroll', name: 'dsh-longscroll' }, webServer = 'ok', throwSettingsRegister = false } = {}) {
  const logs = []
  const tools = []
  const commands = []
  const routes = []
  const handlers = {}
  const disposers = []
  const labels = []
  const provided = new Map()
  const pushLog = (level) => (...args) => logs.push([level, args.map(String).join(' ')])
  const logger = { info: pushLog('info'), warn: pushLog('warn'), error: pushLog('error'), debug: pushLog('debug') }
  const tokenMeter = {
    measure: () => ({ totalTokens: 100, baseline: { kind: 'fake' }, nodes: [] }),
    estimateMessage: () => 60,
  }
  const llm = { resolveModelInfo: async (provider, model, signal) => ({ context: { contextWindow: 10000 }, defaultMaxTokens: 100, provider, model, signal }) }
  const sessionProjections = { register: async () => ({ stateOf: () => null }) }
  const reflect = {
    provide(name, instance) {
      if (provided.has(name)) throw new Error(`service "${name}" has been registered at <fake-holder>`)
      provided.set(name, instance)
    },
  }
  const get = (name) => {
    if (name === 'configEditor') return editor
    return undefined
  }
  const track = (tag) => () => {}
  const webServerFace = webServer === 'missing'
    ? undefined
    : {
        register(route) {
          if (webServer === 'throws' || (throwSettingsRegister && route.path === SETTINGS_ROUTE)) throw new Error('route boom')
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
    fiber: { entry },
    agents: { get: () => undefined },
    sessions: { flush: async () => {} },
    tools: { register: (def) => { tools.push(def); return track('tool:' + def.name) } },
    commands: { register: (def) => { commands.push(def); return track('command:' + def.name) } },
    webServer: webServerFace,
    get,
    isolate: () => ({ logger, tokenMeter, llm, sessionProjections, reflect, get }),
    on: (event, handler) => { (handlers[event] ??= []).push(handler); return () => {} },
    effect: (fn, label) => {
      labels.push(label)
      const result = fn()
      if (result === undefined) return () => {}
      if (typeof result === 'function') { disposers.push({ label, fn: result }); return result }
      if (typeof result.next === 'function') {
        for (let step = result.next(); !step.done; step = result.next()) {
          if (typeof step.value === 'function') disposers.push({ label, fn: step.value })
          else if (step.value !== undefined) disposers.push({ label, fn: () => {} })
        }
      }
      return () => {}
    },
  }
  return { ctx, logs, tools, commands, routes, handlers, labels, disposers, provided }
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

async function callSettings(route, { method = 'GET', body, rawBody } = {}) {
  const res = resRecorder()
  const req = {
    method,
    url: SETTINGS_ROUTE,
    async *[Symbol.asyncIterator]() {
      if (rawBody !== undefined) yield Buffer.from(rawBody)
      else if (body !== undefined) yield Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
    },
  }
  await route.handler(req, res)
  return { status: res.status, headers: res.headers, body: res.body === '' ? null : JSON.parse(res.body) }
}

function settingsRoute(host) {
  return host.routes.find((route) => route.path === SETTINGS_ROUTE)
}

test('settings pure helpers: defaults, public view and patch shape', () => {
  const defaults = settingsDefaults()
  assert.deepEqual(Object.keys(defaults).sort(), [
    'auto', 'autoContinue', 'autoRecall', 'autoRecallMaxChars', 'autoRecallTopK', 'autoSkeletonNotes', 'contextTaxWarnPercent', 'continueOnTruncation',
    'costCacheMissPerM', 'costCacheReadPerM', 'costOutputPerM', 'crossSessionJournal', 'degradationGuard', 'degradationMinTurns', 'degradationTriggerRatio',
    'degradationUsageFloor', 'enabled', 'fallbackBufferTokens', 'inlineNotes', 'keepCurrentTurn', 'maxConsecutiveRecoveries', 'maxNotesTokens',
    'maxToolOutputTokens', 'maxTruncatedContinues', 'minAddedTokens', 'pinnedConstraints', 'providerThresholds', 'pruneEntityAware', 'pruneStaged',
    'pruneToolResultKeepRecent', 'pruneToolResultMinChars', 'pruneToolResults', 'pruneToolResultsObserve', 'requireNotes', 'retainRecentTokens',
    'routeThresholds', 'showCostEstimate', 'thresholdRatio', 'thresholdTokens', 'windowTokens',
  ])
  assert.equal(defaults.thresholdRatio, DEFAULT_THRESHOLD_RATIO)
  assert.equal(defaults.minAddedTokens, DEFAULT_MIN_ADDED_TOKENS)
  assert.deepEqual(defaults.providerThresholds, { 'kiro-vision': 0.75 })
  assert.deepEqual(defaults.pinnedConstraints, [])
  defaults.providerThresholds['kiro-vision'] = 0.5
  defaults.pinnedConstraints.push('mutated')
  assert.deepEqual(settingsDefaults().providerThresholds, { 'kiro-vision': 0.75 })
  assert.deepEqual(settingsDefaults().pinnedConstraints, [])
  assert.deepEqual([...SETTINGS_EDITABLE_KEYS].sort(), [
    'auto', 'autoContinue', 'autoRecall', 'autoRecallMaxChars', 'autoRecallTopK', 'autoSkeletonNotes', 'contextTaxWarnPercent', 'continueOnTruncation',
    'costCacheMissPerM', 'costCacheReadPerM', 'costOutputPerM', 'crossSessionJournal', 'degradationGuard', 'degradationMinTurns', 'degradationTriggerRatio',
    'degradationUsageFloor', 'enabled', 'fallbackBufferTokens', 'inlineNotes', 'keepCurrentTurn', 'maxConsecutiveRecoveries', 'maxNotesTokens',
    'maxToolOutputTokens', 'maxTruncatedContinues', 'minAddedTokens', 'notesDir', 'pinnedConstraints', 'providerThresholds', 'pruneEntityAware', 'pruneStaged',
    'pruneToolResultKeepRecent', 'pruneToolResultMinChars', 'pruneToolResults', 'pruneToolResultsObserve', 'requireNotes', 'retainRecentTokens',
    'routeThresholds', 'showCostEstimate', 'thresholdRatio', 'thresholdTokens', 'windowTokens',
  ])

  const view = publicSettingsConfig({
    enabled: true,
    auto: false,
    thresholdRatio: 0.72,
    minAddedTokens: 5,
    fallbackBufferTokens: 6,
    maxToolOutputTokens: 7,
    autoContinue: false,
    continueOnTruncation: true,
    maxTruncatedContinues: 4,
    maxConsecutiveRecoveries: 3,
    requireNotes: true,
    inlineNotes: true,
    keepCurrentTurn: false,
    pinnedConstraints: ['A'],
    maxNotesTokens: 1234,
    providerThresholds: { x: 0.6 },
    routeThresholds: { 'p/x': 0.55 },
    thresholdTokens: 0,
    notesDir: '/ignored',
    pruneToolResults: true,
    pruneToolResultsObserve: true,
    pruneToolResultMinChars: 2048,
    pruneToolResultKeepRecent: 4,
    crossSessionJournal: false,
    pruneStaged: true,
    retainRatio: 0.1,
  }, '/effective/notes')
  assert.equal(view.notesDir, '/effective/notes')
  assert.deepEqual(view.pinnedConstraints, ['A'])
  assert.deepEqual(view.providerThresholds, { x: 0.6 })
  assert.deepEqual(view.routeThresholds, { 'p/x': 0.55 })
  assert.equal(view.thresholdTokens, 0)
  assert.equal(view.continueOnTruncation, true)
  assert.equal(view.maxTruncatedContinues, 4)
  assert.equal(view.inlineNotes, true)
  assert.equal(view.pruneToolResults, true)
  assert.equal(view.pruneToolResultsObserve, true)
  assert.equal(view.pruneToolResultMinChars, 2048)
  assert.equal(view.pruneToolResultKeepRecent, 4)
  assert.equal(view.crossSessionJournal, false)
  assert.equal(view.pruneStaged, true)
  assert.equal('retainRatio' in view, false)

  assert.throws(() => validateSettingsPatchShape(null), /必须是对象/)
  assert.throws(() => validateSettingsPatchShape([]), /必须是对象/)
  assert.throws(() => validateSettingsPatchShape({ nope: 1 }), /未知设置项/)
  assert.throws(() => validateSettingsPatchShape({ retainRatio: 0.1 }), /未知设置项/)
  assert.deepEqual(validateSettingsPatchShape({ enabled: true }), { enabled: true })
})

test('applySettingsPatch merges, trims pinned rules, removes null keys, keeps inherited keys, and validates', () => {
  const next = applySettingsPatch(
    { requireNotes: true, retainRatio: 0.1, notesDir: '/custom' },
    {
      pinnedConstraints: ['  规则一  ', '', '   '],
      maxNotesTokens: 5000,
      notesDir: null,
      keepCurrentTurn: false,
    },
  )
  assert.deepEqual(next.pinnedConstraints, ['规则一'])
  assert.equal(next.requireNotes, true)
  assert.equal(next.retainRatio, 0.1)
  assert.equal('notesDir' in next, false)
  assert.equal(next.maxNotesTokens, 5000)
  assert.equal(next.keepCurrentTurn, false)
  assert.throws(() => applySettingsPatch({}, { thresholdRatio: 1.5 }), /thresholdRatio/)
  assert.throws(() => applySettingsPatch({}, { pinnedConstraints: ['x'.repeat(241)] }), /longer than 240/)
  assert.throws(() => applySettingsPatch({}, { providerThresholds: { 'kiro-vision': 2 } }), /providerThresholds\.kiro-vision/)
  assert.throws(() => applySettingsPatch({}, { maxConsecutiveRecoveries: 6 }), /maxConsecutiveRecoveries/)
})

test('apply registers the settings route; GET returns current config, defaults, state and writable=true', async () => {
  const editor = makeEditor({ requireNotes: true })
  const host = makeHost({ editor })
  apply(host.ctx, { requireNotes: true, thresholdRatio: 0.7 })
  assert.deepEqual(host.routes.map((route) => route.path).sort(), ['/dsh-longscroll/handoff', '/dsh-longscroll/resume', '/dsh-longscroll/settings', '/dsh-longscroll/state'])
  const route = settingsRoute(host)
  assert.ok(route)
  assert.equal(route.kind, 'exact')
  const response = await callSettings(route, { method: 'GET' })
  assert.equal(response.status, 200)
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8')
  assert.equal(response.body.ok, true)
  assert.equal(response.body.route, SETTINGS_ROUTE)
  assert.equal(response.body.writable, true)
  assert.equal('reason' in response.body, false)
  assert.equal(response.body.config.requireNotes, true)
  assert.equal(response.body.config.thresholdRatio, 0.7)
  assert.equal(response.body.config.notesDir, join(HOME, 'dsh-longscroll', 'notes'))
  assert.equal(response.body.config.keepCurrentTurn, true)
  assert.deepEqual(response.body.config.pinnedConstraints, [])
  assert.deepEqual(response.body.defaults, settingsDefaults())
  assert.equal(response.body.state.engineMounted, true)
  assert.equal(response.body.state.auto, true)
  assert.equal(typeof response.body.state.version, 'string')
  assert.equal(typeof response.body.state.rolloverCount, 'number')
  assert.equal(response.body.state.effectiveThresholds.default, 0.7)
  assert.equal(response.body.state.effectiveThresholds['kiro-vision'], 0.75)
})

test('POST saves a validated patch through configEditor.edit and preserves inherited keys', async () => {
  const editor = makeEditor({ requireNotes: false, retainRatio: 0.1 })
  const host = makeHost({ editor })
  apply(host.ctx, {})
  const route = settingsRoute(host)
  const patch = {
    enabled: true,
    auto: false,
    thresholdRatio: 0.71,
    minAddedTokens: 1500,
    fallbackBufferTokens: 4096,
    maxToolOutputTokens: 4096,
    autoContinue: false,
    continueOnTruncation: true,
    maxTruncatedContinues: 4,
    maxConsecutiveRecoveries: 3,
    requireNotes: true,
    inlineNotes: true,
    keepCurrentTurn: false,
    pinnedConstraints: ['  不要改配置文件  ', ''],
    maxNotesTokens: 5000,
    providerThresholds: { 'kiro-vision': 0.7, azure: 0.8 },
    routeThresholds: { 'deepseek/deepseek-chat': 0.65 },
    thresholdTokens: 0,
    notesDir: '/tmp/custom-notes',
  }
  const response = await callSettings(route, { method: 'POST', body: { patch } })
  assert.equal(response.status, 200)
  assert.deepEqual(response.body, { ok: true, saved: true, reset: false })
  assert.equal(editor.state.calls, 1)
  assert.equal(editor.state.entry, host.ctx.fiber.entry)
  assert.equal(editor.state.next.retainRatio, 0.1)
  assert.deepEqual(editor.state.next.pinnedConstraints, ['不要改配置文件'])
  assert.equal(editor.state.next.requireNotes, true)
  assert.equal(editor.state.next.keepCurrentTurn, false)
  assert.equal(editor.state.next.maxNotesTokens, 5000)
  assert.deepEqual(editor.state.next.providerThresholds, { 'kiro-vision': 0.7, azure: 0.8 })
  assert.deepEqual(editor.state.next.routeThresholds, { 'deepseek/deepseek-chat': 0.65 })
  assert.equal(editor.state.next.continueOnTruncation, true)
  assert.equal(editor.state.next.maxTruncatedContinues, 4)
  assert.equal(editor.state.next.inlineNotes, true)
  assert.equal(editor.state.next.notesDir, '/tmp/custom-notes')
  assert.equal(editor.state.next.thresholdRatio, 0.71)

  // notesDir=null removes the key so the default directory applies again.
  const second = makeEditor({ notesDir: '/somewhere' })
  const host2 = makeHost({ editor: second })
  apply(host2.ctx, {})
  const response2 = await callSettings(settingsRoute(host2), { method: 'POST', body: { patch: { notesDir: null } } })
  assert.equal(response2.status, 200)
  assert.equal('notesDir' in second.state.next, false)
})

test('POST {reset:true} writes the factory defaults without notesDir or retainRatio', async () => {
  const editor = makeEditor({ notesDir: '/custom', retainRatio: 0.1, pinnedConstraints: ['x'], auto: false })
  const host = makeHost({ editor })
  apply(host.ctx, {})
  const response = await callSettings(settingsRoute(host), { method: 'POST', body: { reset: true } })
  assert.equal(response.status, 200)
  assert.deepEqual(response.body, { ok: true, saved: true, reset: true })
  const saved = editor.state.next
  assert.deepEqual(saved, settingsDefaults())
  assert.equal('notesDir' in saved, false)
  assert.equal('retainRatio' in saved, false)
})

test('POST rejects malformed bodies, unknown keys and reset+patch without touching the editor', async () => {
  const editor = makeEditor({})
  const host = makeHost({ editor })
  apply(host.ctx, {})
  const route = settingsRoute(host)
  assert.deepEqual((await callSettings(route, { method: 'POST', rawBody: '{bad json' })).body.ok, false)
  assert.equal((await callSettings(route, { method: 'POST', rawBody: '{bad json' })).status, 400)
  assert.equal((await callSettings(route, { method: 'POST', body: [] })).status, 400)
  assert.equal((await callSettings(route, { method: 'POST', rawBody: '' })).status, 400)
  const unknown = await callSettings(route, { method: 'POST', body: { patch: { nope: 1 } } })
  assert.equal(unknown.status, 400)
  assert.ok(unknown.body.error.includes('未知设置项'))
  const both = await callSettings(route, { method: 'POST', body: { reset: true, patch: {} } })
  assert.equal(both.status, 400)
  assert.equal((await callSettings(route, { method: 'POST', body: { patch: 'x' } })).status, 400)
  const huge = await callSettings(route, { method: 'POST', rawBody: JSON.stringify({ patch: { notesDir: 'x'.repeat(70000) } }) })
  assert.equal(huge.status, 413)
  assert.equal(editor.state.calls, 0)
  const wrongMethod = resRecorder()
  await route.handler({ method: 'PUT', url: SETTINGS_ROUTE }, wrongMethod)
  assert.equal(wrongMethod.status, 405)
  assert.deepEqual(JSON.parse(wrongMethod.body), { ok: false, reason: 'method-not-allowed' })
})

test('a config rejected by resolveConfig inside editor.edit is reported as 422', async () => {
  const editor = makeEditor({})
  const host = makeHost({ editor })
  apply(host.ctx, {})
  const route = settingsRoute(host)
  const invalid = await callSettings(route, { method: 'POST', body: { patch: { thresholdRatio: 1.5 } } })
  assert.equal(invalid.status, 422)
  assert.equal(invalid.body.ok, false)
  assert.ok(invalid.body.error.includes('thresholdRatio'))
  const rejected = makeEditor({})
  rejected.state.reject = 'a higher layer overrides this config'
  const host2 = makeHost({ editor: rejected })
  apply(host2.ctx, {})
  const failed = await callSettings(settingsRoute(host2), { method: 'POST', body: { patch: { auto: false } } })
  assert.equal(failed.status, 422)
  assert.ok(failed.body.error.includes('higher layer'))
})

test('without a configEditor or entry the page is read-only and POST returns 503', async () => {
  const hostNoEditor = makeHost({ editor: undefined })
  apply(hostNoEditor.ctx, {})
  const route1 = settingsRoute(hostNoEditor)
  const view1 = await callSettings(route1, { method: 'GET' })
  assert.equal(view1.status, 200)
  assert.equal(view1.body.ok, true)
  assert.equal(view1.body.writable, false)
  assert.equal(typeof view1.body.reason, 'string')
  const post1 = await callSettings(route1, { method: 'POST', body: { patch: { auto: false } } })
  assert.equal(post1.status, 503)
  assert.equal(post1.body.ok, false)

  const hostNoEntry = makeHost({ editor: makeEditor({}), entry: null })
  apply(hostNoEntry.ctx, {})
  const view2 = await callSettings(settingsRoute(hostNoEntry), { method: 'GET' })
  assert.equal(view2.body.writable, false)
  assert.equal((await callSettings(settingsRoute(hostNoEntry), { method: 'POST', body: { reset: true } })).status, 503)
})

test('settings route registration failures and missing webServer are contained and logged', async () => {
  const host = makeHost({ editor: makeEditor({}), webServer: 'throws' })
  assert.doesNotThrow(() => apply(host.ctx, {}))
  assert.equal(host.routes.length, 0)
  assert.ok(host.logs.some(([level, line]) => level === 'warn' && line.includes('settings route registration failed')))
  assert.ok(host.logs.some(([level, line]) => level === 'warn' && line.includes('state route registration failed')))

  const noWeb = makeHost({ editor: makeEditor({}), webServer: 'missing' })
  assert.doesNotThrow(() => apply(noWeb.ctx, {}))
  assert.equal(noWeb.routes.length, 0)
  assert.ok(noWeb.logs.some(([level, line]) => level === 'info' && line.includes('settings route skipped')))

  const onlySettingsThrow = makeHost({ editor: makeEditor({}), throwSettingsRegister: true })
  assert.doesNotThrow(() => apply(onlySettingsThrow.ctx, {}))
  assert.equal(onlySettingsThrow.routes.length, 3)
  assert.deepEqual(onlySettingsThrow.routes.map((route) => route.path).sort(), ['/dsh-longscroll/handoff', '/dsh-longscroll/resume', '/dsh-longscroll/state'])
  assert.ok(onlySettingsThrow.logs.some(([level, line]) => level === 'warn' && line.includes('settings route registration failed')))
})

test('registerSettingsRoute handles a throwing config getter with a 500 JSON error and registers a disposer', async () => {
  const disposers = []
  const ctx = {
    webServer: { register: () => () => { disposers.push('route') } },
    effect: (fn) => { fn(); return () => {} },
  }
  const logs = []
  const logger = { info: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m), debug: (m) => logs.push(m) }
  registerSettingsRoute(ctx, {
    logger,
    getConfig: () => { throw new Error('cfg boom') },
    getNotesRoot: () => '/tmp',
    getState: () => ({}),
    getEntry: () => ({}),
    getEditor: () => ({ edit: async () => {} }),
  })
  assert.ok(logs.some((line) => line.includes('settings route registered')))
  // Capture the route through a second registration with a direct handler.
  let handler
  const ctx2 = {
    webServer: { register: (route) => { handler = route.handler; return () => {} } },
    effect: (fn) => { fn(); return () => {} },
  }
  registerSettingsRoute(ctx2, {
    logger,
    getConfig: () => { throw new Error('cfg boom') },
    getNotesRoot: () => '/tmp',
    getState: () => ({}),
    getEntry: () => undefined,
    getEditor: () => undefined,
  })
  const res = resRecorder()
  await handler({ method: 'GET', url: SETTINGS_ROUTE }, res)
  assert.equal(res.status, 500)
  assert.equal(JSON.parse(res.body).ok, false)
  assert.ok(JSON.parse(res.body).error.includes('cfg boom'))
})

test('enabled=false keeps the settings route writable so the page can turn it back on, and state reports disabled', async () => {
  const editor = makeEditor({})
  const host = makeHost({ editor })
  apply(host.ctx, { enabled: false })
  assert.deepEqual(host.routes.map((route) => route.path).sort(), ['/dsh-longscroll/settings', '/dsh-longscroll/state'])
  assert.equal(host.tools.length, 0)
  assert.equal(host.commands.length, 0)

  const settings = await callSettings(settingsRoute(host), { method: 'GET' })
  assert.equal(settings.status, 200)
  assert.equal(settings.body.ok, true)
  assert.equal(settings.body.writable, true)
  assert.equal(settings.body.config.enabled, false)
  assert.equal(settings.body.state.disabled, true)
  assert.equal(settings.body.state.engineMounted, false)
  assert.equal(settings.body.state.slotHolder, null)
  assert.equal(settings.body.state.effectiveThresholds.default, 0.75)
  assert.equal(settings.body.state.notesDir, join(HOME, 'dsh-longscroll', 'notes'))

  const reenable = await callSettings(settingsRoute(host), { method: 'POST', body: { patch: { enabled: true } } })
  assert.equal(reenable.status, 200)
  assert.deepEqual(reenable.body, { ok: true, saved: true, reset: false })
  assert.equal(editor.state.calls, 1)
  assert.equal(editor.state.next.enabled, true)

  const stateRoute = host.routes.find((route) => route.path === '/dsh-longscroll/state')
  const res = resRecorder()
  await stateRoute.handler({ method: 'GET', url: '/dsh-longscroll/state?sessionId=session-any' }, res)
  assert.equal(res.status, 200)
  assert.deepEqual(JSON.parse(res.body), { ok: true, engineMounted: false, slotHolder: null, disabled: true, windowNo: null, archivable: false })
})
