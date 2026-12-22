/**
 * 窗口内工具结果减重（1.8.0）。
 *
 * 只改模型可见表面：在每步发送请求前，把当前表面上「旧的、超大的、非错误」
 * 的 tool/result 替换成结构化摘要，原始事件仍留在持久流里；替换事件与官方
 * compaction/prune 协议同形（surfaceOp replace + compaction/prune 影子事件），
 * 所以 tokenMeter 会按新表面计价、ctx_history 仍可按原 seq 逐字回读。
 *
 * 安全边界（全部确定性、零模型调用）：
 *  - 仅在 LongScroll 引擎接管压缩且 auto=true 时由 pre-step 调用；默认关闭。
 *  - 保留最近 N 个工具结果、跳过所有 isError 结果、跳过已减重结果。
 *  - 先旧 turn、后当前 turn；同优先级内先大后小（依据输出字符数）。
 *  - 每个结果按内容类型（JSON / 表格 / 日志 / 代码 / 文本）抽取结构；错误/堆栈行
 *    单独保留；摘要先带原 seq 与 ctx_history 恢复方式。
 *  - Never-worse 门：字符数必须下降、估算 token 必须下降且节省达到下限，否则
 *    原样放行；追加失败只停手并告警，绝不弄坏 step。
 *  - 只有上下文达到自动换窗触发线时才尝试减重（避免无压力时频繁改写前缀），
 *    并 prune 到触发线以下留出小缓冲；若之后仍超线，换窗引擎照常整窗换窗。
 * @module dsh-longscroll/prune
 */
import { freezeMessage } from '@deepseek-ai/dsh-llm'
import { estimateTokens, thresholdFor, rolloverThresholdTokens } from './config.js'

/** 替换文本的固定识别前缀（带 seq 与恢复方式）。 */
export const PRUNE_MARKER_START = '[longscroll] pruned tool output'
/** 单次替换必须至少节省的估算 token 数（Never-worse 门的节省下限）。 */
export const MIN_SAVED_TOKENS = 64
/** 减重摘要的目标字符上限与下限（原输出的比例/固定帽/固定底）。 */
export const PRUNE_TARGET_MAX_CHARS = 8000
export const PRUNE_TARGET_MIN_CHARS = 1200
export const PRUNE_TARGET_FRACTION = 0.3
/** 分级减重（1.10.0）：级别 → 目标字符比例 / 固定帽 / 固定底。级别 1 保持 1.8.0 行为。 */
export const PRUNE_LEVELS = Object.freeze({
  1: { fraction: 0.3, maxChars: 8000, minChars: 1200 },
  2: { fraction: 0.18, maxChars: 4000, minChars: 800 },
  3: { fraction: 0.1, maxChars: 1500, minChars: 400 },
})

function codePointLength(text) {
  return Array.from(String(text ?? '')).length
}

function formatCount(value) {
  try {
    return Math.round(value).toLocaleString('en-US')
  } catch {
    return String(Math.round(value))
  }
}

/**
 * 把一条替换事件的文本投影为「原 seq + 恢复方式」标记。
 * @param {string|number|null|undefined} seq
 * @param {number} originalChars
 */
export function buildPruneMarker(seq, originalChars, level = 1) {
  const seqLabel = seq === undefined || seq === null ? '?' : String(seq)
  const stage = Number.isFinite(level) && level > 1 ? ` · L${Math.floor(level)}` : ''
  return `${PRUNE_MARKER_START}${stage} (original seq ${seqLabel}, ${formatCount(originalChars)} chars; full content retained in the session log — restore with ctx_history read seqs=[${seqLabel}]).`
}

/** 文本（或内容块）是否已经是长卷减重过的替换。 */
export function isPrunedText(text) {
  return typeof text === 'string' && text.startsWith(PRUNE_MARKER_START)
}

/** 是否已经过减重（检查首块文本）。 */
export function isPrunedContent(blocks) {
  if (!Array.isArray(blocks))
    return false
  return blocks.some((block) => block !== null && typeof block === 'object' && block.type === 'text' && isPrunedText(block.text))
}

/** 内容块里的全部文本（仅 text 块，按原顺序以换行连接）。 */
export function contentText(blocks) {
  if (!Array.isArray(blocks))
    return ''
  return blocks
    .filter((block) => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

/** 内容块的文本字符数（Unicode 码点，与官方 pruner 的 measureContent 同口径）。 */
export function measureTextChars(blocks) {
  if (!Array.isArray(blocks))
    return 0
  let chars = 0
  for (const block of blocks) {
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
      chars += codePointLength(block.text)
  }
  return chars
}

/** 给定原文字符数，算出这次减重摘要的目标字符预算。 */
export function computePruneTargetChars(originalChars, level = 1) {
  const chars = Math.max(0, Math.floor(Number(originalChars) || 0))
  const spec = PRUNE_LEVELS[level] ?? PRUNE_LEVELS[1]
  return Math.min(spec.maxChars, Math.max(spec.minChars, Math.floor(chars * spec.fraction)))
}

/** 根据压力带选择分级减重级别（仅 pruneStaged=true 时由管理器使用）：1 正常触发带内，2 接近强制带，3 已到/越过强制带。 */
export function pruneLevelForPressure(totalTokens, thresholdTokens, forceAt, { overflow = false } = {}) {
  if (overflow === true)
    return 3
  const total = Number.isFinite(totalTokens) ? totalTokens : 0
  const threshold = Number.isFinite(thresholdTokens) ? thresholdTokens : 0
  const force = Number.isFinite(forceAt) ? Math.max(forceAt, threshold) : threshold
  if (total >= force && force > threshold)
    return 3
  if (total >= threshold + (force - threshold) / 2 && force > threshold)
    return 2
  return 1
}

function clipLine(line, width = 280) {
  const clean = String(line ?? '').replace(/\s+$/, '')
  return clean.length > width ? `${clean.slice(0, width - 1)}…` : clean
}

function uniqueLines(lines) {
  const seen = new Set()
  const out = []
  for (const line of lines) {
    const key = line.trim()
    if (key === '' || seen.has(key))
      continue
    seen.add(key)
    out.push(line)
  }
  return out
}

/** 可能承载错误/失败/堆栈的行；不保证语义，只做保守保留。 */
const ERROR_LINE_RE = /\b(error|errors|exception|traceback|failed|failure|assert|panic|fatal|stack trace)\b|错误|失败|异常|堆栈|✗|✘|\bnot ok\b|^\s*at\s+\S+:\d+|\b(?:Type|Reference|Syntax|Range|Eval)Error\b/i
/** 测试/构建日志里的结果摘要行。 */
const SUMMARY_LINE_RE = /(?:\bTest Files?\b|\bTests?\b|\bpassing\b|\bfailing\b|\bpassed\b|\bfailed\b|\bskipped\b|\btodo\b|\bduration\b|\bRan\s+\d+|\bexit code\b|\berror TS\d+|\bnpm ERR!|\bPASS\b|\bFAIL\b|\bnot ok\b|\bok\s+\d+|\bcompiled\b|\bbuilt in\b|\bBuild succeeded\b|\bFound \d+\b|\bwarnings?\b|\bissues?\b|\bsummary\b)/i
/** 代码/配置里值得保留的顶层符号行（含带行号前缀的输出）。 */
const SYMBOL_LINE_RE = /^\s{0,12}(?:\d+[\t:| ]+)?\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function|class|interface|type|enum|namespace|const|let|var|def|struct|impl|trait|pub\s+fn|fn|func|public|private|protected|static|#include|package|import|from|using)\b/
const FILE_TOOL_RE = /^(?:read|read_file|readfile|view|view_file|open_file|cat|head|tail|sed|code|file|grep|search|glob|list_files|ls)$/i
const LOG_TOOL_RE = /^(?:bash|shell|sh|exec|run|run_command|command|terminal|test|build|make|npm|pnpm|yarn|cargo|go|pytest|jest|vitest)$/i

function detectJson(text) {
  const trimmed = text.trim()
  if (trimmed === '' || trimmed.length > 5_000_000)
    return null
  if (!(trimmed.startsWith('{') || trimmed.startsWith('[')))
    return null
  try {
    return JSON.parse(trimmed)
  } catch {
    return null
  }
}

function previewJson(value, limit = 180) {
  if (value === null)
    return 'null'
  if (typeof value === 'string')
    return JSON.stringify(value.length > limit ? `${value.slice(0, limit)}…` : value)
  if (typeof value !== 'object')
    return String(value)
  if (Array.isArray(value))
    return `[Array(${value.length})]`
  const keys = Object.keys(value)
  return `{${keys.slice(0, 6).join(', ')}${keys.length > 6 ? ', …' : ''}}`
}

function jsonOutline(value, { maxKeys = 30, maxItems = 5 } = {}) {
  const structure = []
  if (Array.isArray(value)) {
    structure.push(`array: ${value.length} item(s)`)
    for (let index = 0; index < Math.min(maxItems, value.length); index += 1)
      structure.push(`  [${index}]: ${previewJson(value[index])}`)
    if (value.length > maxItems)
      structure.push(`  … ${value.length - maxItems} more item(s) omitted`)
    if (value.length > 0)
      structure.push(`  last[${value.length - 1}]: ${previewJson(value[value.length - 1])}`)
    return structure
  }
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value)
    const priority = keys.filter((key) => /^(?:error|errors|message|msg|status|code|reason|path|file|stack|detail|details|failed|success|ok)$/i.test(key))
    const rest = keys.filter((key) => !priority.includes(key))
    const ordered = [...new Set([...priority, ...rest])]
    structure.push(`object keys: ${keys.slice(0, 40).join(', ')}${keys.length > 40 ? ', …' : ''}`)
    for (const key of ordered.slice(0, maxKeys)) {
      const item = value[key]
      if (Array.isArray(item)) {
        const first = item.length > 0 ? `; first: ${previewJson(item[0], 120)}` : ''
        structure.push(`  ${key}: Array(${item.length})${first}`)
      } else if (item !== null && typeof item === 'object') {
        const subKeys = Object.keys(item)
        structure.push(`  ${key}: Object {${subKeys.slice(0, 8).join(', ')}${subKeys.length > 8 ? ', …' : ''}}`)
      } else {
        structure.push(`  ${key}: ${previewJson(item)}`)
      }
    }
    if (ordered.length > maxKeys)
      structure.push(`  … ${ordered.length - maxKeys} more key(s) omitted`)
    return structure
  }
  return [`scalar: ${previewJson(value)}`]
}

function detectTable(lines) {
  const nonEmpty = lines.map((line) => line.trim()).filter((line) => line !== '')
  if (nonEmpty.length < 4)
    return null
  const pipe = nonEmpty.filter((line) => line.includes('|'))
  if (pipe.length >= 3 && pipe.length >= nonEmpty.length * 0.6) {
    const sepIndex = pipe.findIndex((line) => /^\s*\|?[\s:\-|]+\|?\s*$/.test(line) && line.includes('-'))
    const header = pipe[0]
    const rows = sepIndex >= 0 ? pipe.slice(sepIndex + 1) : pipe.slice(1)
    if (rows.length >= 2)
      return { format: 'pipe table', header, rows, columns: Math.max(...pipe.map((line) => line.split('|').filter((part) => part.trim() !== '').length)) }
  }
  for (const [format, sep] of [['TSV', '\t'], ['CSV', ',']]) {
    const matching = nonEmpty.filter((line) => line.split(sep).length >= 3)
    if (matching.length < 4 || matching.length < nonEmpty.length * 0.8)
      continue
    const counts = matching.map((line) => line.split(sep).length)
    const freq = new Map()
    for (const count of counts)
      freq.set(count, (freq.get(count) ?? 0) + 1)
    const [mode, modeCount] = [...freq.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]
    if (modeCount / matching.length >= 0.7)
      return { format, header: matching[0], rows: matching.slice(1), columns: mode }
  }
  return null
}

function tableStructure(table) {
  const structure = [`format: ${table.format} · columns: ~${table.columns} · rows: ${table.rows.length}`, `header: ${clipLine(table.header, 240)}`]
  const firstCount = Math.min(5, table.rows.length)
  for (let index = 0; index < firstCount; index += 1)
    structure.push(`  ${clipLine(table.rows[index], 240)}`)
  if (table.rows.length > firstCount + 3) {
    structure.push(`  … ${table.rows.length - firstCount - 3} row(s) omitted`)
    for (const row of table.rows.slice(-3))
      structure.push(`  ${clipLine(row, 240)}`)
  } else if (table.rows.length > firstCount) {
    for (const row of table.rows.slice(firstCount))
      structure.push(`  ${clipLine(row, 240)}`)
  }
  return structure
}

function detectKind({ text, lines, nonEmpty, errorLines, toolName }) {
  const json = detectJson(text)
  if (json !== null)
    return { kind: 'json', json }
  const table = detectTable(lines)
  if (table !== null)
    return { kind: 'table', table }
  if (toolName !== undefined && toolName !== null && LOG_TOOL_RE.test(toolName))
    return { kind: 'log' }
  if (toolName !== undefined && toolName !== null && FILE_TOOL_RE.test(toolName))
    return { kind: 'code' }
  const summaryLines = nonEmpty.filter((line) => SUMMARY_LINE_RE.test(line))
  if ((errorLines.length > 0 && nonEmpty.length >= 15) || (nonEmpty.length >= 20 && summaryLines.length >= 2))
    return { kind: 'log' }
  const symbols = nonEmpty.filter((line) => SYMBOL_LINE_RE.test(line))
  if (symbols.length >= 3 && nonEmpty.length >= 8)
    return { kind: 'code' }
  return { kind: 'text' }
}

function takeLines(state, sourceLines, room) {
  if (room <= 0 || !Array.isArray(sourceLines) || sourceLines.length === 0)
    return ''
  const chosen = []
  let chars = 0
  let omitted = 0
  for (const raw of sourceLines) {
    const line = clipLine(raw)
    if (line.trim() === '')
      continue
    const key = line.trim()
    if (state.seen.has(key))
      continue
    const addition = (chosen.length > 0 ? 1 : 0) + line.length
    if (chars + addition > room) {
      omitted += 1
      continue
    }
    state.seen.add(key)
    chosen.push(line)
    chars += addition
  }
  if (chosen.length === 0)
    return ''
  let text = chosen.join('\n')
  if (omitted > 0) {
    const note = `… ${omitted} more line(s) omitted`
    if (text.length + 1 + note.length <= room)
      text += `\n${note}`
  }
  return text
}

/**
 * 对一段原始工具输出生成结构化减重正文（不含 marker，marker 由调用方加）。
 * 导出供测试与将来的诊断复用；对任意输入返回有界字符串，不抛错。
 */
export function summarizeToolText(text, { budgetChars = 2400, toolName, seq } = {}) {
  const source = String(text ?? '').replace(/\r\n?/g, '\n')
  if (source.trim() === '')
    return ''
  const allLines = source.split('\n')
  const nonEmpty = allLines.map((line) => line.trimEnd()).filter((line) => line.trim() !== '')
  let errorLines = uniqueLines(nonEmpty.filter((line) => ERROR_LINE_RE.test(line)))
  const detected = detectKind({ text: source, lines: allLines, nonEmpty, errorLines, toolName })
  const { kind } = detected
  // JSON 的 error 字段/字符串由 outline 的键值与错误键优先展示覆盖；不要把整行
  // 富 JSON 当「错误行」再贴一遍（一行 JSON 会被误伤成一条截断的错误行）。
  if (kind === 'json')
    errorLines = []
  let structure = []
  let structureLabel = ''
  let headLabel = ''
  let tailLabel = ''
  let headCount = 0
  let tailCount = 0
  let header = `type: ${kind}${toolName ? ` · tool ${toolName}` : ''} · ${nonEmpty.length} line(s)`
  if (kind === 'json') {
    structure = jsonOutline(detected.json)
    structureLabel = 'outline:'
  } else if (kind === 'table') {
    structure = tableStructure(detected.table)
    structureLabel = 'table excerpt:'
    header += ` · ${detected.table.format} · ~${detected.table.columns} column(s) · ${detected.table.rows.length} row(s)`
  } else if (kind === 'log') {
    const summaryLines = uniqueLines(nonEmpty.filter((line) => SUMMARY_LINE_RE.test(line)))
    structure = summaryLines.length > 0 ? summaryLines : nonEmpty.slice(0, 3)
    structureLabel = summaryLines.length > 0 ? 'summary lines:' : 'first lines:'
    headLabel = 'first lines:'
    tailLabel = 'last lines:'
    headCount = 4
    tailCount = 5
  } else if (kind === 'code') {
    const symbols = uniqueLines(nonEmpty.filter((line) => SYMBOL_LINE_RE.test(line)))
    structure = symbols
    structureLabel = 'declaration/symbol skeleton:'
    headLabel = 'first lines:'
    tailLabel = 'last lines:'
    headCount = 5
    tailCount = 5
  } else {
    headLabel = 'first lines:'
    tailLabel = 'last lines:'
    headCount = 6
    tailCount = 6
  }
  const budget = Math.max(0, Math.floor(Number(budgetChars) || 0))
  const state = { seen: new Set(), out: [], left: budget }
  const pushText = (label, body) => {
    if (body === '')
      return false
    const block = label === '' ? body : `${label}\n${body}`
    const addition = (state.out.length > 0 ? 1 : 0) + block.length
    if (block.length > state.left || addition > state.left)
      return false
    state.out.push(block)
    state.left -= addition
    return true
  }
  const addBlock = (label, lines, fraction) => {
    if (!Array.isArray(lines) || lines.length === 0 || state.left <= 0)
      return
    const cap = Math.min(state.left, Math.max(0, Math.floor(budget * fraction)))
    const overhead = (state.out.length > 0 ? 1 : 0) + (label === '' ? 0 : label.length + 1)
    const room = Math.min(cap, state.left) - overhead
    if (room <= 0)
      return
    const body = takeLines(state, lines, room)
    if (body !== '')
      pushText(label, body)
  }
  // 标题永远先占位；它通常只有几十个字符。
  pushText('', clipLine(header, 240))
  if (errorLines.length > 0)
    addBlock(`error/failure lines (${errorLines.length} found):`, errorLines, kind === 'table' ? 0.2 : 0.4)
  const structureFraction = kind === 'json' || kind === 'table' ? 0.85 : kind === 'log' ? 0.3 : kind === 'code' ? 0.35 : 0.1
  if (structure.length > 0)
    addBlock(structureLabel, structure, structureFraction)
  if (headCount > 0 && nonEmpty.length > headCount + 2)
    addBlock(headLabel, nonEmpty.slice(0, headCount), 0.3)
  if (tailCount > 0 && nonEmpty.length > tailCount + 2)
    addBlock(tailLabel, nonEmpty.slice(-tailCount), 1)
  return state.out.join('\n')
}

/**
 * 把一个内容块数组减重为结构化摘要（保留所有非 text 块）。
 * @param {Array} blocks
 * @param {{seq?: number, toolName?: string, minChars?: number, targetChars?: number, originalChars?: number}} options
 * @returns {{content: Array, charsBefore: number, charsAfter: number, kind: string, text: string}|null}
 */
export function pruneContentBlocks(blocks, options = {}) {
  if (!Array.isArray(blocks))
    return null
  const minChars = Number.isFinite(options.minChars) ? options.minChars : 0
  const charsBefore = measureTextChars(blocks)
  if (charsBefore <= 0 || charsBefore < minChars)
    return null
  if (isPrunedContent(blocks))
    return null
  const texts = blocks.filter((block) => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
  if (texts.length === 0)
    return null
  const combined = texts.map((block) => block.text).join('\n')
  const level = Number.isFinite(options.level) && options.level >= 1 && options.level <= 3 ? Math.floor(options.level) : 1
  const targetChars = Number.isFinite(options.targetChars) ? options.targetChars : computePruneTargetChars(charsBefore, level)
  // 目标预算不小于原文时不值得替换（小输出在低阈值配置下会直接变成只有标记，
  // 反而丢掉所有正文）；Never-worse 门在字符数这一层就拦掉。
  if (targetChars >= charsBefore)
    return null
  const marker = buildPruneMarker(options.seq, charsBefore, level)
  const budget = targetChars - marker.length - 1
  if (budget <= 64)
    return null
  const body = summarizeToolText(combined, { budgetChars: budget, toolName: options.toolName, seq: options.seq })
  const summary = body === '' ? marker : `${marker}\n${body}`
  const firstText = texts[0]
  let inserted = false
  const out = []
  for (const block of blocks) {
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      if (!inserted) {
        out.push({ ...firstText, text: summary })
        inserted = true
      }
      continue
    }
    out.push(block)
  }
  if (!inserted)
    return null
  // 用真实生成的文本重算原字符（保留原语义），并执行 Never-worse 的字符门。
  const charsAfter = measureTextChars(out)
  if (charsAfter >= charsBefore)
    return null
  let kind = 'text'
  try {
    kind = detectKind({ text: combined, lines: combined.split('\n'), nonEmpty: combined.split('\n').filter((line) => line.trim() !== ''), errorLines: [], toolName: options.toolName }).kind
  } catch { /* classification is best effort */ }
  return { content: out, charsBefore, charsAfter, kind, text: summary, marker, level }
}

/**
 * 候选选择与优先级（纯函数）：
 *  - 最近 keepRecent 个工具结果不动（不管内容）；
 *  - isError / 已减重 / 小于 minChars 的不动；
 *  - 旧 turn 优先于当前 turn；同组内字符数大者优先，再按 seq 升序。
 * @param {Array<{seq:number, chars:number, turn?:number|null, isError?:boolean, alreadyPruned?:boolean}>} items
 */
export function planPruneCandidates(items, { keepRecent = 3, minChars = 12000, currentTurn = null } = {}) {
  const list = Array.isArray(items) ? items : []
  const keep = Number.isFinite(keepRecent) ? Math.max(0, Math.floor(keepRecent)) : 0
  const recent = new Set(keep > 0 ? list.slice(-keep).map((item) => item.seq) : [])
  const current = currentTurn !== null && currentTurn !== undefined
  const eligible = []
  for (const item of list) {
    if (item === null || typeof item !== 'object')
      continue
    if (recent.has(item.seq) || item.isError === true || item.alreadyPruned === true || item.protectedByEntity === true)
      continue
    if (!(typeof item.chars === 'number' && Number.isFinite(item.chars) && item.chars >= minChars))
      continue
    eligible.push(item)
  }
  const isCurrent = (item) => current && item.turn === currentTurn
  const rank = (a, b) => (Number(b.superseded === true) - Number(a.superseded === true)) || (b.chars - a.chars) || (a.seq - b.seq)
  const older = eligible.filter((item) => !isCurrent(item)).sort(rank)
  const newer = eligible.filter(isCurrent).sort(rank)
  return [...older, ...newer]
}

const ENTITY_PATH_KEYS = ['file_path', 'filePath', 'path', 'target_file', 'targetFilePath', 'file']
const ENTITY_COMMAND_KEYS = ['command', 'cmd']

function parseToolArguments(raw) {
  if (raw !== null && typeof raw === 'object')
    return raw
  if (typeof raw !== 'string' || raw.trim() === '')
    return null
  try {
    const parsed = JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function looksLikeEntityPath(value) {
  if (typeof value !== 'string')
    return false
  const s = value.trim()
  if (s.length < 2 || s.length > 240)
    return false
  if (/^(https?:|data:|mailto:)/i.test(s))
    return false
  return /[\\/]/.test(s) || /^\.{1,2}\//.test(s) || /\.[A-Za-z0-9]{1,8}$/.test(s)
}

/**
 * 从一个 tool/call 事件里抽出确定性「实体」键（文件路径 / 命令首行）。
 * 只用于剪枝候选排序与保护，不进入提示词、不回显原文。
 * @param {object} event
 * @returns {string[]}
 */
export function extractToolCallEntities(event) {
  if (event?.type !== 'tool/call')
    return []
  const args = parseToolArguments(event.data?.arguments)
  if (args === null)
    return []
  const entities = new Set()
  for (const key of ENTITY_PATH_KEYS) {
    const value = args[key]
    for (const candidate of Array.isArray(value) ? value : [value]) {
      if (looksLikeEntityPath(candidate))
        entities.add(`file:${candidate.trim().replace(/\\/g, '/').toLowerCase()}`)
    }
  }
  for (const key of ENTITY_COMMAND_KEYS) {
    const value = args[key]
    if (typeof value !== 'string' || value.trim() === '')
      continue
    const first = value.split('\n').map((line) => line.trim()).find((line) => line !== '') ?? ''
    if (first !== '')
      entities.add(`cmd:${first.slice(0, 120).toLowerCase()}`)
    break
  }
  return [...entities]
}

/**
 * 给候选标注实体感知标志（纯函数，供扫描器与测试使用）：
 *  - superseded：其文件/命令实体在它之后又被别的 tool/call 引用（旧结果已被更新）；
 *  - protectedByEntity：未被取代、但实体在当前 turn 的调用里出现（保护当前焦点）。
 * 没有实体信息的候选项两个标志都为 false，行为与旧版完全一致。
 * @param {Array} items
 * @param {Array} events
 * @param {{currentTurn?: number|null}} [options]
 * @returns {{items: Array, protectedCount: number, supersededCount: number}}
 */
export function annotateEntityAwareness(items, events, { currentTurn = null } = {}) {
  const list = Array.isArray(items) ? items : []
  const eventList = Array.isArray(events) ? events : []
  try {
    const callById = new Map()
    const lastCallSeqByEntity = new Map()
    let lastTurnStartSeq = -Infinity
    for (const event of eventList) {
      if (event?.type === 'turn/start' && Number.isFinite(event.seq))
        lastTurnStartSeq = Math.max(lastTurnStartSeq, event.seq)
      if (event?.type !== 'tool/call' || !Number.isFinite(event.seq))
        continue
      const callId = event.data?.callId
      const entities = extractToolCallEntities(event)
      if (callId !== undefined && callId !== null)
        callById.set(String(callId), { seq: event.seq, turn: Number.isFinite(event.data?.turn) ? event.data.turn : null, entities })
      for (const entity of entities) {
        const previous = lastCallSeqByEntity.get(entity) ?? -Infinity
        if (event.seq > previous)
          lastCallSeqByEntity.set(entity, event.seq)
      }
    }
    const currentTurnEntities = new Set()
    for (const call of callById.values()) {
      const inCurrentTurn = (currentTurn !== null && call.turn === currentTurn) || call.seq > lastTurnStartSeq
      if (inCurrentTurn) {
        for (const entity of call.entities)
          currentTurnEntities.add(entity)
      }
    }
    let protectedCount = 0
    let supersededCount = 0
    const annotated = list.map((item) => {
      const call = item?.callId !== undefined && item?.callId !== null ? callById.get(String(item.callId)) : undefined
      const entities = call?.entities ?? []
      const superseded = entities.some((entity) => (lastCallSeqByEntity.get(entity) ?? -Infinity) > item.seq)
      const protectedByEntity = !superseded && entities.some((entity) => currentTurnEntities.has(entity))
      if (superseded)
        supersededCount += 1
      if (protectedByEntity)
        protectedCount += 1
      return { ...item, entities, superseded, protectedByEntity }
    })
    return { items: annotated, protectedCount, supersededCount }
  } catch {
    return { items: list.map((item) => ({ ...item, superseded: false, protectedByEntity: false, entities: [] })), protectedCount: 0, supersededCount: 0 }
  }
}

function isCurrentTurnOf(events) {
  let currentTurn = null
  for (const event of events ?? []) {
    const turn = event?.data?.turn
    if (typeof turn === 'number' && Number.isFinite(turn) && (currentTurn === null || turn > currentTurn))
      currentTurn = turn
  }
  return currentTurn
}

function estimateTokensOfMessage(tokenMeter, message) {
  try {
    if (tokenMeter !== null && tokenMeter !== undefined && typeof tokenMeter.estimateMessage === 'function') {
      const value = tokenMeter.estimateMessage(message)
      if (typeof value === 'number' && Number.isFinite(value))
        return value
    }
  } catch { /* fall through to the local char-based estimate */ }
  return estimateTokens(contentText(message?.content))
}

/**
 * 宿主侧主动减重管理器。只在上下文达到自动换窗触发线时运行；在引擎测量之前
 * 替换旧的大工具结果，让引擎随后看到的预算读数已经变小。
 */
export class ToolResultPruneManager {
  /**
   * @param {{cfg: object, logger: object, tokenMeter?: object, measure: (agent: any, signal?: AbortSignal) => Promise<object>, onPruned?: (info: object) => void, minSavedTokens?: number}} deps
   */
  constructor(deps) {
    this.cfg = deps.cfg
    this.logger = deps.logger ?? { info() {}, warn() {}, error() {}, debug() {} }
    this.tokenMeter = deps.tokenMeter
    this.measure = deps.measure
    // 可选的逐会话阈值解析（provider, model, sessionId）；缺省走静态 cfg。
    this.thresholdFor = typeof deps.thresholdFor === 'function'
      ? deps.thresholdFor
      : (provider, model) => thresholdFor(this.cfg, provider, model)
    this.onPruned = deps.onPruned
    this.minSavedTokens = Number.isFinite(deps.minSavedTokens) ? deps.minSavedTokens : MIN_SAVED_TOKENS
  }

  enabled() {
    return this.cfg?.pruneToolResults === true || this.cfg?.pruneToolResultsObserve === true
  }

  /**
   * 尝试一次减重；返回本次结果（没有做任何替换时返回 null）。永不抛出。
   * @param {any} agent
   * @param {{signal?: AbortSignal, mode?: string}} [options]
   */
  async maybePrune(agent, options = {}) {
    try {
      return await this._maybePrune(agent, options)
    } catch (error) {
      try {
        this.logger.warn(`dsh-longscroll: tool-result pruning failed safely — ${error instanceof Error ? error.message : String(error)}`)
      } catch { /* logging must never break the step */ }
      return null
    }
  }

  async _maybePrune(agent, { signal, mode = 'pressure' } = {}) {
    if (!this.enabled() || typeof this.measure !== 'function')
      return null
    const session = agent?.session
    if (session === undefined || session === null || typeof session.append !== 'function')
      return null
    const surfaceRaw = session.surface?.nodes
    if (surfaceRaw === undefined || surfaceRaw === null)
      return null
    const surface = [...surfaceRaw]
    if (surface.length === 0)
      return null
    if (signal?.aborted)
      return null
    let budget
    try {
      budget = await this.measure(agent, signal)
    } catch {
      return null
    }
    if (budget === null || budget === undefined || !Number.isFinite(budget.totalTokens) || !Number.isFinite(budget.contextWindow) || budget.contextWindow <= 0)
      return null
    let ratio
    try {
      ratio = this.thresholdFor(budget.provider, budget.model, agent?.session?.id)
    } catch {
      ratio = thresholdFor(this.cfg, budget.provider, budget.model)
    }
    if (typeof ratio !== 'number' || !Number.isFinite(ratio))
      ratio = thresholdFor(this.cfg, budget.provider, budget.model)
    const completionReserve = Number.isFinite(budget.completionReserve) ? budget.completionReserve : 0
    const usableWall = Number.isFinite(budget.usableWindow) ? budget.usableWindow : Math.max(1, budget.contextWindow - completionReserve)
    const fallbackBuffer = Number.isFinite(this.cfg.fallbackBufferTokens) ? this.cfg.fallbackBufferTokens : 0
    const thresholdTokens = rolloverThresholdTokens({ contextWindow: budget.contextWindow, usableWindow: usableWall, ratio, fallbackBufferTokens: fallbackBuffer, thresholdTokens: this.cfg.thresholdTokens })
    if (mode === 'pressure' && budget.totalTokens < thresholdTokens)
      return null
    const margin = Math.min(fallbackBuffer, thresholdTokens * 0.2)
    const targetTokens = Math.max(0, thresholdTokens - margin)
    const fallbackForBand = Number.isFinite(this.cfg.fallbackBufferTokens) ? this.cfg.fallbackBufferTokens : 0
    const staged = this.cfg?.pruneStaged === true
    const level = staged
      ? pruneLevelForPressure(budget.totalTokens, thresholdTokens, thresholdTokens + fallbackForBand, { overflow: mode === 'overflow' })
      : 1
    const events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
    const eventBySeq = new Map((Array.isArray(events) ? events : []).map((event) => [event?.seq, event]))
    const toolNames = new Map()
    for (const event of Array.isArray(events) ? events : []) {
      if (event?.type !== 'tool/call')
        continue
      const callId = event.data?.callId
      if (callId !== undefined && callId !== null && typeof event.data?.name === 'string')
        toolNames.set(String(callId), event.data.name)
    }
    const currentTurn = isCurrentTurnOf(events)
    const getEvent = (seq) => (typeof session.eventAt === 'function' ? session.eventAt(seq) : eventBySeq.get(seq))
    const items = []
    for (const seq of surface) {
      const event = getEvent(seq)
      if (event === undefined || event === null || event.type !== 'tool/result')
        continue
      let message
      try {
        message = typeof session.deriveEventMessage === 'function' ? session.deriveEventMessage(event) : event.data?.message
      } catch {
        continue
      }
      if (message === null || message === undefined || !Array.isArray(message.content))
        continue
      const text = contentText(message.content)
      const callId = message.source?.callId ?? event.data?.callId
      const toolName = callId !== undefined && callId !== null ? toolNames.get(String(callId)) : undefined
      items.push({
        seq,
        event,
        message,
        chars: measureTextChars(message.content),
        turn: typeof event.data?.turn === 'number' ? event.data.turn : null,
        isError: message.isError === true || event.data?.message?.isError === true,
        alreadyPruned: isPrunedContent(message.content) || isPrunedText(text),
        callId,
        toolName,
      })
    }
    if (items.length === 0)
      return null
    const keepRecent = Number.isFinite(this.cfg.pruneToolResultKeepRecent) ? this.cfg.pruneToolResultKeepRecent : 3
    const minChars = Number.isFinite(this.cfg.pruneToolResultMinChars) ? this.cfg.pruneToolResultMinChars : 12000
    const entityAware = this.cfg?.pruneEntityAware !== false
    let candidatesInput = items
    let entityProtected = 0
    let entitySuperseded = 0
    if (entityAware) {
      const annotated = annotateEntityAwareness(items, events, { currentTurn })
      candidatesInput = annotated.items
      entityProtected = annotated.protectedCount
      entitySuperseded = annotated.supersededCount
    }
    const ordered = planPruneCandidates(candidatesInput, { keepRecent, minChars, currentTurn })
    if (ordered.length === 0)
      return null
    // apply 优先于 observe：两者同时打开时不做双份工作，也不把候选计入实际减重。
    const observe = this.cfg?.pruneToolResults !== true
    const beforeTotal = budget.totalTokens
    const entries = []
    let savedEstimate = 0
    let charsRemoved = 0
    for (const item of ordered) {
      if (signal?.aborted)
        break
      if (beforeTotal - savedEstimate <= targetTokens)
        break
      let pruned
      try {
        pruned = pruneContentBlocks(item.message.content, { seq: item.seq, toolName: item.toolName, minChars, level })
      } catch {
        continue
      }
      if (pruned === null)
        continue
      const nextMessage = freezeMessage({ ...item.message, content: pruned.content })
      const beforeTokens = estimateTokensOfMessage(this.tokenMeter, item.message)
      const afterTokens = estimateTokensOfMessage(this.tokenMeter, nextMessage)
      const saved = beforeTokens - afterTokens
      if (!(afterTokens < beforeTokens) || saved < this.minSavedTokens)
        continue
      if (observe) {
        // 观察模式只计算候选，不写会话、不改表面；候选数与节省量明确标为「若开启」。
        entries.push({
          originalSeq: item.seq,
          replacementSeq: null,
          callId: item.callId ?? null,
          toolName: item.toolName ?? null,
          charsBefore: pruned.charsBefore,
          charsAfter: pruned.charsAfter,
          kind: pruned.kind,
          level,
          superseded: item.superseded === true,
          tokensBefore: beforeTokens,
          tokensAfter: afterTokens,
          savedTokens: saved,
        })
        savedEstimate += saved
        charsRemoved += Math.max(0, pruned.charsBefore - pruned.charsAfter)
        continue
      }
      try {
        session.append('compaction/prune', {
          shadowedRange: { start: item.seq, end: item.seq },
          shadowedSeqs: [item.seq],
          shadowedTokenCount: Math.max(0, Math.round(beforeTokens)),
        })
        const replacement = session.append('tool/result', { ...item.event.data, message: nextMessage }, {
          surfaceOp: { op: 'replace', startSeq: item.seq, endSeq: item.seq },
          sourceEventSeqs: [item.seq],
        })
        entries.push({
          originalSeq: item.seq,
          replacementSeq: replacement?.seq ?? null,
          callId: item.callId ?? null,
          toolName: item.toolName ?? null,
          charsBefore: pruned.charsBefore,
          charsAfter: pruned.charsAfter,
          kind: pruned.kind,
          level,
          superseded: item.superseded === true,
          tokensBefore: beforeTokens,
          tokensAfter: afterTokens,
          savedTokens: saved,
        })
        savedEstimate += saved
        charsRemoved += Math.max(0, pruned.charsBefore - pruned.charsAfter)
      } catch (error) {
        try {
          this.logger.warn(`dsh-longscroll: tool-result prune aborted at seq ${item.seq} — ${error instanceof Error ? error.message : String(error)}`)
        } catch { /* ignore */ }
        break
      }
    }
    if (entries.length === 0)
      return null
    let afterTotal = null
    try {
      const measured = this.tokenMeter?.measure?.(session)
      if (typeof measured?.totalTokens === 'number' && Number.isFinite(measured.totalTokens))
        afterTotal = measured.totalTokens
    } catch { /* actual post-measure is optional telemetry */ }
    const info = {
      at: new Date().toISOString(),
      sessionId: typeof agent?.session?.id === 'string' ? agent.session.id : null,
      mode,
      observe,
      windowNo: (Array.isArray(events) ? events : []).filter((event) => event?.type === 'compaction/summary').length + 1,
      trigger: 'pressure',
      entries,
      resultsPruned: entries.length,
      charsRemoved,
      tokensSavedEstimate: savedEstimate,
      tokensBefore: beforeTotal,
      tokensAfter: afterTotal,
      targetTokens,
      thresholdTokens,
      minChars,
      keepRecent,
      entityAware,
      entityProtected,
      entitySuperseded,
      savedAtLeast: beforeTotal - savedEstimate <= targetTokens,
    }
    try {
      this.logger.info(observe
        ? `dsh-longscroll: would prune ${entries.length} old tool result(s) — ~${Math.round(savedEstimate)} estimated tokens / ${charsRemoved} chars would be saved (observe only; request unchanged; ${entries.map((entry) => `seq ${entry.originalSeq}`).join(', ')})`
        : `dsh-longscroll: pruned ${entries.length} old tool result(s) — ~${Math.round(savedEstimate)} estimated tokens / ${charsRemoved} chars saved (${entries.map((entry) => `seq ${entry.originalSeq}→${entry.replacementSeq ?? '?'}`).join(', ')})`)
    } catch { /* logging is best effort */ }
    try {
      this.onPruned?.(info)
    } catch { /* telemetry must never break a step */ }
    return info
  }
}
