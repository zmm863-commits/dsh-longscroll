import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  TaskCardStore,
  buildTaskCardView,
  deriveTodoState,
  mergeExplicitCard,
  normalizeExplicitCard,
  renderTaskCardText,
  taskCardView,
  todoLine,
  TODO_STALE_AFTER_TOOL_CALLS,
} from '../lib/task-card.js'
import { buildHandoverPack } from '../lib/handover.js'

function events() {
  return [
    { seq: 1, time: 1, type: 'user/message', data: { content: [{ type: 'text', text: '请把长卷的交接单补上任务卡；验收：测试全绿。' }] } },
    { seq: 2, time: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '好的。下一步：先补测试。' }] } } },
    { seq: 3, time: 3, type: 'tool/call', data: { name: 'read', arguments: JSON.stringify({ path: '/repo/lib/a.js' }) } },
    { seq: 4, time: 4, type: 'tool/result', data: { name: 'read', message: { isError: true, content: [{ type: 'text', text: 'Error: missing' }] } } },
    { seq: 5, time: 5, type: 'todo/write', data: { todos: [
      { content: '补任务卡测试', status: 'in_progress' },
      { content: '更新文档', status: 'pending' },
      { content: '已完成的旧项', status: 'completed' },
    ] } },
    ...Array.from({ length: TODO_STALE_AFTER_TOOL_CALLS }, (_, index) => ({ seq: 6 + index, time: 6 + index, type: 'tool/call', data: { name: 'bash' } })),
  ]
}

test('normalizeExplicitCard rejects wrong shapes and enforces limits', () => {
  assert.deepEqual(normalizeExplicitCard({ goal: '  x  ', pending: ['a', 'a', ' '] }), { goal: 'x', pending: ['a'] })
  assert.throws(() => normalizeExplicitCard({ goal: 3 }), /strings/)
  assert.throws(() => normalizeExplicitCard({ pending: 'x' }), /arrays/)
  assert.throws(() => normalizeExplicitCard({ goal: 'x'.repeat(601) }), /exceeds/)
  assert.throws(() => normalizeExplicitCard({ pending: Array.from({ length: 13 }, (_, i) => 'p' + i) }), /at most/)
  assert.throws(() => normalizeExplicitCard({ done: ['x'.repeat(241)] }), /exceeds/)
  assert.deepEqual(mergeExplicitCard({ goal: 'a', pending: ['x'] }, { pending: ['y'] }), { goal: 'a', pending: ['y'] })
})

test('deriveTodoState reports freshness facts without mutating completion', () => {
  const state = deriveTodoState(events())
  assert.equal(state.present, true)
  assert.equal(state.total, 3)
  assert.equal(state.completed, 1)
  assert.equal(state.openCount, 2)
  assert.equal(state.inProgress, 1)
  assert.equal(state.pending, 1)
  assert.equal(state.toolCallsSince, TODO_STALE_AFTER_TOOL_CALLS)
  assert.equal(state.stale, true)
  assert.ok(todoLine(state).includes('可能过期'))
  assert.ok(todoLine(state).includes('最后写入后'))
  const fresh = deriveTodoState(events().slice(0, 5))
  assert.equal(fresh.stale, false)
  assert.equal(fresh.openCount, 2)
  assert.equal(deriveTodoState([]).present, false)
})

test('buildTaskCardView falls back to mechanical fields and lets explicit values override them', () => {
  const auto = buildTaskCardView({ events: events() })
  assert.equal(auto.sources.goal, 'auto')
  assert.ok(auto.goal.includes('交接单'))
  assert.equal(auto.sources.pending, 'auto')
  assert.deepEqual(auto.pending, ['补任务卡测试', '更新文档'])
  assert.equal(auto.sources.acceptance, 'auto')
  assert.ok(auto.acceptance.includes('测试全绿'))
  assert.equal(auto.sources.deadEnds, 'auto')
  assert.ok(auto.deadEnds.length >= 1)
  assert.equal(auto.todo.stale, true)

  const explicit = {
    goal: '显式目标',
    acceptance: '显式验收 A; 显式验收 B',
    nextStep: '显式下一步',
    constraints: ['只改 lib/'],
    done: ['已跑测试'],
    pending: ['写发布说明'],
    deadEnds: ['不要用旧 API'],
    updatedAt: '2026-12-22T00:00:00.000Z',
    updatedBy: 'user',
  }
  const card = buildTaskCardView({ events: events(), explicit, updatedAt: explicit.updatedAt, updatedBy: explicit.updatedBy })
  assert.equal(card.goal, '显式目标')
  assert.equal(card.sources.goal, 'explicit')
  assert.equal(card.acceptance, '显式验收 A; 显式验收 B')
  assert.equal(card.nextStep, '显式下一步')
  assert.deepEqual(card.pending, ['写发布说明'])
  assert.equal(card.sources.pending, 'explicit')
  assert.deepEqual(card.done, ['已跑测试'])
  assert.deepEqual(card.deadEnds, ['不要用旧 API'])
  assert.equal(card.sources.constraints, 'explicit')
  assert.equal(card.updatedBy, 'user')
  const view = taskCardView(card)
  assert.equal(view.goal, '显式目标')
  assert.equal(view.todo.stale, true)
  const text = renderTaskCardText(card)
  assert.ok(text.includes('Goal [explicit]: 显式目标'))
  assert.ok(text.includes('Pending [explicit]: 写发布说明'))
  assert.ok(text.includes('Todo freshness: 可能过期'))
})

test('TaskCardStore persists per session with private modes and merges patches', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ls-task-card-'))
  const store = new TaskCardStore(root)
  assert.equal(await store.readExplicit('session-1'), null)
  await store.writeExplicit('session-1', { goal: 'G1', pending: ['A'] }, { by: 'user' })
  const file = store.fileFor('session-1')
  const raw = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(raw.goal, 'G1')
  assert.equal(raw.updatedBy, 'user')
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  await store.writeExplicit('session-1', { nextStep: 'N' }, { by: 'model' })
  const merged = await store.readExplicit('session-1')
  assert.equal(merged.goal, 'G1')
  assert.equal(merged.nextStep, 'N')
  assert.deepEqual(merged.pending, ['A'])
  await store.writeExplicit('session-1', { goal: 'G2' }, { replace: true, by: 'user' })
  const replaced = await store.readExplicit('session-1')
  assert.equal(replaced.goal, 'G2')
  assert.equal(replaced.nextStep, undefined)
  await store.writeExplicit('session-1', {}, { replace: true, by: 'model' })
  const cleared = await store.readExplicit('session-1')
  assert.equal(cleared.goal, undefined)
})

test('buildHandoverPack integrates explicit task card fields and stale todo warning', () => {
  const card = buildTaskCardView({
    events: events(),
    explicit: {
      goal: '显式目标',
      acceptance: '验收 A; 验收 B',
      nextStep: '显式下一步',
      constraints: ['只改 lib/'],
      done: ['已跑测试'],
      pending: ['写发布说明'],
      deadEnds: ['不要用旧 API'],
    },
    updatedAt: '2026-12-22T00:00:00.000Z',
    updatedBy: 'user',
  })
  const pack = buildHandoverPack({
    events: events(),
    notesRaw: '',
    lastNoteAtMs: null,
    pinnedConstraints: [],
    sessionId: 's1',
    windowNo: 2,
    taskCard: taskCardView(card),
    now: Date.parse('2026-12-22T01:00:00Z'),
  })
  assert.ok(pack.markdown.includes('任务标题 / Task: 显式目标'))
  assert.ok(pack.markdown.includes('任务卡已完成项'))
  assert.ok(pack.markdown.includes('已跑测试'))
  assert.ok(pack.markdown.includes('写发布说明'))
  assert.ok(pack.markdown.includes('不要用旧 API'))
  assert.ok(pack.markdown.includes('任务卡约束'))
  assert.ok(pack.markdown.includes('只改 lib/'))
  assert.ok(pack.markdown.includes('下一步（任务卡'))
  assert.ok(pack.markdown.includes('显式下一步'))
  assert.ok(pack.markdown.includes('Todo freshness:') || pack.markdown.includes('任务清单新鲜度'))
  assert.ok(pack.markdown.includes('可能已过期'))
  assert.ok(pack.markdown.includes('验收 A'))
  assert.equal(pack.metrics.taskCard, true)
  assert.equal(pack.metrics.taskCardExplicit, true)
  assert.equal(pack.metrics.todoStale, true)
  // Default without taskCard remains unchanged in shape.
  const plain = buildHandoverPack({ events: events(), notesRaw: '', lastNoteAtMs: null, sessionId: 's1', windowNo: 2 })
  assert.ok(plain.markdown.includes('未做自动判定'))
  assert.equal(plain.metrics.taskCard, false)
})
