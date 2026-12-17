import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NotesStore, parseSegments, sanitizeSessionId } from '../lib/notes.js'

test('sanitizeSessionId keeps safe chars and rejects empty output', () => {
  assert.equal(sanitizeSessionId('session-a_b'), 'session-a_b')
  assert.equal(sanitizeSessionId('a/b?c'), 'a_b_c')
  assert.throws(() => sanitizeSessionId(''), /sanitized to an empty string/)
})

test('parseSegments splits the canonical markdown', () => {
  const markdown = '## notes 1 — 2026-01-01T00:00:00.000Z full replace\nhello\n\n## notes 2 — 2026-01-02T00:00:00.000Z title here\nline1\nline2\n'
  const segments = parseSegments(markdown)
  assert.equal(segments.length, 2)
  assert.deepEqual(segments[0], { index: 1, writtenAt: '2026-01-01T00:00:00.000Z', title: 'full replace', text: 'hello' })
  assert.deepEqual(segments[1], { index: 2, writtenAt: '2026-01-02T00:00:00.000Z', title: 'title here', text: 'line1\nline2' })
  assert.deepEqual(parseSegments(''), [])
})

test('NotesStore write / read / append / search / freshness', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dls-notes-'))
  try {
    const store = new NotesStore(root)
    const sid = 'session-test-1'
    assert.equal(await store.hasNotes(sid), false)
    assert.equal(await store.read(sid, undefined, 1000), '(notes are empty — write ctx_notes before the next rollover)')
    assert.equal(await store.lastWrittenAtMs(sid), null)

    await store.write(sid, 'goal: ship the release\nnext: verify\n')
    assert.equal(await store.hasNotes(sid), true)
    const first = await store.read(sid, undefined, 1000)
    assert.ok(first.startsWith('## notes 1 — '))
    assert.ok(first.includes('goal: ship the release'))
    assert.equal(typeof await store.lastWrittenAtMs(sid), 'number')

    const idx = await store.append(sid, 'handoff', 'decisions: use rollover')
    assert.equal(idx, 2)
    const seg2 = await store.read(sid, 2, 1000)
    assert.ok(seg2.includes('handoff') && seg2.includes('decisions: use rollover'))
    await assert.rejects(() => store.read(sid, 9, 1000), /no notes segment #9/)

    const hits = await store.search(sid, 'ROLLOVER', 1000)
    assert.ok(hits.includes('#2 handoff'))
    assert.equal(await store.search(sid, 'zzz-nope', 1000), '(no notes segment matches "zzz-nope")')
    await assert.rejects(() => store.search(sid, '   ', 1000), /non-empty keyword/)
    assert.ok((await store.estimateSizeTokens(sid)) > 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('NotesStore append starts at segment 1 when no file exists', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dls-notes-'))
  try {
    const store = new NotesStore(root)
    assert.equal(await store.append('s2', '', 'untitled body'), 1)
    const text = await store.read('s2', undefined, 1000)
    assert.ok(text.includes('(untitled)'))
    assert.ok(text.includes('untitled body'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('NotesStore.readForHandoff returns empty for missing notes and a bounded verbatim text otherwise', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dls-notes-inline-'))
  try {
    const store = new NotesStore(root)
    assert.equal(await store.readForHandoff('missing-session', 100), '')
    const body = 'goal: inline notes handoff\nnext: verify staging'
    await store.write('s-inline', body)
    const full = await store.readForHandoff('s-inline', 1000)
    assert.ok(full.startsWith('## notes 1 — '))
    assert.ok(full.includes(body))
    assert.ok(full.endsWith('next: verify staging'))
    const tiny = await store.readForHandoff('s-inline', 8)
    assert.ok(tiny.includes('[truncated: ctx_notes inline exceeded the 8-token output budget'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
