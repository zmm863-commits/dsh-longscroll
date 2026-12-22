import test from 'node:test'
import assert from 'node:assert/strict'
import { BRIEFING, HANDOFF_CHECKLIST, HANDOFF_CONTENT_ITEMS, TIERS, attachReminder, graceNudge, tierNudge, wallNudge } from '../lib/reminder.js'

test('nudge texts carry the plugin tag and the key numbers', () => {
  assert.ok(BRIEFING.includes('[dsh-longscroll]'))
  assert.ok(BRIEFING.includes('ctx_notes'))
  assert.ok(tierNudge(0.3, '25%').includes('reached 25% (30% used)'))
  assert.ok(graceNudge(123).includes('LOW CONTEXT (123 tokens remaining)'))
  assert.ok(wallNudge(5000, 4000).includes('measured 5000 tokens exceed the 4000-token ceiling'))
  assert.deepEqual(TIERS.map((t) => t.label), ['25%', '50%', '75%'])
})

function setup(overrides = {}) {
  const handlers = {}
  const ctx = { on(event, fn) { handlers[event] = fn } }
  const observations = []
  const deps = {
    fallbackBufferTokens: 8192,
    thresholdRatio: 0.75,
    thresholdFor: () => 0.75,
    getWindowGeneration: () => 0,
    getBudget: async () => ({ totalTokens: 1000, contextWindow: 100000, remaining: 99000, usableWindow: 90000 }),
    onObservation: (o) => observations.push(o),
    logger: { info() {}, warn() {} },
    pluginName: 'dsh-longscroll',
    ...overrides,
  }
  attachReminder(ctx, deps)
  const session = { id: 'session-1' }
  const run = async (assembled = { system: 'BASE' }) => {
    const handler = handlers['system-prompt/assemble']
    return handler({ agent: { session } }, async () => assembled)
  }
  return { run, observations, session }
}

test('attachReminder briefs once per session and appends to system', async () => {
  const { run, observations } = setup()
  const first = await run()
  assert.ok(first.system.startsWith('BASE\n\n[dsh-longscroll] This session runs'))
  assert.equal(observations.filter((o) => o.kind === 'briefed').length, 1)
  const second = await run()
  assert.equal(second.system, 'BASE')
})

test('attachReminder emits each tier once and falls back to developer', async () => {
  let budget = { totalTokens: 30000, contextWindow: 100000, remaining: 70000, usableWindow: 90000 }
  const { run } = setup({ getBudget: async () => budget })
  const t1 = await run()
  assert.ok(t1.system.includes('reached 25%'))
  const t2 = await run()
  assert.ok(!t2.system.includes('reached 25%'))
  budget = { totalTokens: 60000, contextWindow: 100000, remaining: 40000, usableWindow: 90000 }
  const t3 = await run({ developer: 'DEV' })
  assert.ok(t3.developer.includes('reached 50%'))
  assert.ok(!t3.developer.includes('reached 25%'))
  assert.ok(!t3.developer.includes('reached 75%'))
})

test('attachReminder sends grace nudge once per window generation', async () => {
  let generation = 0
  const budget = { totalTokens: 80000, contextWindow: 100000, remaining: 20000, usableWindow: 90000 }
  const { run, observations } = setup({ getBudget: async () => budget, getWindowGeneration: () => generation })
  const first = await run()
  assert.ok(first.system.includes('LOW CONTEXT (20000 tokens remaining; window 100000)'))
  const again = await run()
  assert.ok(!again.system.includes('LOW CONTEXT'))
  assert.equal(observations.filter((o) => o.kind === 'grace').length, 1)
  generation = 1
  const afterRollover = await run()
  assert.ok(afterRollover.system.includes('LOW CONTEXT'))
})

test('attachReminder sends a wall nudge when the usable ceiling is crossed', async () => {
  const budget = { totalTokens: 95000, contextWindow: 100000, remaining: 5000, usableWindow: 90000 }
  const { run, observations } = setup({ getBudget: async () => budget })
  const out = await run()
  assert.ok(out.system.includes('The window is full'))
  assert.ok(out.system.includes('new_context'))
  assert.equal(observations.filter((o) => o.kind === 'wall').length, 1)
  const second = await run()
  assert.ok(!second.system.includes('The window is full'))
})

test('attachReminder degrades safely on no budget and thrown passes', async () => {
  const noBudget = setup({ getBudget: async () => ({ contextWindow: 0, remaining: 0, totalTokens: 0 }) })
  const out = await noBudget.run()
  assert.deepEqual(out, { system: 'BASE' })
  assert.equal(noBudget.observations.filter((o) => o.kind === 'no-budget').length, 1)
  await noBudget.run()
  assert.equal(noBudget.observations.filter((o) => o.kind === 'no-budget').length, 1)

  const failing = setup({ getBudget: async () => { throw new Error('meter down') } })
  const out2 = await failing.run()
  assert.deepEqual(out2, { system: 'BASE' })
  assert.ok(failing.observations.some((o) => o.kind === 'pass-failed' && o.reason.includes('meter down')))
})

test('attachReminder tolerates a generation probe failure without losing the briefing', async () => {
  const budget = { totalTokens: 80000, contextWindow: 100000, remaining: 20000, usableWindow: 90000 }
  const { run } = setup({ getBudget: async () => budget, getWindowGeneration: () => { throw new Error('no events') } })
  const out = await run()
  assert.ok(out.system.includes('reached 50%'))
  assert.ok(out.system.includes('LOW CONTEXT'))
})

test('attachReminder passes provider/model to thresholdFor and honors thresholdTokens caps', async () => {
  const seen = []
  const budget = { totalTokens: 60_000, contextWindow: 100_000, remaining: 40_000, usableWindow: 100_000, provider: 'p', model: 'm' }
  const { run, observations } = setup({
    thresholdRatio: 0.9,
    thresholdFor: (provider, model) => {
      seen.push([provider, model])
      return 0.9
    },
    thresholdTokens: 50_000,
    getBudget: async () => budget,
  })
  const out = await run()
  assert.deepEqual(seen.at(-1), ['p', 'm'])
  assert.ok(out.system.includes('LOW CONTEXT'))
  assert.equal(observations.filter((o) => o.kind === 'grace').length, 1)
})

test('reminder nudges spell out concrete handoff content and current budget numbers', () => {
  assert.ok(BRIEFING.includes('mechanical recap'))
  assert.ok(HANDOFF_CONTENT_ITEMS.length >= 6)
  assert.ok(HANDOFF_CHECKLIST.includes('Goal and what the user is trying to achieve'))
  assert.ok(HANDOFF_CHECKLIST.includes('Next steps'))
  assert.ok(HANDOFF_CHECKLIST.includes('Where details live'))
  assert.ok(HANDOFF_CHECKLIST.includes('Open questions and risks'))

  const tier = tierNudge(0.6, '50%', { remaining: 40000, contextWindow: 100000 })
  assert.ok(tier.includes('reached 50% (60% used; 40000 tokens remaining / window 100000)'))
  assert.ok(tier.includes(HANDOFF_CHECKLIST))
  assert.ok(tier.includes('mechanical recap'))
  assert.ok(tier.includes('latest user request and last reply'))

  const grace = graceNudge(20000, { contextWindow: 100000 })
  assert.ok(grace.includes('LOW CONTEXT (20000 tokens remaining; window 100000)'))
  assert.ok(grace.includes(HANDOFF_CHECKLIST))
  assert.ok(grace.includes('latest user request and last assistant reply'))

  const wall = wallNudge(5000, 4000)
  assert.ok(wall.includes('put it into ctx_notes (current status, key decisions, next step)'))
})

test('attachReminder embeds the concrete checklist and budget numbers in real passes', async () => {
  let budget = { totalTokens: 30000, contextWindow: 100000, remaining: 70000, usableWindow: 90000 }
  const { run } = setup({ getBudget: async () => budget })
  const first = await run()
  assert.ok(first.system.includes('reached 25% (30% used; 70000 tokens remaining / window 100000)'))
  assert.ok(first.system.includes(HANDOFF_CHECKLIST))
  budget = { totalTokens: 80000, contextWindow: 100000, remaining: 20000, usableWindow: 90000 }
  const grace = await run()
  assert.ok(grace.system.includes('LOW CONTEXT (20000 tokens remaining; window 100000)'))
  assert.ok(grace.system.includes('Write concrete handoff content into ctx_notes NOW'))
})

test('attachReminder injects into the DSH 0.3 sections shape when system/developer are absent', async () => {
  const { run } = setup()
  const base = { sections: [{ name: 'base', order: 0, text: 'BASE' }], contexts: [], variables: {} }
  const first = await run(base)
  assert.ok(Array.isArray(first.sections))
  const section = first.sections.find((item) => item.name === 'longscroll-reminder')
  assert.ok(section)
  assert.equal(section.interpolate, false)
  assert.ok(section.order > 0)
  assert.ok(section.text.includes('[dsh-longscroll] This session runs'))
  assert.equal(first.sections[0].text, 'BASE')
  // Same session second call: briefing is not duplicated; base remains unchanged.
  const second = await run(base)
  assert.equal(second.sections.find((item) => item.name === 'longscroll-reminder'), undefined)
})
