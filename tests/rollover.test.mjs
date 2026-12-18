import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ACTIVITY_ENTRY_MAX,
  HANDOFF_EXCERPT_MAX,
  HANDOFF_LINE_MAX,
  RECENT_ACTIVITY_MAX,
  RolloverCompactionEngine,
  buildHandoffCheckpoint,
  deriveHandoffContext,
  deriveNotesFreshness,
  deriveRecentActivity,
  handoffCheckpointText,
  handoffCheckpointWorstCaseText,
  windowGeneration,
  currentTurnKeepIndex,
} from '../lib/rollover.js'

const base = Date.UTC(2026, 11, 15, 10, 0, 0)

function userEvent(seq, text, time = base + seq * 1000) {
  return { seq, type: 'user/message', time, data: { content: [{ type: 'text', text }] } }
}
function toolEvent(seq, name, time = base + seq * 1000) {
  return { seq, type: 'tool/call', time, data: { name, arguments: '{}' } }
}
function summaryEvent(seq, time = base + seq * 1000) {
  return { seq, type: 'compaction/summary', time, data: { summary: [{ type: 'text', text: '[longscroll rollover] x' }], shadowedSeqs: [], shadowedTokenCount: 0 } }
}

function fakeEngineCtx() {
  const provided = new Map()
  const ctx = {
    reflect: {
      provide(name, instance) {
        if (provided.has(name)) throw new Error(`service "${name}" has been registered at <existing>`)
        provided.set(name, instance)
      },
    },
    sessionProjections: { register: async () => ({ stateOf: () => null }) },
    get: () => undefined,
    isolate: () => ctx,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  }
  return ctx
}

test('windowGeneration counts completed rollover summaries', () => {
  assert.equal(windowGeneration(null), 0)
  assert.equal(windowGeneration([]), 0)
  assert.equal(windowGeneration([summaryEvent(1), userEvent(2, 'hi'), summaryEvent(3)]), 2)
})

test('deriveNotesFreshness flags notes older than later content events', () => {
  const events = [userEvent(1, 'hello', 1000), toolEvent(2, 'bash', 2000), userEvent(3, 'world', 3000)]
  assert.deepEqual(deriveNotesFreshness(events, 2500), { stale: true, eventsAfter: 1, lastActivityAtMs: 3000 })
  assert.deepEqual(deriveNotesFreshness(events, 3000), { stale: false, eventsAfter: 0, lastActivityAtMs: 3000 })
  assert.equal(deriveNotesFreshness(events, null).stale, false)
  const nonTime = [{ type: 'user/message', data: { content: [{ type: 'text', text: 'x' }] } }]
  assert.deepEqual(deriveNotesFreshness(nonTime, 1), { stale: false, eventsAfter: 0, lastActivityAtMs: null })
})

test('deriveRecentActivity lists newest tool names with UTC clocks', () => {
  const events = [toolEvent(1, 'first', base + 1000), toolEvent(2, 'second', base + 61000), { seq: 3, type: 'tool/ptc-dispatch', time: base + 121000, data: { name: 'third' } }]
  const out = deriveRecentActivity(events, base)
  const hhmm1 = new Date(base + 61000).toISOString().slice(11, 16)
  const hhmm2 = new Date(base + 121000).toISOString().slice(11, 16)
  const hhmm0 = new Date(base + 1000).toISOString().slice(11, 16)
  assert.equal(out, `first@${hhmm0}, second@${hhmm1}, third@${hhmm2}`)
  assert.equal(deriveRecentActivity(events, null), '')
  assert.equal(deriveRecentActivity(events, base + 200000), '')
  assert.equal(events.length, 3)
})

test('deriveHandoffContext derives Task, Last action, latest user request and last reply safely', () => {
  const events = [
    userEvent(1, 'first line\nsecond line'),
    { seq: 2, type: 'session/title', time: base, data: { title: 'Ship the release' } },
    { seq: 3, type: 'user/message', time: base + 3000, data: { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'runtime context must not be treated as a user request' }] } },
    { seq: 4, type: 'assistant/message', time: base + 4000, data: { message: { content: [{ type: 'text', text: 'I finished the first pass.\nNext: run tests.' }, { type: 'tool-call', name: 'bash', arguments: '{}' }] } } },
  ]
  const derived = deriveHandoffContext(events)
  assert.equal(derived.task, 'Ship the release')
  assert.equal(derived.last, 'I finished the first pass.')
  assert.equal(derived.lastReply, 'I finished the first pass. Next: run tests.')
  assert.equal(derived.userAsk, 'first line second line')

  const longUser = 'x'.repeat(HANDOFF_LINE_MAX + 20)
  const longAsk = 'y'.repeat(HANDOFF_EXCERPT_MAX + 30)
  const longReply = 'z'.repeat(HANDOFF_EXCERPT_MAX + 5)
  const long = deriveHandoffContext([
    userEvent(1, longAsk),
    { seq: 2, type: 'assistant/message', time: base + 1000, data: { message: { content: [{ type: 'text', text: longReply }] } } },
  ])
  assert.equal(long.last.length, HANDOFF_LINE_MAX + 1)
  assert.equal(long.userAsk.length, HANDOFF_EXCERPT_MAX)
  assert.equal(long.lastReply.length, HANDOFF_EXCERPT_MAX)
  assert.equal(long.last, longReply.slice(0, HANDOFF_LINE_MAX) + '…')
})

test('buildHandoffCheckpoint covers no-notes, fresh, and stale variants', () => {
  const none = buildHandoffCheckpoint(0, false)
  assert.ok(none.startsWith('[longscroll rollover] Context window #2 opened.'))
  assert.ok(none.includes('no ctx_notes yet'))
  assert.ok(none.includes('ctx_history'))

  const fresh = buildHandoffCheckpoint(2, true, { task: 'T', last: 'L' })
  assert.ok(fresh.includes('Context window #4 opened.'))
  assert.ok(fresh.includes('Task: T'))
  assert.ok(fresh.includes('Last action: L'))
  assert.ok(fresh.includes('live in ctx_notes'))
  const concrete = buildHandoffCheckpoint(0, false, { task: 'T', userAsk: 'please fix the settings page', last: 'L', lastReply: 'fixed the switch copy; tests next' })
  assert.ok(concrete.includes('Latest user request: please fix the settings page'))
  assert.ok(concrete.includes('Last assistant reply: fixed the switch copy; tests next'))

  const constrained = buildHandoffCheckpoint(0, true, { task: 'T', last: 'L', constraints: ['不要改 package.json', '必须先跑测试'] })
  assert.ok(constrained.includes('Constraints the user set (from archived messages — exact wording in ctx_history): “不要改 package.json” | “必须先跑测试”.'))

  const stale = buildHandoffCheckpoint(0, true, { task: 'T', last: 'L', recent: 'bash@10:01' }, { stale: true, eventsAfter: 7, lastWriteAtMs: base })
  assert.ok(stale.includes('Handoff notes are STALE'))
  assert.ok(stale.includes('7 activity event(s)'))
  assert.ok(stale.includes('Mechanical activity after the last note: bash@10:01.'))
  assert.ok(stale.includes('Do NOT treat the notes as current'))
  assert.ok(stale.includes('2026-12-15 10:00 UTC'))
  assert.equal(handoffCheckpointText(0, false), buildHandoffCheckpoint(0, false))
})

test('handoffCheckpointWorstCaseText is the longest representable template', () => {
  const worst = handoffCheckpointWorstCaseText()
  const typical = buildHandoffCheckpoint(0, true, { task: 'short', last: 'short' })
  assert.ok(worst.length > typical.length)
  assert.ok(worst.includes('[longscroll rollover] Context window #100 opened.'))
  assert.ok(worst.includes('汉'.repeat(HANDOFF_LINE_MAX)))
  assert.ok(worst.includes('o'.repeat(ACTIVITY_ENTRY_MAX)))
  assert.ok(worst.includes('99999 activity event(s)'))
  assert.ok(worst.includes('Constraints the user set'))
  assert.ok(worst.includes('Latest user request: ' + '汉'.repeat(HANDOFF_EXCERPT_MAX)))
  assert.ok(worst.includes('Last assistant reply: ' + '汉'.repeat(HANDOFF_EXCERPT_MAX)))
})

test('inlineNotes appends the working notes only when notes are assured and text is present', () => {
  const notes = '## notes 2 — 2026-12-17T00:00:00.000Z latest\ngoal: ship 1.6.0\nnext: verify staging'
  const withNotes = buildHandoffCheckpoint(0, true, { task: 'T' }, undefined, notes)
  assert.ok(withNotes.includes('ctx_notes (current working notes, included verbatim):'))
  assert.ok(withNotes.includes('goal: ship 1.6.0'))
  assert.ok(withNotes.indexOf('ctx_notes (current working notes') > withNotes.indexOf('Continue the user\'s task'))
  const missing = buildHandoffCheckpoint(0, false, { task: 'T' }, undefined, notes)
  assert.ok(!missing.includes('included verbatim'))
  const empty = buildHandoffCheckpoint(0, true, { task: 'T' }, undefined, '   ')
  assert.ok(!empty.includes('included verbatim'))
})

test('handoffCheckpointWorstCaseText accounts for inline notes tokens when enabled', () => {
  const plain = handoffCheckpointWorstCaseText()
  const withCap = handoffCheckpointWorstCaseText({ inlineNotes: true, maxNotesTokens: 500 })
  const withoutInline = handoffCheckpointWorstCaseText({ inlineNotes: false, maxNotesTokens: 500 })
  assert.equal(withoutInline, plain)
  assert.ok(withCap.length - plain.length >= 2000, '500-token cap must add 2000 chars of CJK filler')
  assert.ok(withCap.includes('ctx_notes (current working notes, included verbatim):'))
  // 默认为 4000 token 的更坏情形比 500 token 的估计明显更大。
  const withDefaultCap = handoffCheckpointWorstCaseText({ inlineNotes: true })
  assert.ok(withDefaultCap.length > withCap.length + 10000)
})

function makeEngine(rolloverCfgOverrides = {}) {
  const logs = []
  const logger = { info: (msg) => logs.push(['info', msg]), warn: (msg) => logs.push(['warn', msg]), error: (msg) => logs.push(['error', msg]), debug() {} }
  const ctx = fakeEngineCtx()
  const rolloverCfg = {
    thresholdRatio: 0.75,
    thresholdFor: () => 0.75,
    fallbackBufferTokens: 8192,
    minAddedTokens: 0,
    auto: true,
    logger,
    thresholdTokens: 0,
    hasNotes: async () => true,
    lastNoteWrittenAt: async () => null,
    ...rolloverCfgOverrides,
  }
  const engine = new RolloverCompactionEngine(ctx, { thresholdRatio: 0.75, auto: false }, rolloverCfg, new WeakSet())
  return { engine, logs }
}

test('RolloverCompactionEngine.summarize emits a zero-model handoff anchor', async () => {
  const events = [
    summaryEvent(1, base),
    userEvent(2, 'https://example.test/a?x=1', base + 1000),
    { seq: 3, type: 'session/title', time: base + 2000, data: { title: 'Quarterly planning' } },
    toolEvent(4, 'read', base + 3000),
    userEvent(5, 'latest state', base + 4000),
  ]
  const { engine, logs } = makeEngine({ lastNoteWrittenAt: async () => base + 2500 })
  const result = await engine.summarize({}, { session: { id: 's1', snapshotEvents: () => events } })
  assert.equal(result.provider, 'rollover-template')
  assert.equal(result.model, 'none')
  const text = result.summary[0].text
  assert.ok(text.startsWith('[longscroll rollover] Context window #3 opened.'))
  assert.ok(text.includes('Task: Quarterly planning'))
  assert.ok(text.includes('Last action: latest state'))
  assert.ok(text.includes('Handoff notes are STALE'))
  assert.ok(text.includes('Mechanical activity after the last note: read@'))
  assert.equal(logs.length, 0)
})

test('RolloverCompactionEngine.summarize inlines ctx_notes only when inlineNotes is enabled', async () => {
  const events = [
    summaryEvent(1, base),
    userEvent(2, 'work after note', base + 1000),
  ]
  const session = { id: 's-inline', snapshotEvents: () => events }
  const notes = '## notes 1 — 2026-12-15T10:00:01.000Z handoff\ngoal: finish 1.6\nnext: run tests'
  let readCalls = 0
  const inline = makeEngine({
    inlineNotes: true,
    readNotes: async (sessionId) => { readCalls += 1; assert.equal(sessionId, 's-inline'); return notes },
    lastNoteWrittenAt: async () => base + 1000,
  })
  const out = await inline.engine.summarize({}, { session })
  assert.equal(readCalls, 1)
  assert.ok(out.summary[0].text.includes('ctx_notes (current working notes, included verbatim):'))
  assert.ok(out.summary[0].text.includes('goal: finish 1.6'))

  let pointerReadCalls = 0
  const pointer = makeEngine({
    inlineNotes: false,
    readNotes: async () => { pointerReadCalls += 1; return notes },
    lastNoteWrittenAt: async () => base + 1000,
  })
  const out2 = await pointer.engine.summarize({}, { session })
  assert.equal(pointerReadCalls, 0)
  assert.ok(!out2.summary[0].text.includes('included verbatim'))

  // 读取探针失败时退回纯指针锚点，不弄坏换窗事务。
  const failing = makeEngine({
    inlineNotes: true,
    readNotes: async () => { throw new Error('notes disk unavailable') },
    lastNoteWrittenAt: async () => base + 1000,
  })
  const out3 = await failing.engine.summarize({}, { session })
  assert.ok(!out3.summary[0].text.includes('included verbatim'))
  assert.ok(out3.summary[0].text.includes('live in ctx_notes'))
})

test('RolloverCompactionEngine.summarize carries recent user constraints through redaction', async () => {
  const events = [
    userEvent(1, '不要改 package.json\n今天天气不错'),
    userEvent(2, '必须联系 13800138000 后再提交'),
    userEvent(3, 'latest state'),
  ]
  const { engine, logs } = makeEngine({ hasNotes: async () => false })
  const result = await engine.summarize({}, { session: { id: 's-constraints', snapshotEvents: () => events } })
  const text = result.summary[0].text
  assert.ok(text.includes('Constraints the user set'))
  assert.ok(text.includes('“不要改 package.json”'))
  assert.ok(text.includes('必须联系 【已脱敏:手机号】 后再提交'))
  assert.ok(!text.includes('13800138000'))
  assert.ok(logs.some(([, msg]) => msg.includes('handoff anchors sanitized — 1 redaction(s)')))
})

test('summarize hands over the latest real user request and last assistant reply, clipped and sanitized', async () => {
  const events = [
    userEvent(1, 'Build the login page'),
    {
      seq: 2,
      type: 'assistant/message',
      time: base + 2000,
      data: { message: { content: [{ type: 'text', text: 'I set up the route. Ping 13800138000 for access.' }, { type: 'tool-call', name: 'bash', arguments: '{}' }] } },
    },
    {
      seq: 3,
      type: 'user/message',
      time: base + 3000,
      data: { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'runtime context is not a user request' }] },
    },
  ]
  const { engine, logs } = makeEngine({ hasNotes: async () => false })
  const result = await engine.summarize({}, { session: { id: 's-exchange', snapshotEvents: () => events } })
  const text = result.summary[0].text
  assert.ok(text.includes('Latest user request: Build the login page'))
  assert.ok(!text.includes('Latest user request: runtime context'))
  assert.ok(text.includes('Last assistant reply: I set up the route. Ping 【已脱敏:手机号】 for access.'))
  assert.ok(!text.includes('13800138000'))
  assert.ok(logs.some(([, msg]) => msg.includes('handoff anchors sanitized — 1 redaction(s)')))
})

test('RolloverCompactionEngine.summarize says no-notes and redacts generated lines', async () => {
  const events = [
    { seq: 1, type: 'session/title', time: base, data: { title: 'Call 13800138000 about release' } },
    userEvent(2, 'ping', base + 1000),
  ]
  const { engine, logs } = makeEngine({ hasNotes: async () => false })
  const result = await engine.summarize({}, { session: { id: 's2', snapshotEvents: () => events } })
  const text = result.summary[0].text
  assert.ok(text.includes('no ctx_notes yet'))
  assert.ok(text.includes('Task: Call 【已脱敏:手机号】 about release'))
  assert.ok(logs.some(([, msg]) => msg.includes('handoff anchors sanitized — 1 redaction(s)')))
  assert.ok(!text.includes('13800138000'))
})

test('RolloverCompactionEngine.summarize treats probe failures as notes-present', async () => {
  const events = [userEvent(1, 'hello')]
  const { engine } = makeEngine({
    hasNotes: async () => { throw new Error('disk unreadable') },
    lastNoteWrittenAt: async () => { throw new Error('disk unreadable') },
  })
  const result = await engine.summarize({}, { session: { id: 's3', snapshotEvents: () => events } })
  assert.ok(result.summary[0].text.includes('live in ctx_notes'))
})

test('RolloverCompactionEngine.summarize skips the notes probe without a session id', async () => {
  let probed = false
  const { engine } = makeEngine({ hasNotes: async () => { probed = true; return false } })
  const result = await engine.summarize({}, { session: { snapshotEvents: () => [userEvent(1, 'hi')] } })
  assert.equal(probed, false)
  assert.ok(result.summary[0].text.includes('Context window #2 opened.'))
})

test('buildHandoffCheckpoint renders pinned rules and mechanical facts lines', () => {
  const text = buildHandoffCheckpoint(0, true, {
    task: 'T',
    last: 'L',
    pinned: ['Never force-push to main', '必须先跑测试'],
    facts: 'files touched: /repo/src/a.js; commands run: npm test',
  })
  assert.ok(text.includes('Pinned rules (from plugin config — always apply; exact wording in ctx_history): “Never force-push to main” | “必须先跑测试”.'))
  assert.ok(text.includes('Recorded facts (mechanical, from archived tool activity — verify in ctx_history): files touched: /repo/src/a.js; commands run: npm test.'))
})

test('handoffCheckpointWorstCaseText includes facts and on-demand pinned worst cases', () => {
  const plain = handoffCheckpointWorstCaseText()
  const pinned = handoffCheckpointWorstCaseText({ pinnedCount: 2 })
  assert.ok(plain.includes('Recorded facts (mechanical'))
  assert.ok(!plain.includes('Pinned rules'))
  assert.ok(pinned.includes('Pinned rules (from plugin config'))
  assert.ok(pinned.length > plain.length)
})

test('summarize always carries pinned rules and adds facts only when notes are not fresh', async () => {
  const events = [
    { seq: 1, type: 'tool/call', time: base + 1000, data: { name: 'bash', arguments: JSON.stringify({ command: 'npm test', file_path: '/repo/src/a.js' }) } },
    { seq: 2, type: 'tool/result', time: base + 2000, data: { message: { role: 'tool', content: [{ type: 'text', text: 'Error: boom at 13800138000' }], isError: true } } },
    userEvent(3, 'latest state', base + 3000),
  ]
  const pinnedRules = ['Never force-push', '必须先跑测试', '联系 13800138000 再提交']
  const noNotes = makeEngine({ hasNotes: async () => false, pinnedConstraints: pinnedRules })
  const text = (await noNotes.engine.summarize({}, { session: { id: 's-facts', snapshotEvents: () => events } })).summary[0].text
  assert.ok(text.includes('Pinned rules (from plugin config — always apply; exact wording in ctx_history): “Never force-push” | “必须先跑测试” | “联系 【已脱敏:手机号】 再提交”.'))
  assert.ok(text.includes('Recorded facts (mechanical, from archived tool activity — verify in ctx_history): files touched: /repo/src/a.js; commands run: npm test; last tool error: Error: boom at 【已脱敏:手机号】.'))
  assert.ok(!text.includes('13800138000'))
  assert.ok(noNotes.logs.some(([, msg]) => msg.includes('handoff anchors sanitized — 2 redaction(s)')))

  const fresh = makeEngine({ hasNotes: async () => true, lastNoteWrittenAt: async () => base + 10_000, pinnedConstraints: pinnedRules })
  const freshText = (await fresh.engine.summarize({}, { session: { id: 's-facts2', snapshotEvents: () => events } })).summary[0].text
  assert.ok(freshText.includes('Pinned rules (from plugin config'))
  assert.ok(!freshText.includes('Recorded facts'))
})

test('currentTurnKeepIndex locates the first surface node of the open turn and rejects closed/absent turns', () => {
  const events = [
    { seq: 0, type: 'system/message' },
    { seq: 1, type: 'turn/start' },
    { seq: 2, type: 'user/message' },
    { seq: 7, type: 'turn/end' },
    { seq: 8, type: 'turn/start' },
    { seq: 9, type: 'user/message' },
    { seq: 11, type: 'tool/result' },
  ]
  assert.equal(currentTurnKeepIndex(events, [0, 2, 9, 11]), 2)
  assert.equal(currentTurnKeepIndex([...events, { seq: 12, type: 'turn/end' }], [0, 2, 9, 11]), null)
  assert.equal(currentTurnKeepIndex(events.slice(0, 3), [0, 2]), 1)
  assert.equal(currentTurnKeepIndex([{ seq: 8, type: 'turn/start' }], [0, 2]), null)
  assert.equal(currentTurnKeepIndex(null, [0]), null)
  assert.equal(currentTurnKeepIndex(events, null), null)
  assert.equal(currentTurnKeepIndex(events, []), null)
})

test('summarize emits the Handoff 2.0 four-section ledger, readiness, dead ends and next step with redaction', async () => {
  const events = [
    { seq: 1, type: 'tool/result', time: base + 1000, data: { message: { isError: true, content: [{ type: 'text', text: 'Error: first failure at 13800138000' }] } } },
    { seq: 2, type: 'tool/call', time: base + 2000, data: { name: 'bash', arguments: JSON.stringify({ command: 'npm test', file_path: '/repo/src/a.js' }) } },
    { seq: 3, type: 'tool/result', time: base + 3000, data: { message: { isError: true, content: [{ type: 'text', text: 'Error: latest failure token=secret' }] } } },
    userEvent(4, '请修好并跑测试', base + 4000),
    { seq: 5, type: 'assistant/message', time: base + 5000, data: { message: { role: 'assistant', content: [{ type: 'text', text: '根因已定位，已修改两个文件；下一步：跑全量测试并验证 HMR。' }] } } },
  ]
  const { engine, logs } = makeEngine({ hasNotes: async () => false })
  const text = (await engine.summarize({}, { session: { id: 's-handoff2', snapshotEvents: () => events } })).summary[0].text
  assert.ok(text.includes('Ledger — Goal & constraints:'))
  assert.ok(text.includes('Ledger — Attempts & dead ends:'))
  assert.ok(text.includes('Ledger — State & files:'))
  assert.ok(text.includes('Ledger — Next step & open questions:'))
  assert.ok(text.includes('Next step (mechanical, from last reply — verify): 下一步：跑全量测试并验证 HMR'))
  assert.ok(text.includes('Recent failed tool results (mechanical, verify in ctx_history): Error: first failure at 【已脱敏:手机号】'))
  assert.ok(text.includes('Handoff readiness: PARTIAL'))
  assert.ok(text.includes('notes=absent'))
  assert.ok(text.includes('failures=2'))
  assert.ok(!text.includes('13800138000'))
  assert.ok(logs.some(([, msg]) => msg.includes('handoff anchors sanitized')))
  // 新窗口可一眼判断缺笔记；旧有行与顺序保持兼容。
  assert.ok(text.indexOf('Handoff readiness:') < text.indexOf('Latest user request:'))
  assert.ok(text.indexOf('Handoff readiness:') < text.indexOf('Ledger — Goal & constraints:'))
})
