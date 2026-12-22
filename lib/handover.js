/**
 * 跨会话交接单 Handover Pack（1.9.0，零模型调用）。
 *
 * 把 Handoff 2.0 的机械回顾扩成一份可复制、可编辑、可另存的六段任务书：
 * 目标 / 已完成与死路 / 未完成与下一步 / 关键文件与位置 / 用户约束与偏好 /
 * 验收标准，另附当前 ctx_notes 原文。只读取已有事件与笔记，不调用模型、不改
 * 会话、不自动发送、不创建会话；所有自动生成字段与笔记原文都强制脱敏。
 * 「已完成 / 验收」仅作机械摘录并显式标注需核对，绝不替用户下结论。
 * @module dsh-longscroll/handover
 */
import { deriveHandoffContext, deriveRecentActivity, deriveNotesFreshness } from './rollover.js'
import {
  extractConstraints,
  MAX_CONSTRAINTS,
} from './constraints.js'
import { extractRecordedFacts, renderRecordedFacts } from './facts.js'
import { extractRecentFailures, deriveNextStep, computeHandoffReadiness, renderReadinessLine } from './handoff.js'
import { redactText } from './redact.js'

/** 交接单里的笔记原文最多字符数（超出截断并明示）。 */
export const PACK_MAX_NOTES_CHARS = 32000
/** 验收标准最多摘录条数。 */
export const MAX_ACCEPTANCE = 3
/** 单条验收标准硬字符上限。 */
export const ACCEPTANCE_CHARS = 200
/** 最多回看的用户消息条数。 */
const MAX_SCAN_USER_MESSAGES = 24

const ACCEPTANCE_CUE = /(?:验收(?:标准|条件|要求)?|完成标准|交付标准|通过条件|接受标准|definition\s+of\s+done|done\s+when|accepted\s+when|acceptance\s+criteria|success\s+criteria)\s*[:：]?\s*(.+)$/i

function clip(text, max) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function userTextOf(event) {
  const content = event?.data?.content
  if (!Array.isArray(content))
    return ''
  return content
    .filter((block) => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

function isHumanUserMessage(event) {
  if (event?.type !== 'user/message')
    return false
  const sourceKind = event.data?.source?.kind
  return sourceKind === undefined || sourceKind === 'user'
}

/**
 * 从用户亲手写的消息里机械摘录显式验收措辞（有界；找不到返回空列表，
 * 绝不补写验收标准）。只取包含验收提示词所在的那一行。
 * @param {Array} events
 * @returns {{lines: string[], scannedMessages: number}}
 */
export function extractAcceptanceCriteria(events, { scan = MAX_SCAN_USER_MESSAGES, max = MAX_ACCEPTANCE } = {}) {
  const newestFirst = []
  let scannedMessages = 0
  try {
    for (let i = events.length - 1; i >= 0 && scannedMessages < scan; i -= 1) {
      const event = events[i]
      if (!isHumanUserMessage(event))
        continue
      scannedMessages += 1
      const text = userTextOf(event)
      if (text.trim() === '')
        continue
      for (const raw of text.split(/\n+/)) {
        const line = raw.trim()
        if (line.length < 6 || line.length > 300)
          continue
        if (/[?？]\s*$/.test(line))
          continue
        const match = ACCEPTANCE_CUE.exec(line)
        if (match === null)
          continue
        const captured = clip(match[1].trim(), ACCEPTANCE_CHARS)
        if (captured !== '')
          newestFirst.push(captured)
      }
    }
  } catch {
    return { lines: [], scannedMessages: 0 }
  }
  const seen = new Set()
  const picked = []
  for (const line of newestFirst) {
    const key = line.replace(/\s+/g, ' ').toLowerCase()
    if (seen.has(key))
      continue
    seen.add(key)
    picked.push(line)
    if (picked.length >= Math.max(1, Math.min(10, max)))
      break
  }
  return { lines: picked.reverse(), scannedMessages }
}

function safeRedact(text) {
  try {
    return redactText(String(text ?? ''))
  } catch {
    return { text: String(text ?? ''), redactions: 0, labels: [] }
  }
}

function utcStamp(ms) {
  try {
    return new Date(ms).toISOString()
  } catch {
    return '<unknown time>'
  }
}

function bulletList(lines, emptyText) {
  if (!Array.isArray(lines) || lines.length === 0)
    return [`- ${emptyText}`]
  return lines.map((line) => `- ${line}`)
}

function inlineValue(value, fallback) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

/**
 * 生成一份交接单。输入由调用方从会话事件与 ctx_notes 读取；本函数不碰磁盘、
 * 不调模型。任何形状异常都降级为带「未识别」的普通 Markdown。
 *
 * @param {{events?: Array, notesRaw?: string, lastNoteAtMs?: number|null, pinnedConstraints?: string[],
 *          sessionId?: string|null, windowNo?: number|null, now?: number}} input
 * @returns {{markdown: string, generatedAt: string, readiness: object, notesState: string,
 *            notesChars: number, redactions: number, labels: string[], sections: string[]}}
 */
export function buildHandoverPack(input = {}) {
  const events = Array.isArray(input.events) ? input.events : []
  const now = Number.isFinite(input.now) ? input.now : Date.now()
  const generatedAt = new Date(now).toISOString()
  const rawNotes = typeof input.notesRaw === 'string' ? input.notesRaw.trim() : ''
  const notesAssured = rawNotes !== ''
  const lastNoteAtMs = Number.isFinite(input.lastNoteAtMs) ? input.lastNoteAtMs : null
  const freshness = deriveNotesFreshness(events, notesAssured ? lastNoteAtMs : null)
  const notesStale = notesAssured && freshness.stale === true
  const notesState = !notesAssured ? 'absent' : notesStale ? 'stale' : 'fresh'

  const context = deriveHandoffContext(events)
  const card = input.taskCard !== null && typeof input.taskCard === 'object' ? input.taskCard : null
  const sourceIsExplicit = (key) => card?.sources?.[key] === 'explicit'
  const cardText = (key) => sourceIsExplicit(key) && typeof card[key] === 'string' && card[key].trim() !== '' ? card[key].trim() : ''
  const cardList = (key) => sourceIsExplicit(key) && Array.isArray(card[key]) ? card[key].filter((item) => typeof item === 'string' && item.trim() !== '') : []
  const explicitGoalRaw = cardText('goal')
  const explicitAcceptanceRaw = cardText('acceptance')
  const explicitNextStepRaw = cardText('nextStep')
  const explicitDoneRaw = cardList('done')
  const explicitPendingRaw = cardList('pending')
  const explicitDeadEndsRaw = cardList('deadEnds')
  const explicitConstraintsRaw = cardList('constraints')
  const constraintsRaw = extractConstraints(events).lines
  const pinnedRaw = Array.isArray(input.pinnedConstraints) ? input.pinnedConstraints.filter((line) => typeof line === 'string' && line.trim() !== '') : []
  const rawFacts = extractRecordedFacts(events)
  const factsRawText = renderRecordedFacts(rawFacts)
  const rawFailures = extractRecentFailures(events)
  const nextStepRaw = explicitNextStepRaw !== '' ? explicitNextStepRaw : deriveNextStep(context.lastReply)
  const nextStepSource = explicitNextStepRaw !== '' ? 'task card' : 'mechanical'
  const recentRaw = notesStale ? deriveRecentActivity(events, lastNoteAtMs) : ''
  const acceptanceRaw = explicitAcceptanceRaw !== '' ? explicitAcceptanceRaw.split(/\s*;\s*/).filter((item) => item.trim() !== '') : extractAcceptanceCriteria(events).lines
  const acceptanceIsExplicit = explicitAcceptanceRaw !== ''
  const notesForPack = notesAssured && rawNotes.length > PACK_MAX_NOTES_CHARS ? rawNotes.slice(0, PACK_MAX_NOTES_CHARS) : rawNotes
  const notesTruncated = notesAssured && rawNotes.length > PACK_MAX_NOTES_CHARS

  let redactions = 0
  const labels = new Set()
  const redactOne = (text) => {
    const res = safeRedact(text)
    redactions += Number.isFinite(res.redactions) ? res.redactions : 0
    for (const label of res.labels ?? [])
      labels.add(label)
    return res.text
  }
  const field = (text) => redactOne(text)

  const task = field(explicitGoalRaw !== '' ? explicitGoalRaw : context.task)
  const explicitGoal = explicitGoalRaw !== '' ? field(explicitGoalRaw) : ''
  const explicitDone = explicitDoneRaw.map((line) => field(line)).filter((line) => line.trim() !== '')
  const explicitPending = explicitPendingRaw.map((line) => field(line)).filter((line) => line.trim() !== '')
  const explicitDeadEnds = explicitDeadEndsRaw.map((line) => field(line)).filter((line) => line.trim() !== '')
  const todoView = card?.todo !== null && typeof card?.todo === 'object' ? card.todo : null
  const todoFreshnessText = todoView !== null && todoView.present === true
    ? field(`${todoView.completed}/${todoView.total} completed, ${todoView.openCount} open; ${todoView.toolCallsSince} tool call(s) since last todo_write${todoView.stale === true ? ` — POSSIBLY STALE (threshold ${todoView.staleAfterToolCalls})` : ''}`)
    : ''
  const pendingWarning = todoView !== null && todoView.stale === true
    ? `⚠️ 任务清单可能已过期：最后一次 todo_write 之后发生了 ${todoView.toolCallsSince} 次工具调用（阈值 ${todoView.staleAfterToolCalls}）；未完成项只是当时快照，必须核对文件/命令结果后再采用。`
    : ''
  const userAsk = field(context.userAsk)
  const last = field(context.last)
  const lastReply = field(context.lastReply)
  const factsText = field(factsRawText)
  const failures = rawFailures.map((line) => field(line)).filter((line) => line.trim() !== '')
  const nextStep = field(nextStepRaw)
  const recent = field(recentRaw)
  const constraints = (explicitConstraintsRaw.length > 0 ? explicitConstraintsRaw : constraintsRaw).map((line) => field(line))
  const constraintsAreExplicit = explicitConstraintsRaw.length > 0
  const pinned = pinnedRaw.map((line) => field(line))
  const acceptance = acceptanceRaw.map((line) => field(line))
  const notesText = field(notesForPack)

  const failureForReadiness = failures
  const failureCount = rawFailures.length + (rawFacts.lastError !== '' && !rawFailures.includes(rawFacts.lastError) ? 1 : 0)
  const readiness = computeHandoffReadiness({
    notesPresent: notesAssured,
    notesStale,
    context: { task, userAsk, lastReply },
    constraints,
    failures: failureForReadiness,
    failureCount,
    factsText,
    nextStep,
  })

  const windowLabel = Number.isFinite(input.windowNo) ? `#${input.windowNo}` : '(unknown)'
  const sessionLabel = typeof input.sessionId === 'string' && input.sessionId !== '' ? input.sessionId : '(unknown)'
  const readinessLine = renderReadinessLine(readiness)
  const staleLine = notesStale
    ? `⚠️ 工作笔记滞后：最后写入 ${lastNoteAtMs === null ? '(unknown)' : utcStamp(lastNoteAtMs)}，其后本窗口还有 ${freshness.eventsAfter} 条活动事件；下方笔记可能不包含最新进展，先按「最近活动」与文件核对。`
    : ''
  const notesStatusLine = !notesAssured
    ? 'absent（本会话没有 ctx_notes；只依赖上面的机械回顾并核对原会话）'
    : notesStale
      ? `stale（最后写入 ${lastNoteAtMs === null ? '(unknown)' : utcStamp(lastNoteAtMs)}；其后 ${freshness.eventsAfter} 条活动事件）`
      : `fresh（最后写入 ${lastNoteAtMs === null ? '(unknown)' : utcStamp(lastNoteAtMs)}）`
  const readinessDetails = readinessLine.includes(' — ')
    ? readinessLine.split(' — ').slice(1).join(' — ')
    : readinessLine.replace(/^Handoff readiness:\s*/, '')

  const lines = [
    '# 长卷交接单 / LongScroll Handover Pack',
    '',
    `- 生成时间 / Generated: ${generatedAt}`,
    `- 来源会话 / Source session: \`${sessionLabel}\` · 窗口 / Window: \`${windowLabel}\``,
    `- 就绪度 / Readiness: \`${readiness.level} ${readiness.score}/${readiness.max}\` — ${readinessDetails}`,
    '- 性质 / Nature: 零模型机械整理，不保证语义完整；「已完成 / 下一步 / 验收」都只是摘录，必须对照文件、测试与用户原话核对。',
    '- 用法 / How to use: 这是可编辑草稿。复制到新会话后先补全与核对；新会话没有原会话的归档，原文请回原会话或原始文件查。',
    ...(staleLine === '' ? [] : ['', `> ${staleLine}`]),
    '',
    '## 1. 目标 / Goal',
    '',
    `- 任务标题 / Task: ${inlineValue(task, '(未识别标题；请向用户确认目标)')}`,
    ...(explicitGoal !== '' && explicitGoal !== task ? [`- 任务卡目标（显式） / Task card goal: ${explicitGoal}`] : []),
    `- 最新用户请求 / Latest user request: ${inlineValue(userAsk, '(未识别最新用户请求；请向用户确认)')}`,
    `- 最后助手回复摘录 / Last assistant reply: ${inlineValue(lastReply, '(未识别最后助手回复)')}`,
    '',
    '## 2. 已完成与死路 / Done & dead ends',
    '',
    '> 「已完成」只列机械事实，不推断任务是否真的做完；请用文件、测试或提交核对。',
    '',
    `- 已记录事实 / Recorded facts: ${inlineValue(factsText, '(未从工具调用中记录到文件 / 命令 / 错误)')}`,
    ...bulletList(failures, '(未识别到近期失败的 tool/result)'),
    ...(explicitDone.length > 0 ? ['- 任务卡已完成项（显式，仍需核对） / Task card done (explicit, verify):', ...explicitDone.map((line) => `  - ${line}`)] : []),
    ...(explicitDeadEnds.length > 0 ? ['- 任务卡死路/风险（显式） / Task card dead ends (explicit):', ...explicitDeadEnds.map((line) => `  - ${line}`)] : []),
    ...(pendingWarning === '' ? [] : [`- ${pendingWarning}`]),
    ...(recent === '' ? [] : [`- 最近活动（笔记之后） / Recent activity after last note: ${recent}`]),
    '',
    '## 3. 未完成与下一步 / Pending & next steps',
    '',
    `- 下一步（${nextStepSource === 'task card' ? '任务卡' : '机械摘录'}，需核对） / Next step (${nextStepSource}): ${inlineValue(nextStep, '(未从最后回复识别到明确下一步 — 请补充)')}`,
    ...(explicitPending.length > 0
      ? ['- 未完成项（任务卡显式，需核对） / Pending (task card, explicit):', ...explicitPending.map((line) => `  - ${line}`)]
      : (Array.isArray(card?.pending) && card.pending.length > 0 && card?.sources?.pending === 'auto'
        ? ['- 未完成项（来自最新 todo 列表快照，可能过期，需核对） / Pending (todo snapshot, may be stale):', ...card.pending.map((line) => `  - ${field(line)}`)]
        : ['- 未完成项 / Pending: 未做自动判定；以工作笔记、用户最新要求与实际文件为准。'])),
    ...(todoFreshnessText === '' ? [] : [`- 任务清单新鲜度 / Todo freshness: ${todoFreshnessText}`]),
    '',
    '## 4. 关键文件与位置 / Key files & locations',
    '',
    `- 文件 / Files: ${Array.isArray(rawFacts.files) && rawFacts.files.length > 0 ? rawFacts.files.map((file) => field(file)).join(', ') : '(未从工具参数识别到文件路径)'}`,
    '- 原始记录位置 / Source detail: 仅原会话可用 `ctx_history` 按 seq 逐字回查；新会话请直接读项目文件或向用户确认。',
    '',
    '## 5. 用户约束与偏好 / Constraints & preferences',
    '',
    ...(constraints.length > 0
      ? [`- ${constraintsAreExplicit ? '任务卡约束（显式；原文以用户原话为准）' : '从用户消息抽取的约束（机械摘录；原文以用户原话为准）'} / Constraints (${constraintsAreExplicit ? 'task card explicit' : 'mechanical'}):`, ...constraints.map((line) => `  - ${line}`)]
      : ['- 从用户消息抽取的约束（机械摘录）: (未识别到显式约束；请核对用户最新要求)']),
    ...(pinned.length > 0
      ? ['- 用户配置的固定规则（始终适用）:', ...pinned.map((line) => `  - ${line}`)]
      : ['- 用户配置的固定规则: (未配置 pinnedConstraints)']),
    '',
    '## 6. 验收标准 / Acceptance criteria',
    '',
    acceptanceIsExplicit
      ? '> 这里采用任务卡里显式维护的验收标准（仍需对照当前文件与用户要求核对）。'
      : '> 仅摘录用户消息里含「验收 / 完成标准 / done when / acceptance criteria」等提示词的明确措辞；未识别不代表没有要求。',
    '',
    ...bulletList(acceptance, '(未在用户消息中识别到显式验收标准 — 请向用户确认)'),
    '',
    '## 工作笔记 / Working notes (ctx_notes)',
    '',
    `- 状态 / Status: ${notesStatusLine}`,
    ...(notesTruncated ? [`- ⚠️ 笔记超过 ${PACK_MAX_NOTES_CHARS} 字符，这里只附前 ${PACK_MAX_NOTES_CHARS} 字符；完整笔记见原会话/笔记文件。`] : []),
    '',
    ...(notesAssured
      ? [notesText]
      : ['(本会话没有 ctx_notes；不要假设上下文里未写出的状态，先用上面的机械回顾与原会话核对。)']),
    '',
    '---',
    '交接单由 dsh-longscroll 机械生成（零模型调用）；复制后请先核对与编辑，再交给下一个会话或同事。',
    '',
  ]

  return {
    markdown: lines.join('\n'),
    generatedAt,
    readiness,
    readinessLine,
    notesState,
    notesChars: notesForPack.length,
    notesTruncated,
    redactions,
    labels: [...labels],
    sections: ['Goal', 'Done & dead ends', 'Pending & next steps', 'Key files & locations', 'Constraints & preferences', 'Acceptance criteria', 'Working notes'],
    metrics: {
      windowNo: Number.isFinite(input.windowNo) ? input.windowNo : null,
      eventsAfterNotes: notesStale ? freshness.eventsAfter : 0,
      constraints: constraints.length,
      pinnedRules: pinned.length,
      failures: failures.length,
      acceptance: acceptance.length,
      taskCard: card !== null,
      todoStale: todoView !== null && todoView.stale === true,
      taskCardExplicit: explicitGoalRaw !== '' || explicitAcceptanceRaw !== '' || explicitNextStepRaw !== '' || explicitDoneRaw.length > 0 || explicitPendingRaw.length > 0 || explicitDeadEndsRaw.length > 0 || explicitConstraintsRaw.length > 0,
    },
  }
}

/** 生成安全、可排序的交接单文件名（UTC 时间戳）。 */
export function handoverFileName(sessionId, now = Date.now()) {
  const safeSession = String(sessionId ?? 'session').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'session'
  const stamp = new Date(Number.isFinite(now) ? now : Date.now()).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  return `${safeSession}-${stamp}.md`
}
