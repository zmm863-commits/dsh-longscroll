import test from 'node:test'
import assert from 'node:assert/strict'
import { SessionArchiveReader, eventText, renderWindowListing, sessionEvents } from '../lib/history.js'

const base = 1_700_000_000_000
function ev(seq, type, data = {}, extra = {}) {
  return { seq, type, time: base + seq * 1000, data, ...extra }
}

const summary = {
  summary: [{ type: 'text', text: '[longscroll rollover] Context window #2 opened.' }],
  shadowedSeqs: [1, 2],
  shadowedTokenCount: 120,
  shadowedRange: { start: 1, end: 2 },
}

const events = [
  ev(0, 'system/message', {}),
  ev(1, 'user/message', { content: [{ type: 'text', text: 'hello world' }] }),
  ev(2, 'assistant/message', { message: { content: [{ type: 'text', text: 'reply text' }, { type: 'tool-call', name: 'bash', arguments: '{"cmd":"ls"}' }] } }),
  ev(3, 'tool/call', { name: 'bash', arguments: '{"cmd":"pwd"}' }),
  ev(4, 'compaction/summary', summary),
  ev(5, 'user/message', { content: [{ type: 'text', text: 'after rollover' }] }),
]

test('sessionEvents requires snapshotEvents and otherwise returns the snapshot', () => {
  assert.throws(() => sessionEvents({}), /does not expose snapshotEvents\(\)/)
  const session = { snapshotEvents: () => events }
  assert.equal(sessionEvents(session), events)
})

test('eventText projects conversation events, tool calls, and rollover summaries', () => {
  assert.equal(eventText(events[0]), '')
  assert.equal(eventText(events[1]), 'hello world')
  assert.ok(eventText(events[2]).includes('reply text'))
  assert.ok(eventText(events[2]).includes('bash'))
  assert.ok(eventText(events[3]).includes('pwd'))
  assert.equal(eventText(events[4]), '[longscroll rollover] Context window #2 opened.')
})

test('SessionArchiveReader lists windows, reads seqs and searches', () => {
  const reader = new SessionArchiveReader(events, 8192)
  const windows = reader.listWindows()
  assert.equal(windows.length, 1)
  assert.deepEqual(windows[0], { index: 1, startSeq: 1, endSeq: 2, shadowedSeqs: [1, 2], shadowedTokenCount: 120, at: new Date(base + 4000).toISOString(), provider: null })
  assert.equal(reader.archivedTokenCount(), 120)

  const read = reader.readSeqs([1, 4])
  assert.ok(read.includes('── seq 1 · user/message ──'))
  assert.ok(read.includes('hello world'))
  assert.ok(read.includes('── seq 4 · compaction/summary ──'))
  assert.ok(read.includes('[longscroll rollover]'))
  assert.throws(() => reader.readSeqs([99]), /no archived event with seq 99/)
  assert.throws(() => reader.readSeqs([]), /requires at least one seq/)

  const archivedHits = reader.search('bash', true)
  assert.ok(archivedHits.startsWith('1 hit(s):'))
  assert.ok(archivedHits.includes('seq 2'))
  const allHits = reader.search('bash', false)
  assert.ok(allHits.startsWith('2 hit(s):'))
  assert.equal(reader.search('zzzz-nope'), '(no archived event matches "zzzz-nope" — retry with archivedOnly=false to search the live window too)')
  const liveOnly = new SessionArchiveReader([ev(1, 'user/message', { content: [{ type: 'text', text: 'zzzz-nope' }] })], 8192).search('zzzz-nope')
  assert.ok(liveOnly.startsWith('1 hit(s):'))
  assert.equal(reader.search('zzzz', false), '(no event matches "zzzz")')
})

test('prune-shadowed tool results stay readable and archivedOnly-searchable; replacements are live until rollover', () => {
  const originalText = 'ORIGINAL_NEEDLE ' + 'payload '.repeat(40)
  const pruneStream = [
    ev(1, 'tool/result', { message: { role: 'tool', content: [{ type: 'text', text: originalText }], source: { callId: 'c1' } } }),
    ev(2, 'compaction/prune', { shadowedRange: { start: 1, end: 1 }, shadowedSeqs: [1], shadowedTokenCount: 88 }),
    ev(3, 'tool/result', { message: { role: 'tool', content: [{ type: 'text', text: '[longscroll] pruned tool output (original seq 1, 460 chars; full content retained in the session log — restore with ctx_history read seqs=[1]).' }], source: { callId: 'c1' } } }),
    ev(4, 'user/message', { content: [{ type: 'text', text: 'later' }] }),
  ]
  const reader = new SessionArchiveReader(pruneStream, 8192)
  assert.equal(reader.listWindows().length, 0, 'pruning is not a rollover window')
  assert.equal(reader.archivedSeqs().has(1), true)
  assert.equal(reader.archivedSeqs().has(3), false)
  assert.equal(reader.archivedTokenCount(), 0)
  const archivedHits = reader.search('ORIGINAL_NEEDLE', true)
  assert.ok(archivedHits.startsWith('1 hit(s):'))
  assert.ok(archivedHits.includes('seq 1'))
  assert.ok(reader.search('ORIGINAL_NEEDLE', false).includes('seq 1'))
  assert.ok(reader.search('payload', true).includes('seq 1'))
  assert.ok(reader.readSeqs([1]).includes('ORIGINAL_NEEDLE'))
  assert.ok(reader.readSeqs([3]).includes('[longscroll] pruned tool output'))
})

test('SessionArchiveReader truncates oversized reads and searches', () => {
  const big = Array.from({ length: 2000 }, (_, i) => `word${i}`).join(' ')
  const reader = new SessionArchiveReader([ev(1, 'user/message', { content: [{ type: 'text', text: big }] })], 100)
  const out = reader.readSeqs([1])
  assert.ok(out.includes('[truncated: ctx_history read seq 1 exceeded the 100-token output budget'))
})

test('renderWindowListing explains sparsity and the live window', () => {
  assert.equal(renderWindowListing([]), '(no rollover has happened yet — the whole conversation is still in the live window)\nlive window: #1')
  const listing = renderWindowListing([{ index: 1, startSeq: 8, endSeq: 10, shadowedSeqs: [8, 9, 10], shadowedTokenCount: 42 }])
  assert.ok(listing.includes('window #1: seqs 8–10 (3 events, ~42 tokens archived)'))
  assert.ok(listing.includes('seq gaps are expected'))
  assert.ok(listing.includes('live window: #2'))
})

test('SessionArchiveReader search reports the full total and honors limit', () => {
  const many = [
    ev(1, 'user/message', { content: [{ type: 'text', text: 'needle one' }] }),
    ev(2, 'user/message', { content: [{ type: 'text', text: 'needle two' }] }),
    ev(3, 'user/message', { content: [{ type: 'text', text: 'needle three' }] }),
  ]
  const reader = new SessionArchiveReader(many, 8192)
  const limited = reader.search('needle', false, 1)
  assert.ok(limited.startsWith('3 hit(s):'))
  assert.ok(limited.includes('seq 1'))
  assert.ok(!limited.includes('seq 2'))
  assert.ok(limited.includes('showing first 1 of 3 matches'))
  const all = reader.search('needle', false, 5)
  assert.ok(all.startsWith('3 hit(s):'))
  assert.ok(!all.includes('showing first'))
  const zero = reader.search('needle', false, 0)
  assert.ok(zero.startsWith('3 hit(s):'))
})

test('windows expose archive time and provider when the summary recorded them', () => {
  const event = ev(4, 'compaction/summary', { ...summary, provider: 'rollover-template' })
  const reader = new SessionArchiveReader([event], 8192)
  const window = reader.listWindows()[0]
  assert.equal(window.provider, 'rollover-template')
  assert.equal(window.at, new Date(base + 4000).toISOString())
  const listing = renderWindowListing(reader.listWindows())
  assert.ok(listing.includes('at 2023-11-14 22:13Z'))
  assert.ok(listing.includes('by rollover-template'))
})

test('windowCards summarizes each archived window and renderWindowListing attaches cards', () => {
  const first = {
    summary: [{ type: 'text', text: '[longscroll rollover] Context window #2 opened.' }],
    shadowedSeqs: [1, 2, 3, 4],
    shadowedTokenCount: 300,
    shadowedRange: { start: 1, end: 4 },
  }
  const second = {
    summary: [{ type: 'text', text: '[longscroll rollover] Context window #3 opened.' }],
    shadowedSeqs: [6, 7],
    shadowedTokenCount: 120,
    shadowedRange: { start: 6, end: 7 },
  }
  const stream = [
    ev(1, 'user/message', { content: [{ type: 'text', text: 'build the login page' }] }),
    ev(2, 'tool/call', { name: 'bash', arguments: '{"command":"npm test","file_path":"/repo/src/login.js"}' }),
    ev(3, 'tool/result', { message: { isError: true, content: [{ type: 'text', text: 'Error: test failed in login.js' }] } }),
    ev(4, 'assistant/message', { message: { content: [{ type: 'text', text: 'working on it' }] } }),
    ev(5, 'compaction/summary', first),
    ev(6, 'user/message', { content: [{ type: 'text', text: 'now deploy it' }] }),
    ev(7, 'tool/call', { name: 'bash', arguments: '{"command":"npm run deploy","file_path":"/repo/deploy.sh"}' }),
    ev(9, 'compaction/summary', second),
    ev(10, 'user/message', { content: [{ type: 'text', text: 'live' }] }),
  ]
  const reader = new SessionArchiveReader(stream, 8192)
  assert.deepEqual(reader.listWindows().map((w) => w.shadowedSeqs), [[1, 2, 3, 4], [6, 7]])
  const cards = reader.windowCards()
  assert.equal(cards.length, 2)
  assert.equal(cards[0].index, 1)
  assert.equal(cards[0].ask, 'build the login page')
  assert.deepEqual(cards[0].files, ['/repo/src/login.js'])
  assert.deepEqual(cards[0].commands, ['npm test'])
  assert.ok(cards[0].lastError.includes('Error: test failed'))
  assert.equal(cards[0].failureCount, 1)
  assert.equal(cards[1].ask, 'now deploy it')
  assert.deepEqual(cards[1].files, ['/repo/deploy.sh'])
  assert.deepEqual(cards[1].commands, ['npm run deploy'])
  assert.equal(cards[1].failureCount, 0)

  const listing = renderWindowListing(reader.listWindows(), cards)
  assert.ok(listing.includes('window #1: seqs 1–4'))
  assert.ok(listing.includes('card: ask: build the login page'))
  assert.ok(listing.includes('files: /repo/src/login.js'))
  assert.ok(listing.includes('commands: npm test'))
  assert.ok(listing.includes('failed tools: 1'))
  assert.ok(listing.includes('window #2: seqs 6–7'))
  assert.ok(listing.includes('card: ask: now deploy it'))
  assert.ok(listing.includes('commands: npm run deploy'))
  // Existing shape remains intact when cards are not supplied (backward compatible).
  assert.equal(renderWindowListing(reader.listWindows()).includes('card:'), false)
})

test('search ranks by BM25 relevance and returns the score alongside preview', () => {
  const stream = [
    ev(1, 'user/message', { content: [{ type: 'text', text: 'alpha beta' }] }),
    ev(2, 'user/message', { content: [{ type: 'text', text: 'alpha alpha beta beta beta' }] }),
    ev(3, 'user/message', { content: [{ type: 'text', text: 'alpha beta ' + 'filler '.repeat(120) }] }),
    ev(4, 'user/message', { content: [{ type: 'text', text: 'unrelated content' }] }),
  ]
  const reader = new SessionArchiveReader(stream, 8192)
  const out = reader.search('alpha beta', false, 50)
  assert.ok(out.startsWith('3 hit(s):'))
  const lines = out.split('\n').slice(1)
  assert.ok(lines[0].includes('seq 2'), 'the densest match should rank first: ' + lines[0])
  assert.ok(lines[0].includes('score '))
  assert.ok(out.indexOf('seq 2') < out.indexOf('seq 1'))
  // Long filler document is length-normalized below the concise matches.
  assert.ok(out.indexOf('seq 1') < out.indexOf('seq 3'))
  // Multi-term query is AND: no event has both missing term and alpha.
  assert.equal(new SessionArchiveReader([ev(1, 'user/message', { content: [{ type: 'text', text: 'alpha only' }] })], 8192).search('alpha beta', false), '(no event matches "alpha beta")')
})

test('search filters by window, tool, file and error results, and composes with limit', () => {
  const first = { summary: [{ type: 'text', text: '[longscroll rollover] x' }], shadowedSeqs: [1, 2, 3], shadowedTokenCount: 50 }
  const second = { summary: [{ type: 'text', text: '[longscroll rollover] y' }], shadowedSeqs: [5, 6], shadowedTokenCount: 50 }
  const stream = [
    ev(1, 'tool/call', { name: 'bash', arguments: '{"command":"deploy alpha","file_path":"/repo/src/app.js"}' }),
    ev(2, 'tool/result', { message: { isError: true, content: [{ type: 'text', text: 'deploy failed in /repo/src/app.js: permission denied' }] } }),
    ev(3, 'user/message', { content: [{ type: 'text', text: 'deploy alpha discuss' }] }),
    ev(4, 'compaction/summary', first),
    ev(5, 'tool/call', { name: 'bash', arguments: '{"command":"deploy beta","file_path":"/repo/lib/other.js"}' }),
    ev(6, 'user/message', { content: [{ type: 'text', text: 'deploy alpha later' }] }),
    ev(7, 'compaction/summary', second),
    ev(8, 'tool/call', { name: 'bash', arguments: '{"command":"deploy live","file_path":"/repo/src/app.js"}' }),
  ]
  const reader = new SessionArchiveReader(stream, 8192)
  const all = reader.search('deploy', false)
  assert.ok(all.startsWith('6 hit(s):'))
  assert.ok(reader.search('deploy', true).startsWith('5 hit(s):'))
  const window1 = reader.search('deploy', false, 50, { window: 1 })
  assert.ok(window1.startsWith('3 hit(s):'))
  assert.ok(window1.includes('seq 1') && window1.includes('seq 2') && window1.includes('seq 3'))
  assert.equal(window1.includes('seq 5'), false)
  const window2 = reader.search('deploy', false, 50, { window: 2 })
  assert.ok(window2.startsWith('2 hit(s):'))
  assert.ok(window2.includes('seq 5') && window2.includes('seq 6'))
  assert.equal(window2.includes('seq 1'), false)
  const bash = reader.search('deploy', false, 50, { tool: 'bash' })
  assert.ok(bash.startsWith('3 hit(s):'))
  assert.ok(bash.includes('seq 1') && bash.includes('seq 5') && bash.includes('seq 8'))
  assert.equal(bash.includes('user/message'), false)
  const file = reader.search('deploy', false, 50, { file: 'src/app.js' })
  assert.ok(file.startsWith('3 hit(s):'))
  assert.ok(file.includes('seq 1') && file.includes('seq 2') && file.includes('seq 8'))
  const errors = reader.search('deploy', false, 50, { errors: true })
  assert.ok(errors.startsWith('1 hit(s):'))
  assert.ok(errors.includes('seq 2'))
  assert.ok(errors.includes('permission denied'))
  const composed = reader.search('deploy', false, 1, { window: 1, file: 'src/app.js', errors: true })
  assert.ok(composed.startsWith('1 hit(s):'))
  assert.ok(composed.includes('seq 2'))
  const none = reader.search('deploy', false, 50, { window: 99 })
  assert.equal(none, '(no event matches "deploy")')
})
