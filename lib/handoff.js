/**
 * Handoff 2.0 的机械部分：四段账本、就绪度与死路/下一步抽取。
 *
 * 全部零模型调用、纯字符串规则、逐项硬上限。它只整理归档事件里已经存在的
 * 事实（失败工具结果、最后回复中的下一步措辞），不猜测语义；所有进锚点的
 * 文本仍由 rollover.js 统一强制脱敏并按最坏模板计价。
 * @module dsh-longscroll/handoff
 */

/** 固定四段账本的段落标签（提醒文案与锚点共用）。 */
export const HANDOFF_LEDGER_SECTIONS = Object.freeze([
  'Goal & constraints',
  'Attempts & dead ends',
  'State & files',
  'Next step & open questions',
])

/** 账本里最多列出的近期失败工具结果数。 */
export const FAILURE_MAX = 2
/** 单条失败结果首行的硬字符上限（与机械事实同量级）。 */
export const FAILURE_CHARS = 96
/** 从最后回复抽取的「下一步」硬字符上限。 */
export const NEXT_STEP_CHARS = 80
/** 就绪度满分（笔记新鲜 2 分 + 五项机械信号各 1 分）。 */
export const READINESS_MAX_SCORE = 7

function clip(text, max) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function isFailureResult(event) {
  if (event?.type !== 'tool/result')
    return false
  return event.data?.message?.isError === true
}

function resultText(event) {
  const content = event?.data?.message?.content
  if (!Array.isArray(content))
    return ''
  return content
    .filter((block) => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

/**
 * 抽取近期失败的 tool/result 首行（旧→新、去重、有界）。只取失败结果的第一行，
 * 绝不带参数或完整堆栈。任何形状异常都降级为空数组。
 * @param {Array} events
 * @param {{max?: number}} [options]
 * @returns {string[]}
 */
export function extractRecentFailures(events, { max = FAILURE_MAX } = {}) {
  const cap = Number.isInteger(max) ? Math.max(0, Math.min(8, max)) : FAILURE_MAX
  const failures = []
  const seen = new Set()
  try {
    for (const event of events ?? []) {
      if (!isFailureResult(event))
        continue
      const line = resultText(event).split('\n').map((item) => item.trim()).find((item) => item !== '')
      if (line === undefined)
        continue
      const clipped = clip(line, FAILURE_CHARS)
      const key = clipped.toLowerCase()
      if (seen.has(key))
        continue
      seen.add(key)
      failures.push(clipped)
      if (failures.length > cap)
        failures.shift()
    }
  } catch {
    return []
  }
  return failures
}

const NEXT_STEP_CUE = /(?:^|[。！？!?；;\n]\s*|\.\s+)((?:下一步|接下来|随后|然后|待办事项|待办|next steps?|next|then|after that|todo)[^。！？!?；;\n]*)/i

/**
 * 从最后一条助手回复里机械抽取「下一步」措辞所在的句子。只认显式的
 * 下一步/next/then/TODO 提示词；找不到就返回空串（绝不发明下一步）。
 * @param {string} reply
 * @returns {string}
 */
export function deriveNextStep(reply) {
  if (typeof reply !== 'string')
    return ''
  const text = reply.replace(/\s+/g, ' ').trim()
  if (text === '')
    return ''
  const match = NEXT_STEP_CUE.exec(text)
  if (match === null)
    return ''
  return clip(match[1].trim().replace(/[。.!！?？;；]+$/, ''), NEXT_STEP_CHARS)
}

function yesNo(value) {
  return value ? 'yes' : 'no'
}

/**
 * 计算交接就绪度。确定性评分：
 *  - 笔记新鲜 2 分（过时 1 分，缺失 0 分）
 *  - 目标/最新用户请求、最后回复、下一步、机械事实各 1 分
 * READY 需要笔记新鲜且 >= 5 分；>=3 分 PARTIAL；其余 WEAK。
 *
 * @param {{notesPresent?: boolean, notesStale?: boolean, context?: object, constraints?: unknown[],
 *          failures?: unknown[], failureCount?: number, factsText?: string, nextStep?: string}} input
 */
export function computeHandoffReadiness(input = {}) {
  const notesPresent = input.notesPresent !== false
  const notesStale = input.notesStale === true
  const context = input.context ?? {}
  const constraints = Array.isArray(input.constraints) ? input.constraints : []
  const failures = Array.isArray(input.failures) ? input.failures : []
  const failureCount = Number.isInteger(input.failureCount) ? input.failureCount : failures.length
  const factsText = typeof input.factsText === 'string' ? input.factsText : ''
  const nextStep = typeof input.nextStep === 'string' ? input.nextStep.trim() : ''
  const signals = {
    goal: Boolean(context.task || context.userAsk),
    latestRequest: Boolean(context.userAsk),
    lastReply: Boolean(context.lastReply),
    nextStep: nextStep !== '',
    facts: factsText !== '' || failureCount > 0,
  }
  let score = 0
  if (notesPresent)
    score += notesStale ? 1 : 2
  for (const value of Object.values(signals)) {
    if (value)
      score += 1
  }
  const notes = !notesPresent ? 'absent' : notesStale ? 'stale' : 'fresh'
  const level = notesPresent && !notesStale && score >= 5
    ? 'READY'
    : score >= 3 ? 'PARTIAL' : 'WEAK'
  return {
    level,
    score,
    max: READINESS_MAX_SCORE,
    notes,
    signals,
    constraints: constraints.length,
    failures: failureCount,
  }
}

/** 一行就绪度报告（固定顺序，供新窗口锚点与测试使用）。 */
export function renderReadinessLine(readiness) {
  const signals = readiness?.signals ?? {}
  return `Handoff readiness: ${readiness?.level ?? 'WEAK'} ${readiness?.score ?? 0}/${readiness?.max ?? READINESS_MAX_SCORE} — notes=${readiness?.notes ?? 'unknown'}; goal=${yesNo(signals.goal)}; latest-request=${yesNo(signals.latestRequest)}; last-reply=${yesNo(signals.lastReply)}; next-step=${yesNo(signals.nextStep)}; constraints=${readiness?.constraints ?? 0}; failures=${readiness?.failures ?? 0}.`
}

/** 可用性探针计价用的最长就绪度行（保守取 absent/3 约束/2 失败）。 */
export function readinessWorstCase() {
  return {
    level: 'PARTIAL',
    score: 5,
    max: READINESS_MAX_SCORE,
    notes: 'absent',
    signals: { goal: true, latestRequest: true, lastReply: true, nextStep: true, facts: true },
    constraints: 3,
    failures: FAILURE_MAX,
  }
}
