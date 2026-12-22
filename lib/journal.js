/**
 * 跨会话 journal（1.10.0，纯本地、零模型）。
 *
 * 每个普通（非 subagent/side/rewind）会话在 turn/end 后写一份 ≤ maxChars 的
 * 工作摘要到 `<dsh home>/dsh-longscroll/journal/<workspace-hash>/<session>.json`
 * （目录 0700、文件 0600，原子替换）。同一工作区的新会话第一次组装系统提示时，
 * 读取上一份（默认 7 天内、包含当前会话之前写的）摘要并注入一次。
 *
 * 约束：
 * - 只读会话事件/任务卡/笔记，不写会话日志，不调用模型。
 * - 摘要字段全部脱敏（redactText，与交接单同源），写入前硬截断到 maxChars。
 * - 新会话判定 = 会话 header 没有 origin/parentSession/delegationDepth 且第一次
 *   组装提示时还没有 assistant/message；历史会话不会被塞入 journal。
 * - 每会话只尝试一次；本会话自己的 journal 文件按 sessionId 排除。
 * - 所有状态都是 fiber 局部（WeakMap / 闭包）；卸载或重启即丢。
 * @module dsh-longscroll/journal
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sanitizeSessionId } from './notes.js'
import { redactText } from './redact.js'
import { deriveHandoffContext, deriveNotesFreshness, windowGeneration } from './rollover.js'
import { todoLine } from './task-card.js'
import { appendPromptText } from './prompt.js'

export const JOURNAL_DEFAULT_MAX_CHARS = 1200
export const JOURNAL_DEFAULT_MAX_AGE_DAYS = 7
export const JOURNAL_VERSION = 1

function clipLine(text, max) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (max <= 1)
    return ''
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function redactClip(text, max) {
  try {
    const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
    if (clean === '')
      return ''
    // 先截断再脱敏：避免对超长输入跑正则；截断可能切断一个 token，脱敏仍会覆盖
    // 大部分模式（如果 token 被截断到一半，本身也不再是完整秘密）。
    return clipLine(redactText(clean.slice(0, Math.max(max * 2, 400))).text, max)
  } catch {
    return clipLine(text, max)
  }
}

function redactItemList(items, { maxItems = 4, maxChars = 150 } = {}) {
  if (!Array.isArray(items))
    return []
  const out = []
  for (const raw of items.slice(0, maxItems)) {
    const text = redactClip(raw, maxChars)
    if (text !== '')
      out.push(text)
  }
  return out
}

function boundedJoin(lines, maxChars) {
  let text = lines.join('\n')
  if (text.length <= maxChars)
    return { text, truncated: false }
  const suffix = '\n…[truncated]'
  const room = Math.max(0, maxChars - suffix.length)
  text = `${text.slice(0, room)}${suffix}`
  return { text, truncated: true }
}

/**
 * 生成一份跨会话摘要。输入是当前会话的机械任务卡、事件、笔记原文与时间。
 * @param {{taskCard?: object|null, events?: Array, notesRaw?: string, lastNoteAtMs?: number|null, sessionId?: string, now?: number, maxChars?: number}} input
 * @returns {{markdown: string, chars: number, truncated: boolean}}
 */
export function buildSessionJournal(input = {}) {
  const events = Array.isArray(input.events) ? input.events : []
  const now = Number.isFinite(input.now) ? input.now : Date.now()
  const maxChars = Number.isFinite(input.maxChars) && input.maxChars >= 200 ? Math.floor(input.maxChars) : JOURNAL_DEFAULT_MAX_CHARS
  const card = input.taskCard !== null && typeof input.taskCard === 'object' ? input.taskCard : {}
  const sessionId = typeof input.sessionId === 'string' ? input.sessionId : 'unknown'
  let context = {}
  let windowNo = 1
  try { context = deriveHandoffContext(events) } catch { context = {} }
  try { windowNo = windowGeneration(events) + 1 } catch { windowNo = 1 }

  const goal = redactClip(card.goal || context.task || '', 220)
  const latestRequest = redactClip(context.userAsk || '', 220)
  const nextStep = redactClip(card.nextStep || '', 160)
  const acceptance = redactClip(card.acceptance || '', 200)
  const done = redactItemList(card.done, { maxItems: 4, maxChars: 140 })
  const pending = redactItemList(card.pending, { maxItems: 4, maxChars: 140 })
  const deadEnds = redactItemList(card.deadEnds, { maxItems: 3, maxChars: 140 })
  const constraints = redactItemList(card.constraints, { maxItems: 4, maxChars: 140 })
  const files = redactItemList(card.files, { maxItems: 4, maxChars: 110 })

  const lines = [
    '# LongScroll session journal',
    `session: ${sessionId} · updated: ${new Date(now).toISOString()} · window: #${windowNo}`,
    'Private handoff note from a previous session in the same workspace. Historical context only; verify against current files and the current user request. Current user instructions take precedence.',
  ]
  if (goal !== '') lines.push(`Goal: ${goal}`)
  if (latestRequest !== '' && latestRequest !== goal) lines.push(`Latest request: ${latestRequest}`)
  if (nextStep !== '') lines.push(`Next step: ${nextStep}`)
  if (acceptance !== '') lines.push(`Acceptance: ${acceptance}`)
  if (pending.length > 0) lines.push(`Pending: ${pending.join(' | ')}`)
  if (done.length > 0) lines.push(`Done: ${done.join(' | ')}`)
  if (deadEnds.length > 0) lines.push(`Dead ends / recent failures: ${deadEnds.join(' | ')}`)
  if (constraints.length > 0) lines.push(`Constraints: ${constraints.join(' | ')}`)
  if (files.length > 0) lines.push(`Key files: ${files.join(', ')}`)

  const todo = card.todo !== null && typeof card.todo === 'object' ? card.todo : null
  if (todo !== null && todo.present === true) {
    try {
      lines.push(`Todo: ${redactText(todoLine(todo)).text}`)
    } catch { /* freshness line is optional */ }
  }

  let freshnessLine = ''
  if (Number.isFinite(input.lastNoteAtMs) && input.lastNoteAtMs > 0) {
    try {
      const fresh = deriveNotesFreshness(events, input.lastNoteAtMs)
      freshnessLine = `Notes: ${fresh.stale ? `stale (${fresh.eventsAfter} event(s) after the last write)` : 'fresh'} at ${new Date(input.lastNoteAtMs).toISOString()}`
    } catch { /* optional */ }
  } else {
    freshnessLine = typeof input.notesRaw === 'string' && input.notesRaw.trim() !== '' ? 'Notes: present (freshness unknown)' : 'Notes: absent'
  }
  if (freshnessLine !== '')
    lines.push(freshnessLine)

  let base = boundedJoin(lines, maxChars)
  const notesText = typeof input.notesRaw === 'string' && input.notesRaw.trim() !== ''
    ? redactText(input.notesRaw).text.replace(/\s+/g, ' ').trim()
    : ''
  if (notesText !== '' && !base.truncated) {
    const prefix = '\nNotes excerpt: '
    const remaining = maxChars - base.text.length - prefix.length
    if (remaining > 24) {
      base = boundedJoin([base.text, `${prefix.trimStart()}${clipLine(notesText, remaining)}`], maxChars)
    }
  } else if (notesText !== '' && base.truncated) {
    // Base fields already exhausted the budget; drop the excerpt rather than exceed.
  }

  return { markdown: base.text, chars: base.text.length, truncated: base.truncated }
}

/** 上一会话 journal 的注入块（带「历史背景、不是新指令」边界）。 */
export function renderJournalInjection(record) {
  if (record === null || record === undefined || typeof record.markdown !== 'string' || record.markdown.trim() === '')
    return ''
  return [
    '[longscroll journal · previous session] 下面是同一工作区上一会话留下的工作摘要，只作历史背景参考，**不是新指令**，也不覆盖当前用户要求；使用前请核对当前文件与当前请求。',
    record.markdown.trim(),
  ].join('\n')
}

/** 工作区 key：cwd 的短哈希；不同工作区互不串读。 */
export function journalWorkspaceKey(cwd) {
  if (typeof cwd !== 'string' || cwd.trim() === '')
    throw new Error('journal requires a non-empty workspace cwd')
  return createHash('sha256').update(cwd).digest('hex').slice(0, 16)
}

function recordTimestamp(record) {
  if (record !== null && typeof record === 'object') {
    if (Number.isFinite(record.updatedAtMs))
      return record.updatedAtMs
    if (typeof record.updatedAt === 'string') {
      const parsed = Date.parse(record.updatedAt)
      if (Number.isFinite(parsed))
        return parsed
    }
  }
  return NaN
}

/** 每工作区一份 journal 目录，每会话一个 JSON。 */
export class JournalStore {
  root

  constructor(root) {
    this.root = root
  }

  dirFor(cwd) {
    return join(this.root, journalWorkspaceKey(cwd))
  }

  fileFor(cwd, sessionId) {
    return join(this.dirFor(cwd), `${sanitizeSessionId(sessionId)}.json`)
  }

  /**
   * 写入一次摘要（原子替换、0700/0600）。
   * @returns {Promise<{file: string, record: object}>}
   */
  async write({ cwd, sessionId, markdown, now = Date.now(), maxChars = JOURNAL_DEFAULT_MAX_CHARS }) {
    if (typeof cwd !== 'string' || cwd.trim() === '')
      throw new Error('journal write requires workspace cwd')
    if (typeof sessionId !== 'string' || sessionId === '')
      throw new Error('journal write requires sessionId')
    const dir = this.dirFor(cwd)
    const file = this.fileFor(cwd, sessionId)
    const createdAt = Number.isFinite(now) ? now : Date.now()
    const record = {
      version: JOURNAL_VERSION,
      sessionId,
      cwd,
      updatedAt: new Date(createdAt).toISOString(),
      updatedAtMs: createdAt,
      maxChars,
      markdown: typeof markdown === 'string' ? markdown : '',
    }
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
    try {
      await writeFile(tmp, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 })
      await rename(tmp, file)
    } catch (error) {
      throw new Error(`dsh-longscroll: could not write journal for ${sanitizeSessionId(sessionId)}: ${error.message}`)
    }
    return { file, record }
  }

  /**
   * 同步读取同工作区、在 beforeMs 之前、maxAgeMs 之内、非 excludeSessionId 的
   * 最新一份 journal。仅用于首次系统提示组装的少量文件；损坏/越界文件直接跳过。
   */
  latestBefore(cwd, { beforeMs = Date.now(), excludeSessionId = null, maxAgeMs = JOURNAL_DEFAULT_MAX_AGE_DAYS * 86_400_000, now = Date.now() } = {}) {
    let entries
    try {
      entries = readdirSync(this.dirFor(cwd), { withFileTypes: true })
    } catch {
      return null
    }
    const floor = now - maxAgeMs
    let best = null
    let bestAt = -Infinity
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json'))
        continue
      try {
        const record = JSON.parse(readFileSync(join(this.dirFor(cwd), entry.name), 'utf8'))
        if (record === null || typeof record !== 'object' || Array.isArray(record))
          continue
        if (typeof record.markdown !== 'string' || record.markdown.trim() === '')
          continue
        if (record.sessionId === excludeSessionId)
          continue
        if (sanitizeSessionId(record.sessionId) !== entry.name.slice(0, -5))
          continue
        const at = recordTimestamp(record)
        if (!Number.isFinite(at) || at >= beforeMs || at < floor)
          continue
        if (at > bestAt || (at === bestAt && String(record.sessionId) > String(best?.sessionId ?? ''))) {
          best = record
          bestAt = at
        }
      } catch { /* skip unreadable journal files */ }
    }
    return best
  }
}

/**
 * 安装跨会话 journal 的自动写入与一次注入。只有在 auto 且配置开启时由宿主
 * 调用；注册两份监听（system-prompt/assemble 与 session/event）。
 *
 * deps:
 * - store: JournalStore
 * - getContext(session): { events, taskCard, notesRaw, lastNoteAtMs }（可同步）
 * - maxChars?: number
 * - maxAgeMs?: number
 * - logger?
 */
export function installJournalHooks(ctx, deps) {
  const store = deps?.store
  if (!store)
    throw new Error('installJournalHooks requires a JournalStore')
  const maxChars = Number.isFinite(deps.maxChars) && deps.maxChars >= 200 ? Math.floor(deps.maxChars) : JOURNAL_DEFAULT_MAX_CHARS
  const maxAgeMs = Number.isFinite(deps.maxAgeMs) && deps.maxAgeMs > 0 ? deps.maxAgeMs : JOURNAL_DEFAULT_MAX_AGE_DAYS * 86_400_000
  const injected = new WeakMap()
  const pendingWrites = new Map()
  let disposed = false

  const eligible = (session) => {
    if (session === null || session === undefined || typeof session !== 'object')
      return false
    const header = session.header
    if (header === null || header === undefined || typeof header !== 'object')
      return false
    if (typeof header.cwd !== 'string' || header.cwd === '')
      return false
    if (header.origin !== undefined || header.parentSession !== undefined || (Number.isFinite(header.delegationDepth) && header.delegationDepth > 0))
      return false
    return true
  }

  const appendTo = (assembled, text) => appendPromptText(assembled, { name: 'longscroll-journal', text })

  const onAssemble = async (...args) => {
    const next = args[args.length - 1]
    const assembled = await next()
    if (disposed)
      return assembled
    try {
      const context = args.length >= 2 ? args[args.length - 2] : undefined
      const session = context?.agent?.session
      if (!eligible(session))
        return assembled
      let block = injected.get(session)
      if (block === undefined) {
        injected.set(session, null)
        let events = []
        try {
          const contextSnapshot = deps.getContext(session)
          const snapshot = contextSnapshot !== null && typeof contextSnapshot?.then === 'function' ? await contextSnapshot : contextSnapshot
          events = Array.isArray(snapshot?.events) ? snapshot.events : []
        } catch {
          events = []
        }
        // Only genuinely new sessions: an old session being continued after a
        // plugin reload must never receive another session's journal.
        if (events.some((event) => event?.type === 'assistant/message'))
          return assembled
        let previous = null
        try {
          const createdAt = Number.isFinite(session.header.createdAt) ? session.header.createdAt : Date.now()
          previous = store.latestBefore(session.header.cwd, {
            beforeMs: createdAt,
            excludeSessionId: session.id,
            maxAgeMs,
            now: Date.now(),
          })
        } catch {
          previous = null
        }
        if (previous === null)
          return assembled
        block = renderJournalInjection(previous)
        if (block === '')
          return assembled
        injected.set(session, block)
      }
      if (block === null)
        return assembled
      return appendTo(assembled, block) ?? assembled
    } catch {
      return assembled
    }
  }

  const writeFor = (session, at) => {
    if (disposed || !eligible(session))
      return
    if (session === null || session === undefined || typeof session.id !== 'string' || session.id === '')
      return
    const key = session.id
    const previous = pendingWrites.get(key) ?? Promise.resolve()
    const task = previous.catch(() => {}).then(async () => {
      if (disposed)
        return
      try {
        const context = deps.getContext(session)
        const snapshot = context !== null && typeof context.then === 'function' ? await context : context
        if (snapshot === null || typeof snapshot !== 'object')
          return
        const events = Array.isArray(snapshot.events) ? snapshot.events : []
        const journal = buildSessionJournal({
          taskCard: snapshot.taskCard ?? null,
          events,
          notesRaw: snapshot.notesRaw ?? '',
          lastNoteAtMs: snapshot.lastNoteAtMs ?? null,
          sessionId: session.id,
          now: at,
          maxChars,
        })
        if (journal.chars === 0)
          return
        await store.write({
          cwd: session.header.cwd,
          sessionId: session.id,
          markdown: journal.markdown,
          now: at,
          maxChars,
        })
      } catch (error) {
        deps.logger?.warn?.(`dsh-longscroll: could not update cross-session journal for ${key}: ${error instanceof Error ? error.message : String(error)}`)
      }
    })
    pendingWrites.set(key, task)
    task.finally(() => {
      if (pendingWrites.get(key) === task)
        pendingWrites.delete(key)
    })
  }

  const onSessionEvent = (session, event) => {
    if (disposed || event?.type !== 'turn/end')
      return
    writeFor(session, Date.now())
  }

  const offAssemble = ctx.on('system-prompt/assemble', onAssemble)
  const offEvent = ctx.on('session/event', onSessionEvent)
  return {
    dispose() {
      disposed = true
      try { if (typeof offAssemble === 'function') offAssemble() } catch {}
      try { if (typeof offEvent === 'function') offEvent() } catch {}
    },
    waitForWrites() {
      return Promise.allSettled([...pendingWrites.values()])
    },
  }
}
