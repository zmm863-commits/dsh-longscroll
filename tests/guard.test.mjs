import test from 'node:test'
import assert from 'node:assert/strict'
import { computeDegradationGuard, countCompletedTurns, guardLine } from '../lib/guard.js'

function assistant(lines) {
  return { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: lines.join('\n') }] } } }
}
function turns(count) {
  return Array.from({ length: count }, () => ({ type: 'turn/end', data: {} }))
}
function repeatedEvents(turnCount = 16) {
  return [
    ...turns(turnCount),
    ...Array.from({ length: 4 }, () => assistant(['同一句反复出现', '另一句同样内容', '第三句也一样'])),
  ]
}

const baseCfg = {
  degradationGuard: true,
  degradationTriggerRatio: 0.6,
  degradationMinTurns: 15,
  degradationUsageFloor: 0.5,
  thresholdRatio: 0.75,
}

test('countCompletedTurns counts turn/end events only', () => {
  assert.equal(countCompletedTurns(turns(3)), 3)
  assert.equal(countCompletedTurns([{ type: 'turn/start' }, { type: 'turn/end' }]), 1)
  assert.equal(countCompletedTurns(null), 0)
})

test('degradation guard lowers the effective ratio only when enabled, mature, used enough and likely', () => {
  const events = repeatedEvents(16)
  const active = computeDegradationGuard({ events, cfg: baseCfg, usedTokens: 7000, contextWindow: 10000, ratio: 0.75 })
  assert.equal(active.enabled, true)
  assert.equal(active.level, 'likely')
  assert.equal(active.turns, 16)
  assert.equal(active.active, true)
  assert.equal(active.effectiveRatio, 0.6)
  assert.equal(active.normalRatio, 0.75)
  assert.equal(active.reason, 'active')

  // Disabled by config.
  const off = computeDegradationGuard({ events, cfg: { ...baseCfg, degradationGuard: false }, usedTokens: 7000, contextWindow: 10000, ratio: 0.75 })
  assert.equal(off.enabled, false)
  assert.equal(off.active, false)
  assert.equal(off.level, 'none')
  assert.equal(off.effectiveRatio, 0.75)
  assert.ok(guardLine(off).includes('退化守卫: 关'))

  // Immature session.
  const immature = computeDegradationGuard({ events: repeatedEvents(5), cfg: baseCfg, usedTokens: 7000, contextWindow: 10000, ratio: 0.75 })
  assert.equal(immature.level, 'likely')
  assert.equal(immature.active, false)
  assert.equal(immature.effectiveRatio, 0.75)
  assert.ok(immature.reason.startsWith('immature'))

  // Below usage floor.
  const low = computeDegradationGuard({ events, cfg: baseCfg, usedTokens: 4000, contextWindow: 10000, ratio: 0.75 })
  assert.equal(low.active, false)
  assert.ok(low.reason.startsWith('below-floor'))

  // No repetition.
  const calm = computeDegradationGuard({ events: [...turns(16), assistant(['unique line one', 'unique two'])], cfg: baseCfg, usedTokens: 7000, contextWindow: 10000, ratio: 0.75 })
  assert.equal(calm.active, false)
  assert.ok(calm.reason.startsWith('degeneration:'))
  assert.equal(calm.effectiveRatio, 0.75)
})

test('guard never raises the threshold above the normal ratio', () => {
  const events = repeatedEvents(20)
  const result = computeDegradationGuard({ events, cfg: { ...baseCfg, degradationTriggerRatio: 0.9 }, usedTokens: 8000, contextWindow: 10000, ratio: 0.6 })
  assert.equal(result.active, true)
  assert.equal(result.effectiveRatio, 0.6)
})

test('guardLine renders active and inactive states without leaking message text', () => {
  const events = repeatedEvents(16)
  const active = computeDegradationGuard({ events, cfg: baseCfg, usedTokens: 7000, contextWindow: 10000, ratio: 0.75 })
  const line = guardLine(active)
  assert.ok(line.includes('已提前触发线至 0.6'))
  assert.ok(line.includes('16/15 轮'))
  assert.ok(!line.includes('同一句'))
  const off = computeDegradationGuard({ events, cfg: { ...baseCfg, degradationGuard: false }, usedTokens: 7000, contextWindow: 10000 })
  assert.ok(guardLine(off).includes('关'))
})
