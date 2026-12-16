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
