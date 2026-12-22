import test from 'node:test'
import assert from 'node:assert/strict'
import { HANDOVER_ROUTE, SESSION_LEDGER_LIMIT, framedCheckpointTokenEstimate, mergeSessionLedger, registerHandoffRoute, windowAvailability } from '../lib/state.js'

test('mergeSessionLedger moves the newest session last and bounds the ledger', () => {
  let ledger = {}
  for (let i = 0; i < SESSION_LEDGER_LIMIT + 3; i += 1) ledger = mergeSessionLedger(ledger, `s${i}`, { at: `t${i}` })
  const keys = Object.keys(ledger)
  assert.equal(keys.length, SESSION_LEDGER_LIMIT)
  assert.equal(keys.at(-1), `s${SESSION_LEDGER_LIMIT + 2}`)
  assert.equal(keys.includes('s0'), false)

  ledger = mergeSessionLedger({ a: { x: 1, y: 2 } }, 'a', { y: 3 })
  assert.deepEqual(ledger, { a: { x: 1, y: 3 } })
  assert.deepEqual(Object.keys(mergeSessionLedger({ a: {}, b: {} }, 'a', { c: 1 })), ['b', 'a'])
})

test('framedCheckpointTokenEstimate uses the estimator and adds a safety margin', () => {
  let seen = null
  const estimate = (message) => {
    seen = message
    return 100
  }
  assert.equal(framedCheckpointTokenEstimate(estimate), 148)
  assert.equal(seen.role, 'user')
  assert.equal(seen.content.length, 3)
  assert.ok(seen.content[1].text.includes('[longscroll rollover] Context window #100 opened.'))
  const fallback = framedCheckpointTokenEstimate()
  assert.ok(fallback > 48)
  assert.equal(framedCheckpointTokenEstimate(() => { throw new Error('meter down') }), fallback)
})

test('windowAvailability falls back to the text heuristic without priced nodes', () => {
  const events = [
    { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: 'hello' }] } },
    { seq: 2, type: 'compaction/summary', data: { summary: 'x', shadowedSeqs: [] } },
  ]
  assert.deepEqual(windowAvailability(events, null), { windowNo: 2, archivable: true })
  const onlySummary = [{ seq: 2, type: 'compaction/summary', data: { summary: 'x', shadowedSeqs: [] } }]
  assert.deepEqual(windowAvailability(onlySummary, []), { windowNo: 2, archivable: false })
})

test('windowAvailability compares priced surface mass against the framed checkpoint', () => {
  const events = [
    { seq: 1, type: 'system/message' },
    { seq: 2, type: 'user/message' },
    { seq: 3, type: 'assistant/message' },
    { seq: 4, type: 'user/message' },
  ]
  const priced = [
    { seq: 1, tokens: 500 },
    { seq: 2, tokens: 200 },
    { seq: 3, tokens: 300 },
    { seq: 4, tokens: 900 },
  ]
  // Keep-last semantics: the newest node (900) is never shadowed.
  assert.deepEqual(windowAvailability(events, priced, 400), { windowNo: 1, archivable: true })
  assert.deepEqual(windowAvailability(events, priced, 600), { windowNo: 1, archivable: false })
  // Too little surface after the head is empty.
  assert.deepEqual(windowAvailability(events.slice(0, 2), priced.slice(0, 2), 1), { windowNo: 1, archivable: false })
})

test('state route attaches HUD when getHud succeeds and silently omits it on failure', async () => {
  const { registerStateRoute } = await import('../lib/state.js')
  const events = [
    { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: 'hello' }] } },
    { seq: 2, type: 'user/message', data: { content: [{ type: 'text', text: 'world' }] } },
  ]
  const agent = { session: { id: 's-hud', snapshotEvents: () => events } }
  const makeCtx = (routes) => ({
    webServer: { register: (route) => { routes.push(route); return () => {} } },
    agents: { get: (id) => (id === 's-hud' ? agent : undefined) },
    tokenMeter: { measure: () => ({ totalTokens: 1000, nodes: [] }), estimateMessage: () => 10 },
    effect: (fn) => { fn(); return () => {} },
    logger: { info() {}, warn() {} },
  })
  const call = async (route) => {
    let status = 0
    let raw = ''
    await route.handler({ method: 'GET', url: '/dsh-longscroll/state?sessionId=s-hud' }, {
      writeHead(code) { status = code },
      end(body) { raw = body },
    })
    return { status, body: JSON.parse(raw) }
  }
  const routes = []
  registerStateRoute(makeCtx(routes), {
    engineMounted: true, logger: { info() {}, warn() {} },
    getHud: async () => ({ version: '1.7.0', band: 'quiet', percentUsed: 12 }),
  })
  const withHud = await call(routes[0])
  assert.equal(withHud.status, 200)
  assert.equal(withHud.body.ok, true)
  assert.equal(withHud.body.engineMounted, true)
  assert.equal(withHud.body.hud.version, '1.7.0')
  assert.equal(withHud.body.hud.band, 'quiet')
  assert.equal(typeof withHud.body.archivable, 'boolean')

  const routes2 = []
  registerStateRoute(makeCtx(routes2), {
    engineMounted: true, logger: { info() {}, warn() {} },
    getHud: async () => { throw new Error('budget down') },
  })
  const withoutHud = await call(routes2[0])
  assert.equal(withoutHud.status, 200)
  assert.equal(withoutHud.body.ok, true)
  assert.equal('hud' in withoutHud.body, false)
  assert.equal(typeof withoutHud.body.archivable, 'boolean')
})

test('handoff route serves a read-only pack, rejects cross-site/malformed requests and contains failures', async () => {
  const routes = []
  const agent = { session: { id: 's-one' } }
  const ctx = {
    webServer: { register: (route) => { routes.push(route); return () => {} } },
    agents: { get: (id) => (id === 's-one' ? agent : undefined) },
    effect: (fn) => { fn(); return () => {} },
  }
  let built = 0
  let throwNext = false
  const deps = {
    logger: { info() {}, warn() {} },
    getHandoverPack: async (subject) => {
      built += 1
      if (throwNext) throw new Error('notes unreadable')
      return { markdown: '# pack for ' + subject.session.id, generatedAt: '2026-12-21T00:00:00.000Z', readiness: { level: 'READY' } }
    },
  }
  registerHandoffRoute(ctx, deps)
  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, HANDOVER_ROUTE)
  assert.equal(routes[0].kind, 'exact')
  const call = async (opts = {}) => {
    const { method = 'GET', url = '/dsh-longscroll/handoff?sessionId=s-one', headers = {} } = opts
    let status = 0
    let raw = ''
    await routes[0].handler({ method, url, headers }, { writeHead(code) { status = code }, end(body) { raw = body } })
    return { status, body: JSON.parse(raw) }
  }
  const ok = await call()
  assert.equal(ok.status, 200)
  assert.equal(ok.body.ok, true)
  assert.equal(ok.body.markdown, '# pack for s-one')
  assert.equal(ok.body.chars, 16)
  assert.equal(ok.body.readiness, 'READY')
  assert.equal(built, 1)
  // Same-origin browser fetch headers pass; cross-site, cross-origin and unsupported methods do not.
  assert.equal((await call({ headers: { 'sec-fetch-site': 'same-origin', origin: 'http://127.0.0.1:3080', host: '127.0.0.1:3080' } })).status, 200)
  assert.equal((await call({ headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  assert.equal((await call({ headers: { 'sec-fetch-site': 'same-site' } })).status, 403)
  assert.equal((await call({ headers: { origin: 'http://evil.example' } })).status, 403)
  assert.equal((await call({ headers: { origin: 'not a url' } })).status, 403)
  assert.equal((await call({ method: 'POST' })).status, 405)
  assert.equal((await call({ url: '/dsh-longscroll/handoff' })).status, 400)
  assert.equal((await call({ url: '/dsh-longscroll/handoff?sessionId=nope' })).status, 404)
  assert.equal(built, 2, 'rejected requests never invoke the builder')
  throwNext = true
  const failed = await call()
  assert.equal(failed.status, 500)
  assert.equal(failed.body.reason, 'handover-failed')
  assert.equal((await call({ url: '/dsh-longscroll/handoff?sessionId=nope' })).status, 404)

  const disabledRoutes = []
  registerHandoffRoute({
    webServer: { register: (route) => { disabledRoutes.push(route); return () => {} } },
    agents: ctx.agents,
    effect: (fn) => { fn(); return () => {} },
  }, { ...deps, disabled: true })
  let status = 0
  let raw = ''
  await disabledRoutes[0].handler({ method: 'GET', url: '/dsh-longscroll/handoff?sessionId=s-one', headers: {} }, {
    writeHead(code) { status = code }, end(body) { raw = body },
  })
  assert.equal(status, 200)
  assert.equal(JSON.parse(raw).reason, 'disabled')
})
