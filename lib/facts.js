/**
 * 机械「事实附录」：笔记缺失或过时时，把归档里的工具活动压成一行可核对的事实，
 * 给新窗口一个不用先回查就能抓住现场的最低限度线索。零模型调用、纯字符串规则、
 * 每条都有硬上限；不解释语义，绝不猜测「为什么」。
 *
 * 采集的只有：
 *  - 工具调用参数里出现的文件路径（仅末尾若干条、去重、按出现顺序旧→新）
 *  - 工具调用参数里的命令首行（bash/shell 等工具的 command/cmd）
 *  - 最近一条工具错误结果的首行（isError）
 * 全部内容在进入锚点前仍要经过 summarize 的强制脱敏与最坏模板计价。
 * @module dsh-longscroll/facts
 */

/** 文件事实最多保留条数。 */
export const FACT_MAX_FILES = 4
/** 命令事实最多保留条数。 */
export const FACT_MAX_COMMANDS = 3
/** 单条事实的硬字符上限。 */
export const FACT_ENTRY_CHARS = 96

const PATH_KEYS = ['file_path', 'filePath', 'path', 'target_file', 'targetFilePath', 'file']
const COMMAND_KEYS = ['command', 'cmd', 'script']

function clip(text, max = FACT_ENTRY_CHARS) {
  const clean = String(text).replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function parseArguments(raw) {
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

function looksLikePath(value) {
  if (typeof value !== 'string')
    return false
  const s = value.trim()
  if (s.length < 2 || s.length > 240)
    return false
  if (/^(https?:|data:|mailto:)/i.test(s))
    return false
  return /[\\/]/.test(s) || /^\.{1,2}\//.test(s) || /\.[A-Za-z0-9]{1,8}$/.test(s)
}

function toolTextResult(message) {
  const content = message?.content
  if (!Array.isArray(content))
    return ''
  return content
    .filter((block) => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

/**
 * 从持久事件流中提取机械事实。
 * @param {Array} events - 会话持久事件（sessionEvents() 结果）
 * @returns {{files: string[], commands: string[], lastError: string}} - 失败时各项为空
 */
export function extractRecordedFacts(events) {
  const filesSeen = new Set()
  let files = []
  let commands = []
  let lastError = ''
  try {
    for (const event of events) {
      if (event?.type === 'tool/call') {
        const args = parseArguments(event.data?.arguments)
        if (args === null)
          continue
        for (const key of PATH_KEYS) {
          const value = args[key]
          const candidates = Array.isArray(value) ? value : [value]
          for (const candidate of candidates) {
            if (!looksLikePath(candidate))
              continue
            const path = clip(candidate)
            const normalized = path.toLowerCase()
            if (filesSeen.has(normalized))
              continue
            filesSeen.add(normalized)
            files.push(path)
            if (files.length > FACT_MAX_FILES)
              files.shift()
          }
        }
        for (const key of COMMAND_KEYS) {
          const value = args[key]
          if (typeof value !== 'string' || value.trim() === '')
            continue
          // 命令只保留第一行；多行脚本的其余部分可能包含凭据，一律不取。
          const firstLine = value.split('\n').map((line) => line.trim()).find((line) => line !== '')
          if (firstLine !== undefined) {
            commands.push(clip(firstLine))
            if (commands.length > FACT_MAX_COMMANDS)
              commands.shift()
          }
          break
        }
      } else if (event?.type === 'tool/result') {
        const message = event.data?.message
        if (message?.isError === true) {
          const first = toolTextResult(message).split('\n').map((line) => line.trim()).find((line) => line !== '')
          if (first !== undefined)
            lastError = clip(first)
        }
      }
    }
  } catch {
    return { files: [], commands: [], lastError: '' }
  }
  return { files, commands, lastError }
}

/**
 * 把提取结果渲染成锚点里的一行（无内容时返回 ''）。
 * @param {{files: string[], commands: string[], lastError: string}} facts
 * @returns {string}
 */
export function renderRecordedFacts(facts) {
  if (!facts)
    return ''
  const parts = []
  if (facts.files?.length)
    parts.push(`files touched: ${facts.files.join(', ')}`)
  if (facts.commands?.length)
    parts.push(`commands run: ${facts.commands.join(' ; ')}`)
  if (facts.lastError)
    parts.push(`last tool error: ${facts.lastError}`)
  return parts.join('; ')
}

/** 最坏情形的事实附录文本（可用性探针按它计价）。 */
export function factsWorstCaseText() {
  const filler = '汉'.repeat(FACT_ENTRY_CHARS)
  return `files touched: ${Array.from({ length: FACT_MAX_FILES }, () => '文件'.repeat(16)).join(', ')}; commands run: ${Array.from({ length: FACT_MAX_COMMANDS }, () => filler).join(' ; ')}; last tool error: ${filler}`
}
