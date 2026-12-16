/**
 * 交接锚点的「约束保持」：从被归档的用户消息里机械抽取指令性语句，
 * 让新窗口不用先回查就看见用户立过的规矩（零模型调用、有界、强制脱敏）。
 *
 * 背景：无损换窗保证旧内容一条不丢，但新窗口的模型只会先读交接锚点与笔记；
 * 用户反复强调的硬约束（“不要动某个文件”“必须先跑测试”）如果不在锚点里，
 * 模型可能在新窗口里默默违约。这里只做确定性抽取（行级指令词匹配），
 * 不解释语义、不调用模型；误报有硬上限（最多 MAX_CONSTRAINTS 条 / 每条
 * MAX_CONSTRAINT_CHARS 字符），漏报则由 ctx_history 的全量归档兜底。
 * @module dsh-longscroll/constraints
 */

/** 锚点里最多携带的约束条数。 */
export const MAX_CONSTRAINTS = 3
/** 单条约束的硬字符上限。 */
export const MAX_CONSTRAINT_CHARS = 120
/** 最多回看的用户消息条数（越新越优先）。 */
export const MAX_SCAN_USER_MESSAGES = 24

/** 中文指令性短语（保守：避开「能不能」「不可能」这类非禁令）。 */
const DIRECTIVE_ZH_RE = /(必须|务必|禁止|不得|不要|不可以|(?<!能)不能|只能|只允许|一定要|记住|别忘了|别把|别用|别再|别改|别删|别动|确保)/
/** 英文指令性短语（整词匹配）。 */
const DIRECTIVE_EN_RE = /\b(must|never|always|do not|don't|shall not|required|make sure|remember to)\b/i

function isDirectiveLine(line) {
  // 问句几乎不是约束（“能不能帮我……”），先排除。
  if (/[?？]\s*$/.test(line))
    return false
  return DIRECTIVE_ZH_RE.test(line) || DIRECTIVE_EN_RE.test(line)
}

/** 把一条用户消息的纯文本部分抽出来。 */
function userTextOf(event) {
  const content = event?.data?.content
  if (!Array.isArray(content))
    return ''
  return content
    .filter((block) => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

function clipLine(line) {
  const clean = line.trim()
  return clean.length > MAX_CONSTRAINT_CHARS ? `${clean.slice(0, MAX_CONSTRAINT_CHARS - 1)}…` : clean
}

/**
 * 从会话事件流中机械抽取最新的用户指令行（按时间旧→新返回）。
 * 任何形状异常都降级为空列表，绝不弄坏换窗事务。
 * @param {Array} events - 会话持久事件（snapshotEvents() 的结果）
 * @param {{scan?: number, max?: number}} [options]
 * @returns {{lines: string[], scannedMessages: number}}
 */
export function extractConstraints(events, { scan = MAX_SCAN_USER_MESSAGES, max = MAX_CONSTRAINTS } = {}) {
  const newestFirst = []
  let scannedMessages = 0
  try {
    for (let i = events.length - 1; i >= 0 && scannedMessages < scan; i -= 1) {
      const event = events[i]
      if (event?.type !== 'user/message')
        continue
      // 只取用户亲手写的消息：system-reminder / skill-catalog / runtime-context /
      // compact-checkpoint 也会以 user/message 落盘（带 source.kind），把它们
      // 当成“用户约束”只会把技能目录之类的模板文字塞进锚点。没有 source 的
      // 合成/旧格式事件按用户消息处理。
      const sourceKind = event.data?.source?.kind
      if (sourceKind !== undefined && sourceKind !== 'user')
        continue
      scannedMessages += 1
      const text = userTextOf(event)
      if (text.trim() === '')
        continue
      for (const raw of text.split(/\n+/)) {
        const line = raw.trim()
        if (line.length < 6 || line.length > 240)
          continue
        if (!isDirectiveLine(line))
          continue
        newestFirst.push(clipLine(line))
      }
    }
  } catch {
    return { lines: [], scannedMessages: 0 }
  }
  // 去重时保留「最新一次出现」的那条；缩到 max 条后再按旧→新排列。
  const seen = new Set()
  const pickedNewestFirst = []
  for (const line of newestFirst) {
    const key = line.replace(/\s+/g, ' ').toLowerCase()
    if (seen.has(key))
      continue
    seen.add(key)
    pickedNewestFirst.push(line)
    if (pickedNewestFirst.length >= max)
      break
  }
  return { lines: pickedNewestFirst.reverse(), scannedMessages }
}
