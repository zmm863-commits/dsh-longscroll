import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveConfig, thresholdFor, estimateTokens, truncateToTokens, DEFAULT_THRESHOLD_RATIO, DEFAULT_PROVIDER_THRESHOLDS } from '../lib/config.js'

test('resolveConfig fills every default', () => {
  const cfg = resolveConfig(undefined)
  assert.equal(cfg.enabled, true)
  assert.equal(cfg.auto, true)
  assert.equal(cfg.thresholdRatio, DEFAULT_THRESHOLD_RATIO)
  assert.equal(cfg.minAddedTokens, 100000)
  assert.equal(cfg.fallbackBufferTokens, 8192)
  assert.equal(cfg.maxToolOutputTokens, 8192)
  assert.deepEqual(cfg.providerThresholds, { ...DEFAULT_PROVIDER_THRESHOLDS })
  assert.equal(cfg.autoContinue, true)
  assert.equal(cfg.continueOnTruncation, false)
  assert.equal(cfg.maxTruncatedContinues, 2)
  assert.equal(cfg.maxConsecutiveRecoveries, 2)
  assert.equal(cfg.requireNotes, false)
  assert.equal(cfg.inlineNotes, false)
  assert.deepEqual(cfg.routeThresholds, {})
  assert.equal(cfg.thresholdTokens, 0)
  assert.equal(cfg.notesDir, undefined)
  assert.equal(cfg.pruneToolResults, false)
  assert.equal(cfg.pruneToolResultMinChars, 12000)
  assert.equal(cfg.pruneToolResultKeepRecent, 3)
})

test('resolveConfig accepts every optional key', () => {
  const cfg = resolveConfig({
    enabled: false,
    auto: false,
    thresholdRatio: 0.6,
    minAddedTokens: 0,
    fallbackBufferTokens: 1024,
    maxToolOutputTokens: 512,
    notesDir: '/tmp/notes',
    providerThresholds: { acme: 0.5 },
    routeThresholds: { 'acme/model-x': 0.45 },
    thresholdTokens: 200000,
    autoContinue: false,
    continueOnTruncation: true,
    maxTruncatedContinues: 4,
    maxConsecutiveRecoveries: 5,
    retainRatio: 0.1,
    requireNotes: true,
    inlineNotes: true,
    pruneToolResults: true,
    pruneToolResultMinChars: 4096,
    pruneToolResultKeepRecent: 5,
  })
  assert.equal(cfg.enabled, false)
  assert.equal(cfg.auto, false)
  assert.equal(cfg.thresholdRatio, 0.6)
  assert.equal(cfg.minAddedTokens, 0)
  assert.equal(cfg.providerThresholds.acme, 0.5)
  assert.equal(cfg.routeThresholds['acme/model-x'], 0.45)
  assert.equal(cfg.thresholdTokens, 200000)
  assert.equal(cfg.continueOnTruncation, true)
  assert.equal(cfg.maxTruncatedContinues, 4)
  assert.equal(cfg.inlineNotes, true)
  assert.equal(cfg.retainRatio, 0.1)
  assert.equal(cfg.requireNotes, true)
  assert.equal(cfg.notesDir, '/tmp/notes')
  assert.equal(cfg.pruneToolResults, true)
  assert.equal(cfg.pruneToolResultMinChars, 4096)
  assert.equal(cfg.pruneToolResultKeepRecent, 5)
})

test('resolveConfig rejects malformed values by key name', () => {
  const cases = [
    [{ enabled: 'yes' }, /`enabled` must be a boolean/],
    [{ auto: 1 }, /`auto` must be a boolean/],
    [{ thresholdRatio: 1 }, /`thresholdRatio` must be a number in \(0, 1\)/],
    [{ thresholdRatio: 0 }, /`thresholdRatio`/],
    [{ minAddedTokens: 1.5 }, /`minAddedTokens` must be a non-negative integer/],
    [{ fallbackBufferTokens: 0 }, /`fallbackBufferTokens` must be a positive integer/],
    [{ maxToolOutputTokens: 100 }, /`maxToolOutputTokens` must be an integer >= 256/],
    [{ notesDir: '' }, /`notesDir` must be a non-empty string/],
    [{ retainRatio: 0.8, thresholdRatio: 0.75 }, /`retainRatio` .* must be less than `thresholdRatio`/],
    [{ autoContinue: 'x' }, /`autoContinue` must be a boolean/],
    [{ continueOnTruncation: 'x' }, /`continueOnTruncation` must be a boolean/],
    [{ maxTruncatedContinues: 6 }, /`maxTruncatedContinues` must be an integer in 0\.\.5/],
    [{ maxTruncatedContinues: -1 }, /`maxTruncatedContinues`/],
    [{ inlineNotes: 'x' }, /`inlineNotes` must be a boolean/],
    [{ maxConsecutiveRecoveries: 0 }, /`maxConsecutiveRecoveries` must be an integer in 1\.\.5/],
    [{ maxConsecutiveRecoveries: 6 }, /`maxConsecutiveRecoveries`/],
    [{ providerThresholds: [] }, /`providerThresholds` must be an object/],
    [{ providerThresholds: { x: 1.2 } }, /`providerThresholds\.x` must be a number in \(0, 1\)/],
    [{ retainRatio: 0.6, providerThresholds: { k: 0.5 } }, /`retainRatio` .* must be less than `providerThresholds\.k`/],
    [{ routeThresholds: [] }, /`routeThresholds` must be an object/],
    [{ routeThresholds: { noslash: 0.7 } }, /`routeThresholds` key "noslash" must be an exact "provider\/model" route/],
    [{ routeThresholds: { 'p/m': 1.2 } }, /`routeThresholds\.p\/m` must be a number in \(0, 1\)/],
    [{ retainRatio: 0.6, routeThresholds: { 'p/m': 0.5 } }, /`retainRatio` .* must be less than `routeThresholds\.p\/m`/],
    [{ thresholdTokens: -1 }, /`thresholdTokens` must be a non-negative integer/],
    [{ thresholdTokens: 100 }, /`thresholdTokens` must be 0 or an integer >= 256/],
    [{ requireNotes: 'yes' }, /`requireNotes` must be a boolean/],
    [{ pruneToolResults: 'x' }, /`pruneToolResults` must be a boolean/],
    [{ pruneToolResultMinChars: 100 }, /`pruneToolResultMinChars` must be an integer >= 512/],
    [{ pruneToolResultMinChars: 2.5 }, /`pruneToolResultMinChars`/],
    [{ pruneToolResultKeepRecent: -1 }, /`pruneToolResultKeepRecent` must be an integer in 0\.\.20/],
    [{ pruneToolResultKeepRecent: 21 }, /`pruneToolResultKeepRecent`/],
    [{ thresholdRation: 0.9 }, /unknown config key `thresholdRation`/],
    [{ notesDir: '/tmp/n', enabld: false }, /unknown config key `enabld`/],
  ]
  for (const [input, pattern] of cases) {
    assert.throws(() => resolveConfig(input), pattern, JSON.stringify(input))
  }
})

test('resolveConfig refuses non-object config and unknown keys', () => {
  assert.throws(() => resolveConfig([]), /plugin config must be a plain object/)
  assert.throws(() => resolveConfig('x'), /plugin config must be a plain object/)
})

test('thresholdFor prefers provider override', () => {
  const cfg = resolveConfig({ thresholdRatio: 0.7, providerThresholds: { kiro: 0.6 } })
  assert.equal(thresholdFor(cfg, 'kiro'), 0.6)
  assert.equal(thresholdFor(cfg, 'other'), 0.7)
  assert.equal(thresholdFor(cfg, undefined), 0.7)
})

test('thresholdFor prefers exact provider/model routes over provider and default; absolute cap is config data', () => {
  const cfg = resolveConfig({
    thresholdRatio: 0.7,
    providerThresholds: { kiro: 0.6 },
    routeThresholds: { 'kiro/model-a': 0.5, 'deepseek/deepseek-chat': 0.65 },
    thresholdTokens: 300000,
  })
  assert.equal(thresholdFor(cfg, 'kiro', 'model-a'), 0.5)
  assert.equal(thresholdFor(cfg, 'kiro', 'model-b'), 0.6)
  assert.equal(thresholdFor(cfg, 'deepseek', 'deepseek-chat'), 0.65)
  assert.equal(thresholdFor(cfg, 'deepseek', 'other'), 0.7)
  assert.equal(thresholdFor(cfg, undefined, undefined), 0.7)
  assert.equal(cfg.thresholdTokens, 300000)
})

test('estimateTokens is ceil(length / 4)', () => {
  assert.equal(estimateTokens(''), 0)
  assert.equal(estimateTokens('a'), 1)
  assert.equal(estimateTokens('abcd'), 1)
  assert.equal(estimateTokens('abcde'), 2)
})

test('truncateToTokens leaves short text intact and announces cuts', () => {
  assert.equal(truncateToTokens('hello', 10, 'x'), 'hello')
  const long = Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n')
  const out = truncateToTokens(long, 20, 'ctx_notes read')
  assert.ok(out.includes('[truncated: ctx_notes read exceeded the 20-token output budget'))
  assert.ok(out.length <= 20 * 4 + 120)
})

test('1.3.0 config keys: keepCurrentTurn, pinnedConstraints, maxNotesTokens', () => {
  const defaults = resolveConfig({})
  assert.equal(defaults.keepCurrentTurn, true)
  assert.deepEqual(defaults.pinnedConstraints, [])
  assert.equal(defaults.maxNotesTokens, 4000)

  const custom = resolveConfig({
    keepCurrentTurn: false,
    pinnedConstraints: ['  Never force-push to main  ', '必须先跑测试'],
    maxNotesTokens: 8000,
  })
  assert.equal(custom.keepCurrentTurn, false)
  assert.deepEqual(custom.pinnedConstraints, ['Never force-push to main', '必须先跑测试'])
  assert.equal(custom.maxNotesTokens, 8000)

  assert.throws(() => resolveConfig({ keepCurrentTurn: 'yes' }), /`keepCurrentTurn` must be a boolean/)
  assert.throws(() => resolveConfig({ pinnedConstraints: 'rule' }), /`pinnedConstraints` must be an array/)
  assert.throws(() => resolveConfig({ pinnedConstraints: [''] }), /`pinnedConstraints\[0\]` must be a non-empty string/)
  assert.throws(() => resolveConfig({ pinnedConstraints: ['x'.repeat(241)] }), /longer than 240 characters/)
  assert.throws(
    () => resolveConfig({ pinnedConstraints: Array.from({ length: 9 }, (_, i) => `rule ${i}`) }),
    /at most 8 rules, got 9/,
  )
  assert.throws(() => resolveConfig({ maxNotesTokens: 99 }), /`maxNotesTokens` must be an integer >= 100/)
  assert.throws(() => resolveConfig({ maxNotesTokens: 1000.5 }), /`maxNotesTokens` must be an integer >= 100/)
})

test('rolloverThresholdTokens reserves official-like headroom and honors absolute cap', async () => {
  const { rolloverThresholdTokens, rolloverHeadroomTokens, ROLLOVER_HEADROOM_TOKENS } = await import('../lib/config.js')
  assert.equal(ROLLOVER_HEADROOM_TOKENS, 65536)
  assert.equal(rolloverHeadroomTokens(1_000_000), 65536)
  assert.equal(rolloverHeadroomTokens(100_000), 10000)
  assert.equal(rolloverHeadroomTokens(10_000), 1000)
  assert.equal(rolloverThresholdTokens({ contextWindow: 1_000_000, usableWindow: 616_000, ratio: 0.75, fallbackBufferTokens: 8192 }), 542272)
  assert.ok(542272 < 550464, 'must not exceed official headroom-limited threshold')
  assert.ok(542272 < 584368, 'the 584k session must be above the new trigger line')
  assert.equal(rolloverThresholdTokens({ contextWindow: 1_048_576, usableWindow: 792_576, ratio: 0.75, fallbackBufferTokens: 8192 }), 792576 - 8192 - 65536)
  assert.equal(rolloverThresholdTokens({ contextWindow: 10_000, usableWindow: 9900, ratio: 0.75, fallbackBufferTokens: 8192 }), 708)
  assert.equal(rolloverThresholdTokens({ contextWindow: 1_000_000, usableWindow: 616_000, ratio: 0.75, fallbackBufferTokens: 8192, thresholdTokens: 300000 }), 300000)
  assert.equal(rolloverThresholdTokens({}), 0)
})
