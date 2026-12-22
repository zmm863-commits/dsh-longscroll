import test from 'node:test'
import assert from 'node:assert/strict'
import {
  annotateEntityAwareness,
  extractToolCallEntities,
  planPruneCandidates,
} from '../lib/prune.js'

function call(seq, callId, args, turn = 1) {
  return { seq, type: 'tool/call', data: { callId, name: 'read', arguments: JSON.stringify(args), turn } }
}
function result(seq, callId, turn = 1) {
  return { seq, type: 'tool/result', data: { callId, turn, message: { content: [{ type: 'text', text: 'x' }] } } }
}

test('extractToolCallEntities reads file paths and command first lines deterministically', () => {
  assert.deepEqual(extractToolCallEntities(call(1, 'c1', { file_path: 'src\\Auth\\Middleware.js' })), ['file:src/auth/middleware.js'])
  assert.deepEqual(extractToolCallEntities(call(2, 'c2', { path: ['a.js', 'https://example.com/x'] })), ['file:a.js'])
  assert.deepEqual(extractToolCallEntities(call(3, 'c3', { command: 'npm test -- --runInBand\nsecond line ignored' })), ['cmd:npm test -- --runinband'])
  assert.deepEqual(extractToolCallEntities(call(4, 'c4', { query: 'no entities here' })), [])
  assert.deepEqual(extractToolCallEntities({ seq: 5, type: 'tool/result', data: {} }), [])
  assert.deepEqual(extractToolCallEntities({ seq: 6, type: 'tool/call', data: { arguments: '{bad json' } }), [])
})

test('old reads of a file touched by a later call are superseded; current-turn reads are protected', () => {
  const events = [
    call(8, 'c1', { file_path: 'src/a.js' }, 1),
    result(10, 'c1', 1),
    call(18, 'c2', { file_path: 'src/a.js' }, 2),
    result(20, 'c2', 2),
    call(25, 'c3', { file_path: 'src/b.js' }, 2),
    result(30, 'c3', 2),
    { seq: 35, type: 'turn/start', data: { turn: 2 } },
    call(40, 'c4', { file_path: 'src/c.js' }, 2),
    result(50, 'c4', 2),
  ]
  const items = [
    { seq: 10, callId: 'c1', chars: 20000, turn: 1 },
    { seq: 20, callId: 'c2', chars: 20000, turn: 2 },
    { seq: 30, callId: 'c3', chars: 5000, turn: 2 },
    { seq: 50, callId: 'c4', chars: 18000, turn: null },
    { seq: 60, callId: 'unknown', chars: 13000, turn: 1 },
  ]
  const annotated = annotateEntityAwareness(items, events, { currentTurn: 2 })
  const bySeq = new Map(annotated.items.map((item) => [item.seq, item]))
  assert.equal(bySeq.get(10).superseded, true, 'the old read of src/a.js is superseded by the later call seq 18')
  assert.equal(bySeq.get(10).protectedByEntity, false)
  // Wait: item.seq 10 is the result, later call seq 18 > 10 → superseded.
  assert.equal(bySeq.get(20).protectedByEntity, true)
  assert.equal(bySeq.get(30).protectedByEntity, true)
  assert.equal(bySeq.get(50).protectedByEntity, true)
  assert.equal(bySeq.get(60).protectedByEntity, false)
  assert.ok(annotated.protectedCount >= 3)
})

test('planPruneCandidates prioritizes superseded results, skips protected ones and preserves keepRecent', () => {
  const items = [
    { seq: 10, chars: 20000, turn: 1, superseded: false, protectedByEntity: false },
    { seq: 20, chars: 18000, turn: 1, superseded: true, protectedByEntity: false },
    { seq: 30, chars: 25000, turn: 2, superseded: false, protectedByEntity: true },
    { seq: 40, chars: 15000, turn: 2, superseded: false, protectedByEntity: false },
    { seq: 50, chars: 9000, turn: 2, superseded: false, protectedByEntity: false },
  ]
  const ordered = planPruneCandidates(items, { keepRecent: 1, minChars: 12000, currentTurn: 2 })
  // seq 50 is recent (kept), seq 30 is protected; superseded seq 20 leads older group.
  assert.deepEqual(ordered.map((item) => item.seq), [20, 10, 40])
  // Without entity fields it behaves like the old ordering (older by size desc, then current turn).
  const legacy = planPruneCandidates(items.map(({ seq, chars, turn }) => ({ seq, chars, turn })), { keepRecent: 1, minChars: 12000, currentTurn: 2 })
  assert.deepEqual(legacy.map((item) => item.seq), [10, 20, 30, 40])
})

test('annotations on entity-less inputs do not change eligibility', () => {
  const items = [{ seq: 1, chars: 20000, turn: 1 }, { seq: 2, chars: 15000, turn: 1 }]
  const annotated = annotateEntityAwareness(items, [{ seq: 1, type: 'tool/call', data: { callId: 'c', arguments: '{}' } }], { currentTurn: 1 })
  assert.equal(annotated.items.every((item) => item.protectedByEntity === false && item.superseded === false), true)
  assert.deepEqual(planPruneCandidates(annotated.items, { keepRecent: 0, minChars: 1000, currentTurn: 1 }).map((item) => item.seq), [1, 2])
})
