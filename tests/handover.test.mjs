import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ACCEPTANCE_CHARS,
  MAX_ACCEPTANCE,
  PACK_MAX_NOTES_CHARS,
  buildHandoverPack,
  extractAcceptanceCriteria,
  handoverFileName,
} from '../lib/handover.js'

const textBlock = (text) => ({ type: 'text', text })
const userMessage = (seq, text, source) => ({
  seq, time: 1000 + seq, type: 'user/message',
  data: { content: [textBlock(text)], ...(source ? { source } : {}) },
})

function sampleEvents() {
  return [
    { seq: 1, time: 1001, type: 'session/title', data: { title: '修复登录接口' } },
    userMessage(2, '请修复登录，联系 13800138000。\n验收标准：测试通过且不改配置。\n必须保留旧接口。'),
    { seq: 3, time: 1003, type: 'tool/call', data: { name: 'read', callId: 'c1', arguments: JSON.stringify({ file_path: 'src/login.js' }) } },
    { seq: 4, time: 1004, type: 'tool/call', data: { name: 'bash', callId: 'c2', arguments: JSON.stringify({ command: 'npm test -- login' }) } },
    {
      seq: 5, time: 1005, type: 'tool/result',
      data: { message: { isError: true, content: [textBlock('AssertionError: expected 200 got 500\n    at login.test.js:12')] } },
    },
    {
      seq: 6, time: 1006, type: 'assistant/message',
      data: { message: { content: [textBlock('已定位登录校验失败。下一步：修复校验并运行测试。')] } },
    },
  ]
}

test('extractAcceptanceCriteria only takes explicit human lines, bounded and newest-last', () => {
  const events = [
    userMessage(1, '验收标准：第一条'),
    userMessage(2, '这个方案能验收吗？'),
    userMessage(3, '今天天气不错，顺便聊聊。'),
    userMessage(4, 'Done when all tests pass.'),
    userMessage(5, '来源是运行时注入的验收标准：不应被当作人类原话', { kind: 'runtime-context' }),
    userMessage(6, 'Acceptance criteria: output stays byte-identical.'),
    userMessage(7, '验收标准：重复第一条'),
  ]
  const out = extractAcceptanceCriteria(events)
  assert.deepEqual(out.lines, ['all tests pass.', 'output stays byte-identical.', '重复第一条'])
  assert.equal(out.scannedMessages, 6, 'only human messages are counted/scanned')
  // Newest-first dedupe keeps the newest occurrence of an identical criterion.
  assert.deepEqual(extractAcceptanceCriteria(events, { max: 1 }).lines, ['重复第一条'])
  const long = extractAcceptanceCriteria([userMessage(1, `验收标准：${'x'.repeat(250)}`)], { max: 1 }).lines[0]
  assert.ok(long.length <= ACCEPTANCE_CHARS)
  assert.equal(MAX_ACCEPTANCE, 3)
  assert.deepEqual(extractAcceptanceCriteria([null, { type: 'user/message', data: null }]), { lines: [], scannedMessages: 1 })
})

test('buildHandoverPack emits six editable sections, notes, redacts and keeps mechanical claims honest', () => {
  const fixedNow = Date.UTC(2026, 11, 21, 0, 0, 0)
  const pack = buildHandoverPack({
    events: sampleEvents(),
    notesRaw: '## 现状\n登录接口校验路径已定位；详情见 src/login.js。',
    lastNoteAtMs: fixedNow,
    pinnedConstraints: ['提交前必须先跑测试', '不要修改配置文件'],
    sessionId: 'session/with unsafe:chars',
    windowNo: 4,
    now: fixedNow,
  })
  assert.equal(pack.generatedAt, '2026-12-21T00:00:00.000Z')
  const md = pack.markdown
  for (const heading of [
    '## 1. 目标 / Goal',
    '## 2. 已完成与死路 / Done & dead ends',
    '## 3. 未完成与下一步 / Pending & next steps',
    '## 4. 关键文件与位置 / Key files & locations',
    '## 5. 用户约束与偏好 / Constraints & preferences',
    '## 6. 验收标准 / Acceptance criteria',
    '## 工作笔记 / Working notes (ctx_notes)',
  ]) assert.ok(md.includes(heading), `missing ${heading}`)
  assert.ok(md.includes('零模型机械整理'))
  assert.ok(md.includes('可编辑草稿'))
  assert.ok(md.includes('来源会话 / Source session: `session/with unsafe:chars`'))
  assert.ok(md.includes('窗口 / Window: `#4`'))
  assert.ok(md.includes('修复登录接口'))
  assert.ok(md.includes('Latest user request'))
  assert.ok(md.includes('src/login.js'))
  assert.ok(md.includes('npm test -- login'))
  assert.ok(md.includes('AssertionError: expected 200 got 500'))
  assert.ok(md.includes('修复校验并运行测试'))
  assert.ok(md.includes('测试通过且不改配置'))
  assert.ok(md.includes('必须保留旧接口'))
  assert.ok(md.includes('提交前必须先跑测试'))
  assert.ok(md.includes('不要修改配置文件'))
  assert.ok(md.includes('登录接口校验路径已定位'))
  assert.equal(md.includes('13800138000'), false, 'generated pack must redact phone numbers')
  assert.ok(pack.redactions >= 1)
  assert.equal(pack.notesState, 'fresh')
  assert.equal(pack.notesTruncated, false)
  assert.equal(pack.readiness.notes, 'fresh')
  assert.equal(pack.metrics.acceptance, 1)
  assert.equal(pack.metrics.pinnedRules, 2)
  assert.ok(pack.metrics.constraints >= 1)
  assert.equal(pack.readiness.level, 'READY')
  assert.ok(md.includes('就绪度 / Readiness:'))
})

test('buildHandoverPack states absence/staleness instead of inventing completion', () => {
  const events = sampleEvents()
  const absent = buildHandoverPack({ events, notesRaw: '', lastNoteAtMs: null, pinnedConstraints: [], sessionId: 's-no-notes', windowNo: 1, now: 5_000_000 })
  assert.equal(absent.notesState, 'absent')
  assert.equal(absent.readiness.notes, 'absent')
  assert.ok(absent.markdown.includes('本会话没有 ctx_notes'))
  assert.ok(absent.markdown.includes('(未配置 pinnedConstraints)'))
  assert.ok(absent.markdown.includes('未做自动判定'))
  assert.equal(absent.markdown.includes('未从最后回复识别到明确下一步'), false, 'next step is present in sample events')

  const stale = buildHandoverPack({ events, notesRaw: '旧笔记', lastNoteAtMs: 1001, sessionId: 's-stale', windowNo: 2, now: 5_000_000 })
  assert.equal(stale.notesState, 'stale')
  assert.equal(stale.readiness.notes, 'stale')
  assert.ok(stale.markdown.includes('工作笔记滞后'))
  assert.ok(stale.markdown.includes('先按「最近活动」与文件核对'))
  assert.ok(stale.metrics.eventsAfterNotes > 0)

  const minimal = buildHandoverPack({ events: [], sessionId: null, windowNo: null, now: Number.NaN })
  assert.ok(minimal.markdown.includes('(未识别标题；请向用户确认目标)'))
  assert.ok(minimal.markdown.includes('(未在用户消息中识别到显式验收标准 — 请向用户确认)'))
  assert.ok(minimal.markdown.includes('(未从工具参数识别到文件路径)'))
  assert.ok(minimal.generatedAt.endsWith('Z'))
  assert.doesNotThrow(() => buildHandoverPack({ events: [null, 123, { type: 'user/message', data: null }] }))
})

test('notes are capped with an explicit notice and filenames are safe', () => {
  const raw = '笔'.repeat(PACK_MAX_NOTES_CHARS + 50)
  const pack = buildHandoverPack({ events: sampleEvents(), notesRaw: raw, lastNoteAtMs: 1_000_000_000, sessionId: 's-cap' })
  assert.equal(pack.notesTruncated, true)
  assert.equal(pack.notesChars, PACK_MAX_NOTES_CHARS)
  assert.ok(pack.markdown.includes(`笔记超过 ${PACK_MAX_NOTES_CHARS} 字符`))
  assert.ok(pack.markdown.length < raw.length + 6000, 'pack stays bounded instead of dumping unlimited notes')
  const name = handoverFileName('sess/../x y', Date.UTC(2026, 11, 21, 9, 8, 7, 6))
  assert.match(name, /^sess_\.\._x_y-20261221T090807Z\.md$/)
  assert.equal(handoverFileName('', 0).endsWith('.md'), true)
})
