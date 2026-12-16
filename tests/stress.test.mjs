import test from 'node:test'
import assert from 'node:assert/strict'
import { extractConstraints, MAX_CONSTRAINTS, MAX_CONSTRAINT_CHARS } from '../lib/constraints.js'
import { extractRecordedFacts, FACT_MAX_COMMANDS, FACT_MAX_FILES } from '../lib/facts.js'
import { buildRolloverLedgerEntry } from '../lib/ledger.js'
import { SessionArchiveReader, renderWindowListing } from '../lib/history.js'
import { currentTurnKeepIndex } from '../lib/rollover.js'
import { framedCheckpointTokenEstimate } from '../lib/state.js'

function buildLargeLog() {
  const events = []
  let seq = 0
  for (let i = 0; i < 1200; i += 1) {
    seq += 1
    if (i % 5 === 0) {
      events.push({
        seq,
        type: 'user/message',
        time: 1_700_000_000_000 + seq * 1000,
        data: { source: { kind: 'user' }, content: [{ type: 'text', text: `必须保留第 ${i} 项，不要改动配置\nDirective line ${i}` }] },
      })
    } else if (i % 7 === 0) {
      events.push({ seq, type: 'tool/call', data: { name: 'write', arguments: JSON.stringify({ file_path: `/repo/file${i}.js`, command: `echo ${i}\nrm -rf /tmp/never` }) } })
    } else if (i % 11 === 0) {
      events.push({ seq, type: 'tool/result', data: { message: { role: 'tool', content: [{ type: 'text', text: `Error: failure ${i}\nstack` }], isError: true } } })
    } else {
      events.push({ seq, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'working on it' }] } } })
    }
    if (i > 0 && i % 300 === 0) {
      seq += 1
      events.push({
        seq,
        type: 'compaction/summary',
        time: 1_700_000_000_000 + seq * 1000,
        data: { provider: 'rollover-template', shadowedSeqs: [1, 2, 3], shadowedTokenCount: 999, summary: [{ type: 'text', text: '[longscroll rollover] synthetic' }] },
      })
    }
  }
  seq += 1
  events.push({ seq, type: 'turn/start' })
  seq += 1
  const sentSeq = seq
  events.push({ seq, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '必须完成验证' }] } })
  const surfaceSeqs = events.filter((e) => e.type === 'user/message' && e.data?.source?.kind === 'user').map((e) => e.seq)
  return { events, surfaceSeqs, sentSeq }
}

test('stress: bounded extractors, archive reader and window math stay stable across repeated scans', () => {
  const { events, surfaceSeqs, sentSeq } = buildLargeLog()
  for (let round = 0; round < 25; round += 1) {
    const constraints = extractConstraints(events)
    assert.ok(constraints.lines.length > 0 && constraints.lines.length <= MAX_CONSTRAINTS)
    for (const line of constraints.lines) {
      assert.ok(line.length <= MAX_CONSTRAINT_CHARS)
      assert.ok(!line.includes('skill catalog'))
    }
    const facts = extractRecordedFacts(events)
    assert.ok(facts.files.length <= FACT_MAX_FILES && facts.commands.length <= FACT_MAX_COMMANDS)
    assert.ok(facts.lastError.startsWith('Error: failure'))
    assert.deepEqual(extractRecordedFacts(events), facts)

    const reader = new SessionArchiveReader(events, 300)
    const windows = reader.listWindows()
    assert.equal(windows.length, 3)
    const listing = renderWindowListing(windows)
    assert.ok(listing.includes('window #1: seqs 1–3'))
    const hits = reader.search('directive line', false, 3)
    assert.ok(/^\d+ hit\(s\):/.test(hits))
    assert.ok(hits.includes('showing first 3 of'))
    const summarySeq = events.find((e) => e.type === 'compaction/summary').seq
    assert.ok(reader.readSeqs([summarySeq]).includes('synthetic'))
    assert.ok(reader.archivedTokenCount() === 2997)

    assert.equal(currentTurnKeepIndex(events, surfaceSeqs), surfaceSeqs.indexOf(sentSeq))
    const entry = buildRolloverLedgerEntry({ generation: windows.length, trigger: 'pressure', sessionId: 's', shadowedEvents: 3, shadowedTokens: 999 }, new Date(0))
    assert.equal(entry.windowNo, windows.length + 2)
  }
})

test('stress: framed checkpoint estimate grows with pinned rules and stays deterministic', () => {
  const estimator = (message) => Math.ceil(message.content.map((block) => block.text).join('').length / 4)
  const plain = framedCheckpointTokenEstimate(estimator)
  const pinned = framedCheckpointTokenEstimate(estimator, { pinnedCount: 3 })
  assert.ok(framedCheckpointTokenEstimate(estimator) === plain)
  assert.ok(pinned > plain)
  assert.ok(framedCheckpointTokenEstimate(estimator, { pinnedCount: 0 }) === plain)
})
