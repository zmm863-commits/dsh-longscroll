import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, inject, name } from '../lib/engine.js'

function makeEngineCtx({ slotTaken = false } = {}) {
  const logs = []
  const listeners = new Map()
  const provided = new Map()
  const effects = []
  if (slotTaken)
    provided.set('compaction', { existing: true })
  const logger = {
    info: (m) => logs.push(['info', m]),
    warn: (m) => logs.push(['warn', m]),
    error: (m) => logs.push(['error', m]),
    debug: (m) => logs.push(['debug', m]),
  }
  const ctx = {
    logs,
    listeners,
    provided,
    effects,
    logger,
    tokenMeter: { measure: () => ({ totalTokens: 0, baseline: { kind: 'estimated' }, nodes: [] }) },
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: 100000 } }) },
    sessionProjections: { register: async () => ({ stateOf: () => null }) },
    reflect: {
      provide(service, instance) {
        if (provided.has(service))
          throw new Error(`service "${service}" has been registered at <existing>`)
        provided.set(service, instance)
      },
    },
    on(event, listener) {
      const bucket = listeners.get(event) ?? []
      bucket.push(listener)
      listeners.set(event, bucket)
      return () => {}
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function')
        effects.push(dispose)
      return () => {}
    },
    get: () => undefined,
    isolate: () => ctx,
  }
  return ctx
}

test('engine-only entry declares the minimal injection set and exports a distinct name', () => {
  assert.equal(name, 'dsh-longscroll-engine')
  assert.deepEqual(inject, ['llm', 'tokenMeter', 'sessions', 'sessionProjections'])
})

test('engine-only entry provides the compaction service without registering automatic listeners', () => {
  const ctx = makeEngineCtx()
  apply(ctx, {})
  assert.ok(ctx.provided.has('compaction'))
  assert.ok(ctx.provided.get('compaction') instanceof Object)
  assert.equal(ctx.listeners.get('agent/pre-step')?.length ?? 0, 0)
  assert.equal(ctx.listeners.get('agent/request-error')?.length ?? 0, 0)
  assert.ok(ctx.logs.some(([, m]) => m.includes('preset-scoped compaction backend ready')))
  assert.equal(ctx.effects.length, 1)
})

test('engine-only entry honours enabled=false', () => {
  const ctx = makeEngineCtx()
  apply(ctx, { enabled: false })
  assert.equal(ctx.provided.has('compaction'), false)
  assert.ok(ctx.logs.some(([, m]) => m.includes('disabled by configuration')))
})

test('engine-only entry yields quietly when the compaction slot is already held', () => {
  const ctx = makeEngineCtx({ slotTaken: true })
  assert.doesNotThrow(() => apply(ctx, {}))
  assert.ok(ctx.logs.some(([, m]) => m.includes('already held — backend skipped')))
})

test('engine-only entry accepts a threshold below the base default retainRatio', () => {
  const ctx = makeEngineCtx()
  assert.doesNotThrow(() => apply(ctx, { thresholdRatio: 0.05 }))
  assert.ok(ctx.provided.has('compaction'))
})

test('engine-only entry rejects invalid configuration loudly', () => {
  const ctx = makeEngineCtx()
  assert.throws(() => apply(ctx, { thresholdRatio: 2 }), /thresholdRatio/)
  assert.equal(ctx.provided.has('compaction'), false)
})
