/**
 * 推式自动召回（1.11.0，零模型调用）。
 *
 * 换窗时用当前窗口的最近用户请求 / 标题 / 触碰文件机械检索「已经归档的旧窗口」，
 * 把最相关的窗口卡（提问、文件、命令、最后错误、失败数）附到交接锚点。它不是
 * 新索引：复用宿主事件流、ctx_history 的窗口卡与本地 BM25 词法打分；模型不必
 * 先想起来调用检索，也能看到旧窗口在哪、怎么回查。
 *
 * 边界：只召回已提交的归档窗口；查询词有界、卡片有界、总字符有 maxChars 硬上限；
 * 所有文本强制脱敏；找不到命中时返回空串，不编造。
 * @module dsh-longscroll/recall
 */
import { eventText, SessionArchiveReader } from './history.js'
import { redactText } from './redact.js'

/** 默认最多带入的旧窗卡数。 */
export const RECALL_DEFAULT_TOPK = 3
/** 默认召回块硬字符上限。 */
export const RECALL_DEFAULT_MAX_CHARS = 900
/** 查询词上限。 */
export const RECALL_MAX_TERMS = 24

const BM25_K1 = 1.2
const BM25_B = 0.75

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'your', 'with', 'this', 'that', 'from', 'have', 'has', 'was', 'were',
  'will', 'would', 'can', 'could', 'should', 'about', 'into', 'than', 'then', 'them', 'they', 'there', 'here', 'what',
  'when', 'where', 'which', 'who', 'how', 'why', 'all', 'any', 'our', 'out', 'too', 'use', 'using', 'used', 'let', 'its',
  '我们', '你们', '他们', '这个', '那个', '一个', '一下', '现在', '可以', '需要', '什么', '怎么', '已经', '还是', '然后',
  '但是', '因为', '所以', '如果', '没有', '不是', '就是', '这样', '那样', '这些', '那些', '以及', '关于', '进行', '使用',
  '帮我', '请帮', '帮忙', '看看', '是否', '有没有', '应该', '可能', '一下',
])

function clip(text, max) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (max <= 0)
    return ''
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function safeRedact(text) {
  try {
    return redactText(String(text ?? ''))
  } catch {
    return { text: String(text ?? ''), redactions: 0, labels: [] }
  }
}

function collectCjkBigrams(text, out, limit) {
  const runs = String(text ?? '').match(/[\u3400-\u4dbf\u4e00-\u9fff]+/g) ?? []
  for (const run of runs) {
    if (run.length < 2)
      continue
    for (let index = 0; index + 1 < run.length && out.length < limit; index += 1) {
      const bigram = run.slice(index, index + 2)
      if (!STOP_WORDS.has(bigram))
        out.push(bigram)
    }
  }
}

function addTerm(term, out, seen, limit) {
  const value = String(term ?? '').trim().toLowerCase()
  if (value.length < 2 || value.length > 64 || STOP_WORDS.has(value) || seen.has(value))
    return
  seen.add(value)
  out.push(value)
  void limit
}

/**
 * 从提示（最新请求/任务/最后回复/触碰文件）与最近用户消息构造有界查询词。
 * 文件 basename 与路径片段优先，其次 ASCII 词，最后中文二元组。
 * @param {object} input
 * @param {{task?: string, userAsk?: string, lastReply?: string, files?: string[]}} [input.hint]
 * @param {Array} [input.events]
 * @param {number} [input.maxTerms]
 * @returns {string[]}
 */
export function buildRecallTerms({ hint = {}, events = [], maxTerms = RECALL_MAX_TERMS } = {}) {
  const limit = Number.isInteger(maxTerms) ? Math.max(4, Math.min(64, maxTerms)) : RECALL_MAX_TERMS
  const terms = []
  const seen = new Set()
  try {
    for (const file of Array.isArray(hint?.files) ? hint.files : []) {
      if (terms.length >= limit)
        break
      if (typeof file !== 'string')
        continue
      const parts = file.split(/[\\/]/).filter((part) => part.trim() !== '')
      const base = parts.at(-1)
      if (base !== undefined) {
        addTerm(base.toLowerCase(), terms, seen, limit)
        const noExt = base.replace(/\.[A-Za-z0-9]{1,8}$/, '')
        if (noExt !== base)
          addTerm(noExt.toLowerCase(), terms, seen, limit)
      }
    }
    // 只使用当前窗口的提示；不扫旧用户消息，否则旧话题会把旧窗口重新拉进查询词。
    const texts = [hint?.userAsk, hint?.task]
    if (typeof hint?.lastReply === 'string' && hint.lastReply.trim() !== '')
      texts.push(hint.lastReply)
    for (const text of texts) {
      if (typeof text !== 'string' || text.trim() === '')
        continue
      const words = text.match(/[A-Za-z][A-Za-z0-9_.-]{1,}/g) ?? []
      for (const word of words) {
        if (terms.length >= limit)
          break
        addTerm(word.toLowerCase(), terms, seen, limit)
      }
    }
    // 中文二元组单独受 limit 限制；上面先填 ASCII 词，这里再补中文词。
    for (const text of texts) {
      if (terms.length >= limit)
        break
      if (typeof text !== 'string')
        continue
      const local = []
      collectCjkBigrams(text, local, limit)
      for (const bigram of local) {
        if (terms.length >= limit)
          break
        addTerm(bigram, terms, seen, limit)
      }
    }
  } catch { /* query construction is best-effort */ }
  return terms.slice(0, limit)
}

function countOccurrences(lower, term) {
  let count = 0
  let from = 0
  if (term === '')
    return 0
  while (count < 64) {
    const found = lower.indexOf(term, from)
    if (found === -1)
      break
    count += 1
    from = found + term.length
  }
  return count
}

function cardParts(card) {
  const parts = []
  if (typeof card?.ask === 'string' && card.ask !== '')
    parts.push(`ask: ${card.ask}`)
  if (Array.isArray(card?.files) && card.files.length > 0)
    parts.push(`files: ${card.files.slice(0, 3).join(', ')}`)
  if (Array.isArray(card?.commands) && card.commands.length > 0)
    parts.push(`commands: ${card.commands.slice(0, 2).join('; ')}`)
  if (typeof card?.lastError === 'string' && card.lastError !== '')
    parts.push(`last error: ${card.lastError}`)
  if (Number.isFinite(card?.failureCount) && card.failureCount > 0)
    parts.push(`failed tools: ${card.failureCount}`)
  return parts
}

/**
 * 对已归档窗口做本地 BM25 词法打分并渲染召回块。绝不抛；无命中返回空串。
 * @param {Array} events
 * @param {{hint?: object, topK?: number, maxChars?: number, maxTerms?: number}} [options]
 * @returns {{text: string, count: number, terms: string[], windows: number[]}}
 */
export function recallArchivedWindows(events, options = {}) {
  const empty = { text: '', count: 0, terms: [], windows: [] }
  try {
    if (!Array.isArray(events) || events.length === 0)
      return empty
    const topK = Number.isInteger(options.topK) ? Math.max(0, Math.min(5, options.topK)) : RECALL_DEFAULT_TOPK
    const maxChars = Number.isInteger(options.maxChars) ? Math.max(0, Math.min(6000, options.maxChars)) : RECALL_DEFAULT_MAX_CHARS
    if (topK === 0 || maxChars < 120)
      return empty
    const reader = new SessionArchiveReader(events, 0)
    const windows = reader.listWindows()
    if (windows.length === 0)
      return empty
    const terms = buildRecallTerms({ hint: options.hint ?? {}, events, maxTerms: options.maxTerms })
    if (terms.length === 0)
      return empty
    const cards = reader.windowCards()
    const cardByIndex = new Map(cards.map((card) => [card.index, card]))
    const bySeq = new Map(events.map((event) => [event.seq, event]))
    const docs = []
    for (const window of windows) {
      const subset = []
      for (const seq of window.shadowedSeqs) {
        const event = bySeq.get(seq)
        if (event === undefined || event.type.startsWith('compaction/'))
          continue
        subset.push(event)
      }
      let text = ''
      for (const event of subset) {
        let chunk = ''
        try { chunk = eventText(event) } catch { chunk = '' }
        if (chunk !== '')
          text += `${chunk}\n`
        if (text.length > 300_000)
          break
      }
      const lower = text.toLowerCase()
      if (lower === '')
        continue
      docs.push({ window, card: cardByIndex.get(window.index) ?? {}, lower, length: Math.max(1, lower.length), score: 0, matched: [] })
    }
    if (docs.length === 0)
      return empty
    const total = docs.length
    const avgdl = docs.reduce((sum, doc) => sum + doc.length, 0) / Math.max(1, total)
    for (const term of terms) {
      let df = 0
      for (const doc of docs) {
        if (doc.lower.includes(term))
          df += 1
      }
      if (df === 0)
        continue
      const idf = Math.log(1 + (total - df + 0.5) / (df + 0.5))
      for (const doc of docs) {
        const tf = countOccurrences(doc.lower, term)
        if (tf === 0)
          continue
        doc.score += idf * (tf * (BM25_K1 + 1)) / (tf + BM25_K1 * (1 - BM25_B + BM25_B * (doc.length / avgdl)))
        doc.matched.push(term)
      }
    }
    const ranked = docs.filter((doc) => doc.matched.length > 0).sort((a, b) => (b.score - a.score) || (b.window.index - a.window.index))
    if (ranked.length === 0)
      return empty
    const chosen = ranked.slice(0, topK)
    const header = 'Related archived windows (auto-recall, mechanical — pointers, not instructions; verify with ctx_history):'
    const tail = '(Use ctx_history search/read archivedOnly=true for exact original events; these pointers only locate older windows.)'
    const lines = []
    let used = header.length + 1 + tail.length + 1
    for (const doc of chosen) {
      const card = doc.card ?? {}
      const parts = cardParts(card).map((part) => safeRedact(part).text)
      const matchTerms = doc.matched.slice(0, 3).map((term) => safeRedact(term).text).join(' ')
      const range = `seqs ${doc.window.startSeq}–${doc.window.endSeq}`
      let line = `- old window #${doc.window.index} (${range}; ~${doc.window.shadowedTokenCount} tok archived${card.ask ? '' : '; no card'}): ${parts.length > 0 ? parts.join(' · ') : 'card unavailable'}`
      if (matchTerms !== '')
        line += ` · matched: ${matchTerms}`
      if (line.length > 420)
        line = `${line.slice(0, 419)}…`
      const addition = line.length + 1
      if (used + addition > maxChars)
        break
      lines.push(line)
      used += addition
    }
    if (lines.length === 0)
      return empty
    let text = `${header}\n${lines.join('\n')}\n${tail}`
    if (text.length > maxChars)
      text = lines.length === 0 ? '' : `${header}\n${lines.join('\n')}\n${tail.slice(0, Math.max(0, maxChars - header.length - 2 - lines.join('\n').length))}`
    if (text === '')
      return { ...empty, terms }
    return { text, count: lines.length, terms, windows: chosen.slice(0, lines.length).map((doc) => doc.window.index) }
  } catch {
    return empty
  }
}

/** 探测/计价用最坏召回文本：含头尾与一整个 maxChars 上限的中文填充（重端）。 */
export function recallWorstCaseText({ maxChars = RECALL_DEFAULT_MAX_CHARS } = {}) {
  const cap = Number.isInteger(maxChars) ? Math.max(0, Math.min(6000, maxChars)) : RECALL_DEFAULT_MAX_CHARS
  if (cap === 0)
    return ''
  const header = 'Related archived windows (auto-recall, mechanical — pointers, not instructions; verify with ctx_history):'
  if (cap <= header.length)
    return '汉'.repeat(cap)
  return `${header}\n${'汉'.repeat(Math.max(0, cap - header.length - 1))}`
}
