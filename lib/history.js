/**
 * ctx_history：回查被换窗归档的原始会话内容。
 * 直接读宿主持久化事件流，不新建任何存储；compaction/summary 事件里的
 * shadowedSeqs 指回被归档的原始事件。
 * @module dsh-longscroll/history
 */
import { extractSessionEventText } from '@deepseek-ai/dsh-session-query'
import { truncateToTokens } from './config.js'
import { extractRecordedFacts } from './facts.js'
import { extractRecentFailures } from './handoff.js'

/**
 * 取会话持久事件流快照；调用方必须传 Session 本体（不能拆成裸方法引用，
 * 宿主实现要经过 this 读自身状态）。缺少能力时点名报错，绝不静默变空。
 */
export function sessionEvents(session) {
  if (typeof session?.snapshotEvents !== 'function') {
    throw new Error('dsh-longscroll: this host session does not expose snapshotEvents() — dsh >= 0.1.5-rc is required (Session.events was removed); update dsh or reinstall the plugin')
  }
  return session.snapshotEvents()
}

/**
 * 单个持久事件的文本投影。宿主自己的 extractSessionEventText 就是其会话
 * 搜索索引用的同一个映射函数；复用它可以保证归档回读与宿主视角一致，
 * 而不是本地发明一套 JSON 信封。
 */
export function eventText(event) {
  let hostText
  try {
    hostText = extractSessionEventText(event)
  } catch {
    // 宿主不认识的载荷（来自其它写入方）不应中断整次回查，与未知类型同样投影为空。
    hostText = ''
  }
  if (hostText !== '' || event.type !== 'compaction/summary')
    return hostText
  // 宿主只投影对话事件；换窗检查点本身也属于应可回读的归档内容。
  return summaryText(event.data?.summary)
}

/** 把检查点摘要载荷（内容块数组或纯字符串）拍平成文本。 */
function summaryText(summary) {
  if (typeof summary === 'string')
    return summary
  if (!Array.isArray(summary))
    return ''
  return summary
    .map((block) => (block !== null && typeof block === 'object' && typeof block.text === 'string' ? block.text : ''))
    .filter((text) => text !== '')
    .join('\n')
}

function firstLine(text, width = 120) {
  const line = text.split('\n').find((l) => l.trim().length > 0) ?? ''
  return line.length > width ? `${line.slice(0, width)}…` : line
}

function clip(text, width) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  return clean.length > width ? `${clean.slice(0, width - 1)}…` : clean
}

function previewLine(text, terms) {
  const lines = text.split('\n').map((line) => line.trim()).filter((line) => line !== '')
  const matching = lines.find((line) => {
    const lower = line.toLowerCase()
    return terms.some((term) => lower.includes(term))
  })
  return firstLine(matching ?? text)
}

function isErrorResult(event, lowerText) {
  if (event?.type !== 'tool/result')
    return false
  if (event.data?.message?.isError === true)
    return true
  return /\b(error|exception|traceback|failed)\b|错误|失败|异常/i.test(lowerText)
}

/** BM25 参数：词频饱和与文档长度归一。 */
const BM25_K1 = 1.2
const BM25_B = 0.75

function termFrequency(text, term) {
  if (term === '')
    return 0
  let count = 0
  let index = 0
  while (true) {
    const found = text.indexOf(term, index)
    if (found === -1)
      break
    count += 1
    index = found + term.length
    if (count > 64)
      break
  }
  return count
}

/** 单个会话持久事件流上的只读回查门面。 */
export class SessionArchiveReader {
  events
  maxOutputTokens

  constructor(events, maxOutputTokens) {
    this.events = events
    this.maxOutputTokens = maxOutputTokens
  }

  compactionEvents() {
    return this.events.filter((e) => e.type === 'compaction/summary')
  }

  /**
   * 所有被压缩或减重影子事件覆盖的原始 seq：既包括换窗 summary 归档的节点，
   * 也包括窗口内 compaction/prune 替换下来的原始工具结果。ctx_history 的
   * archivedOnly 搜索必须把它们都当作可回查对象，否则减重后的原文会从
   * 「已归档」检索里消失（模型只看得到减重摘要）。
   */
  archivedSeqs() {
    const archived = new Set()
    for (const event of this.events) {
      if (event?.type !== 'compaction/summary' && event?.type !== 'compaction/prune')
        continue
      const seqs = event.data?.shadowedSeqs
      if (Array.isArray(seqs)) {
        for (const seq of seqs)
          archived.add(seq)
      }
    }
    return archived
  }

  /** 每个已完成的换窗一条：它归档的 shadowed 区间。 */
  listWindows() {
    return this.compactionEvents().map((event, index) => {
      const data = (event.data ?? {})
      const seqs = Array.isArray(data.shadowedSeqs) ? data.shadowedSeqs : []
      return {
        index: index + 1,
        startSeq: seqs.length > 0 ? seqs[0] : data.shadowedRange?.start ?? 0,
        endSeq: seqs.length > 0 ? seqs[seqs.length - 1] : data.shadowedRange?.end ?? 0,
        shadowedSeqs: seqs,
        shadowedTokenCount: typeof data.shadowedTokenCount === 'number' ? data.shadowedTokenCount : 0,
        at: typeof event.time === 'number' && Number.isFinite(event.time) ? new Date(event.time).toISOString() : null,
        provider: typeof data.provider === 'string' ? data.provider : null,
      }
    })
  }

  /**
   * 每个归档窗口的确定性卡片：最新真实用户请求、文件、命令、最后错误与
   * 失败工具数。与 listWindows 的返回形状解耦（后者保持既有字段契约），
   * 由 ctx_history list 的渲染层按需拼上。
   */
  windowCards() {
    return this.listWindows().map((window) => {
      const seqs = new Set(window.shadowedSeqs)
      const subset = this.events.filter((event) => {
        if (seqs.size > 0)
          return seqs.has(event.seq)
        return event.seq >= window.startSeq && event.seq <= window.endSeq && !event.type.startsWith('compaction/')
      })
      let ask = ''
      for (const event of subset) {
        if (event.type !== 'user/message')
          continue
        const sourceKind = event.data?.source?.kind
        if (sourceKind !== undefined && sourceKind !== 'user')
          continue
        const text = eventText(event)
        if (text.trim() !== '')
          ask = clip(firstLine(text, 120), 120)
      }
      const facts = extractRecordedFacts(subset)
      const failures = extractRecentFailures(subset)
      return {
        index: window.index,
        ask,
        files: facts.files,
        commands: facts.commands,
        lastError: facts.lastError,
        failureCount: failures.length,
      }
    })
  }

  /** 按 seq 投影原始事件（最常用：shadowed 区间内的事件）。 */
  readSeqs(seqs) {
    if (seqs.length === 0)
      throw new Error('dsh-longscroll: ctx_history read requires at least one seq')
    const bySeq = new Map(this.events.map((e) => [e.seq, e]))
    const parts = []
    let budget = this.maxOutputTokens
    for (const seq of seqs) {
      const event = bySeq.get(seq)
      if (!event)
        throw new Error(`dsh-longscroll: no archived event with seq ${seq} in this session (events run 0..${Math.max(0, this.events.length - 1)})`)
      const text = truncateToTokens(eventText(event), Math.min(budget, this.maxOutputTokens), `ctx_history read seq ${seq}`)
      parts.push(`── seq ${seq} · ${event.type} ──\n${text}`)
      budget -= Math.ceil(text.length / 4)
      if (budget <= 0)
        break
    }
    return parts.join('\n\n')
  }

  /**
   * 对整条流做大小写折叠子串检索；只返回紧凑命中列表，绝不返回整段正文。
   * limit 默认 50、上限 200；总数完整统计，截断时明确提示还有多少条。
   */
  search(keyword, archivedOnly = true, limit = 50, filters = {}) {
    const needle = keyword.trim().toLowerCase()
    if (needle === '')
      throw new Error('dsh-longscroll: ctx_history search requires a non-empty keyword')
    const cap = Number.isInteger(limit) ? Math.min(200, Math.max(1, limit)) : 50
    const terms = [...new Set(needle.split(/\s+/).filter((term) => term !== ''))]
    const windows = this.listWindows()
    const archived = this.archivedSeqs()
    const options = filters !== null && typeof filters === 'object' ? filters : {}
    let windowSeqs = null
    if (Number.isInteger(options.window)) {
      const found = windows.find((w) => w.index === options.window)
      windowSeqs = new Set(found?.shadowedSeqs ?? [])
    }
    const toolNeedle = typeof options.tool === 'string' && options.tool.trim() !== '' ? options.tool.trim().toLowerCase() : null
    const fileNeedle = typeof options.file === 'string' && options.file.trim() !== '' ? options.file.trim().toLowerCase() : null
    const errorsOnly = options.errors === true
    const docs = []
    for (const event of this.events) {
      if (event.type.startsWith('compaction/'))
        continue
      if (archivedOnly && archived.size > 0 && !archived.has(event.seq))
        continue
      if (windowSeqs !== null && !windowSeqs.has(event.seq))
        continue
      const text = eventText(event)
      const lower = text.toLowerCase()
      if (errorsOnly && !isErrorResult(event, lower))
        continue
      if (toolNeedle !== null && !(lower.includes(toolNeedle) || String(event.data?.name ?? '').toLowerCase() === toolNeedle))
        continue
      if (fileNeedle !== null && !lower.includes(fileNeedle))
        continue
      if (!terms.every((term) => lower.includes(term)))
        continue
      docs.push({ event, text, lower })
    }
    const total = docs.length
    if (total === 0) {
      if (archivedOnly && archived.size > 0)
        return `(no archived event matches ${JSON.stringify(keyword)} — retry with archivedOnly=false to search the live window too)`
      return `(no event matches ${JSON.stringify(keyword)})`
    }
    // BM25（本地词法相关性排序）：term 以子串计数，文档长度按字符数；
    // 多词查询要求全部命中（AND）。无匹配之外的复杂语义一概不做。
    const avgdl = docs.reduce((sum, doc) => sum + Math.max(1, doc.lower.length), 0) / total || 1
    const df = new Map()
    for (const term of terms) {
      let count = 0
      for (const doc of docs) {
        if (doc.lower.includes(term))
          count += 1
      }
      df.set(term, count)
    }
    for (const doc of docs) {
      let score = 0
      const dl = Math.max(1, doc.lower.length)
      for (const term of terms) {
        const tf = termFrequency(doc.lower, term)
        if (tf === 0)
          continue
        const n = df.get(term) ?? 0
        const idf = Math.log(1 + (total - n + 0.5) / (n + 0.5))
        score += idf * (tf * (BM25_K1 + 1)) / (tf + BM25_K1 * (1 - BM25_B + BM25_B * (dl / avgdl)))
      }
      doc.score = score
    }
    docs.sort((a, b) => (b.score - a.score) || (a.event.seq - b.event.seq))
    const hits = docs.slice(0, cap).map((doc) => ({
      seq: doc.event.seq,
      type: doc.event.type,
      score: doc.score,
      preview: previewLine(doc.text, terms),
    }))
    const body = hits.map((h) => `seq ${h.seq} · ${h.type} · score ${h.score.toFixed(2)} · ${h.preview}`).join('\n')
    const tail = total > hits.length ? `\n(showing first ${hits.length} of ${total} matches — narrow the keyword or raise limit to ${Math.min(200, total)})` : ''
    return truncateToTokens(`${total} hit(s):\n${body}${tail}`, this.maxOutputTokens, 'ctx_history search')
  }

  /** 所有换窗累计归档的 token 质量（预算遥测）。 */
  archivedTokenCount() {
    return this.listWindows().reduce((sum, w) => sum + w.shadowedTokenCount, 0)
  }
}

/**
 * ctx_history action=list 的渲染。这里的稀疏性说明是承重墙：
 * 归档计数只算进入过上下文表面的对话事件（step/turn/request 等管家事件从不
 * 进上下文，也从不被归档），并且区间永远比最新一条消息少一个表面节点
 * （retain-last 设计）。读区间的人不能把 seq 之间的空隙误读为丢内容或截断。
 */
export function renderWindowListing(windows, cards = []) {
  if (windows.length === 0) {
    return '(no rollover has happened yet — the whole conversation is still in the live window)\nlive window: #1'
  }
  const cardByIndex = new Map()
  for (const card of Array.isArray(cards) ? cards : []) {
    if (card && Number.isFinite(card.index))
      cardByIndex.set(card.index, card)
  }
  return [
    ...windows.flatMap((w) => {
      const when = w.at ? `, at ${w.at.slice(0, 16).replace('T', ' ')}Z` : ''
      const by = w.provider ? `, by ${w.provider}` : ''
      const head = `window #${w.index}: seqs ${w.startSeq}–${w.endSeq} (${w.shadowedSeqs.length} events, ~${w.shadowedTokenCount} tokens archived${when}${by})`
      const card = cardByIndex.get(w.index) ?? w.card
      if (!card)
        return [head]
      const parts = []
      if (card.ask)
        parts.push(`ask: ${card.ask}`)
      if (card.files?.length)
        parts.push(`files: ${card.files.join(', ')}`)
      if (card.commands?.length)
        parts.push(`commands: ${card.commands.join('; ')}`)
      if (card.lastError)
        parts.push(`last error: ${card.lastError}`)
      if (card.failureCount > 0)
        parts.push(`failed tools: ${card.failureCount}`)
      return parts.length > 0 ? [head, `  card: ${parts.join(' · ')}`] : [head]
    }),
    'note: counts are context-surface events — seq gaps are expected (housekeeping is never archived), and the newest message stays in the live window; locate with search, then read.',
    `live window: #${windows.length + 1} (the rollover handoff header names this window)`,
  ].join('\n')
}
