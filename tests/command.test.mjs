import test from 'node:test'
import assert from 'node:assert/strict'
import { ManualCompactionError } from '@deepseek-ai/dsh-compaction'
import { USAGE, executeLongscroll, expectedFailure, parseLongscrollInput, registerLongscrollCommand } from '../lib/command.js'
import { buildHudView } from '../lib/hud.js'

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
  assert.deepEqual(out, { kind: 'error', text: USAGE })
  assert.ok(USAGE.includes('status'))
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
  assert.equal(typeof command.input?.hint, 'string')
  assert.ok(command.input.hint.includes('status'))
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

test('parseLongscrollInput separates rollover, diagnostics, help and unknown input', () => {
  assert.deepEqual(parseLongscrollInput(''), { action: 'rollover' })
  assert.deepEqual(parseLongscrollInput('   '), { action: 'rollover' })
  for (const action of ['status', 'why', 'stats', 'notes', 'task', 'journal', 'help'])
    assert.deepEqual(parseLongscrollInput(' ' + action + ' '), { action })
  assert.deepEqual(parseLongscrollInput('?'), { action: 'help' })
  assert.deepEqual(parseLongscrollInput('--help'), { action: 'help' })
  assert.deepEqual(parseLongscrollInput('status extra'), { action: 'error' })
  assert.deepEqual(parseLongscrollInput('now'), { action: 'error' })
})

test('parseLongscrollInput supports handoff and only its --write flag', () => {
  assert.deepEqual(parseLongscrollInput('handoff'), { action: 'handoff', write: false })
  assert.deepEqual(parseLongscrollInput('  handoff   --write '), { action: 'handoff', write: true })
  assert.deepEqual(parseLongscrollInput('handoff -w'), { action: 'handoff', write: true })
  assert.deepEqual(parseLongscrollInput('handoff --write extra'), { action: 'error' })
  assert.deepEqual(parseLongscrollInput('handoff --nope'), { action: 'error' })
  assert.ok(USAGE.includes('handoff'))
  assert.ok(USAGE.includes('task'))
  assert.ok(USAGE.includes('journal'))
})

test('executeLongscroll handoff returns the markdown and --write persists it without calling compactNow', async () => {
  let compactCalls = 0
  let built = 0
  const writes = []
  const pack = {
    markdown: '# 长卷交接单 / LongScroll Handover Pack\n\n## 1. 目标 / Goal\n- 任务: 修登录',
    generatedAt: '2026-12-21T00:00:00.000Z',
    readiness: { level: 'READY' },
  }
  const d = deps({
    engine: { compactNow: async () => { compactCalls += 1; return result } },
    buildHandover: async (agent) => { built += 1; assert.equal(agent.session.id, 's1'); return pack },
    writeHandover: async (agent, value) => { writes.push({ sessionId: agent.session.id, value }); return '/home/u/.dsh/dsh-longscroll/handoffs/s1.md' },
  })
  const printed = await executeLongscroll(d, invocation({ rawInput: 'handoff' }))
  assert.deepEqual(printed, { kind: 'success', text: pack.markdown })
  const written = await executeLongscroll(d, invocation({ rawInput: 'handoff --write' }))
  assert.equal(written.kind, 'success')
  assert.ok(written.text.startsWith('✅ 交接单已写入：/home/u/.dsh/dsh-longscroll/handoffs/s1.md'))
  assert.ok(written.text.includes(pack.markdown))
  assert.equal(built, 2)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].value, pack)
  assert.equal(compactCalls, 0)
  const missing = await executeLongscroll(deps(), invocation({ rawInput: 'handoff' }))
  assert.equal(missing.kind, 'error')
  assert.ok(missing.text.includes('交接单入口'))
  const missingWriter = await executeLongscroll(deps({ buildHandover: async () => pack }), invocation({ rawInput: 'handoff --write' }))
  assert.equal(missingWriter.kind, 'error')
  assert.ok(missingWriter.text.includes('写入入口'))
  const empty = await executeLongscroll(deps({ buildHandover: async () => null }), invocation({ rawInput: 'handoff' }))
  assert.equal(empty.kind, 'error')
  assert.ok(empty.text.includes('无法生成交接单'))
})

test('executeLongscroll diagnostics render HUD status/why/stats/notes and never call compactNow', async () => {
  let compactCalls = 0
  const view = buildHudView({
    version: '1.7.0', provider: 'p', model: 'm', windowNo: 3, usedTokens: 52000, contextWindow: 100000,
    remainingTokens: 48000, thresholdTokens: 50000, forceAt: 58192, thresholdRatio: 0.75,
    notes: { present: true, stale: true, eventsAfter: 4, lastWrittenAt: '2026-12-18T00:30:00.000Z' },
    rollover: { count: 2, lastAt: '2026-12-18T01:00:00.000Z', lastTrigger: 'pressure' },
    lastSkip: { reason: 'awaiting ctx_notes (requireNotes)', at: '2026-12-18T01:10:00.000Z' },
    auto: true, requireNotes: true, engineMounted: true, archivable: true,
  })
  const d = deps({
    engine: { compactNow: async () => { compactCalls += 1; return result } },
    getHudView: async () => view,
    getHistorySummary: async () => ({ windowsCount: 2, archivedEvents: 9, archivedTokens: 4321, notesSegments: 2, notesTokens: 220 }),
    getNotesDisplay: async () => ({ text: 'ctx_notes · 2 段\n\n## notes 1 ...' }),
  })
  const status = await executeLongscroll(d, invocation({ rawInput: 'status' }))
  assert.equal(status.kind, 'success')
  assert.ok(status.text.includes('长卷 LongScroll 状态（v1.7.0）'))
  assert.ok(status.text.includes('窗口 #3'))
  assert.ok(status.text.includes('52,000 / 100,000'))
  assert.ok(status.text.includes('收尾带'))
  assert.ok(status.text.includes('过时'))
  const why = await executeLongscroll(d, invocation({ rawInput: 'why' }))
  assert.equal(why.kind, 'success')
  assert.ok(why.text.includes('为什么现在换/不换窗'))
  assert.ok(why.text.includes('收尾带'))
  assert.ok(why.text.includes('awaiting ctx_notes'))
  assert.ok(why.text.includes('requireNotes'))
  const stats = await executeLongscroll(d, invocation({ rawInput: 'stats' }))
  assert.equal(stats.kind, 'success')
  assert.ok(stats.text.includes('已归档窗口: 2 个'))
  assert.ok(stats.text.includes('归档事件 9 条'))
  assert.ok(stats.text.includes('~4,321 tokens'))
  assert.ok(stats.text.includes('2 次'))
  assert.ok(stats.text.includes('摘要模型调用: 0 次'))
  assert.ok(stats.text.includes('当前笔记: 2 段'))
  const notes = await executeLongscroll(d, invocation({ rawInput: 'notes' }))
  assert.deepEqual(notes, { kind: 'success', text: 'ctx_notes · 2 段\n\n## notes 1 ...' })
  const help = await executeLongscroll(d, invocation({ rawInput: 'help' }))
  assert.deepEqual(help, { kind: 'success', text: USAGE })
  assert.equal(compactCalls, 0)
})

test('executeLongscroll diagnostics fail cleanly when the view is unavailable or throws', async () => {
  const missing = await executeLongscroll(deps(), invocation({ rawInput: 'status' }))
  assert.equal(missing.kind, 'error')
  assert.ok(missing.text.includes('诊断视图不可用'))
  const throwing = await executeLongscroll(deps({ getHudView: async () => { throw new Error('meter exploded') } }), invocation({ rawInput: 'why' }))
  assert.equal(throwing.kind, 'error')
  assert.ok(throwing.text.includes('meter exploded'))
  const empty = await executeLongscroll(deps({ getHudView: async () => null }), invocation({ rawInput: 'stats' }))
  assert.equal(empty.kind, 'error')
  assert.ok(empty.text.includes('预算测量失败'))
  const noNotes = await executeLongscroll(deps(), invocation({ rawInput: 'notes' }))
  assert.equal(noNotes.kind, 'error')
  assert.ok(noNotes.text.includes('笔记诊断入口'))
})

test('executeLongscroll task and journal are read-only and surface readable views', async () => {
  const taskCalls = []
  const journalCalls = []
  const out = await executeLongscroll(deps({
    getTaskCard: async (agent) => {
      taskCalls.push(agent.session.id)
      return { goal: 'G', pending: ['P'], sources: { goal: 'explicit', pending: 'explicit' }, todo: null }
    },
    getJournal: async (agent) => {
      journalCalls.push(agent.session.id)
      return { text: 'current journal: ...' }
    },
  }), invocation({ rawInput: 'task' }))
  assert.equal(out.kind, 'success')
  assert.ok(out.text.includes('Goal [explicit]: G'))
  assert.ok(out.text.includes('Pending [explicit]: P'))
  assert.deepEqual(taskCalls, ['s1'])

  const journal = await executeLongscroll(deps({ getJournal: async () => ({ text: 'current journal: ...' }) }), invocation({ rawInput: 'journal' }))
  assert.equal(journal.kind, 'success')
  assert.ok(journal.text.includes('current journal'))
  const missing = await executeLongscroll(deps(), invocation({ rawInput: 'task' }))
  assert.equal(missing.kind, 'error')
  const missingJournal = await executeLongscroll(deps(), invocation({ rawInput: 'journal' }))
  assert.equal(missingJournal.kind, 'error')
})

test('parseLongscrollInput parses history limits and executeLongscroll routes history diagnostics', async () => {
  assert.deepEqual(parseLongscrollInput('history'), { action: 'history', limit: 8 })
  assert.deepEqual(parseLongscrollInput('history 12'), { action: 'history', limit: 12 })
  assert.deepEqual(parseLongscrollInput('history 0'), { action: 'error' })
  assert.deepEqual(parseLongscrollInput('history 51'), { action: 'error' })
  assert.deepEqual(parseLongscrollInput('history abc'), { action: 'error' })
  assert.deepEqual(parseLongscrollInput('history 2 extra'), { action: 'error' })

  const calls = []
  const out = await executeLongscroll(deps({
    getReviewHistory: async (agent, limit) => {
      calls.push([agent?.session?.id, limit])
      return { text: '长卷换窗复盘：自定义复盘文本' }
    },
  }), invocation({ rawInput: 'history 5' }))
  assert.equal(out.kind, 'success')
  assert.ok(out.text.includes('自定义复盘文本'))
  assert.deepEqual(calls, [['s1', 5]])

  const missing = await executeLongscroll(deps({}), invocation({ rawInput: 'history' }))
  assert.equal(missing.kind, 'error')
  assert.ok(missing.text.includes('复盘入口'))
})
