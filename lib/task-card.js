/**
 * 任务卡 / 工作图（1.9.x）。
 *
 * 显式任务卡由用户或模型维护（goal / acceptance / constraints / done / pending /
 * deadEnds / nextStep），保存为每会话一份 JSON；没有显式字段时自动回退到
 * 机械抽取（最近用户请求、验收/约束摘录、最新 todo 列表、近期失败与最后回复
 * 的下一步提示）。todo 状态同时给出「写后又有多少次工具调用」的新鲜度信号，
 * 只报可核对事实，不擅自改完成状态。
 *
 * 本模块不调用模型、不改会话事件；所有数据仅用于 HUD、`/longscroll` 诊断、
 * 交接单与跨会话 journal。所有写入字段都有硬上限。
 * @module dsh-longscroll/task-card
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { sanitizeSessionId } from './notes.js'
import { deriveHandoffContext } from './rollover.js'
import { extractConstraints } from './constraints.js'
import { extractRecordedFacts } from './facts.js'
import { extractRecentFailures, deriveNextStep } from './handoff.js'
import { extractAcceptanceCriteria } from './handover.js'

export const TASK_CARD_STRING_LIMITS = Object.freeze({ goal: 600, acceptance: 800, nextStep: 400 })
export const TASK_CARD_LIST_LIMITS = Object.freeze({ constraints: 8, done: 12, pending: 12, deadEnds: 8 })
export const TASK_CARD_ITEM_MAX_CHARS = 240
/** 最近一次 todo_write 之后又发生多少次 tool/call 即视为「可能过期」。 */
export const TODO_STALE_AFTER_TOOL_CALLS = 6
/** 单个 todo 列表展示条目上限。 */
export const TODO_VIEW_MAX_ITEMS = 8
export const TODO_ITEM_MAX_CHARS = 200
export const STRING_FIELDS = Object.freeze(['goal', 'acceptance', 'nextStep'])
export const LIST_FIELDS = Object.freeze(['constraints', 'done', 'pending', 'deadEnds'])

function clip(text, max) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function cleanString(value, max) {
  if (typeof value !== 'string')
    throw new Error('task-card fields must be strings')
  const trimmed = value.trim()
  if (trimmed.length > max)
    throw new Error(`task-card field exceeds ${max} characters`)
  return trimmed
}

function cleanList(value, maxItems, maxChars = TASK_CARD_ITEM_MAX_CHARS) {
  if (!Array.isArray(value))
    throw new Error('task-card list fields must be arrays of strings')
  const out = []
  const seen = new Set()
  for (const raw of value) {
    if (typeof raw !== 'string')
      throw new Error('task-card list fields must be arrays of strings')
    const item = raw.trim()
    if (item === '')
      continue
    if (item.length > maxChars)
      throw new Error(`task-card list item exceeds ${maxChars} characters`)
    const key = item.toLowerCase()
    if (seen.has(key))
      continue
    seen.add(key)
    out.push(item)
    if (out.length > maxItems)
      throw new Error(`task-card list allows at most ${maxItems} items`)
  }
  return out
}

/**
 * 校验并归一化一份显式任务卡补丁（只含已提供的字段）。
 * @param {object|null|undefined} raw
 * @returns {object}
 */
export function normalizeExplicitCard(raw) {
  if (raw === null || raw === undefined)
    return {}
  if (typeof raw !== 'object' || Array.isArray(raw))
    throw new Error('task-card must be a plain object')
  const out = {}
  for (const field of STRING_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(raw, field)) {
      if (raw[field] === null) { out[field] = ''; continue }
      out[field] = cleanString(raw[field], TASK_CARD_STRING_LIMITS[field])
    }
  }
  for (const field of LIST_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(raw, field)) {
      if (raw[field] === null) { out[field] = []; continue }
      out[field] = cleanList(raw[field], TASK_CARD_LIST_LIMITS[field])
    }
  }
  return out
}

/** 把一份补丁合并到显式任务卡（数组整体替换）。 */
export function mergeExplicitCard(existing, patch) {
  const base = existing !== null && typeof existing === 'object' && !Array.isArray(existing) ? { ...existing } : {}
  const next = { ...base, ...patch }
  return next
}

/**
 * 解析最近一次 todo/write 与之后的工具调用数。
 * @param {Array} events
 * @param {{staleAfterToolCalls?: number}} [options]
 */
export function deriveTodoState(events, options = {}) {
  const staleAfter = Number.isFinite(options.staleAfterToolCalls) ? Math.max(1, Math.floor(options.staleAfterToolCalls)) : TODO_STALE_AFTER_TOOL_CALLS
  const empty = {
    present: false,
    items: [],
    total: 0,
    completed: 0,
    inProgress: 0,
    pending: 0,
    openCount: 0,
    lastWriteSeq: null,
    lastWriteTime: null,
    toolCallsSince: 0,
    stale: false,
    staleAfterToolCalls: staleAfter,
  }
  try {
    if (!Array.isArray(events))
      return empty
    let lastIndex = -1
    let todos = null
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      if (event?.type !== 'todo/write')
        continue
      if (!Array.isArray(event.data?.todos))
        continue
      lastIndex = index
      todos = event.data.todos
      break
    }
    if (lastIndex < 0)
      return empty
    const last = events[lastIndex]
    const items = []
    for (const raw of todos) {
      if (raw === null || typeof raw !== 'object')
        continue
      const content = clip(raw.content, TODO_ITEM_MAX_CHARS)
      if (content === '')
        continue
      const status = raw.status === 'completed' ? 'completed' : raw.status === 'in_progress' ? 'in_progress' : 'pending'
      items.push({ content, status })
    }
    const completed = items.filter((item) => item.status === 'completed').length
    const inProgress = items.filter((item) => item.status === 'in_progress').length
    const pending = items.filter((item) => item.status === 'pending').length
    let toolCallsSince = 0
    for (let index = lastIndex + 1; index < events.length; index += 1) {
      if (events[index]?.type === 'tool/call')
        toolCallsSince += 1
    }
    const openCount = items.length - completed
    return {
      present: true,
      items,
      total: items.length,
      completed,
      inProgress,
      pending,
      openCount,
      lastWriteSeq: Number.isFinite(last.seq) ? last.seq : null,
      lastWriteTime: Number.isFinite(last.time) ? new Date(last.time).toISOString() : null,
      toolCallsSince,
      stale: openCount > 0 && toolCallsSince >= staleAfter,
      staleAfterToolCalls: staleAfter,
    }
  } catch {
    return empty
  }
}

/**
 * 从机械事实与显式任务卡合成当前视图。显式字段非空时覆盖自动字段；
 * 自动字段只作回退，找不到就返回空（不编造）。
 * @param {{events?: Array, explicit?: object|null, notesRaw?: string, lastNoteAtMs?: number|null}} input
 */
export function buildTaskCardView(input = {}) {
  const events = Array.isArray(input.events) ? input.events : []
  const theExplicit = normalizeExplicitCard(input.explicit ?? {})
  const todo = deriveTodoState(events)
  const context = deriveHandoffContext(events)
  const facts = extractRecordedFacts(events)
  const failures = extractRecentFailures(events, { max: 4 })
  const constraints = extractConstraints(events, { max: 8 }).lines
  const acceptance = extractAcceptanceCriteria(events).lines
  const nextStep = deriveNextStep(context.lastReply)
  const auto = {
    goal: clip(context.task || context.userAsk || '', TASK_CARD_STRING_LIMITS.goal),
    acceptance: clip(acceptance.join('; '), TASK_CARD_STRING_LIMITS.acceptance),
    constraints: constraints.slice(0, TASK_CARD_LIST_LIMITS.constraints),
    done: [],
    pending: todo.items.filter((item) => item.status !== 'completed').map((item) => item.content).slice(0, TASK_CARD_LIST_LIMITS.pending),
    deadEnds: failures.slice(0, TASK_CARD_LIST_LIMITS.deadEnds),
    nextStep: clip(nextStep, TASK_CARD_STRING_LIMITS.nextStep),
    files: facts.files,
  }
  const sources = {}
  const mergedText = (field) => {
    if (typeof theExplicit[field] === 'string' && theExplicit[field] !== '') {
      sources[field] = 'explicit'
      return theExplicit[field]
    }
    sources[field] = auto[field] === '' ? 'absent' : 'auto'
    return auto[field]
  }
  const mergedList = (field) => {
    if (Array.isArray(theExplicit[field]) && theExplicit[field].length > 0) {
      sources[field] = 'explicit'
      return theExplicit[field].slice()
    }
    sources[field] = auto[field].length === 0 ? 'absent' : 'auto'
    return auto[field].slice()
  }
  const goal = mergedText('goal')
  const acceptanceText = mergedText('acceptance')
  const nextStepMerged = mergedText('nextStep')
  const constraintsMerged = mergedList('constraints')
  const done = mergedList('done')
  const pending = mergedList('pending')
  const deadEnds = mergedList('deadEnds')
  return {
    goal,
    acceptance: acceptanceText,
    constraints: constraintsMerged,
    done,
    pending,
    deadEnds,
    nextStep: nextStepMerged,
    files: auto.files,
    todo,
    sources,
    updatedAt: typeof input.updatedAt === 'string' ? input.updatedAt : null,
    updatedBy: typeof input.updatedBy === 'string' ? input.updatedBy : null,
    auto,
  }
}

/**
 * 任务卡只读/编辑视图（供 HUD / 状态路由；有界，不含机械原始文本）。
 */
export function taskCardView(card) {
  if (card === null || card === undefined || typeof card !== 'object')
    return null
  const text = (value, max) => (typeof value === 'string' ? clip(value, max) : '')
  const list = (value, maxItems, maxChars) => (Array.isArray(value) ? value.slice(0, maxItems).map((item) => clip(item, maxChars)) : [])
  const todo = card.todo !== null && typeof card.todo === 'object'
    ? {
        present: card.todo.present === true,
        total: Number.isFinite(card.todo.total) ? card.todo.total : 0,
        completed: Number.isFinite(card.todo.completed) ? card.todo.completed : 0,
        inProgress: Number.isFinite(card.todo.inProgress) ? card.todo.inProgress : 0,
        pending: Number.isFinite(card.todo.pending) ? card.todo.pending : 0,
        openCount: Number.isFinite(card.todo.openCount) ? card.todo.openCount : 0,
        toolCallsSince: Number.isFinite(card.todo.toolCallsSince) ? card.todo.toolCallsSince : 0,
        stale: card.todo.stale === true,
        staleAfterToolCalls: Number.isFinite(card.todo.staleAfterToolCalls) ? card.todo.staleAfterToolCalls : TODO_STALE_AFTER_TOOL_CALLS,
        lastWriteTime: typeof card.todo.lastWriteTime === 'string' ? card.todo.lastWriteTime : null,
        items: Array.isArray(card.todo.items) ? card.todo.items.slice(0, TODO_VIEW_MAX_ITEMS).map((item) => ({ content: clip(item?.content, TODO_ITEM_MAX_CHARS), status: item?.status === 'completed' ? 'completed' : item?.status === 'in_progress' ? 'in_progress' : 'pending' })) : [],
      }
    : null
  return {
    goal: text(card.goal, 400),
    acceptance: text(card.acceptance, 500),
    nextStep: text(card.nextStep, 300),
    constraints: list(card.constraints, 8, 240),
    done: list(card.done, 8, 240),
    pending: list(card.pending, 8, 240),
    deadEnds: list(card.deadEnds, 5, 240),
    files: list(card.files, 4, 160),
    todo,
    sources: card.sources !== null && typeof card.sources === 'object' ? { ...card.sources } : {},
    updatedAt: typeof card.updatedAt === 'string' ? card.updatedAt : null,
    updatedBy: typeof card.updatedBy === 'string' ? card.updatedBy : null,
  }
}

/** 一行 todo 新鲜度文案（只报可核对事实；不替模型改完成状态）。 */
export function todoLine(todo) {
  if (!todo || todo.present !== true)
    return '无 todo 记录'
  const base = `${todo.completed}/${todo.total} 项完成${todo.openCount > 0 ? `，${todo.openCount} 项未完成（进行中 ${todo.inProgress} / 待办 ${todo.pending}）` : ''} · 最后写入后 ${todo.toolCallsSince} 次工具调用`
  if (todo.stale)
    return `可能过期：${base}（达到 ${todo.staleAfterToolCalls} 次门槛，清单可能没反映最新进展，需要核对/回写）`
  return base
}

/** 给模型工具与命令的紧凑文本视图。 */
export function renderTaskCardText(card) {
  const view = taskCardView(card)
  if (view === null)
    return '(no task card)'
  const lines = []
  const source = (key) => view.sources?.[key] === 'explicit' ? 'explicit' : view.sources?.[key] === 'auto' ? 'auto' : 'absent'
  lines.push(`Task card (${view.updatedAt ? `edited ${view.updatedAt}${view.updatedBy ? ` by ${view.updatedBy}` : ''}` : 'mechanical baseline only'})`)
  lines.push(`Goal [${source('goal')}]: ${view.goal || '(not set)'}`)
  lines.push(`Next step [${source('nextStep')}]: ${view.nextStep || '(not set)'}`)
  lines.push(`Acceptance [${source('acceptance')}]: ${view.acceptance || '(not set)'}`)
  lines.push(`Pending [${source('pending')}]: ${view.pending.length > 0 ? view.pending.join(' | ') : '(none)'}`)
  lines.push(`Done [${source('done')}]: ${view.done.length > 0 ? view.done.join(' | ') : '(not set)'}`)
  lines.push(`Dead ends [${source('deadEnds')}]: ${view.deadEnds.length > 0 ? view.deadEnds.join(' | ') : '(none)'}`)
  lines.push(`Constraints [${source('constraints')}]: ${view.constraints.length > 0 ? view.constraints.join(' | ') : '(none)'}`)
  if (view.files.length > 0)
    lines.push(`Mechanical files: ${view.files.join(', ')}`)
  if (view.todo !== null)
    lines.push(`Todo freshness: ${todoLine(view.todo)}`)
  if (typeof view.sources?.pending === 'string' && view.sources.pending === 'explicit')
    lines.push('(explicit pending overrides the mechanical todo list; todo freshness still reflects the latest todo_write)')
  return lines.join('\n')
}

/** 每会话一份显式任务卡 JSON（原子替换，目录/文件收紧权限）。 */
export class TaskCardStore {
  root

  constructor(root) {
    this.root = root
  }

  fileFor(sessionId) {
    return join(this.root, `${sanitizeSessionId(sessionId)}.json`)
  }

  async readExplicit(sessionId) {
    try {
      const raw = await readFile(this.fileFor(sessionId), 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
        return null
      const normalized = normalizeExplicitCard(parsed)
      return {
        ...normalized,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
        updatedBy: typeof parsed.updatedBy === 'string' ? parsed.updatedBy : null,
      }
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'EACCES' || error instanceof SyntaxError)
        return null
      return null
    }
  }

  /** 写入显式字段；原子替换并限制权限。 */
  async writeExplicit(sessionId, patch, { by = 'unknown', replace = false } = {}) {
    const file = this.fileFor(sessionId)
    const current = replace ? {} : await this.readExplicit(sessionId)
    const normalizedPatch = normalizeExplicitCard(patch)
    const merged = replace ? normalizedPatch : mergeExplicitCard(current ?? {}, normalizedPatch)
    const record = {
      ...normalizeExplicitCard(merged),
      updatedAt: new Date().toISOString(),
      updatedBy: typeof by === 'string' && by !== '' ? by : 'unknown',
    }
    try {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
      await writeFile(tmp, `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
      await rename(tmp, file)
    } catch (error) {
      throw new Error(`dsh-longscroll: cannot write task card for ${sanitizeSessionId(sessionId)}: ${error.message}`)
    }
    return record
  }
}
