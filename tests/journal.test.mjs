import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildSessionJournal,
  installJournalHooks,
  journalWorkspaceKey,
  JournalStore,
  renderJournalInjection,
} from '../lib/journal.js'
import { buildTaskCardView } from '../lib/task-card.js'

const at = (iso) => Date.parse(iso)

function makeEvents() {
  return [
    { seq: 1, time: 1, type: 'user/message', data: { content: '请修复 token=sk-abcdefghijklmnopqrstuvwxyz123456 的问题，目标是让测试通过。' } },
    { seq: 2, time: 2, type: 'assistant/message', data: { content: '下一步：先跑测试。' } },
    { seq: 3, time: 3, type: 'tool/call', data: { name: 'read', arguments: JSON.stringify({ path: '/tmp/a.js' }) } },
    { seq: 4, time: 4, type: 'tool/result', data: { name: 'read', isError: true, content: 'Error: boom' } },
    { seq: 5, time: 5, type: 'todo/write', data: { todos: [{ content: '修测试', status: 'in_progress' }, { content: '写文档', status: 'pending' }] } },
    ...Array.from({ length: 6 }, (_, index) => ({ seq: 6 + index, time: 6 + index, type: 'tool/call', data: { name: 'bash' } })),
  ]
}

test('buildSessionJournal produces bounded, redacted summary from task card + events', () => {
  const events = makeEvents()
  const card = buildTaskCardView({ events })
  const journal = buildSessionJournal({
    taskCard: card,
    events,
    notesRaw: '当前进度：API_KEY=sk-1234567890abcdef1234567890abcdef 已定位。',
    lastNoteAtMs: 100,
    sessionId: 'session-abc',
    now: at('2026-12-22T00:00:00Z'),
    maxChars: 800,
  })
  assert.ok(journal.markdown.length <= 800)
  assert.equal(journal.chars, journal.markdown.length)
  assert.ok(journal.markdown.includes('session-abc'))
  assert.ok(journal.markdown.includes('Goal:'))
  assert.ok(journal.markdown.includes('Pending:'))
  assert.ok(journal.markdown.includes('修测试'))
  assert.ok(journal.markdown.includes('Todo:'))
  assert.ok(!journal.markdown.includes('sk-abcdefghijklmnopqrstuvwxyz123456'))
  assert.ok(journal.markdown.includes('脱敏'))
  assert.ok(journal.markdown.includes('Notes'))
})

test('buildSessionJournal truncates only when necessary and never exceeds maxChars', () => {
  const long = '很长的一段进度说明。'.repeat(400)
  const card = buildTaskCardView({ events: [{ seq: 1, time: 1, type: 'user/message', data: { content: long } }] })
  const journal = buildSessionJournal({ taskCard: card, events: [], notesRaw: long, sessionId: 's', now: 1, maxChars: 300 })
  assert.ok(journal.chars <= 300)
  assert.equal(journal.truncated, true)
  assert.ok(journal.markdown.includes('truncated'))
})

test('JournalStore keeps per-workspace files, enforces before/exclude/age filters', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ls-journal-'))
  const store = new JournalStore(root)
  const cwd = '/workspace/a'
  const old = await store.write({ cwd, sessionId: 'session-old', markdown: '# prev', now: at('2026-12-20T00:00:00Z') })
  assert.equal(await readFile(old.file, 'utf8').then((text) => JSON.parse(text).sessionId), 'session-old')
  await store.write({ cwd, sessionId: 'session-new', markdown: '# newer', now: at('2026-12-21T00:00:00Z') })
  await store.write({ cwd: '/workspace/b', sessionId: 'session-other', markdown: '# other', now: at('2026-12-21T00:00:00Z') })
  const selected = store.latestBefore(cwd, {
    beforeMs: at('2026-12-21T12:00:00Z'),
    excludeSessionId: null,
    now: at('2026-12-22T00:00:00Z'),
  })
  assert.equal(selected.sessionId, 'session-new')
  assert.equal(store.latestBefore(cwd, {
    beforeMs: at('2026-12-21T12:00:00Z'),
    excludeSessionId: 'session-new',
    now: at('2026-12-22T00:00:00Z'),
  }).sessionId, 'session-old')
  assert.equal(store.latestBefore(cwd, {
    beforeMs: at('2026-12-20T12:00:00Z'),
    excludeSessionId: null,
    now: at('2026-12-22T00:00:00Z'),
  }).sessionId, 'session-old')
  assert.equal(store.latestBefore(cwd, {
    beforeMs: at('2026-12-20T00:00:00Z'),
    excludeSessionId: null,
    now: at('2026-12-22T00:00:00Z'),
  }), null)
  assert.equal(store.latestBefore('/workspace/b', {
    beforeMs: at('2026-12-21T00:01:00Z'),
    excludeSessionId: null,
    now: at('2026-12-22T00:00:00Z'),
  }).sessionId, 'session-other')
  assert.throws(() => journalWorkspaceKey(''), /cwd/)
  const mode = (await stat(old.file)).mode & 0o777
  assert.equal(mode, 0o600)
  // Corrupt files are skipped, not thrown.
  await writeFile(join(store.dirFor(cwd), 'junk.json'), '{bad json')
  assert.equal(store.latestBefore(cwd, {
    beforeMs: at('2026-12-21T12:00:00Z'),
    excludeSessionId: 'session-new',
    now: at('2026-12-22T00:00:00Z'),
  }).sessionId, 'session-old')
})

test('renderJournalInjection marks the journal as historical context, not a new instruction', () => {
  const text = renderJournalInjection({ markdown: '# LongScroll session journal\nGoal: x' })
  assert.ok(text.includes('不是新指令'))
  assert.ok(text.includes('# LongScroll session journal'))
  assert.equal(renderJournalInjection(null), '')
})

test('installJournalHooks injects once into a genuinely new top-level session, skips old sessions, and writes on turn/end', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ls-journal-hooks-'))
  const store = new JournalStore(root)
  const cwd = '/workspace/c'
  await store.write({ cwd, sessionId: 'prev', markdown: '# prev journal\nGoal: 继续做', now: at('2026-12-21T00:00:00Z') })
  const handlers = {}
  const ctx = {
    on(event, handler) {
      handlers[event] = handler
      return () => { delete handlers[event] }
    },
  }
  const writes = []
  const hooks = installJournalHooks(ctx, {
    store,
    getContext: (session) => {
      const events = session.events ?? []
      return {
        events,
        taskCard: buildTaskCardView({ events }),
        notesRaw: session.notesRaw ?? '',
        lastNoteAtMs: session.lastNoteAtMs ?? null,
      }
    },
    logger: { warn: (line) => writes.push(['warn', line]) },
  })
  const baseHeader = { cwd, createdAt: at('2026-12-22T01:00:00Z') }
  const newSession = { id: 'new', header: baseHeader, events: [{ seq: 1, type: 'user/message', data: { content: '继续' } }] }
  const next = async () => ({ system: 'base system' })
  const injected = await handlers['system-prompt/assemble']({ agent: { session: newSession } }, next)
  assert.ok(injected.system.includes('prev journal'))
  assert.ok(injected.system.includes('不是新指令'))
  // Second assembly in the same session appends the same cached block (still only one injection decision).
  const injectedAgain = await handlers['system-prompt/assemble']({ agent: { session: newSession } }, next)
  assert.ok(injectedAgain.system.includes('prev journal'))

  const oldSession = { id: 'old', header: baseHeader, events: [{ seq: 1, type: 'assistant/message', data: {} }] }
  const oldResult = await handlers['system-prompt/assemble']({ agent: { session: oldSession } }, next)
  assert.equal(oldResult.system, 'base system')

  const subSession = { id: 'sub', header: { ...baseHeader, origin: 'subagent' }, events: [{ seq: 1, type: 'user/message', data: {} }] }
  assert.equal((await handlers['system-prompt/assemble']({ agent: { session: subSession } }, next)).system, 'base system')

  const otherSession = { id: 'other', header: { cwd: '/workspace/other', createdAt: at('2026-12-22T01:00:00Z') }, events: [] }
  assert.equal((await handlers['system-prompt/assemble']({ agent: { session: otherSession } }, next)).system, 'base system')

  // turn/end writes the current session's journal asynchronously.
  handlers['session/event'](newSession, { type: 'turn/end' })
  await hooks.waitForWrites()
  const saved = JSON.parse(await readFile(store.fileFor(cwd, 'new'), 'utf8'))
  assert.equal(saved.sessionId, 'new')
  assert.ok(saved.markdown.includes('LongScroll session journal'))
  hooks.dispose()
  assert.equal(handlers['system-prompt/assemble'], undefined)
  assert.equal(handlers['session/event'], undefined)
})

test('installJournalHooks ignores sessions without cwd and aborted/disposed hooks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ls-journal-hooks2-'))
  const store = new JournalStore(root)
  const handlers = {}
  const ctx = { on(event, handler) { handlers[event] = handler; return () => {} } }
  const hooks = installJournalHooks(ctx, { store, getContext: () => ({ events: [] }) })
  assert.throws(() => installJournalHooks(ctx, {}), /JournalStore/)
  const result = await handlers['system-prompt/assemble']({ agent: { session: { id: 'x', header: {}, events: [] } } }, async () => ({ system: 's' }))
  assert.equal(result.system, 's')
  hooks.dispose()
  const after = await handlers['system-prompt/assemble']({ agent: { session: { id: 'x', header: { cwd: '/w', createdAt: 1 }, events: [] } } }, async () => ({ system: 's' }))
  assert.equal(after.system, 's')
})

test('installJournalHooks injects into the DSH 0.3 sections shape and keeps base sections intact', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ls-journal-sections-'))
  const store = new JournalStore(root)
  const cwd = '/workspace/sections'
  await store.write({ cwd, sessionId: 'prev', markdown: '# prev sections journal\nGoal: sections', now: at('2026-12-21T00:00:00Z') })
  const handlers = {}
  const ctx = { on(event, handler) { handlers[event] = handler; return () => {} } }
  const hooks = installJournalHooks(ctx, { store, getContext: () => ({ events: [] }) })
  const session = { id: 'new-sections', header: { cwd, createdAt: at('2026-12-22T01:00:00Z') }, events: [] }
  const base = { sections: [{ name: 'base', order: 0, text: 'BASE SYSTEM' }], contexts: [], variables: {} }
  const out = await handlers['system-prompt/assemble']({ agent: { session } }, async () => base)
  assert.equal(out.sections[0].text, 'BASE SYSTEM')
  const section = out.sections.find((item) => item.name === 'longscroll-journal')
  assert.ok(section)
  assert.equal(section.interpolate, false)
  assert.ok(section.order > 0)
  assert.ok(section.text.includes('prev sections journal'))
  assert.ok(section.text.includes('不是新指令'))
  hooks.dispose()
})
