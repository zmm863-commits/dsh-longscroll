import test from 'node:test'
import assert from 'node:assert/strict'
import {
  computeCostView,
  costDetailLines,
  costSummaryLine,
  formatCost,
  resolveCostRates,
  ROLLOVER_ANCHOR_ESTIMATE_TOKENS,
} from '../lib/cost.js'

test('resolveCostRates applies defaults and overrides', () => {
  assert.deepEqual(resolveCostRates({}), { cacheReadPerM: 0.04, cacheMissPerM: 2, outputPerM: 8 })
  assert.deepEqual(resolveCostRates({ costCacheReadPerM: 0.1, costCacheMissPerM: 3, costOutputPerM: 10 }), { cacheReadPerM: 0.1, cacheMissPerM: 3, outputPerM: 10 })
  assert.deepEqual(resolveCostRates({ costCacheReadPerM: -1, costCacheMissPerM: NaN, costOutputPerM: Infinity }), { cacheReadPerM: 0, cacheMissPerM: 0, outputPerM: 0 })
})

test('computeCostView estimates session / after-rollover / per-request / break-even costs', () => {
  const rates = { costCacheReadPerM: 0.04, costCacheMissPerM: 2, costOutputPerM: 8 }
  const usage = { cacheReadTokens: 1_000_000, cacheWriteTokens: 100_000, uncachedInputTokens: 400_000, outputTokens: 50_000 }
  const after = { cacheReadTokens: 250_000, cacheWriteTokens: 50_000, uncachedInputTokens: 0, outputTokens: 10_000 }
  const view = computeCostView({
    usage,
    afterRollover: after,
    breakdown: { systemTokens: 2000, toolsTokens: 3000, messageTokens: 5000, totalTokens: 10000 },
    usedTokens: 500_000,
    contextWindow: 1_000_000,
    rates,
  })
  assert.equal(view.available, true)
  // session: 1M*0.04/1M + 0.5M*2/1M + 50k*8/1M = 0.04 + 1 + 0.4
  assert.ok(Math.abs(view.sessionCost - 1.44) < 1e-9)
  // after: 250k*.04/1M + 50k*2/1M + 10k*8/1M = 0.01 + 0.1 + 0.08
  assert.ok(Math.abs(view.afterRolloverCost - 0.19) < 1e-9)
  assert.ok(Math.abs(view.currentRequestCacheCost - 0.02) < 1e-9)
  assert.ok(Math.abs(view.currentRequestMissCost - 1) < 1e-9)
  assert.equal(view.fixedPrefixTokens, 5000)
  assert.equal(view.rereadTokens, 5000 + ROLLOVER_ANCHOR_ESTIMATE_TOKENS)
  assert.ok(Math.abs(view.rolloverFixedCost - ((5000 + ROLLOVER_ANCHOR_ESTIMATE_TOKENS) * 2 / 1e6)) < 1e-9)
  assert.equal(view.breakevenRequests, Math.ceil(view.rolloverFixedCost / view.currentRequestCacheCost))
  assert.ok(view.breakevenRequests >= 1)
  assert.equal(view.sessionUsage.cacheHitPercent, 66.7)
})

test('computeCostView degrades to null or safe values on empty/odd inputs', () => {
  assert.equal(computeCostView({}), null)
  assert.equal(computeCostView({ usage: null, breakdown: null, usedTokens: 0 }), null)
  const partial = computeCostView({ usedTokens: 1000, contextWindow: 10000, rates: { costCacheReadPerM: 0, costCacheMissPerM: 2, costOutputPerM: 8 } })
  assert.equal(partial.available, true)
  assert.equal(partial.sessionCost, null)
  assert.equal(partial.currentRequestCacheCost, 0)
  assert.equal(partial.breakevenRequests, null)
  // negative/garbage values never produce negative cost
  const messy = computeCostView({ usage: { cacheReadTokens: -5, cacheWriteTokens: 'x', outputTokens: 10 }, usedTokens: -10, contextWindow: 1000 })
  assert.ok(messy.sessionCost >= 0)
})

test('formatCost and line renderers match the estimate wording', () => {
  assert.equal(formatCost(0), '¥0')
  assert.equal(formatCost(0.0032), '¥0.0032')
  assert.equal(formatCost(0.123), '¥0.12')
  assert.equal(formatCost(NaN), '—')
  const view = computeCostView({
    usage: { cacheReadTokens: 1_000_000, cacheWriteTokens: 0, uncachedInputTokens: 100_000, outputTokens: 10_000 },
    usedTokens: 200_000,
    contextWindow: 1_000_000,
    breakdown: { systemTokens: 1000, toolsTokens: 1000, messageTokens: 2000, totalTokens: 4000 },
    rates: { costCacheReadPerM: 0.04, costCacheMissPerM: 2, costOutputPerM: 8 },
  })
  const line = costSummaryLine(view)
  assert.ok(line.includes('会话累计'))
  assert.ok(line.includes('当前每请求缓存约'))
  assert.ok(line.includes('回本'))
  assert.ok(line.includes('不是账单'))
  const lines = costDetailLines(view)
  assert.ok(lines.some((l) => l.includes('费用估算（本地参考价，不是账单）')))
  assert.ok(lines.some((l) => l.includes('单价（元/百万 token）')))
  assert.equal(costSummaryLine(null), '')
  assert.deepEqual(costDetailLines(null), [])
})
