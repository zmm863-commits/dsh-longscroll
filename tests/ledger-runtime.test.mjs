import test from 'node:test'
import assert from 'node:assert/strict'
import { buildRolloverLedgerEntry } from '../lib/ledger.js'
import { __resetRuntimeBridgeForTests, emitRuntime, runtimeBridge, subscribeRuntime } from '../lib/runtime.js'

test('buildRolloverLedgerEntry normalizes a rollover record', () => {
  const at = new Date(Date.UTC(2026, 11, 16, 0, 0, 0))
  const entry = buildRolloverLedgerEntry({
    trigger: 'pressure',
    generation: 2,
    sessionId: 'session-abc',
    shadowedEvents: 9,
    shadowedTokens: 4321,
  }, at)
  assert.deepEqual(entry, {
    kind: 'rollover',
    ts: '2026-12-16T00:00:00.000Z',
    trigger: 'pressure',
    sessionId: 'session-abc',
    windowNo: 4,
    shadowedEvents: 9,
    shadowedTokens: 4321,
  })
})

test('buildRolloverLedgerEntry prefers an explicit windowNo and nulls unknown fields', () => {
  const entry = buildRolloverLedgerEntry({ windowNo: 7 }, new Date(0))
  assert.equal(entry.windowNo, 7)
  assert.equal(entry.trigger, 'unknown')
  assert.equal(entry.sessionId, null)
  assert.equal(entry.shadowedEvents, null)
  assert.equal(entry.shadowedTokens, null)
  const empty = buildRolloverLedgerEntry(null, new Date(0))
  assert.equal(empty.windowNo, null)
  assert.equal(empty.kind, 'rollover')
})

test('runtime bridge fans out to subscribers, isolates throwing listeners, and unsubscribes cleanly', () => {
  __resetRuntimeBridgeForTests()
  const seen = []
  const first = (event) => seen.push(['first', event.kind])
  const bad = () => { throw new Error('listener exploded') }
  const second = (event) => seen.push(['second', event.kind])
  const offFirst = subscribeRuntime(first)
  const offBad = subscribeRuntime(bad)
  const offSecond = subscribeRuntime(second)
  emitRuntime({ kind: 'rollover', info: { trigger: 'manual' } })
  assert.deepEqual(seen, [['first', 'rollover'], ['second', 'rollover']])
  offFirst()
  offBad()
  emitRuntime({ kind: 'rollover-refused' })
  assert.deepEqual(seen, [['first', 'rollover'], ['second', 'rollover'], ['second', 'rollover-refused']])
  offSecond()
  emitRuntime({ kind: 'after-unsubscribe' })
  assert.equal(seen.length, 3)
  assert.equal(runtimeBridge().listeners.size, 0)
  __resetRuntimeBridgeForTests()
})

test('runtime bridge is shared through a global symbol and emit with no listeners is a no-op', () => {
  __resetRuntimeBridgeForTests()
  assert.equal(typeof Symbol.for('dsh-longscroll.runtime.v1'), 'symbol')
  assert.doesNotThrow(() => emitRuntime({ kind: 'orphan' }))
  const a = runtimeBridge()
  const b = runtimeBridge()
  assert.equal(a, b)
  __resetRuntimeBridgeForTests()
})
