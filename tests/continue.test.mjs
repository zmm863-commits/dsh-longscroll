import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CONTINUATION_SOURCE_KIND,
  ContinuationWatch,
  buildContinuationMessage,
  isDegenerateTurnEnd,
  recoveryPrompt,
  summarizeAssistantContent,
} from '../lib/continue.js'

test('summarizeAssistantContent classifies text and tool calls', () => {
  assert.deepEqual(summarizeAssistantContent(undefined), { hasText: false, hasToolCall: false })
  assert.deepEqual(summarizeAssistantContent([{ type: 'text', text: '  ' }, { type: 'reasoning', text: 'why' }]), { hasText: false, hasToolCall: false })
  assert.deepEqual(summarizeAssistantContent([{ type: 'text', text: 'visible' }]), { hasText: true, hasToolCall: false })
  assert.deepEqual(summarizeAssistantContent([{ type: 'tool-call', id: 'x' }]), { hasText: false, hasToolCall: true })
})

test('isDegenerateTurnEnd only matches max-tokens with no visible output', () => {
  const event = { type: 'turn/end', data: { reason: { kind: 'max-tokens' } } }
  assert.equal(isDegenerateTurnEnd(event, null), false)
  assert.equal(isDegenerateTurnEnd(event, { hasText: false, hasToolCall: false }), true)
  assert.equal(isDegenerateTurnEnd(event, { hasText: true, hasToolCall: false }), false)
  assert.equal(isDegenerateTurnEnd(event, { hasText: false, hasToolCall: true }), false)
  assert.equal(isDegenerateTurnEnd({ type: 'turn/end', data: { reason: { kind: 'completed' } } }, { hasText: false, hasToolCall: false }), false)
  assert.equal(isDegenerateTurnEnd({ type: 'assistant/message' }, { hasText: false, hasToolCall: false }), false)
})

test('recovery prompt and message keep the producer-owned source kind', () => {
  assert.ok(recoveryPrompt().includes('[长卷 续跑]'))
  assert.ok(recoveryPrompt({ rollover: 3 }).includes('已机械换窗 #3'))
  const msg = buildContinuationMessage(recoveryPrompt())
  assert.equal(JSON.stringify(msg).includes(CONTINUATION_SOURCE_KIND), true)
})

function makeWatch(overrides = {}) {
  const logs = []
  const followups = []
  const agent = {
    session: { id: 's1' },
    status: 'idle',
    inbox: { nextTurn: [] },
    followup: (message) => followups.push(message),
    ...overrides.agent,
  }
  const agents = new Map([['s1', agent]])
  const calls = { recovered: [], gaveUp: [], rollover: 0, resumed: [] }
  const deps = {
    logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m), error(m) { logs.push(m) } },
    maxConsecutiveRecoveries: 2,
    agents,
    goals: overrides.goals,
    measure: overrides.measure,
    rollover: overrides.rollover,
    flush: overrides.flush,
    onRecovered: (info) => calls.recovered.push(info),
    onGaveUp: (info) => calls.gaveUp.push(info),
    ...overrides.deps,
  }
  const watch = new ContinuationWatch(deps)
  return { watch, agent, followups, calls, logs }
}

function humanTurn(watch, { turn = 1, withUser = true } = {}) {
  const session = { id: 's1' }
  if (withUser) watch.observe(session, { type: 'user/message', data: { message: { source: { kind: 'user' } } } })
  watch.observe(session, { type: 'turn/start' })
  watch.observe(session, { type: 'assistant/message', data: { message: { content: [] } } })
  watch.observe(session, { type: 'turn/end', data: { turn, reason: { kind: 'max-tokens' } } })
}

test('ContinuationWatch recovers a degenerate human turn through followup()', async () => {
  const { watch, followups, calls } = makeWatch()
  humanTurn(watch)
  await watch.drain()
  assert.equal(followups.length, 1)
  assert.equal(calls.recovered.length, 1)
  assert.equal(calls.recovered[0].action, 'message')
  assert.equal(calls.recovered[0].rollover, null)
  const state = watch.inspect('s1')
  assert.equal(state.streak, 1)
  assert.equal(state.lastAction, 'message')
})

test('ContinuationWatch resumes an active disarmed goal instead of queueing a message', async () => {
  const resumed = []
  const goals = () => ({ get: () => ({ phase: 'active', activation: 'disarmed', id: 'g1', revision: 4 }), resume: (agent, handle) => resumed.push(handle) })
  const { watch, followups, calls } = makeWatch({ goals })
  humanTurn(watch)
  await watch.drain()
  assert.equal(followups.length, 0)
  assert.deepEqual(resumed, [{ id: 'g1', revision: 4 }])
  assert.equal(calls.recovered[0].action, 'goal-resume')
})

test('ContinuationWatch skips paused goals and queued input', async () => {
  const paused = makeWatch({ goals: () => ({ get: () => ({ phase: 'complete' }), resume() { throw new Error('must not resume') } }) })
  humanTurn(paused.watch)
  await paused.watch.drain()
  assert.equal(paused.followups.length, 0)
  assert.equal(paused.calls.recovered.at(-1).action, 'skipped')

  const queued = makeWatch({ agent: { inbox: { nextTurn: [{}] } } })
  humanTurn(queued.watch)
  await queued.watch.drain()
  assert.equal(queued.followups.length, 0)
  assert.equal(queued.calls.recovered.at(-1).action, 'skipped')
})

test('ContinuationWatch never recovers non-human sessions and resets on completed turns', async () => {
  const auto = makeWatch()
  humanTurn(auto.watch, { withUser: false })
  await auto.watch.drain()
  assert.equal(auto.followups.length, 0)
  assert.equal(auto.calls.recovered.length, 0)

  const reset = makeWatch()
  humanTurn(reset.watch, { turn: 1 })
  await reset.watch.drain()
  reset.watch.observe({ id: 's1' }, { type: 'turn/start' })
  reset.watch.observe({ id: 's1' }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'done' }] } } })
  reset.watch.observe({ id: 's1' }, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  assert.equal(reset.watch.inspect('s1').streak, 0)
})

test('ContinuationWatch gives up after the consecutive recovery cap', async () => {
  const { watch, calls } = makeWatch({ deps: { maxConsecutiveRecoveries: 1 } })
  humanTurn(watch, { turn: 1 })
  await watch.drain()
  // 第二回合没有新的人类消息：连续退化不得被真的用户消息重置。
  watch.observe({ id: 's1' }, { type: 'turn/start' })
  watch.observe({ id: 's1' }, { type: 'assistant/message', data: { message: { content: [] } } })
  watch.observe({ id: 's1' }, { type: 'turn/end', data: { turn: 2, reason: { kind: 'max-tokens' } } })
  await watch.drain()
  assert.equal(calls.recovered.length, 1)
  assert.equal(calls.gaveUp.length, 1)
  assert.ok(calls.gaveUp[0].reason.includes('consecutive recoveries'))
  assert.equal(watch.inspect('s1').gaveUp, true)
})

test('ContinuationWatch switches windows when the measurement is exhausted or unknown', async () => {
  let rolloverCalls = 0
  const rollover = async () => { rolloverCalls += 1; return 7 }
  const exhausted = makeWatch({ measure: async () => ({ totalTokens: 500, usableWindow: 1000 }), rollover })
  humanTurn(exhausted.watch)
  await exhausted.watch.drain()
  assert.equal(rolloverCalls, 1)
  assert.equal(exhausted.calls.recovered[0].rollover, 7)

  rolloverCalls = 0
  const roomy = makeWatch({ measure: async () => ({ totalTokens: 499, usableWindow: 1000 }), rollover })
  humanTurn(roomy.watch)
  await roomy.watch.drain()
  assert.equal(rolloverCalls, 0)

  rolloverCalls = 0
  const unknown = makeWatch({ measure: async () => null, rollover })
  humanTurn(unknown.watch)
  await unknown.watch.drain()
  assert.equal(rolloverCalls, 1)
})

test('ContinuationWatch has no followup path to continue through when the method is missing', async () => {
  const { watch, calls } = makeWatch({ agent: { followup: 'not-a-function' } })
  humanTurn(watch)
  await watch.drain()
  assert.equal(calls.gaveUp.length, 1)
  assert.ok(calls.gaveUp[0].reason.includes('no followup()'))
  assert.equal(watch.inspect('s1').gaveUp, true)
})

test('ContinuationWatch flush failure is swallowed and duplicate turn ends are ignored', async () => {
  const { watch, followups } = makeWatch({ flush: async () => { throw new Error('flush failed') } })
  humanTurn(watch, { turn: 1 })
  await watch.drain()
  watch.observe({ id: 's1' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'max-tokens' } } })
  await watch.drain()
  assert.equal(followups.length, 1)
})
