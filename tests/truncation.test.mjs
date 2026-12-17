import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CONTINUATION_SOURCE_KIND,
  ContinuationWatch,
  TRUNCATION_IDLE_LIMIT,
  truncationPrompt,
} from '../lib/continue.js'

const SESSION = { id: 'trunc-1' }

function makeWatch(overrides = {}) {
  const steerCalls = []
  const followupCalls = []
  const logs = []
  const events = { steer: [], truncatedGaveUp: [] }
  const agent = {
    session: SESSION,
    status: 'running',
    inbox: { nextStep: [], nextTurn: [] },
    steer: (message) => {
      steerCalls.push(message)
      events.steer.push(message)
      agent.inbox.nextStep.push(message)
    },
    followup: (message) => followupCalls.push(message),
    ...overrides.agent,
  }
  const deps = {
    logger: {
      info: (m) => logs.push(m),
      warn: (m) => logs.push(m),
      error: (m) => logs.push(m),
    },
    autoContinue: true,
    continueOnTruncation: true,
    maxTruncatedContinues: 2,
    agents: new Map([[SESSION.id, agent]]),
    onTruncatedContinue: (info) => events.steer.push({ info }),
    onTruncatedGaveUp: (info) => events.truncatedGaveUp.push(info),
    ...overrides.deps,
  }
  return { watch: new ContinuationWatch(deps), agent, steerCalls, followupCalls, logs, events }
}

/** 模拟一个带可见输出、以 max-tokens 结束的回合，并喂好流逝帧。 */
function prepareTruncatedTurn(watch, agent, { turn = 1, text = 'half written answer', frames = true } = {}) {
  watch.observe(SESSION, { type: 'turn/start', data: { turn } })
  watch.observe(SESSION, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
  watch.observeStreamFrame(agent, { type: 'start', turn, step: 1 })
  if (frames)
    watch.observeStreamFrame(agent, { type: 'chunk', chunk: { type: 'text-delta', text } })
  watch.observeStreamFrame(agent, { type: 'chunk', chunk: { type: 'finish', reason: { kind: 'max-tokens' } } })
}

function nextAttempt(watch, agent, { turn = 1, text = 'continued', frames = false } = {}) {
  // 宿主消费了上一步的 steering，inbox.nextStep 清空后进入下一步。
  agent.inbox.nextStep = []
  watch.observe(SESSION, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
  watch.observeStreamFrame(agent, { type: 'start', turn, step: 2 })
  if (frames)
    watch.observeStreamFrame(agent, { type: 'chunk', chunk: { type: 'text-delta', text } })
  watch.observeStreamFrame(agent, { type: 'chunk', chunk: { type: 'finish', reason: { kind: 'max-tokens' } } })
}

function humanSession(watch) {
  watch.observe(SESSION, { type: 'user/message', data: { message: { source: { kind: 'user' } } } })
}

test('truncationPrompt announces the attempt budget and keeps the plugin source kind', () => {
  const prompt = truncationPrompt({ attempt: 2, max: 5 })
  assert.ok(prompt.includes('[长卷 续写]'))
  assert.ok(prompt.includes('2/5'))
})

test('onTurnStopping steers a partially written max-tokens turn with a plugin-owned message', () => {
  const { watch, agent, steerCalls, events } = makeWatch()
  humanSession(watch)
  prepareTruncatedTurn(watch, agent)
  assert.equal(watch.onTurnStopping({ agent, turn: 1, signal: new AbortController().signal }), 'steered')
  assert.equal(steerCalls.length, 1)
  assert.equal(steerCalls[0].source.kind, CONTINUATION_SOURCE_KIND)
  assert.ok(JSON.stringify(steerCalls[0]).includes('[长卷 续写]'))
  const state = watch.inspect(SESSION.id)
  assert.equal(state.truncAttempts, 1)
  assert.equal(state.truncAfterSteer, true)
  assert.equal(state.truncFrames, 0)
  assert.equal(state.lastAction, 'truncated-continue:1/2')
  assert.equal(events.steer.at(-1).info.max, 2)
})

test('truncation stops at maxTruncatedContinues and resets on the next turn', () => {
  const { watch, agent, steerCalls } = makeWatch({ deps: { maxTruncatedContinues: 2 } })
  humanSession(watch)
  prepareTruncatedTurn(watch, agent)
  assert.equal(watch.onTurnStopping({ agent, turn: 1, signal: new AbortController().signal }), 'steered')
  nextAttempt(watch, agent, { frames: true })
  assert.equal(watch.onTurnStopping({ agent, turn: 1, signal: new AbortController().signal }), 'steered')
  nextAttempt(watch, agent, { frames: true })
  assert.equal(watch.onTurnStopping({ agent, turn: 1, signal: new AbortController().signal }), 'gave-up')
  assert.equal(steerCalls.length, 2)
  assert.equal(watch.inspect(SESSION.id).truncGaveUp, true)

  // 下一 turn 重新计数（新的人类消息 + turn/start）。
  watch.observe(SESSION, { type: 'turn/start', data: { turn: 2 } })
  agent.inbox.nextStep = []
  watch.observe(SESSION, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'new answer' }] } } })
  watch.observeStreamFrame(agent, { type: 'start', turn: 2, step: 1 })
  watch.observeStreamFrame(agent, { type: 'chunk', chunk: { type: 'finish', reason: { kind: 'max-tokens' } } })
  assert.equal(watch.onTurnStopping({ agent, turn: 2, signal: new AbortController().signal }), 'steered')
  assert.equal(steerCalls.length, 3)
})

test('zero-progress continuations stop after TRUNCATION_IDLE_LIMIT attempts', () => {
  const { watch, agent, steerCalls, events } = makeWatch({ deps: { maxTruncatedContinues: 5 } })
  humanSession(watch)
  prepareTruncatedTurn(watch, agent)
  assert.equal(watch.onTurnStopping({ agent, turn: 1, signal: new AbortController().signal }), 'steered')
  // 第一次续写：没有任何非 finish 帧。
  nextAttempt(watch, agent, { frames: false })
  assert.equal(watch.onTurnStopping({ agent, turn: 1, signal: new AbortController().signal }), 'steered')
  // 第二次续写：仍然没有进展 → idle 达到上限。
  nextAttempt(watch, agent, { frames: false })
  assert.equal(watch.onTurnStopping({ agent, turn: 1, signal: new AbortController().signal }), 'gave-up')
  assert.equal(TRUNCATION_IDLE_LIMIT, 2)
  assert.equal(steerCalls.length, 2)
  assert.equal(events.truncatedGaveUp.length, 1)
  assert.ok(events.truncatedGaveUp[0].reason.includes('no stream progress'))
})

test('truncation continuation skips non-human, aborted, queued, steered and zero-output turns', () => {
  const signal = new AbortController().signal

  const nonHuman = makeWatch()
  prepareTruncatedTurn(nonHuman.watch, nonHuman.agent)
  assert.equal(nonHuman.watch.onTurnStopping({ agent: nonHuman.agent, turn: 1, signal }), 'skipped')
  assert.equal(nonHuman.steerCalls.length, 0)

  const aborted = makeWatch()
  humanSession(aborted.watch)
  prepareTruncatedTurn(aborted.watch, aborted.agent)
  const abortedSignal = new AbortController()
  abortedSignal.abort()
  assert.equal(aborted.watch.onTurnStopping({ agent: aborted.agent, turn: 1, signal: abortedSignal.signal }), 'skipped')
  assert.equal(aborted.steerCalls.length, 0)

  const queued = makeWatch()
  humanSession(queued.watch)
  queued.agent.inbox.nextTurn.push({})
  prepareTruncatedTurn(queued.watch, queued.agent)
  assert.equal(queued.watch.onTurnStopping({ agent: queued.agent, turn: 1, signal }), 'skipped')

  const steered = makeWatch()
  humanSession(steered.watch)
  prepareTruncatedTurn(steered.watch, steered.agent)
  steered.agent.inbox.nextStep.push({ from: 'another-listener' })
  assert.equal(steered.watch.onTurnStopping({ agent: steered.agent, turn: 1, signal }), 'skipped')
  assert.equal(steered.steerCalls.length, 0)

  const zeroOutput = makeWatch()
  humanSession(zeroOutput.watch)
  zeroOutput.watch.observe(SESSION, { type: 'turn/start', data: { turn: 1 } })
  zeroOutput.watch.observe(SESSION, { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'thinking only' }] } } })
  zeroOutput.watch.observeStreamFrame(zeroOutput.agent, { type: 'start', turn: 1, step: 1 })
  zeroOutput.watch.observeStreamFrame(zeroOutput.agent, { type: 'chunk', chunk: { type: 'finish', reason: { kind: 'max-tokens' } } })
  assert.equal(zeroOutput.watch.onTurnStopping({ agent: zeroOutput.agent, turn: 1, signal }), 'skipped')
  assert.equal(zeroOutput.steerCalls.length, 0)
})

test('truncation continuation skips non-max-tokens finishes, stream starts, missing steer() and disabled flags', () => {
  const signal = new AbortController().signal

  const completed = makeWatch()
  humanSession(completed.watch)
  completed.watch.observe(SESSION, { type: 'turn/start', data: { turn: 1 } })
  completed.watch.observe(SESSION, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'done' }] } } })
  completed.watch.observeStreamFrame(completed.agent, { type: 'chunk', chunk: { type: 'finish', reason: { kind: 'stop' } } })
  assert.equal(completed.watch.onTurnStopping({ agent: completed.agent, turn: 1, signal }), 'skipped')

  // start 帧清空上一份 finish reason：新 attempt 尚无 finish 时绝不续写。
  const restarted = makeWatch()
  humanSession(restarted.watch)
  prepareTruncatedTurn(restarted.watch, restarted.agent)
  restarted.watch.observeStreamFrame(restarted.agent, { type: 'start', turn: 1, step: 2 })
  assert.equal(restarted.watch.onTurnStopping({ agent: restarted.agent, turn: 1, signal }), 'skipped')

  const noSteer = makeWatch({ agent: { steer: undefined } })
  humanSession(noSteer.watch)
  prepareTruncatedTurn(noSteer.watch, noSteer.agent)
  assert.equal(noSteer.watch.onTurnStopping({ agent: noSteer.agent, turn: 1, signal }), 'gave-up')
  assert.equal(noSteer.watch.inspect(SESSION.id).truncGaveUp, true)

  const disabled = makeWatch({ deps: { continueOnTruncation: false } })
  humanSession(disabled.watch)
  prepareTruncatedTurn(disabled.watch, disabled.agent)
  assert.equal(disabled.watch.onTurnStopping({ agent: disabled.agent, turn: 1, signal }), 'skipped')

  const zeroMax = makeWatch({ deps: { maxTruncatedContinues: 0 } })
  humanSession(zeroMax.watch)
  prepareTruncatedTurn(zeroMax.watch, zeroMax.agent)
  assert.equal(zeroMax.watch.onTurnStopping({ agent: zeroMax.agent, turn: 1, signal }), 'gave-up')
  assert.equal(zeroMax.steerCalls.length, 0)
})

test('autoContinue=false disables zero-output recovery while truncation steering still works', async () => {
  const { watch, agent, followupCalls, steerCalls } = makeWatch({ deps: { autoContinue: false } })
  humanSession(watch)
  watch.observe(SESSION, { type: 'turn/start', data: { turn: 1 } })
  watch.observe(SESSION, { type: 'turn/end', data: { turn: 1, reason: { kind: 'max-tokens' } } })
  await watch.drain()
  assert.equal(followupCalls.length, 0)

  prepareTruncatedTurn(watch, agent)
  assert.equal(watch.onTurnStopping({ agent, turn: 1, signal: new AbortController().signal }), 'steered')
  assert.equal(steerCalls.length, 1)
})
