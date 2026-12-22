import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'

const SOURCE = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const plain = (value) => JSON.parse(JSON.stringify(value))

/**
 * 浏览器半通过 window.__ModuleLoader__.load 注册；这里用 vm + 极小的
 * __ModuleLoader__/React 桩载入真实 lib/client.js，只测试不依赖 DOM 的纯函数
 * 与可注入的注册流程。
 */
function loadClient({ fetch: fetchImpl, document, console: consoleImpl } = {}) {
  let definition
  const window = {
    __ModuleLoader__: {
      load(def) { definition = def },
    },
    setTimeout,
    clearTimeout,
  }
  const consoleStub = consoleImpl ?? { error() {}, warn() {}, log() {} }
  const sandbox = {
    window,
    console: consoleStub,
    fetch: fetchImpl ?? (async () => { throw new Error('unexpected fetch') }),
    document,
    encodeURIComponent,
    setTimeout,
    clearTimeout,
  }
  vm.createContext(sandbox)
  vm.runInContext(SOURCE, sandbox, { filename: 'lib/client.js' })
  assert.ok(definition, 'client module must call __ModuleLoader__.load')
  assert.equal(definition.id, 'dsh-longscroll')
  const react = {
    createElement: (type, props) => ({ type, props }),
    useCallback: (fn) => fn,
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
    useState: (value) => [value, () => {}],
  }
  const exports = definition.factory((name) => {
    if (name === 'react') return react
    throw new Error('unexpected require: ' + name)
  })
  return { exports, window, sandbox }
}

function makeDocument() {
  const styles = []
  const removed = []
  const doc = {
    head: {
      appendChild(node) { styles.push(node) },
    },
    createElement(tag) {
      return {
        tag,
        dataset: {},
        textContent: '',
        remove() { removed.push(this) },
      }
    },
    querySelectorAll() {
      return styles.filter((node) => node.dataset.plugin === 'dsh-longscroll')
    },
  }
  return { doc, styles, removed }
}

test('client module exposes apply/inject plus pure functions without touching the DOM at load', () => {
  const { exports } = loadClient()
  assert.deepEqual([...exports.inject], ['slots'])
  assert.equal(typeof exports.apply, 'function')
  for (const name of ['isInert', 'buttonTitle', 'runRollover', 'readDraft', 'fetchWindowState', 'fetchHandover', 'copyToClipboard', 'hudSummary', 'hudDetails', 'hudPruningLabel', 'settingsDraftFromConfig', 'formatProviderThresholds', 'parseProviderThresholds', 'buildSettingsPatch', 'fetchSettingsState', 'postSettings', 'formatRatioPercent']) {
    assert.equal(typeof exports[name], 'function', `${name} should be exported for tests`)
  }
  assert.equal(exports.SETTINGS_ROUTE, '/dsh-longscroll/settings')
  assert.equal(exports.COMMAND, '/longscroll')
  assert.ok(exports.COPY.aria.length > 0)
  assert.ok(exports.COPY.title.includes('/longscroll'))
})

test('settings help: every row has a folded plain-language explanation', () => {
  const { exports } = loadClient()
  const help = plain(exports.SETTINGS_HELP)
  const toggles = [
    'enabled', 'auto', 'keepCurrentTurn', 'autoContinue', 'continueOnTruncation',
    'pruneToolResults', 'pruneToolResultsObserve', 'requireNotes', 'inlineNotes',
  ]
  const inputs = [
    'thresholdRatio', 'thresholdTokens', 'minAddedTokens', 'fallbackBufferTokens',
    'maxConsecutiveRecoveries', 'maxTruncatedContinues', 'maxToolOutputTokens',
    'pruneToolResultMinChars', 'pruneToolResultKeepRecent', 'pinnedConstraints',
    'maxNotesTokens', 'notesDir', 'routeThresholds', 'providerThresholds',
  ]
  for (const key of [...toggles, ...inputs]) {
    const entry = help[key]
    assert.ok(entry, `${key} should have help copy`)
    assert.equal(typeof entry.label, 'string')
    assert.ok(entry.label.length > 0, `${key} should have a plain label`)
    assert.equal(typeof entry.what, 'string')
    assert.ok(entry.what.length > 0, `${key} should explain what it does`)
    assert.ok(
      typeof entry.impact === 'string' || typeof entry.tip === 'string',
      `${key} should explain the trade-off or how to set it`,
    )
    const copy = JSON.stringify(entry)
    for (const jargon of [
      'ctx_notes', 'new_context', 'max-tokens', 'agent.steer', 'turn-stopping',
      'prompt cache', '/longscroll', '强制带', '门控', '内联', '阈值', '挂载',
    ]) {
      assert.ok(!copy.includes(jargon), `${key} help should avoid jargon: ${jargon}`)
    }
  }
  for (const key of toggles)
    assert.equal(typeof help[key].impact, 'string', `${key} should explain what turning it off does`)
  for (const key of inputs)
    assert.equal(typeof help[key].tip, 'string', `${key} should explain how to set it`)
  assert.equal(exports.formatRatioPercent(0.75), '75%（0.75）')
  assert.equal(exports.formatRatioPercent(0.017), '1.7%（0.017）')
  assert.equal(exports.formatRatioPercent(undefined), '—')
})

test('isInert: missing props or explicit inert state disables; absent/failed state fails open', () => {
  const { exports } = loadClient()
  assert.equal(exports.isInert(true, null), true)
  assert.equal(exports.isInert(true, { ok: true, engineMounted: true, archivable: true }), true)
  assert.equal(exports.isInert(false, null), false)
  assert.equal(exports.isInert(false, undefined), false)
  assert.equal(exports.isInert(false, { ok: false, reason: 'no-live-agent' }), false)
  assert.equal(exports.isInert(false, { ok: true, engineMounted: false, archivable: true }), true)
  assert.equal(exports.isInert(false, { ok: true, disabled: true, engineMounted: false, archivable: false }), true)
  assert.equal(exports.isInert(false, { ok: true, engineMounted: true, archivable: false }), true)
  assert.equal(exports.isInert(false, { ok: true, engineMounted: true, archivable: true }), false)
  assert.equal(exports.isInert(false, { ok: true }), false)
})

test('buttonTitle explains inert reasons and falls back to the command hint', () => {
  const { exports } = loadClient()
  const fallback = exports.COPY.title
  assert.equal(exports.buttonTitle(null), fallback)
  assert.equal(exports.buttonTitle(undefined), fallback)
  assert.equal(exports.buttonTitle({ ok: false, reason: 'no-live-agent' }), fallback)
  assert.equal(exports.buttonTitle({ ok: true, engineMounted: true, archivable: true }), fallback)
  assert.equal(exports.buttonTitle({ ok: true, disabled: true, engineMounted: false, archivable: false }), '换窗已停用：长卷当前已关闭（在 Settings → 长卷 LongScroll 重新开启）')
  assert.equal(
    exports.buttonTitle({ ok: true, engineMounted: false, slotHolder: 'other-compaction' }),
    '换窗不可用：压缩槽位由other-compaction持有',
  )
  assert.equal(
    exports.buttonTitle({ ok: true, engineMounted: false }),
    '换窗不可用：压缩槽位由其它压缩引擎持有',
  )
  assert.equal(
    exports.buttonTitle({ ok: true, engineMounted: true, archivable: false, windowNo: 3 }),
    '窗口 #3 刚开、暂无可归档历史；发送下一条消息后可再次换窗',
  )
  assert.equal(
    exports.buttonTitle({ ok: true, engineMounted: true, archivable: false }),
    '窗口 #? 刚开、暂无可归档历史；发送下一条消息后可再次换窗',
  )
})

test('runRollover submits the command and restores any pre-existing draft', () => {
  const { exports } = loadClient()
  const run = (text) => {
    const ops = []
    exports.runRollover(text, {
      setDraft: (value) => ops.push(['draft', value]),
      submit: () => ops.push(['submit']),
    })
    return ops
  }
  assert.deepEqual(run(''), [['draft', '/longscroll'], ['submit']])
  assert.deepEqual(run('my unfinished draft'), [
    ['draft', '/longscroll'],
    ['submit'],
    ['draft', 'my unfinished draft'],
  ])
  assert.deepEqual(run('/longscroll'), [['draft', '/longscroll'], ['submit']])
})

test('readDraft prefers the injected hook, falls back to the snapshot prop, and never returns non-strings', () => {
  const { exports } = loadClient()
  let seenState = null
  const viaHook = exports.readDraft({
    useInput: (selector) => {
      seenState = { draft: 'live draft' }
      return selector(seenState)
    },
    input: { draft: 'snapshot draft' },
  })
  assert.equal(viaHook, 'live draft')
  assert.deepEqual(seenState, { draft: 'live draft' })
  assert.equal(exports.readDraft({ input: { draft: 'snapshot draft' } }), 'snapshot draft')
  assert.equal(exports.readDraft({ input: { draft: 42 } }), '')
  assert.equal(exports.readDraft({}), '')
  assert.equal(exports.readDraft({ useInput: (selector) => selector(null) }), '')
  assert.equal(
    exports.readDraft({ useInput: (selector) => selector({ draft: 'hook' }), input: { draft: 'snap' } }),
    'hook',
  )
})

test('fetchWindowState sends an encoded sessionId, returns only object bodies, and fails open to null', async () => {
  const calls = []
  const good = {
    ok: true,
    engineMounted: true,
    windowNo: 2,
    archivable: true,
  }
  const { exports } = loadClient({
    fetch: async (url, init) => {
      calls.push({ url, init })
      return { ok: true, async json() { return good } }
    },
  })
  const signal = { aborted: false }
  assert.deepEqual(await exports.fetchWindowState('session a/b', signal), good)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/dsh-longscroll/state?sessionId=session%20a%2Fb')
  assert.equal(calls[0].init.signal, signal)
  assert.deepEqual(Object.keys(calls[0].init), ['signal'])

  const { exports: nonOk } = loadClient({
    fetch: async () => ({ ok: false, async json() { return good } }),
  })
  assert.equal(await nonOk.fetchWindowState('s'), null)

  const { exports: primitive } = loadClient({
    fetch: async () => ({ ok: true, async json() { return 7 } }),
  })
  assert.equal(await primitive.fetchWindowState('s'), null)

  const { exports: badJson } = loadClient({
    fetch: async () => ({ ok: true, async json() { throw new SyntaxError('bad json') } }),
  })
  assert.equal(await badJson.fetchWindowState('s'), null)

  const { exports: offline } = loadClient({
    fetch: async () => { throw new TypeError('network down') },
  })
  assert.equal(await offline.fetchWindowState('s'), null)
})

test('apply injects the stylesheet and registers the composer button with the expected slot contract', () => {
  const { doc, styles, removed } = makeDocument()
  const labels = []
  const disposers = []
  const registrations = []
  const registerDisposals = []
  const injectCalls = []
  const slots = {
    inject(name, factory) {
      injectCalls.push(name)
      const yields = []
      for (const value of factory()) yields.push(value)
      return () => {
        injectCalls.push('inject-dispose')
        for (const fn of yields) if (typeof fn === 'function') fn()
      }
    },
    register(definition, render) {
      registrations.push({ definition, render })
      return () => { registerDisposals.push(definition.id) }
    },
  }
  const { exports } = loadClient({ document: doc })
  const ctx = {
    effect(fn, label) {
      labels.push(label)
      const result = fn()
      if (typeof result === 'function') disposers.push(result)
      return () => {}
    },
    slots,
  }
  exports.apply(ctx)
  assert.deepEqual(labels, ['dsh-longscroll: styles', 'dsh-longscroll: composer button', 'dsh-longscroll: settings section'])
  assert.equal(styles.length, 1)
  assert.equal(styles[0].dataset.plugin, 'dsh-longscroll')
  assert.ok(styles[0].textContent.includes('button.dls-btn'))
  assert.ok(styles[0].textContent.includes('button.dls-hud'))
  assert.deepEqual(injectCalls, ['conversation.input.right', 'settings.section'])
  assert.equal(registrations.length, 3)
  const button = registrations.find((entry) => entry.definition.name === 'conversation.input.right')
  assert.ok(button)
  assert.equal(button.definition.id, 'dsh-longscroll-button')
  assert.equal(button.definition.order, 90)
  const injected = button.definition.inject('session-xyz')
  assert.equal(injected.sessionId, 'session-xyz')
  assert.deepEqual(Object.keys(injected), ['sessionId'])
  assert.equal(typeof button.render, 'function')
  assert.doesNotThrow(() => button.render({ sessionId: 'session-xyz' }))
  const hud = registrations.find((entry) => entry.definition.id === 'dsh-longscroll-hud')
  assert.ok(hud, 'HUD slot registration expected')
  assert.equal(hud.definition.name, 'conversation.input.right')
  assert.equal(hud.definition.order, 89)
  assert.deepEqual(Object.keys(hud.definition.inject('session-xyz')), ['sessionId'])
  assert.equal(hud.definition.inject('session-xyz').sessionId, 'session-xyz')
  assert.equal(typeof hud.render, 'function')
  assert.doesNotThrow(() => hud.render({ sessionId: 'session-xyz' }))
  const section = registrations.find((entry) => entry.definition.name === 'settings.section')
  assert.ok(section, 'settings.section registration expected')
  assert.equal(section.definition.id, 'longscroll')
  assert.equal(section.definition.order, 60)
  assert.equal(section.definition.label(), '长卷 LongScroll')
  assert.deepEqual(Object.keys(section.definition.inject()), [])
  assert.equal(typeof section.render, 'function')

  for (const dispose of disposers) dispose()
  assert.equal(removed.length, 1)
  assert.equal(removed[0], styles[0])
  assert.deepEqual(registerDisposals, ['dsh-longscroll-button', 'dsh-longscroll-hud', 'longscroll'])
  assert.ok(injectCalls.includes('inject-dispose'))
})

test('apply replaces a previously injected stylesheet on re-apply', () => {
  const { doc, styles, removed } = makeDocument()
  const { exports } = loadClient({ document: doc })
  const makeCtx = () => ({
    effect(fn) {
      const result = fn()
      return typeof result === 'function' ? result : () => {}
    },
  })
  exports.apply(makeCtx())
  assert.equal(styles.length, 1)
  exports.apply(makeCtx())
  assert.equal(styles.length, 2)
  assert.equal(removed.length, 1)
  assert.equal(removed[0], styles[0])
  assert.equal(styles[1].dataset.plugin, 'dsh-longscroll')
})

test('apply without the slots service only injects styles and logs the missing service', () => {
  const { doc, styles } = makeDocument()
  const errors = []
  const labels = []
  const { exports } = loadClient({
    document: doc,
    console: { error: (message) => errors.push(message), warn() {}, log() {} },
  })
  const ctx = {
    effect(fn, label) {
      labels.push(label)
      return fn()
    },
  }
  assert.doesNotThrow(() => exports.apply(ctx))
  assert.deepEqual(labels, ['dsh-longscroll: styles'])
  assert.equal(styles.length, 1)
  assert.equal(errors.length, 1)
  assert.ok(String(errors[0]).includes('no slots service'))
})

test('apply survives slot registration failure and reports it once', () => {
  const { doc, styles } = makeDocument()
  const errors = []
  const labels = []
  const { exports } = loadClient({
    document: doc,
    console: { error: (message) => errors.push(message), warn() {}, log() {} },
  })
  const slots = {
    inject() { throw new Error('slot boom') },
    register() { throw new Error('should not be reached') },
  }
  const ctx = {
    effect(fn, label) {
      labels.push(label)
      return fn()
    },
    slots,
  }
  assert.doesNotThrow(() => exports.apply(ctx))
  assert.deepEqual(labels, ['dsh-longscroll: styles', 'dsh-longscroll: composer button', 'dsh-longscroll: settings section'])
  assert.equal(styles.length, 1)
  assert.equal(errors.length, 2)
  assert.ok(String(errors[0]).includes('button slot registration failed'))
  assert.ok(String(errors[1]).includes('settings section registration failed'))
})

test('apply tolerates a missing document (style effect is a no-op)', () => {
  const labels = []
  const { exports } = loadClient()
  const ctx = {
    effect(fn, label) {
      labels.push(label)
      return fn()
    },
    slots: {
      inject(name, factory) {
        for (const _ of factory()) { /* drain */ }
        return () => {}
      },
      register() { return () => {} },
    },
  }
  assert.doesNotThrow(() => exports.apply(ctx))
  assert.deepEqual(labels, ['dsh-longscroll: styles', 'dsh-longscroll: composer button', 'dsh-longscroll: settings section'])
})

test('composer button embeds the white-cat PNG and no longer ships the vortex texture', () => {
  const { doc, styles } = makeDocument()
  const { exports } = loadClient({ document: doc })
  const ctx = {
    effect(fn) { return fn() },
    slots: {
      inject(name, factory) {
        for (const _ of factory()) { /* drain */ }
        return () => {}
      },
      register() { return () => {} },
    },
  }
  exports.apply(ctx)
  assert.equal(styles.length, 1)
  const css = styles[0].textContent
  assert.ok(css.includes('button.dls-btn'))
  assert.ok(css.includes('dls-cat-pop'))
  assert.ok(css.includes('border:1.5px solid rgba(255,214,140,.85)'))
  assert.ok(!css.includes('dls-vortex-spin'), 'old spin animation must be gone')
  assert.ok(!css.includes('data:image/jpeg;base64,'), 'old vortex JPEG must be gone')
  assert.ok(!css.includes('.dls-btn::after'), 'no vortex overlay pseudo-element on the button')
  const match = /url\("data:image\/png;base64,([A-Za-z0-9+/=]+)"\)/.exec(css)
  assert.ok(match, 'stylesheet must embed a PNG data URI')
  const embedded = Buffer.from(match[1], 'base64')
  const onDisk = readFileSync(new URL('../assets/button-cat.png', import.meta.url))
  assert.ok(embedded.equals(onDisk), 'embedded button PNG must match assets/button-cat.png byte for byte')
  assert.equal(embedded.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(embedded.readUInt32BE(16), 64)
  assert.equal(embedded.readUInt32BE(20), 64)
})

test('settings helpers: draft conversion, provider parsing, patch building and validation', () => {
  const { exports } = loadClient()
  const draft = exports.settingsDraftFromConfig({
    enabled: false,
    auto: true,
    thresholdRatio: 0.72,
    minAddedTokens: 1000,
    fallbackBufferTokens: 2048,
    maxToolOutputTokens: 4096,
    autoContinue: false,
    continueOnTruncation: true,
    maxTruncatedContinues: 4,
    maxConsecutiveRecoveries: 3,
    requireNotes: true,
    inlineNotes: true,
    keepCurrentTurn: false,
    pinnedConstraints: ['规则 A'],
    maxNotesTokens: 2500,
    providerThresholds: { 'kiro-vision': 0.7, azure: 0.8 },
    routeThresholds: { 'deepseek/deepseek-chat': 0.65 },
    thresholdTokens: 123456,
    notesDir: '/tmp/notes',
    pruneToolResults: true,
    pruneToolResultsObserve: true,
    pruneToolResultMinChars: 2048,
    pruneToolResultKeepRecent: 4,
    pruneStaged: true,
    crossSessionJournal: false,
    retainRatio: 0.1,
  })
  assert.deepEqual(plain(draft), {
    enabled: false,
    auto: true,
    thresholdRatio: '0.72',
    minAddedTokens: '1000',
    fallbackBufferTokens: '2048',
    maxToolOutputTokens: '4096',
    autoContinue: false,
    continueOnTruncation: true,
    maxTruncatedContinues: '4',
    maxConsecutiveRecoveries: '3',
    requireNotes: true,
    inlineNotes: true,
    keepCurrentTurn: false,
    pinnedConstraints: ['规则 A'],
    maxNotesTokens: '2500',
    providerThresholds: 'kiro-vision: 0.7\nazure: 0.8',
    routeThresholds: 'deepseek/deepseek-chat: 0.65',
    windowTokens: '',
    thresholdTokens: '123456',
    notesDir: '/tmp/notes',
    pruneToolResults: true,
    pruneToolResultsObserve: true,
    pruneToolResultMinChars: '2048',
    pruneToolResultKeepRecent: '4',
    pruneStaged: true,
    crossSessionJournal: false,
    autoRecall: true,
    autoRecallTopK: '3',
    autoRecallMaxChars: '900',
    autoSkeletonNotes: false,
    showCostEstimate: false,
    costCacheReadPerM: '0.04',
    costCacheMissPerM: '2',
    costOutputPerM: '8',
    degradationGuard: false,
    degradationTriggerRatio: '0.6',
    degradationMinTurns: '15',
    degradationUsageFloor: '0.5',
    retainRecentTokens: '0',
    pruneEntityAware: true,
    contextTaxWarnPercent: '25',
  })
  assert.equal(exports.formatProviderThresholds(null), '')
  assert.equal(exports.formatProviderThresholds({}), '')
  assert.deepEqual(plain(exports.parseProviderThresholds('')), {})
  assert.deepEqual(plain(exports.parseProviderThresholds('kiro-vision: 0.75\nazure=0.8, qwen:0.6')), { 'kiro-vision': 0.75, azure: 0.8, qwen: 0.6 })
  assert.throws(() => exports.parseProviderThresholds('bad line'), /服务商: 比例/)
  assert.throws(() => exports.parseProviderThresholds('kiro-vision: nope'), /这一行不对/)

  const patch = exports.buildSettingsPatch({ ...draft, pinnedConstraints: ['  规则 A  ', '   '], notesDir: '  ' })
  assert.equal(patch.thresholdRatio, 0.72)
  assert.equal(patch.maxConsecutiveRecoveries, 3)
  assert.deepEqual(plain(patch.pinnedConstraints), ['规则 A'])
  assert.deepEqual(plain(patch.providerThresholds), { 'kiro-vision': 0.7, azure: 0.8 })
  assert.deepEqual(plain(patch.routeThresholds), { 'deepseek/deepseek-chat': 0.65 })
  assert.equal(patch.thresholdTokens, 123456)
  assert.equal(patch.continueOnTruncation, true)
  assert.equal(patch.maxTruncatedContinues, 4)
  assert.equal(patch.inlineNotes, true)
  assert.equal(patch.notesDir, null)
  assert.equal(patch.pruneToolResults, true)
  assert.equal(patch.pruneToolResultsObserve, true)
  assert.equal(patch.pruneToolResultMinChars, 2048)
  assert.equal(patch.pruneToolResultKeepRecent, 4)
  assert.equal(patch.pruneStaged, true)
  assert.equal(patch.autoRecall, true)
  assert.equal(patch.autoRecallTopK, 3)
  assert.deepEqual(plain(patch.windowTokens), {})
  assert.equal(patch.showCostEstimate, false)
  assert.equal(patch.retainRecentTokens, 0)
  assert.equal(patch.pruneEntityAware, true)
  assert.deepEqual(plain(exports.parseWindowTokens('deepseek/deepseek-v4-pro: 272000\ndefault=200000')), { 'deepseek/deepseek-v4-pro': 272000, default: 200000 })
  assert.throws(() => exports.parseWindowTokens('bad line'), /上下文窗口覆盖/)
  assert.equal(patch.crossSessionJournal, false)
  assert.equal(patch.keepCurrentTurn, false)
  assert.equal(patch.requireNotes, true)
  assert.throws(() => exports.buildSettingsPatch({ ...draft, thresholdRatio: 'abc' }), /必须是数字/)
  assert.throws(() => exports.buildSettingsPatch({ ...draft, pinnedConstraints: Array.from({ length: 9 }, (_, i) => 'r' + i) }), /最多 8 条/)
  assert.throws(() => exports.buildSettingsPatch({ ...draft, pinnedConstraints: ['x'.repeat(241)] }), /最长 240 字/)
  assert.throws(() => exports.buildSettingsPatch({ ...draft, routeThresholds: 'bad line' }), /服务商\/模型: 比例/)
  assert.throws(() => exports.buildSettingsPatch({ ...draft, routeThresholds: 'noslash: 0.7' }), /这一行不对/)
  assert.deepEqual(plain(exports.parseRouteThresholds('')), {})
  assert.deepEqual(plain(exports.parseRouteThresholds('deepseek/deepseek-chat: 0.7\nopenai/gpt-5=0.65')), { 'deepseek/deepseek-chat': 0.7, 'openai/gpt-5': 0.65 })
  assert.equal(exports.formatRouteThresholds({ 'deepseek/deepseek-chat': 0.7 }), 'deepseek/deepseek-chat: 0.7')
  const defaults = exports.settingsDraftFromConfig({})
  assert.equal(defaults.enabled, true)
  assert.equal(defaults.thresholdRatio, '0.75')
  assert.equal(defaults.providerThresholds, '')
  assert.equal(defaults.routeThresholds, '')
  assert.equal(defaults.thresholdTokens, '0')
  assert.equal(defaults.continueOnTruncation, false)
  assert.equal(defaults.inlineNotes, false)
  assert.equal(defaults.notesDir, '')
  assert.equal(defaults.pruneToolResults, false)
  assert.equal(defaults.pruneToolResultsObserve, false)
  assert.equal(defaults.pruneToolResultMinChars, '12000')
  assert.equal(defaults.pruneToolResultKeepRecent, '3')
})

test('settings helpers: fetchSettingsState and postSettings handle ok, errors and network failure', async () => {
  const calls = []
  const { exports } = loadClient({
    fetch: async (url, init) => {
      calls.push({ url, init })
      return { ok: true, status: 200, async json() { return { ok: true, config: {}, writable: true } } }
    },
  })
  const view = await exports.fetchSettingsState()
  assert.equal(view.data.ok, true)
  assert.equal(calls[0].url, '/dsh-longscroll/settings')
  assert.equal(calls[0].init.method, undefined)
  const posted = await exports.postSettings({ patch: { auto: false } })
  assert.equal(posted.ok, true)
  assert.equal(calls[1].url, '/dsh-longscroll/settings')
  assert.equal(calls[1].init.method, 'POST')
  assert.equal(calls[1].init.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[1].init.body), { patch: { auto: false } })

  const { exports: failing } = loadClient({
    fetch: async () => ({ ok: false, status: 422, async json() { return { ok: false, error: 'thresholdRatio 必须小于 1' } } }),
  })
  assert.deepEqual(plain(await failing.fetchSettingsState()), { error: 'thresholdRatio 必须小于 1' })
  assert.deepEqual(plain(await failing.postSettings({ patch: {} })), { error: 'thresholdRatio 必须小于 1' })

  const { exports: badJson } = loadClient({
    fetch: async () => ({ ok: true, status: 200, async json() { throw new SyntaxError('bad') } }),
  })
  assert.equal((await badJson.fetchSettingsState()).error, '读取设置失败（HTTP 200）')
  assert.equal((await badJson.postSettings({ reset: true })).error, '保存失败（HTTP 200）')

  const { exports: offline } = loadClient({
    fetch: async () => { throw new TypeError('network down') },
  })
  assert.ok((await offline.fetchSettingsState()).error.includes('network down'))
  assert.ok((await offline.postSettings({ reset: true })).error.includes('network down'))
})

test('hudSummary hides when disabled/unmounted/hud absent and summarizes live state', () => {
  const { exports } = loadClient()
  assert.equal(exports.HUD_POLL_MS, 6000)
  assert.equal(exports.hudSummary(null), null)
  assert.equal(exports.hudSummary({ ok: false, engineMounted: true, hud: {} }), null)
  assert.equal(exports.hudSummary({ ok: true, disabled: true, hud: {} }), null)
  assert.equal(exports.hudSummary({ ok: true, engineMounted: false, hud: {} }), null)
  assert.equal(exports.hudSummary({ ok: true, engineMounted: true, hud: null }), null)
  const state = {
    ok: true, engineMounted: true, windowNo: 3, archivable: true,
    hud: {
      percentUsed: 62, band: 'grace', windowNo: 3,
      notes: { state: 'stale', eventsAfter: 4 },
      usedTokens: 62000, contextWindow: 100000, remainingTokens: 38000,
      thresholdTokens: 50000, forceAt: 58192, toForced: 0, thresholdRatio: 0.75,
      auto: true, requireNotes: true, inlineNotes: false,
      rollover: { count: 2, lastAt: '2026-12-18T01:00:00.000Z', lastTrigger: 'pressure' },
      lastSkip: { reason: 'below threshold', at: '2026-12-18T00:59:00.000Z' },
      lastRefusal: null,
      pruning: { enabled: true, passes: 2, resultsPruned: 3, tokensSavedEstimate: 4321, charsRemoved: 15000, lastAt: '2026-12-18T01:05:00.000Z', lastMode: 'pressure' },
      contextLedger: {
        breakdown: { systemTokens: 1200, toolsTokens: 800, messageTokens: 3000 },
        usage: { uncachedInputTokens: 100, cacheReadTokens: 300, cacheWriteTokens: 100, outputTokens: 50, inputTokens: 500, totalTokens: 550, cacheHitPercent: 60 },
        topToolOutputs: [{ seq: 19, toolName: 'read', tokens: 12000, chars: 50000, isError: false }],
        lastRollover: { at: '2026-12-18T01:00:00.000Z', trigger: 'pressure', shadowedEvents: 4, shadowedTokens: 900 },
        afterRollover: { uncachedInputTokens: 10, cacheReadTokens: 90, cacheWriteTokens: 0, outputTokens: 5, inputTokens: 100, totalTokens: 105, cacheHitPercent: 90 },
      },
    },
  }
  const summary = exports.hudSummary(state)
  assert.equal(summary.label, '62%')
  assert.equal(summary.windowLabel, '#3')
  assert.equal(summary.bandLabel, '收尾带')
  assert.equal(summary.noteMark, '笔记旧')
  assert.ok(summary.title.includes('62%'))
  assert.ok(summary.title.includes('收尾带'))
  assert.ok(summary.title.includes('笔记过期'))
  const rows = exports.hudDetails(state)
  assert.ok(rows.some((row) => row.label === '压力带' && row.value === '收尾带'))
  assert.ok(rows.some((row) => row.label === '上下文' && row.value.includes('62,000 / 100,000 tok (62%)')))
  assert.ok(rows.some((row) => row.label === '笔记' && row.value.includes('过期')))
  assert.ok(rows.some((row) => row.label === '最近跳过' && row.value.includes('below threshold')))
  assert.ok(rows.some((row) => row.label === '累计换窗' && row.value.includes('2 次') && row.value.includes('pressure')))
  assert.ok(rows.some((row) => row.label === '窗口内减重' && row.value.includes('开') && row.value.includes('3 个结果') && row.value.includes('4,321 tok')))
  assert.ok(rows.some((row) => row.label === '上下文构成' && row.value.includes('系统 ~1,200') && row.value.includes('消息 ~3,000 tok')))
  assert.ok(rows.some((row) => row.label === '缓存与用量' && row.value.includes('输入 500') && row.value.includes('缓存命中率 60%')))
  assert.ok(rows.some((row) => row.label === '工具输出 Top' && row.value.includes('#19 read ~12,000 tok')))
  assert.ok(rows.some((row) => row.label === '上次换窗' && row.value.includes('归档 4 条 / ~900 tok')))
  assert.ok(rows.some((row) => row.label === '换窗后新增' && row.value.includes('缓存命中率 90%')))
  assert.equal(exports.hudPruningLabel(null), '关')
  assert.equal(exports.hudPruningLabel({ enabled: false }), '关')
  assert.ok(exports.hudPruningLabel({ enabled: false, resultsPruned: 2, tokensSavedEstimate: 200 }).includes('历史累计减重 2 个结果'))
  assert.ok(exports.hudPruningLabel({ enabled: true, resultsPruned: 0 }).includes('尚未触发'))
  assert.ok(exports.hudPruningLabel({ enabled: false, observeEnabled: true, observe: { candidates: 0 } }).includes('观察中（不改内容）'))
  assert.ok(exports.hudPruningLabel({ enabled: false, observeEnabled: true, observe: { candidates: 2, tokensWouldSaveEstimate: 300 } }).includes('若开启可减 2 个结果'))
  // fresh notes produce no warning tag; quiet band is communicated via data attribute only.
  const fresh = exports.hudSummary({ ...state, hud: { ...state.hud, band: 'quiet', percentUsed: 12, notes: { state: 'fresh' } } })
  assert.equal(fresh.noteMark, '')
  assert.equal(fresh.bandLabel, '平静带')
})

test('apply decorates bare /longscroll through commandUi so one Enter still rolls over', () => {
  const { exports } = loadClient({ document: makeDocument().doc })
  const decorated = []
  const calls = []
  const injectedCalls = []
  const slots = {
    inject(name, factory) { for (const _ of factory()) { /* drain */ } return () => {} },
    register() { return () => {} },
  }
  const ctx = {
    effect(fn) { const r = fn(); return typeof r === 'function' ? r : () => {} },
    slots,
    inject(deps, callback) {
      injectedCalls.push([...deps])
      callback({
        effect(fn) { const r = fn(); return typeof r === 'function' ? r : () => {} },
        commandUi: { decorate(definition) { decorated.push(definition); return () => {} } },
        sessions: { binding: (id) => (id === 'sess-1' ? { session: { command: async (line) => { calls.push(line); return { ok: true, value: { matched: true } } } } } : undefined) },
      })
    },
  }
  exports.apply(ctx)
  assert.deepEqual(injectedCalls[0], ['commandUi', 'sessions'])
  assert.deepEqual(injectedCalls[1], ['sessions', 'workspaces', 'uiWorkspace'])
  assert.equal(decorated.length, 1)
  assert.equal(decorated[0].name, 'longscroll')
  assert.equal(decorated[0].ui.kind, 'action')
  assert.equal(decorated[0].available(), true)
  decorated[0].ui.run({ sessionId: 'sess-1' })
  assert.deepEqual(calls, ['/longscroll'])
  assert.doesNotThrow(() => decorated[0].ui.run({ sessionId: 'missing' }))
})

test('hudDetails renders new guard, window source, context tax, cost and review rows', () => {
  const { exports } = loadClient()
  const state = {
    ok: true, engineMounted: true, archivable: true,
    hud: {
      percentUsed: 70, band: 'grace', windowNo: 3,
      notes: { state: 'fresh' },
      usedTokens: 70000, contextWindow: 100000, declaredWindow: 100000, windowSource: 'calibrated', remainingTokens: 30000,
      thresholdTokens: 60000, forceAt: 68000, toForced: 0, thresholdRatio: 0.6,
      auto: true, requireNotes: false, inlineNotes: false,
      guard: { enabled: true, active: true, level: 'likely', turns: 16, minTurns: 15, usageFraction: 0.7, usageFloor: 0.5, triggerRatio: 0.6, normalRatio: 0.75, effectiveRatio: 0.6, reason: 'active' },
      contextTax: { taxTokens: 23000, percent: 23, warn: false, warnPercent: 25 },
      cost: { available: true, sessionCost: 1.44, afterRolloverCost: 0.19, currentRequestCacheCost: 0.02, rolloverFixedCost: 0.0136, breakevenRequests: 1 },
      review: { rows: [{ windowNo: 3, at: '2026-12-22T01:00:00.000Z', trigger: 'pressure', shadowedEvents: 12, shadowedTokens: 800, readiness: { level: 'READY', score: 6, max: 7 }, recallCount: 2, windowCacheHitPercent: 76.9 }] },
      rollover: { count: 2, lastAt: null, lastTrigger: null },
      pruning: { enabled: false },
    },
  }
  const rows = exports.hudDetails(state)
  const find = (label) => rows.find((row) => row.label === label)?.value ?? ''
  assert.ok(find('窗口来源').includes('超窗后会话内实测校准'))
  assert.ok(find('退化守卫').includes('已提前触发线至 0.6'))
  assert.ok(find('上下文税').includes('23%'))
  assert.ok(find('费用估算').includes('会话累计 ¥1.44'))
  assert.ok(find('费用估算').includes('不是账单'))
  assert.ok(find('最近换窗复盘').includes('自动召回 2 个旧窗卡'))
  assert.ok(find('最近换窗复盘').includes('本窗缓存命中 76.9%'))

  const warnState = { ...state, hud: { ...state.hud, contextTax: { taxTokens: 30000, percent: 30, warn: true, warnPercent: 25 } } }
  const warning = exports.hudDetails(warnState).find((row) => row.label === '上下文税').value
  assert.ok(warning.includes('高于 25% 告警线'))
})
