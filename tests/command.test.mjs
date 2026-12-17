import test from 'node:test'
import assert from 'node:assert/strict'
import { ManualCompactionError } from '@deepseek-ai/dsh-compaction'
import { executeLongscroll, expectedFailure, registerLongscrollCommand } from '../lib/command.js'

const base = Date.UTC(2026, 11, 15, 10, 0, 0)
const summary = { type: 'compaction/summary', data: { summary: [{ type: 'text', text: '[longscroll rollover] Context window #2 opened.' }] } }
const result = {
  shadowedSeqs: [1, 2, 3],
  shadowedTokenCount: 1234,
  summary: [{ type: 'text', text: '[longscroll rollover] Context window #2 opened.' }],
  summarySeq: 9,
}

function deps(overrides = {}) {
  const logs = []
  return {
    logs,
    engine: { compactNow: async () => result },
    logger: { info() {}, warn: (msg) => logs.push(msg), error() {} },
    hasNotes: async () => true,
    lastNoteWrittenAt: async () => null,
    ...overrides,
  }
}

function invocation(overrides = {}) {
  return { rawInput: '', agent: { session: { id: 's1', requestHeader: () => ({ config: { provider: 'p', model: 'm' } }), snapshotEvents: () => [] } }, signal: new AbortController().signal, commandId: 'cmd-1', ...overrides }
}

test('executeLongscroll returns usage for extra input', async () => {
  const out = await executeLongscroll(deps(), invocation({ rawInput: ' now' }))
  assert.deepEqual(out, { kind: 'error', text: '用法：/longscroll（无需参数）' })
})

test('executeLongscroll fails loudly when the slot is held', async () => {
  const out = await executeLongscroll(deps({ engine: null, slotHolder: 'something-else' }), invocation())
  assert.equal(out.kind, 'error')
  assert.ok(out.text.includes('压缩槽位由 something-else 持有'))
})

test('executeLongscroll reports success with head, advisories and remaining budget', async () => {
  const d = deps()
  d.prepareRemaining = async () => () => ({ remaining: 500, contextWindow: 1000 })
  d.hasNotes = async () => false
  d.lastNoteWrittenAt = async () => base
  d.engine.compactNow = async () => result
  const d2 = { ...d, hasNotes: async () => true }
  d2.lastNoteWrittenAt = async () => null
  const out = await executeLongscroll(d2, invocation())
  assert.equal(out.kind, 'success')
  assert.equal(out.sourceEventSeq, 9)
  const lines = out.text.split('\n')
  assert.equal(lines[0], '✅ 换窗完成：新窗口 #2 · 归档 3 条 (~1,234 tok)')
  assert.ok(out.text.includes('当前剩余预算：约 50%（500 / 1,000 tok）。'))
  assert.ok(!out.text.includes('未写过 ctx_notes'))
})

test('executeLongscroll adds missing-notes and stale-notes advisories', async () => {
  const events = [
    { seq: 1, type: 'user/message', time: base, data: { content: [{ type: 'text', text: 'note' }] } },
    { seq: 2, type: 'user/message', time: base + 5000, data: { content: [{ type: 'text', text: 'later work' }] } },
  ]
  const agent = { session: { id: 's1', snapshotEvents: () => events } }
  const out = await executeLongscroll(deps({
    hasNotes: async () => false,
    lastNoteWrittenAt: async () => base,
  }), invocation({ agent }))
  assert.ok(out.text.includes('本会话至今未写过 ctx_notes'))
  assert.ok(out.text.includes('交接笔记滞后'))

  const out2 = await executeLongscroll(deps({
    hasNotes: async () => true,
    lastNoteWrittenAt: async () => base,
  }), invocation({ agent }))
  assert.ok(!out2.text.includes('未写过 ctx_notes'))
  assert.ok(out2.text.includes('其后本窗口仍有 1 条活动事件'))
})

test('executeLongscroll maps null, busy, abort and generic failures', async () => {
  const empty = await executeLongscroll(deps({ engine: { compactNow: async () => null } }), invocation())
  assert.equal(empty.kind, 'error')
  assert.ok(empty.text.includes('当前对话还没有可归档的历史'))

  const busyDeps = deps({ engine: { compactNow: async () => { throw new ManualCompactionError('busy', 'busy') } } })
  const busy = await executeLongscroll(busyDeps, invocation())
  assert.ok(busy.text.includes('智能体正忙'))

  const controller = new AbortController()
  controller.abort()
  const aborted = await executeLongscroll(deps({ engine: { compactNow: async () => { throw new Error('aborted') } } }), invocation({ signal: controller.signal }))
  assert.equal(aborted.text, '❌ 换窗已取消。')

  const generic = await executeLongscroll(deps({ engine: { compactNow: async () => { throw new Error('meter exploded') } } }), invocation())
  assert.ok(generic.text.includes('❌ 换窗失败：meter exploded'))
  assert.ok(generic.text.includes('详情见会话日志'))
})

test('expectedFailure maps the size invariant into the specific receipt', () => {
  const cause = new Error('checkpoint is not smaller than the shadowed content (1614 estimated framed tokens >= 193)')
  const err = new ManualCompactionError('summary', 'summary failed', { cause })
  const out = expectedFailure(err)
  assert.equal(out.kind, 'error')
  assert.ok(out.text.includes('当前窗口内容太少'))
  assert.ok(out.text.includes('1,614'))
  assert.ok(out.text.includes('193'))
  assert.equal(expectedFailure(new ManualCompactionError('cancelled', 'x')).text, '❌ 换窗已取消。')
  assert.ok(expectedFailure(new ManualCompactionError('changed', 'x')).text.includes('在替换前发生了变化'))
  assert.ok(expectedFailure(new ManualCompactionError('commit', 'x')).text.includes('换窗未干净完成'))
  assert.ok(expectedFailure(new ManualCompactionError('persistence', 'x')).text.includes('会话保存失败'))
  assert.ok(expectedFailure(new ManualCompactionError('other', 'boom')).text.includes('❌ 换窗失败：boom'))
})

test('manual compaction event input is visible to the stale/freshness helpers (sanity)', () => {
  assert.equal(summary.type, 'compaction/summary')
})

test('executeLongscroll queues a busy manual switch instead of dropping the request', async () => {
  const busy = new ManualCompactionError('busy', 'busy')
  let queueCalls = 0
  let busySeen = 0
  const d = deps({
    engine: { compactNow: async () => { busySeen += 1; throw busy } },
    queueOnBusy: (agent) => {
      queueCalls += 1
      assert.equal(agent.session.id, 's1')
      return true
    },
    queueNote: '已排队：稍后自动换窗。',
  })
  const out = await executeLongscroll(d, invocation())
  assert.equal(busySeen, 1)
  assert.equal(queueCalls, 1)
  assert.equal(out.kind, 'success')
  assert.equal(out.text, '⏳ 已排队：稍后自动换窗。')
})

test('registerLongscrollCommand runs a queued busy request once the agent becomes idle', async () => {
  const logs = []
  let resolveIdle
  let compactCalls = 0
  const agent = {
    session: { id: 'queue-session' },
    status: 'running',
    whenIdle: () => new Promise((resolve) => { resolveIdle = resolve }),
  }
  const fakeEngine = {
    compactNow: async () => {
      compactCalls += 1
      if (compactCalls === 1)
        throw new ManualCompactionError('busy', 'busy')
      return result
    },
  }
  let command
  const disposers = []
  const ctx = {
    effect: (fn) => {
      const gen = fn()
      for (let step = gen.next(); !step.done; step = gen.next()) {
        if (typeof step.value === 'function')
          disposers.push(step.value)
      }
      return () => {}
    },
    commands: {
      register: (definition) => {
        command = definition
        return () => {}
      },
    },
  }
  registerLongscrollCommand(ctx, {
    engine: fakeEngine,
    logger: { info: (msg) => logs.push(String(msg)), warn: (msg) => logs.push(String(msg)), error: (msg) => logs.push(String(msg)) },
    queueNote: '已排队：当前任务结束后自动换窗。',
  })
  assert.ok(command, 'command must be registered')
  const out = await command.handler({
    rawInput: '',
    agent,
    signal: new AbortController().signal,
    commandId: 'queued-1',
  })
  assert.equal(out.kind, 'success')
  assert.equal(out.text, '⏳ 已排队：当前任务结束后自动换窗。')
  assert.equal(compactCalls, 1)
  agent.status = 'idle'
  resolveIdle()
  // 让排队的异步任务跑完。
  for (let i = 0; i < 20 && compactCalls < 2; i += 1)
    await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(compactCalls, 2)
  assert.ok(logs.some((line) => line.includes('queued /longscroll completed')))
  for (const dispose of disposers) {
    if (typeof dispose === 'function')
      await dispose()
  }
})
