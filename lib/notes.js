/**
 * ctx_notes：跨压缩、跨换窗存活的逐会话工作笔记。
 * 存储形态：每个会话一份 markdown 文件；每次写操作都保证原子替换。
 * @module dsh-longscroll/notes
 */
import { mkdir, readFile, rename, appendFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { estimateTokens, truncateToTokens } from './config.js'

/** 把会话 id 变成可安全嵌入文件路径的片段。 */
export function sanitizeSessionId(sessionId) {
  const safe = sessionId.replace(/[^A-Za-z0-9_-]/g, '_')
  if (safe.length === 0)
    throw new Error('dsh-longscroll: session id sanitized to an empty string')
  return safe
}

const SEGMENT_RE = /^## notes (\d+) — (\S+) (.*)$/

/** 把规范态笔记 markdown 拆成有序段。 */
export function parseSegments(markdown) {
  const segments = []
  let current = null
  for (const line of markdown.split('\n')) {
    const match = SEGMENT_RE.exec(line)
    if (match) {
      current = { index: Number(match[1]), writtenAt: match[2], title: match[3].trim(), text: '' }
      segments.push(current)
    } else if (current) {
      current.text += (current.text ? '\n' : '') + line
    }
  }
  for (const segment of segments)
    segment.text = segment.text.replace(/\n+$/, '')
  return segments
}

/** 每会话一份规范态 markdown 的追加式存储。 */
export class NotesStore {
  root

  constructor(root) {
    this.root = root
  }

  fileFor(sessionId) {
    return join(this.root, sanitizeSessionId(sessionId), 'notes.md')
  }

  async readRaw(sessionId) {
    try {
      return await readFile(this.fileFor(sessionId), 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT')
        return ''
      throw new Error(`dsh-longscroll: cannot read notes for session ${sanitizeSessionId(sessionId)}: ${error.message}`)
    }
  }

  /** 原子替换整份笔记文件（临时文件 + rename）。 */
  async write(sessionId, content) {
    const file = this.fileFor(sessionId)
    try {
      await mkdir(dirname(file), { recursive: true })
      const stamp = new Date().toISOString()
      const body = `## notes 1 — ${stamp} (full replace)\n${content.trimEnd()}\n`
      const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
      await writeFile(tmp, body, 'utf8')
      await rename(tmp, file)
    } catch (error) {
      throw new Error(`dsh-longscroll: cannot write notes for session ${sanitizeSessionId(sessionId)} at ${this.root}: ${error.message}`)
    }
  }

  /** 追加一个带标题的段；段号从现有尾部继续递增。 */
  async append(sessionId, title, content) {
    const existing = await this.readRaw(sessionId)
    const nextIndex = parseSegments(existing).length + 1
    const file = this.fileFor(sessionId)
    try {
      await mkdir(dirname(file), { recursive: true })
      const stamp = new Date().toISOString()
      const block = `${existing ? '\n' : ''}## notes ${nextIndex} — ${stamp} ${title.trim() || '(untitled)'}\n${content.trimEnd()}\n`
      await appendFile(file, block, 'utf8')
      return nextIndex
    } catch (error) {
      throw new Error(`dsh-longscroll: cannot append notes for session ${sanitizeSessionId(sessionId)} at ${this.root}: ${error.message}`)
    }
  }

  /** 读全部笔记，或按 1 起段号读单段。 */
  async read(sessionId, segmentIndex, maxTokens) {
    const markdown = await this.readRaw(sessionId)
    if (markdown === '')
      return '(notes are empty — write ctx_notes before the next rollover)'
    if (segmentIndex === undefined)
      return truncateToTokens(markdown.trim(), maxTokens, 'ctx_notes read')
    const segment = parseSegments(markdown).find((s) => s.index === segmentIndex)
    if (!segment)
      throw new Error(`dsh-longscroll: no notes segment #${segmentIndex} for session ${sanitizeSessionId(sessionId)} (valid: ${parseSegments(markdown).map((s) => s.index).join(',') || 'none'})`)
    return truncateToTokens(`## notes ${segment.index} — ${segment.writtenAt} ${segment.title}\n${segment.text}`, maxTokens, `ctx_notes read #${segmentIndex}`)
  }

  /** 会话磁盘上是否有任何笔记（交接锚点的诚实性探针）。 */
  async hasNotes(sessionId) {
    return (await this.readRaw(sessionId)) !== ''
  }

  /**
   * 供「笔记内联进交接锚点」使用的受控原文（去掉首尾空白、按 token 上限截断）。
   * 与 read 不同：空笔记返回空串而不是占位符，调用方据此决定是否追加一段。
   */
  async readForHandoff(sessionId, maxTokens) {
    const markdown = (await this.readRaw(sessionId)).trim()
    if (markdown === '')
      return ''
    return truncateToTokens(markdown, maxTokens, 'ctx_notes inline')
  }

  /**
   * 最新一段笔记头戳的毫秒时刻（段头内含 ISO 时间戳），无段时为 null。
   * 这是「笔记新鲜度门」的基准：锚点不能背书比最新工作更旧的笔记。
   */
  async lastWrittenAtMs(sessionId) {
    const segments = parseSegments(await this.readRaw(sessionId))
    const last = segments.at(-1)
    if (!last)
      return null
    const ms = Date.parse(last.writtenAt)
    return Number.isFinite(ms) ? ms : null
  }

  /** 跨段大小写不敏感子串检索；返回段头 + 命中行。 */
  async search(sessionId, keyword, maxTokens) {
    const needle = keyword.trim().toLowerCase()
    if (needle === '')
      throw new Error('dsh-longscroll: ctx_notes search requires a non-empty keyword')
    const segments = parseSegments(await this.readRaw(sessionId))
    const hits = []
    for (const segment of segments) {
      const lines = `${segment.title}\n${segment.text}`.split('\n')
      const matched = lines.filter((line) => line.toLowerCase().includes(needle))
      if (matched.length > 0)
        hits.push(`#${segment.index} ${segment.title}\n${matched.map((l) => `  ${l.trim()}`).join('\n')}`)
    }
    if (hits.length === 0)
      return `(no notes segment matches ${JSON.stringify(keyword)})`
    return truncateToTokens(hits.join('\n'), maxTokens, 'ctx_notes search')
  }

  /** 整份笔记文件的估算 token 规模（预算遥测）。 */
  async estimateSizeTokens(sessionId) {
    return estimateTokens(await this.readRaw(sessionId))
  }
}
