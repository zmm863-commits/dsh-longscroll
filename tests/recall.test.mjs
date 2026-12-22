import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildRecallTerms,
  recallArchivedWindows,
  recallWorstCaseText,
} from '../lib/recall.js'

const base = 1_700_000_000_000
function ev(seq, type, data = {}) {
  return { seq, type, time: base + seq * 1000, data }
}
function summary(seq, shadowedSeqs, tokens) {
  return ev(seq, 'compaction/summary', {
    summary: [{ type: 'text', text: '[longscroll rollover] Context window opened.' }],
    shadowedSeqs,
    shadowedTokenCount: tokens,
    shadowedRange: { start: shadowedSeqs[0], end: shadowedSeqs[shadowedSeqs.length - 1] },
  })
}

function archiveEvents() {
  return [
    ev(0, 'system/message', {}),
    ev(1, 'user/message', { content: [{ type: 'text', text: '修复 auth 中间件的重试逻辑' }] }),
    ev(2, 'tool/call', { name: 'read', arguments: JSON.stringify({ file_path: 'src/auth/middleware.js' }) }),
    ev(3, 'tool/result', { message: { role: 'tool', content: [{ type: 'text', text: 'export function authRetry() { /* middleware */ }' }] } }),
    summary(4, [1, 2, 3], 120),
    ev(5, 'user/message', { content: [{ type: 'text', text: '更新 README 里的安装步骤' }] }),
    ev(6, 'tool/call', { name: 'read', arguments: JSON.stringify({ file_path: 'README.md' }) }),
    ev(7, 'tool/result', { message: { role: 'tool', content: [{ type: 'text', text: '# Install guide' }] } }),
    summary(8, [5, 6, 7], 80),
    ev(9, 'user/message', { content: [{ type: 'text', text: 'auth 中间件的重试测试还是失败，继续看' }] }),
  ]
}

test('buildRecallTerms prioritizes files, ASCII words and CJK bigrams with bounds', () => {
  const terms = buildRecallTerms({ hint: { task: '修复 auth 登录', userAsk: '检查 src/auth/middleware.js 的 retry 逻辑', files: ['src/auth/middleware.js'] } })
  assert.ok(terms.includes('middleware.js'))
  assert.ok(terms.includes('retry'))
  assert.ok(terms.includes('auth'))
  assert.ok(terms.some((term) => term === '检查' || term === '逻辑'))
  assert.equal(new Set(terms).size, terms.length)
  assert.ok(terms.length <= 24)
  assert.equal(buildRecallTerms({ hint: {} }).length, 0)
})

test('recallArchivedWindows ranks matching archived window cards and keeps output bounded', () => {
  const events = archiveEvents()
  const result = recallArchivedWindows(events, {
    hint: { userAsk: 'auth middleware retry test 失败', files: ['src/auth/middleware.js'] },
    topK: 2,
    maxChars: 900,
  })
  assert.ok(result.text.includes('Related archived windows (auto-recall'))
  assert.ok(result.text.includes('old window #1'))
  assert.ok(result.text.includes('seqs 1–3'))
  assert.ok(result.text.includes('auth'))
  assert.ok(!result.text.includes('old window #2'))
  assert.equal(result.count, 1)
  assert.ok(result.windows.includes(1))
  assert.ok(result.text.length <= 900)
  // Pointer block only: original tool output text must not be copied into the anchor.
  assert.ok(!result.text.includes('export function authRetry'))
})

test('recallArchivedWindows returns empty when nothing matches or disabled by bounds', () => {
  const events = archiveEvents()
  assert.equal(recallArchivedWindows(events, { hint: { userAsk: 'zzzz-unrelated-token' } }).text, '')
  assert.equal(recallArchivedWindows(events, { hint: { userAsk: 'auth' }, topK: 0 }).text, '')
  assert.equal(recallArchivedWindows(events, { hint: { userAsk: 'auth' }, maxChars: 50 }).text, '')
  assert.equal(recallArchivedWindows([], { hint: { userAsk: 'auth' } }).text, '')
  // No archived windows yet (only live messages) → nothing to recall.
  assert.equal(recallArchivedWindows([ev(1, 'user/message', { content: [{ type: 'text', text: 'auth' }] })], { hint: { userAsk: 'auth' } }).text, '')
})

test('recall respects a very small maxChars by dropping cards instead of overflowing', () => {
  const events = archiveEvents()
  const result = recallArchivedWindows(events, { hint: { userAsk: 'auth README' }, topK: 3, maxChars: 260 })
  assert.ok(result.text.length <= 260)
})

test('recallWorstCaseText is bounded and matches the maxChars budget', () => {
  const text = recallWorstCaseText({ maxChars: 900 })
  assert.equal(text.length, 900)
  assert.ok(text.startsWith('Related archived windows (auto-recall'))
  assert.equal(recallWorstCaseText({ maxChars: 0 }), '')
  assert.ok(recallWorstCaseText({ maxChars: 20 }).length <= 20)
})
