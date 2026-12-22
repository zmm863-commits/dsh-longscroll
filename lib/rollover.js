/**
 * RolloverCompactionEngine — 机械式「换一张新窗口」的压缩引擎。
 *
 * 继承官方 BasicCompactionEngine，只覆盖两个钩子：
 *  - summarize()：返回固定结构的交接模板——零模型调用。
 *  - compactIfNeeded()：三带策略——低于阈值静默；触发线到触发线 +
 *    fallbackBufferTokens 之间为 grace 带（提醒一次写 ctx_notes，继续工作）；
 *    越过 grace 带强制换窗；并消费 new_context 挂起请求。
 * 注册（agent/pre-step、agent/request-error）与整套持久化换窗事务
 * （compaction/start|summary|end、工具配对平衡）由基类继承并动态分派到这些覆盖。
 * @module dsh-longscroll/rollover
 */
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction'
import { measureBudget } from './budget.js'
import { eventText, sessionEvents } from './history.js'
import { consumeRollover } from './new-context.js'
import { redactText } from './redact.js'
import { extractConstraints, MAX_CONSTRAINTS, MAX_CONSTRAINT_CHARS } from './constraints.js'
import { extractRecordedFacts, renderRecordedFacts, factsWorstCaseText } from './facts.js'
import { estimateTokens, MAX_PINNED_RULE_CHARS, DEFAULT_MAX_NOTES_TOKENS, rolloverThresholdTokens } from './config.js'
import { computeHandoffReadiness, deriveNextStep, extractRecentFailures, renderReadinessLine, readinessWorstCase, FAILURE_CHARS, FAILURE_MAX, NEXT_STEP_CHARS } from './handoff.js'
import { recallArchivedWindows, recallWorstCaseText, RECALL_DEFAULT_MAX_CHARS, RECALL_DEFAULT_TOPK } from './recall.js'
import { computeDegradationGuard } from './guard.js'
import { buildAutoSkeletonNotes, skeletonWorstCaseText, SKELETON_MAX_CHARS } from './skeleton.js'

/** 一条会话日志里已完成的换窗次数（窗口代号）。 */
export function windowGeneration(events) {
  if (!events)
    return 0
  return events.filter((e) => e.type === 'compaction/summary').length
}

/** 下一次换窗打开的新窗口编号：窗口从 #1 起算，故为 generation + 2。 */
function openedWindowNumber(generation) {
  return generation + 2
}

const ROLLOVER_TEMPLATE_MARKER = '[longscroll rollover]'

/** 一段检查点文本是否属于本插件的换窗模板。 */
function isOwnSummaryText(text) {
  return text.startsWith(ROLLOVER_TEMPLATE_MARKER)
}

/** compaction/summary 事件的第一个文本块；形状未知时返回 ''。 */
function summaryTextOf(event) {
  const data = event.data
  const first = data?.summary?.[0]
  return typeof first?.text === 'string' ? first.text : ''
}

/** 每条派生定向行的硬字符上限（可用性探针按最坏情形计价）。 */
export const HANDOFF_LINE_MAX = 80
/** 最新用户请求 / 最后助手回复摘录的硬字符上限（可用性探针按最坏情形计价）。 */
export const HANDOFF_EXCERPT_MAX = 180
/** 单条最近活动记录的硬字符上限（工具名 + 时钟，ASCII）。 */
export const ACTIVITY_ENTRY_MAX = 32
/** 机械最近活动尾的最大条数。 */
export const RECENT_ACTIVITY_MAX = 3

/**
 * 把最后一次笔记写入时刻与持久日志对账。笔记之后只要还有带时间戳的内容
 * 事件，笔记即判定为过时。没有时间戳的事件会终止尾扫：它无法证明过时，
 * 而锚点绝不能声称一个自己证明不了的结论（与 notesPresent 同一条诚实契约：
 * 任何形状的探针只会降级，绝不会编造）。
 */
export function deriveNotesFreshness(events, lastNoteWrittenAtMs) {
  let eventsAfter = 0
  let lastActivityAtMs = null
  try {
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      if (typeof event.time !== 'number' || !Number.isFinite(event.time))
        break
      const text = isContentEvent(event.type) ? eventText(event) : ''
      if (text.trim() === '')
        continue
      if (lastActivityAtMs === null)
        lastActivityAtMs = event.time
      if (lastNoteWrittenAtMs !== null && event.time > lastNoteWrittenAtMs)
        eventsAfter += 1
    }
  } catch { /* freshness is best-effort by contract */ }
  return { stale: lastNoteWrittenAtMs !== null && eventsAfter > 0, eventsAfter, lastActivityAtMs }
}

/**
 * 机械列出某一时刻之后最新的工具调用，供「笔记过时」锚点使用：即使模型
 * 跳过了笔记，下一个窗口也必须看见笔记之后确实发生过工作。只列工具名与
 * 时钟——绝不带参数或结果，那些可能承载用户内容。
 */
export function deriveRecentActivity(events, afterMs, max = RECENT_ACTIVITY_MAX) {
  if (afterMs === null)
    return ''
  const entries = []
  try {
    for (let index = events.length - 1; index >= 0 && entries.length < max; index -= 1) {
      const event = events[index]
      if (typeof event.time !== 'number' || !Number.isFinite(event.time) || event.time <= afterMs)
        continue
      if (event.type !== 'tool/call' && event.type !== 'tool/ptc-dispatch')
        continue
      const name = event.data?.name
      if (typeof name !== 'string' || name.trim() === '')
        continue
      entries.push(`${firstLineOf(name, ACTIVITY_ENTRY_MAX)}@${new Date(event.time).toISOString().slice(11, 16)}`)
    }
  } catch { /* orientation is best-effort by contract */ }
  return entries.reverse().join(', ')
}

function firstLineOf(text, width) {
  const line = text.split('\n').find((l) => l.trim().length > 0) ?? ''
  const clean = line.trim()
  return clean.length > width ? `${clean.slice(0, width)}…` : clean
}

/** 永不承载对话内容的事件类型前缀。 */
const NON_CONTENT_PREFIXES = ['compaction/', 'session/', 'request/', 'step/', 'turn/', 'agent/', 'model/', 'sandbox/', 'approval/', 'permission/']

function isContentEvent(type) {
  return !NON_CONTENT_PREFIXES.some((prefix) => type.startsWith(prefix)) && type !== 'system/message'
}

function excerptOf(text) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  return clean.length > HANDOFF_EXCERPT_MAX ? `${clean.slice(0, HANDOFF_EXCERPT_MAX - 1)}…` : clean
}

function blocksText(content) {
  if (typeof content === 'string')
    return content
  if (!Array.isArray(content))
    return ''
  return content
    .filter((block) => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join(' ')
}

function isHumanUserEvent(event) {
  if (event?.type !== 'user/message')
    return false
  // 与约束抽取同一规则：带 source.kind 的非 user 消息（system-reminder /
  // skill-catalog / runtime-context / compact-checkpoint / 插件续跑消息）不是
  // 用户亲手写的内容，不能冒充「最新用户请求」。没有 source 的旧格式按用户消息处理。
  const sourceKind = event.data?.source?.kind
  return sourceKind === undefined || sourceKind === 'user'
}

/**
 * 从持久日志派生交接所需的机械上下文：
 *  - Task：会话标题；Last action：最新内容事件首行（短行，原有行为）
 *  - Latest user request / Last assistant reply：最新真实用户消息 & 最后一条
 *    助手正文摘录（≤ HANDOFF_EXCERPT_MAX 字，零模型、用于让新窗口看见具体
 *    「刚才在做什么」，而不是只有一句“窗口已换”）。
 * 绝不抛：任何形状的探针只降级为省略该行，没有它们锚点依然有效
 * （可用性探针按最坏情形计价覆盖所有行）。
 */
export function deriveHandoffContext(events) {
  let task = ''
  let last = ''
  let userAsk = ''
  let lastReply = ''
  try {
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      if (task === '' && event.type === 'session/title') {
        const title = event.data?.title
        if (typeof title === 'string' && title.trim() !== '')
          task = firstLineOf(title, HANDOFF_LINE_MAX)
      }
      if (last === '' && isContentEvent(event.type)) {
        const text = eventText(event)
        if (text.trim() !== '')
          last = firstLineOf(text, HANDOFF_LINE_MAX)
      }
      if (userAsk === '' && isHumanUserEvent(event)) {
        const ask = excerptOf(blocksText(event.data?.content))
        if (ask !== '')
          userAsk = ask
      }
      if (lastReply === '' && event.type === 'assistant/message') {
        const reply = excerptOf(blocksText(event.data?.message?.content ?? event.data?.content))
        if (reply !== '')
          lastReply = reply
      }
      if (task !== '' && last !== '' && userAsk !== '' && lastReply !== '')
        break
    }
  } catch { /* orientation is best-effort by contract */ }
  return { task, last, userAsk, lastReply }
}

/** 过时笔记行里使用的 UTC 时钟戳（"YYYY-MM-DD HH:MM UTC"）。 */
function utcStamp(ms) {
  try {
    return new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
  } catch {
    return '<unknown time>'
  }
}

/**
 * 一次换窗的交接检查点文本，单独抽出以便可用性探针（lib/state.js）用
 * 与引擎将写入的「同一形状」计价：当框起来的检查点 token 数不严格小于
 * 被 shadow 的内容时，换窗事务会拒绝运行，因此「这一下点击有没有用」
 * 正是针对这份模板的 token 质量比较。
 */
export function buildHandoffCheckpoint(generation, notesAssured, context, staleness, notesText = '') {
  // 笔记过时门：存在笔记通道、但笔记早于本窗口最新工作时，不能为它背书。
  // 锚点从「先读它 / 不要假设超出它的东西」降级为明确的过时警告，把核对
  // 路由改到 ctx_history。新鲜或新鲜度未知时保留经典措辞原样。
  const stale = staleness?.stale === true
  const stamp = stale && staleness ? utcStamp(staleness.lastWriteAtMs) : ''
  const notesLine = !notesAssured
    ? 'Handoff: this session has no ctx_notes yet — use the concrete mechanical recap above (latest user request, last assistant reply, Task/Last action, constraints, recorded facts) and ctx_history for details; nothing was summarized away.'
    : stale
      ? `⚠️ Handoff notes are STALE: last ctx_notes write ${stamp}; ${staleness.eventsAfter} activity event(s) happened after that in the archived window.`
      : 'Handoff: current goal, decisions, and next steps live in ctx_notes (read it first).'
  const carryLine = !notesAssured
    ? "Continue the user's task; reconstruct missing context via ctx_history (and any persisted project memory) before assuming it."
    : stale
      ? `Do NOT treat the notes as current: reconcile with ctx_history search/read (and git / project memory) before continuing; the notes cover only up to ${stamp}.`
      : "Continue the user's task from the notes; do not assume anything not written there."
  // 就绪度报告：新窗口第一眼就知道交接块覆盖了什么、缺什么；由调用方按同一
  // 规则计算（summarize 传入），旧调用/测试则退化为从 context 机械推导。
  const readiness = context?.readiness ?? computeHandoffReadiness({
    notesPresent: notesAssured,
    notesStale: stale,
    context: context ?? {},
    constraints: context?.constraints ?? [],
    failures: context?.failures ?? [],
    factsText: context?.facts ?? '',
    nextStep: context?.nextStep ?? '',
  })
  const failures = Array.isArray(context?.failures) ? context.failures.filter((line) => typeof line === 'string' && line.trim() !== '') : []
  // 四段账本：Goal & constraints / Attempts & dead ends / State & files /
  // Next step & open questions。段落标签是固定短串；既有字段行格式保持
  // 不变（文档与探针按同一模板计价）。
  return [
    `${ROLLOVER_TEMPLATE_MARKER} Context window #${openedWindowNumber(generation)} opened.`,
    renderReadinessLine(readiness),
    'The previous window was archived in full — nothing was summarized away or lost.',
    // 基类的 retain-last 语义：区间永远比最新一条表面节点少一个，最新消息
    // 绝不被 shadow（state.js 的探针与实机观察都已证实）。明说这一点，防止
    // 下一个窗口从稀疏归档区间里误重建「最后一条回复丢了」。
    'The newest exchange remains visible in this window; the archive covers everything older (nothing was dropped).',
    'Ledger — Goal & constraints:',
    ...(context?.task ? [`Task: ${context.task}`] : []),
    ...(context?.userAsk ? [`Latest user request: ${context.userAsk}`] : []),
    ...(Array.isArray(context?.constraints) && context.constraints.length > 0
      ? [`Constraints the user set (from archived messages — exact wording in ctx_history): ${context.constraints.map((line) => `“${line}”`).join(' | ')}.`]
      : []),
    ...(Array.isArray(context?.pinned) && context.pinned.length > 0
      ? [`Pinned rules (from plugin config — always apply; exact wording in ctx_history): ${context.pinned.map((line) => `“${line}”`).join(' | ')}.`]
      : []),
    'Ledger — Attempts & dead ends:',
    ...(failures.length > 0 ? [`Recent failed tool results (mechanical, verify in ctx_history): ${failures.join(' | ')}.`] : []),
    ...(stale && context?.recent ? [`Mechanical activity after the last note: ${context.recent}.`] : []),
    'Ledger — State & files:',
    ...(context?.last ? [`Last action: ${context.last}`] : []),
    ...(context?.facts ? [`Recorded facts (mechanical, from archived tool activity — verify in ctx_history): ${context.facts}.`] : []),
    ...(context?.lastReply ? [`Last assistant reply: ${context.lastReply}`] : []),
    'Ledger — Next step & open questions:',
    ...(context?.nextStep ? [`Next step (mechanical, from last reply — verify): ${context.nextStep}`] : []),
    notesLine,
    'Missing details: ctx_history search/read recalls exact original events on demand.',
    carryLine,
    ...(context?.recall ? [context.recall] : []),
    ...(context?.skeleton ? [context.skeleton] : []),
    ...(notesAssured && typeof notesText === 'string' && notesText.trim() !== ''
      ? [`\n\nctx_notes (current working notes, included verbatim):\n${notesText.trim()}`]
      : []),
  ].join(' ')
}

/** 静态（无派生定向）变体；为兼容与测试保留。 */
export function handoffCheckpointText(generation, notesAssured) {
  return buildHandoffCheckpoint(generation, notesAssured)
}

/**
 * 引擎可能框出的最长模板：晚窗口编号、两条定向行都顶到硬上限、STALE 笔记
 * 措辞、以及满额的最近活动尾。可用性探针用「这份」计价，所以无论真实锚点
 * 带上什么（含 stale 变体），比较结果永远偏向「不可点」。
 */
export function handoffCheckpointWorstCaseText(options = {}) {
  // 中文填充：逐字分词是这份内容 token 化的重端——ASCII 填充会合并成更少
  // token，可能低估真实的 80 字中文行。
  const filler = '汉'.repeat(HANDOFF_LINE_MAX)
  const excerptFiller = '汉'.repeat(HANDOFF_EXCERPT_MAX)
  // 工具名是 ASCII；这里一字符约一 token 是诚实的重端。
  const tailEntry = 'o'.repeat(ACTIVITY_ENTRY_MAX)
  const recent = Array.from({ length: RECENT_ACTIVITY_MAX }, () => tailEntry).join(', ')
  // 约束行、固定规则、机械事实、失败结果、下一步同样按最坏情形计价：满额条数、每条顶到硬字符上限。
  const constraints = Array.from({ length: MAX_CONSTRAINTS }, () => '汉'.repeat(MAX_CONSTRAINT_CHARS))
  const pinned = Array.from({ length: Math.max(0, options.pinnedCount ?? 0) }, () => '汉'.repeat(MAX_PINNED_RULE_CHARS))
  const facts = factsWorstCaseText()
  const failures = Array.from({ length: FAILURE_MAX }, () => '汉'.repeat(FAILURE_CHARS))
  const nextStep = '汉'.repeat(NEXT_STEP_CHARS)
  const inlineNotesTokens = options.inlineNotes === true
    ? (Number.isInteger(options.maxNotesTokens) && options.maxNotesTokens >= 0 ? options.maxNotesTokens : DEFAULT_MAX_NOTES_TOKENS)
    : 0
  const inlineNotesText = inlineNotesTokens > 0 ? '汉'.repeat(inlineNotesTokens * 4) : ''
  const recallOn = options.autoRecall !== false
  const recallTopK = Number.isInteger(options.autoRecallTopK) ? Math.max(0, Math.min(5, options.autoRecallTopK)) : RECALL_DEFAULT_TOPK
  const recallMaxChars = Number.isInteger(options.autoRecallMaxChars) ? Math.max(0, Math.min(6000, options.autoRecallMaxChars)) : RECALL_DEFAULT_MAX_CHARS
  const recall = recallOn && recallTopK > 0 && recallMaxChars >= 120 ? recallWorstCaseText({ maxChars: recallMaxChars }) : ''
  const skeleton = options.autoSkeletonNotes === true ? skeletonWorstCaseText(SKELETON_MAX_CHARS) : ''
  return buildHandoffCheckpoint(98, true, { task: filler, userAsk: excerptFiller, last: filler, lastReply: excerptFiller, constraints, pinned, recent, facts, failures, nextStep, readiness: readinessWorstCase(), ...(recall !== '' ? { recall } : {}), ...(skeleton !== '' ? { skeleton } : {}) }, { stale: true, eventsAfter: 99999, lastWriteAtMs: 0 }, inlineNotesText)
}

/** 连续预算测量失败多少次后亮起降级信号。 */
const BUDGET_DEGRADED_AFTER = 5

/**
 * 把任意形状的 thrown 值转成人类文本。rejection 可能是字符串、null 或普通
 * 对象（第三方适配器会这样）；读它的 .message 可能在 catch 里再抛，
 * 反过来弄坏这段代码本要保护的 step 循环。
 */
function messageOf(error) {
  try {
    return error instanceof Error ? error.message : String(error)
  } catch {
    return '<unprintable rejection>'
  }
}

/**
 * 一行事故描述，带最先的非插件栈帧。两种路径分隔符都接受，Windows 宿主
 * 上的 runner 也能报出帧。
 */
function describeError(error) {
  let frames = []
  try {
    const stack = error instanceof Error ? error.stack ?? '' : ''
    frames = stack.split('\n').slice(1)
      .map((line) => line.trim().replace(/^at\s+/, ''))
      .filter((line) => /[\\/]/.test(line) && !line.includes('/dsh-longscroll/'))
      .slice(0, 2)
  } catch { /* reading a stack must never throw either */ }
  const message = messageOf(error)
  return `error: ${message}${frames.length > 0 ? ` @ ${frames.join(' <- ')}` : ''}`
}

/**
 * 「保留当前整个 turn」时该从哪个表面节点开始保留（返回下标）；不存在打开中
 * 的 turn 或当前 turn 覆盖全部表面时返回 null。纯函数，供单测直接覆盖。
 * @param {Array} events - 会话持久事件
 * @param {number[]} surfaceSeqs - session.surface.nodes
 * @returns {number|null}
 */
export function currentTurnKeepIndex(events, surfaceSeqs) {
  if (!Array.isArray(events) || !Array.isArray(surfaceSeqs) || surfaceSeqs.length === 0)
    return null
  let openTurnStartSeq = null
  try {
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const type = events[index]?.type
      if (type === 'turn/end')
        return null
      if (type === 'turn/start') {
        openTurnStartSeq = events[index].seq
        break
      }
    }
  } catch {
    return null
  }
  if (openTurnStartSeq === null || typeof openTurnStartSeq !== 'number')
    return null
  try {
    const keepIndex = surfaceSeqs.findIndex((seq) => seq > openTurnStartSeq)
    return keepIndex === -1 ? null : keepIndex
  } catch {
    return null
  }
}

/**
 * 「保留最近 N token 原文尾巴」时从哪个表面节点开始保留（返回下标）。
 * 只按 pricedNodes[].tokens 从尾部向前累计；不含工具配对平衡（调用方用
 * toolPairingBalancedBefore 继续向前扩）。保留预算覆盖全部可压缩节点时返回 null
 * （没有可压缩区间）。纯函数，state 探针与引擎共用同一口径。
 * @param {Array<{tokens?: number}>} pricedNodes
 * @param {number} firstIdx - 第一个可压缩表面节点下标（system 头之后）
 * @param {number} retainTokens
 * @returns {number|null}
 */
export function tailKeepIndex(pricedNodes, firstIdx, retainTokens) {
  if (!Array.isArray(pricedNodes) || pricedNodes.length === 0)
    return null
  const retain = Number.isFinite(retainTokens) ? Math.max(0, Math.floor(retainTokens)) : 0
  if (retain <= 0)
    return null
  const first = Number.isFinite(firstIdx) ? Math.max(0, Math.floor(firstIdx)) : 0
  if (pricedNodes.length - 1 <= first)
    return null
  let accumulated = 0
  let keepFromIdx = pricedNodes.length
  for (let index = pricedNodes.length - 1; index >= first; index -= 1) {
    const tokens = typeof pricedNodes[index]?.tokens === 'number' && Number.isFinite(pricedNodes[index].tokens)
      ? Math.max(0, pricedNodes[index].tokens)
      : 0
    accumulated += tokens
    keepFromIdx = index
    if (accumulated >= retain)
      break
  }
  return keepFromIdx > first ? keepFromIdx : null
}

export class RolloverCompactionEngine extends BasicCompactionEngine {
  pending
  rolloverCfg
  ownCtx
  remindedGeneration = new WeakMap()
  /** 最后一次被记录防抖跳过的窗口代号（跳过默认是静默的）。 */
  debouncedGeneration = new WeakMap()
  warnedGenerationUnavailable = false
  budgetFailures = new WeakMap()
  /** 上一次换窗后立即测得的表面大小（防抖基线）。 */
  postRolloverTotals = new WeakMap()
  /** 已经上报过的、非本引擎署名的压缩（去重）。 */
  foreignSeen = new WeakMap()
  /** 已经把既有历史采纳为对外基线（外来计数起点）的会话。 */
  foreignBaseline = new WeakSet()
  /** 已经因「等笔记」推迟过强制换窗的窗口代号（日志去重）。 */
  notesWaitGeneration = new WeakMap()

  constructor(ctx, config, rolloverCfg, pending) {
    super(ctx, config)
    this.ownCtx = ctx
    this.rolloverCfg = rolloverCfg
    this.pending = pending
  }

  /** 可用性探针与 estimatedPost 共用的最坏模板选项。 */
  worstCaseOptions() {
    const cfg = this.rolloverCfg ?? {}
    return {
      pinnedCount: Array.isArray(cfg.pinnedConstraints) ? cfg.pinnedConstraints.length : 0,
      inlineNotes: cfg.inlineNotes === true,
      maxNotesTokens: cfg.maxNotesTokens,
      autoRecall: cfg.autoRecall !== false,
      autoRecallTopK: Number.isInteger(cfg.autoRecallTopK) ? cfg.autoRecallTopK : RECALL_DEFAULT_TOPK,
      autoRecallMaxChars: Number.isInteger(cfg.autoRecallMaxChars) ? cfg.autoRecallMaxChars : RECALL_DEFAULT_MAX_CHARS,
      autoSkeletonNotes: cfg.autoSkeletonNotes === true,
    }
  }

  /** 统一给预算测量带上窗口覆盖与会话内实测校准。 */
  windowOptions() {
    const cfg = this.rolloverCfg ?? {}
    return {
      windowOverrides: cfg.windowTokens,
      sessionWindowFor: cfg.sessionWindowFor,
    }
  }

  measure(agent, signal) {
    return measureBudget(this.ownCtx, agent, signal, this.windowOptions())
  }

  /** 退化守卫：只用已有事件与配置；探针异常时返回 null（退回正常阈值）。 */
  guardFor(agent, budget, normalRatio) {
    try {
      const cfg = this.rolloverCfg ?? {}
      return computeDegradationGuard({
        events: sessionEvents(agent.session),
        cfg: {
          degradationGuard: cfg.degradationGuard === true,
          degradationTriggerRatio: cfg.degradationTriggerRatio,
          degradationMinTurns: cfg.degradationMinTurns,
          degradationUsageFloor: cfg.degradationUsageFloor,
          thresholdRatio: cfg.thresholdRatio,
        },
        usedTokens: budget.totalTokens,
        contextWindow: budget.contextWindow,
        ratio: normalRatio,
      })
    } catch {
      return null
    }
  }

  /**
   * 日志窗口代号：仅用于去重与可观测性，绝不能弄坏压缩路径，所以日志读不了
   * 时降级为 0 并在这里告警一次。面向用户的路径（工具、summarize）直接调
   * sessionEvents() 并失配即报错。
   */
  generationOf(agent) {
    try {
      return windowGeneration(sessionEvents(agent.session))
    } catch (error) {
      if (!this.warnedGenerationUnavailable) {
        this.warnedGenerationUnavailable = true
        this.rolloverCfg.logger.warn(`dsh-longscroll: window generation unavailable (${messageOf(error)}); grace-band dedup degrades to once per session`)
      }
      return 0
    }
  }

  /**
   * 预算测量失败记账，压力带与强制换窗预检共用：测不到预算属于配置问题
   * （缺 contextWindow），不是换窗拒绝。在这里计数才能让降级信号在每条
   * 路径上可达。
   */
  noteBudgetFailure(agent, error) {
    const failures = (this.budgetFailures.get(agent.session) ?? 0) + 1
    this.budgetFailures.set(agent.session, failures)
    const tail = failures >= BUDGET_DEGRADED_AFTER
      ? ' — BUDGET OBSERVABILITY DEGRADED: rollover thresholds are NOT being evaluated; check the model contextWindow config'
      : '; retrying next step'
    this.rolloverCfg.logger.warn(`dsh-longscroll: budget measurement failed (${failures}x consecutive) (${messageOf(error)})${tail}`)
    if (failures === BUDGET_DEGRADED_AFTER) {
      try {
        this.rolloverCfg.onBudgetDegraded?.(failures)
      } catch { /* observability must never break the loop */ }
    }
  }

  noticeRefusal(reason, sessionId) {
    try {
      this.rolloverCfg.onRolloverRefused?.({ reason, sessionId })
    } catch { /* observability must never break the loop */ }
  }

  noteRollover(agent, trigger, result) {
    try {
      // 记账发生在换窗提交之后：此时日志里已含刚写入的 summary，减 1 才是
      // “开启当前窗口时的代号”，windowNo = generation + 2 才与锚点标题一致。
      const info = { generation: Math.max(0, this.generationOf(agent) - 1), trigger, sessionId: agent.session?.id }
      if (result !== null && typeof result === 'object') {
        if (Array.isArray(result.shadowedSeqs))
          info.shadowedEvents = result.shadowedSeqs.length
        if (typeof result.shadowedTokenCount === 'number')
          info.shadowedTokens = result.shadowedTokenCount
        if (result.shadowedRange !== undefined)
          info.shadowedRange = result.shadowedRange
        // 复盘用指标从同一份锚点文本机械解析（零额外状态）：就绪度、自动召回卡数、骨架兜底。
        const summaryText = Array.isArray(result.summary)
          ? result.summary.map((block) => (block !== null && typeof block === 'object' && typeof block.text === 'string' ? block.text : '')).join('\n')
          : ''
        const readiness = /Handoff readiness: (READY|PARTIAL|WEAK) (\d+)\/(\d+)/.exec(summaryText)
        if (readiness !== null) {
          info.handoffReadiness = {
            level: readiness[1],
            score: Number(readiness[2]),
            max: Number(readiness[3]),
          }
        }
        if (/Related archived windows \(auto-recall/.test(summaryText)) {
          info.recallCount = (summaryText.match(/(?:^|\n)- old window #/g) ?? []).length
        }
        if (/AUTO-SKELETON \(machine draft/.test(summaryText))
          info.skeleton = true
      }
      this.rolloverCfg.onRollover?.(info)
    } catch { /* observability must never break the compaction path */ }
  }

  /** 记录换窗后的表面大小，下一次自动换窗必须积累真实的新增内容。 */
  rememberPostRollover(agent, preTotalTokens, result) {
    const shadowed = typeof result?.shadowedTokenCount === 'number' ? result.shadowedTokenCount : 0
    this.postRolloverTotals.set(agent.session, Math.max(0, preTotalTokens - shadowed))
  }

  /**
   * 上报非本引擎署名的压缩。官方压缩引擎（或宿主引擎）可能赢得 pre-step
   * 竞速；没有这个探针就会悄无声息地输掉。第一次调用会把会话既有历史采纳
   * 为基线，恢复的旧会话不会把历史窗口报成外来压缩。
   */
  noticeForeignCompactions(agent) {
    let events
    try {
      events = sessionEvents(agent.session)
    } catch {
      return
    }
    // 本引擎的交接自带模板标记，因此不带标记的 summary 由构造即外来。
    let foreign = 0
    for (const event of events) {
      if (event.type !== 'compaction/summary')
        continue
      if (!isOwnSummaryText(summaryTextOf(event)))
        foreign += 1
    }
    if (!this.foreignBaseline.has(agent.session)) {
      this.foreignBaseline.add(agent.session)
      this.foreignSeen.set(agent.session, foreign)
      return
    }
    const seen = this.foreignSeen.get(agent.session) ?? 0
    if (foreign <= seen)
      return
    this.foreignSeen.set(agent.session, foreign)
    let snippet = ''
    let at = null
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const event = events[i]
      if (event.type !== 'compaction/summary')
        continue
      const text = summaryTextOf(event)
      if (isOwnSummaryText(text))
        continue
      snippet = text.slice(0, 160)
      at = typeof event.time === 'number' ? event.time : null
      break
    }
    try {
      this.rolloverCfg.onForeignCompaction?.({ count: foreign, at, snippet })
    } catch { /* observability must never break the step loop */ }
  }

  /**
   * 唯一的语义覆盖：不写模型摘要，而是安装一份固定的结构化交接作为新窗口的
   * 锚点。契约：框起来的检查点必须比被 shadow 的内容定价更小（换窗事务自身
   * 会强制校验）。
   */
  async summarize(_input, agent, _signal) {
    // 编号是会话内的窗口序号（ctx_history 对归档区间打印同一序号），不是换窗
    // 次数：summarize() 在本次换窗的 summary 事件提交前运行，因此它打开的
    // 窗口是 generation + 2。
    const events = sessionEvents(agent.session)
    const generation = windowGeneration(events)
    // 锚点诚实性：只有探针不能证伪时才承诺笔记通道。明确的「没有笔记」必须
    // 不把下个窗口指向空通道——直说，并把重建路由到 ctx_history。
    const sessionId = typeof agent.session.id === 'string' ? agent.session.id : null
    const notesAssured = sessionId === null || (await this.notesPresent(sessionId))
    // 笔记过时门：新鲜度是机械的（段头时间戳 vs 事件时间）。任何探针闪失
    // 都降级为 null = 新鲜度未知 = 经典锚点。
    let lastNoteAtMs = null
    if (notesAssured && sessionId !== null && typeof this.rolloverCfg.lastNoteWrittenAt === 'function') {
      try {
        lastNoteAtMs = await this.rolloverCfg.lastNoteWrittenAt(sessionId)
      } catch {
        lastNoteAtMs = null
      }
    }
    const freshness = deriveNotesFreshness(events, lastNoteAtMs)
    // 定向行是机械的（零模型调用）且硬截断；可用性探针按它们的最坏情形计价，
    // 所以换窗事务的大小不变量不会被它们惊到。
    const context = deriveHandoffContext(events)
    // 活动尾只在笔记过随时出现，用来暴露「笔记之后还有工作」（只有工具名 +
    // 时钟，无参数、无结果）。与其它自动生成的表面一样脱敏，且被最坏模板计价。
    const recent = freshness.stale ? redactText(deriveRecentActivity(events, lastNoteAtMs)) : null
    // 约束保持：从归档的用户消息里机械抽取指令行（有硬上限），与其它自动生成的
    // 表面一样强制脱敏。抽取失败只降级为无约束行，不影响换窗事务。
    const constraintsRaw = extractConstraints(events).lines
    const constraints = constraintsRaw.map((line) => redactText(line))
    // 固定规则（用户配置）：无论笔记是否新鲜，每次换窗都写进锚点并脱敏。
    const pinned = Array.isArray(this.rolloverCfg.pinnedConstraints)
      ? this.rolloverCfg.pinnedConstraints.map((line) => redactText(line))
      : []
    // 机械事实附录：只在笔记缺失或过时的时候出现，有界、强制脱敏。
    const rawFacts = extractRecordedFacts(events)
    const facts = !notesAssured || freshness.stale
      ? redactText(renderRecordedFacts(rawFacts))
      : null
    // Handoff 2.0：抽近期失败工具结果（死路）与最后回复里的下一步措辞。
    // 最后一条工具错误已经由机械事实行承载；这里只补更早/其它失败，避免
    // 同一行在锚点里出现两次、也避免同一处敏感信息被重复计数。
    const rawFailures = extractRecentFailures(events)
    const rawExtraFailures = rawFailures.filter((line) => line !== rawFacts.lastError)
    const failureCount = rawFailures.length + (rawFacts.lastError !== '' && !rawFailures.includes(rawFacts.lastError) ? 1 : 0)
    const nextStepRaw = deriveNextStep(context.lastReply)
    // 强制脱敏：锚点是引擎自动生成的，绝不能把个人/企业信息带进新窗口。
    // 逐字归档保持原样——只作用于自动生成的表面。日志只记计数与类别，不回显内容。
    const task = redactText(context.task)
    const last = redactText(context.last)
    const userAsk = redactText(context.userAsk)
    const lastReply = redactText(context.lastReply)
    const nextStep = nextStepRaw !== '' ? redactText(nextStepRaw) : null
    const failures = rawExtraFailures.map((line) => redactText(line))
    const redactionCount = task.redactions + last.redactions + userAsk.redactions + lastReply.redactions + (recent?.redactions ?? 0)
      + (nextStep?.redactions ?? 0)
      + failures.reduce((sum, item) => sum + item.redactions, 0)
      + constraints.reduce((sum, item) => sum + item.redactions, 0)
      + pinned.reduce((sum, item) => sum + item.redactions, 0)
      + (facts?.redactions ?? 0)
    if (redactionCount > 0) {
      const labels = [...new Set([...task.labels, ...last.labels, ...userAsk.labels, ...lastReply.labels, ...(recent?.labels ?? []), ...(nextStep?.labels ?? []), ...failures.flatMap((item) => item.labels), ...constraints.flatMap((item) => item.labels), ...pinned.flatMap((item) => item.labels), ...(facts?.labels ?? [])])]
      this.rolloverCfg.logger.info(`dsh-longscroll: handoff anchors sanitized — ${redactionCount} redaction(s) [${labels.join(', ')}]`)
    }
    const staleness = freshness.stale && lastNoteAtMs !== null
      ? { stale: true, eventsAfter: freshness.eventsAfter, lastWriteAtMs: lastNoteAtMs }
      : undefined
    const factsText = facts !== null && facts.text !== '' ? facts.text : null
    // 就绪度：由最终（已脱敏）的字段计算，和锚点共享同一份确定性规则。
    const failureTexts = failures.map((item) => item.text).filter((line) => line !== '')
    const nextStepText = nextStep?.text ?? ''
    const readiness = computeHandoffReadiness({
      notesPresent: notesAssured,
      notesStale: freshness.stale === true,
      context: { task: task.text, userAsk: userAsk.text, lastReply: lastReply.text },
      constraints,
      failures: failureTexts,
      failureCount,
      factsText: factsText ?? '',
      nextStep: nextStepText,
    })
    // 可选「笔记内联」：仅当笔记本确实存在并且用户显式打开 inlineNotes 时，
    // 把受控长度的 ctx_notes 原文附在机械锚点末尾，避免模型跳过读取而只看稀疏
    // 机械事实。笔记是会话原作者写下的工作状态，不伪装成自动脱敏的机械内容。
    let inlineNotesText = ''
    if (notesAssured && this.rolloverCfg.inlineNotes === true && sessionId !== null && typeof this.rolloverCfg.readNotes === 'function') {
      try {
        const raw = await this.rolloverCfg.readNotes(sessionId)
        if (typeof raw === 'string')
          inlineNotesText = raw
      } catch { /* 详细读取失败时退回纯指针锚点 */ }
    }
    // 推式自动召回（1.11.0）：换窗时按当前窗口的最新用户请求/标题/触碰文件
    // 对已归档旧窗口做本地 BM25，把最相关的窗口卡作为指针带进锚点。
    let recallText = ''
    if (this.rolloverCfg.autoRecall !== false) {
      const topK = Number.isInteger(this.rolloverCfg.autoRecallTopK) ? this.rolloverCfg.autoRecallTopK : RECALL_DEFAULT_TOPK
      const maxChars = Number.isInteger(this.rolloverCfg.autoRecallMaxChars) ? this.rolloverCfg.autoRecallMaxChars : RECALL_DEFAULT_MAX_CHARS
      if (topK > 0 && maxChars >= 120) {
        try {
          const recall = recallArchivedWindows(events, {
            hint: { task: context.task, userAsk: context.userAsk, lastReply: context.lastReply, files: rawFacts.files },
            topK,
            maxChars,
          })
          if (recall.text !== '')
            recallText = recall.text
        } catch { /* recall is best-effort; the anchor stays valid without it */ }
      }
    }
    // 自动骨架笔记（1.11.0，opt-in）：笔记缺失/过时时把机械字段整理成
    // 明确标注的机器草稿；绝不写入 ctx_notes 通道，也不冒充已核对笔记。
    let skeletonText = ''
    if (this.rolloverCfg.autoSkeletonNotes === true && (!notesAssured || freshness.stale)) {
      try {
        const skeleton = buildAutoSkeletonNotes({
          task: task.text,
          userAsk: userAsk.text,
          lastReply: lastReply.text,
          facts: factsText ?? '',
          failures: failureTexts,
          nextStep: nextStepText,
          constraints: constraints.map((item) => item.text),
          pinned: pinned.map((item) => item.text),
          recent: recent?.text ?? '',
          notesState: !notesAssured ? 'absent' : 'stale',
        })
        if (skeleton.text !== '')
          skeletonText = skeleton.text
      } catch { /* skeleton is best-effort */ }
    }
    const summary = [{ type: 'text', text: buildHandoffCheckpoint(generation, notesAssured, {
      task: task.text,
      ...(userAsk.text !== '' ? { userAsk: userAsk.text } : {}),
      last: last.text,
      ...(lastReply.text !== '' ? { lastReply: lastReply.text } : {}),
      ...(constraints.length > 0 ? { constraints: constraints.map((item) => item.text) } : {}),
      ...(pinned.length > 0 ? { pinned: pinned.map((item) => item.text) } : {}),
      ...(recent ? { recent: recent.text } : {}),
      ...(factsText !== null ? { facts: factsText } : {}),
      ...(failureTexts.length > 0 ? { failures: failureTexts } : {}),
      ...(nextStepText !== '' ? { nextStep: nextStepText } : {}),
      ...(recallText !== '' ? { recall: recallText } : {}),
      ...(skeletonText !== '' ? { skeleton: skeletonText } : {}),
      readiness,
    }, staleness, inlineNotesText) }]
    return {
      summary,
      provider: 'rollover-template',
      model: 'none',
    }
  }

  /** 建议性笔记探针——探针缺失、抛错或返回 true 都保留「笔记优先」锚点。 */
  async notesPresent(sessionId) {
    if (!this.rolloverCfg.hasNotes)
      return true
    try {
      return await this.rolloverCfg.hasNotes(sessionId)
    } catch {
      return true
    }
  }

  /**
   * 自动压力换窗的「保留当前整个 turn」尝试：用持久事件里的打开中 turn 定位
   * 当前 turn 之前的切点，调用基类的 compactRegion（同一套持久化换窗事务）只
   * 归档切点之前的表面节点。任何形状异常、估算减少不足、或事务校验失败都返回
   * null，让调用方回退到基类的 overflow 选择（零留尾、最激进）——绝不因为优化
   * 而让换窗静默失败。
   * @returns {Promise<object|null>} 基类 compactRegion 的结果或 null
   */
  async tryCurrentTurnRollover(agent, signal, thresholdTokens) {
    try {
      const events = sessionEvents(agent.session)
      const surface = agent.session?.surface?.nodes
      if (!Array.isArray(surface) || surface.length === 0)
        return null
      const bySeq = new Map(events.map((event) => [event.seq, event]))
      const headEvent = bySeq.get(surface[0])
      const firstIdx = headEvent?.type === 'system/message' ? 1 : 0
      const measurement = this.ctx.tokenMeter.measure(agent.session)
      const priced = measurement?.nodes
      if (!Array.isArray(priced) || priced.length !== surface.length || priced.some((node, index) => node?.seq !== surface[index]))
        return null
      const candidates = []
      if (this.rolloverCfg.keepCurrentTurn !== false) {
        const currentIndex = currentTurnKeepIndex(events, surface)
        if (currentIndex !== null && currentIndex < surface.length && currentIndex > firstIdx)
          candidates.push(currentIndex)
      }
      const retainTokens = Number.isFinite(this.rolloverCfg.retainRecentTokens) ? Math.max(0, Math.floor(this.rolloverCfg.retainRecentTokens)) : 0
      if (retainTokens > 0) {
        const tailIndex = tailKeepIndex(priced, firstIdx, retainTokens)
        if (tailIndex !== null) {
          let balanced = tailIndex
          while (balanced > firstIdx) {
            let ok = false
            try { ok = toolPairingBalancedBefore(agent.session, surface[balanced]) } catch { ok = false }
            if (ok)
              break
            balanced -= 1
          }
          if (balanced > firstIdx)
            candidates.push(balanced)
        }
      }
      if (candidates.length === 0)
        return null
      const keepIndex = Math.min(...candidates)
      if (keepIndex <= firstIdx || keepIndex >= surface.length)
        return null
      let compactedTokens = 0
      for (let index = firstIdx; index < keepIndex; index += 1)
        compactedTokens += typeof priced[index].tokens === 'number' ? priced[index].tokens : 0
      const summaryCost = estimateTokens(handoffCheckpointWorstCaseText(this.worstCaseOptions())) + 48
      const estimatedPost = measurement.totalTokens - compactedTokens + summaryCost
      if (typeof thresholdTokens === 'number' && estimatedPost >= thresholdTokens)
        return null
      const result = await this.compactRegion(surface[firstIdx], surface[keepIndex - 1], agent, signal)
      if (result !== null) {
        try {
          if (retainTokens > 0)
            this.rolloverCfg.logger.info(`dsh-longscroll: automatic rollover kept verbatim tail — archived seqs ${surface[firstIdx]}–${surface[keepIndex - 1]}, kept ${surface.length - keepIndex} surface node(s) from seq ${surface[keepIndex]} (retainRecentTokens=${retainTokens})`)
          else
            this.rolloverCfg.logger.info(`dsh-longscroll: automatic rollover kept the current turn — archived seqs ${surface[firstIdx]}–${surface[keepIndex - 1]}, kept ${surface.length - keepIndex} surface node(s) from seq ${surface[keepIndex]}`)
        } catch { /* logging must never break a rollover */ }
      }
      return result
    } catch (error) {
      try {
        this.rolloverCfg.logger.info(`dsh-longscroll: keep-current-turn range unavailable (${messageOf(error)}); falling back to the base zero-retention overflow selection`)
      } catch { /* ignore */ }
      return null
    }
  }

  /**
   * 在基类阈值压缩之上叠加三带策略，并消费 new_context 请求：
   * quiet → grace 带（提醒一次，继续工作）→ 强制换窗。非压力触发
   * （context-overflow）直接下放基类，符合「溢出强制做一次有用的缩减」。
   */
  async compactIfNeeded(agent, trigger, signal) {
    if (this.pending.has(agent.session)) {
      // 挂起请求是明确指令，只有换窗真正提交才消费，被拒时留到下一步
      // （绝不静默吞掉）。常规压力带可以合法拒绝；溢出路径绕过阈值
      // （retain = 0），所以强制请求真的能强制。引擎错误绝不能弄坏 step
      // 循环，通过运维探针浮出（rolloverCount vs lastRolloverRefusedReason）。
      // 预检：基类内部会测量预算，测量失败过去绕过了降级记账。在这里计数
      // 让信号可达，但绝不拦换窗——基类仍可能提交。
      try {
        await this.measure(agent, signal)
        this.budgetFailures.delete(agent.session)
      } catch (error) {
        if (!signal?.aborted)
          this.noteBudgetFailure(agent, error)
      }
      let result = null
      try {
        result = await super.compactIfNeeded(agent, trigger, signal)
        if (result === null) {
          result = await super.compactIfNeeded(agent, 'context-overflow', signal)
        }
      } catch (error) {
        if (signal?.aborted) {
          // 步骤被取消而非拒绝：明确请求留在原地等下一步（在这里丢掉它
          // 正是这条分支要防的静默吞掉），也不记运维事故。
          this.rolloverCfg.logger.info('dsh-longscroll: forced rollover was aborted with the step — the new_context request stays pending')
          return null
        }
        const reason = describeError(error)
        this.rolloverCfg.logger.warn(`dsh-longscroll: forced rollover failed — ${reason}`)
        this.noticeRefusal(reason, agent.session.id)
        return null
      }
      if (result === null) {
        const reason = 'engine found nothing compactable (selectCompactableRange returned null on both pressure and overflow)'
        this.rolloverCfg.logger.warn(`dsh-longscroll: forced rollover refused — ${reason}; the new_context request stays pending`)
        this.noticeRefusal(reason, agent.session.id)
        return null
      }
      consumeRollover(this.pending, agent.session)
      try {
        const budget = await this.measure(agent, signal)
        this.postRolloverTotals.set(agent.session, budget.totalTokens)
      } catch { /* best effort: the guard degrades to 0 baseline */ }
      this.noteRollover(agent, 'new_context', result)
      return result
    }
    if (trigger === 'pressure') {
      let budget
      try {
        budget = await this.measure(agent, signal)
        this.budgetFailures.delete(agent.session)
      } catch (error) {
        this.noteBudgetFailure(agent, error)
        return null
      }
      const normalRatio = this.rolloverCfg.thresholdFor?.(budget.provider, budget.model, agent.session.id) ?? this.rolloverCfg.thresholdRatio
      const guard = this.guardFor(agent, budget, normalRatio)
      const ratio = guard !== null ? guard.effectiveRatio : normalRatio
      // provider 预算是方程：输入 + 请求的 completion 必须塞进窗口。
      // 大的 max_tokens 会让可用输入天花板远低于 ratio*window，纯比例阈值
      // 可能等到越过 provider 的墙：需要 min(ratio×window, 可用墙−缓冲)。
      const completionReserve = budget.completionReserve ?? 0
      const usableWall = Math.max(1, budget.contextWindow - completionReserve)
      const thresholdTokens = rolloverThresholdTokens({ contextWindow: budget.contextWindow, usableWindow: usableWall, ratio, fallbackBufferTokens: this.rolloverCfg.fallbackBufferTokens, thresholdTokens: this.rolloverCfg.thresholdTokens })
      // 每次评估都可观测：「自动带到底在不在看？」必须只靠 engine-state 就能回答。
      const measured = { trigger, sessionId: agent.session.id, provider: budget.provider, ...(budget.model === undefined ? {} : { model: budget.model }), totalTokens: budget.totalTokens, contextWindow: budget.contextWindow, thresholdTokens, completionReserve, usableWindow: usableWall, ...(guard !== null && guard.enabled ? { degradationGuard: { active: guard.active, level: guard.level, turns: guard.turns, effectiveRatio: guard.effectiveRatio, reason: guard.reason } } : {}) }
      if (budget.totalTokens < thresholdTokens) {
        this.rolloverCfg.onSkip?.({ ...measured, reason: 'below threshold' })
        return null
      }
      // 防抖：拒绝一次会落在与上次换窗相同位置的换窗（小窗口在阈值附近带有
      // 固定基数）——手动切换后基线会刷新，自动换窗不会立刻重燃。
      const baseline = this.postRolloverTotals.get(agent.session) ?? 0
      const addedTokens = budget.totalTokens - baseline
      const configuredMinAdded = this.rolloverCfg.minAddedTokens ?? 0
      // 把防抖下限封顶在墙下真正可用的带里。换窗后的基线是留尾（PTC 会话是
      // 几十 k），绝对 100k 下限会要求超过 provider 接受范围的输入：
      // 272k 窗口 - 128k completion = 144k 可用，基线 ~50k + 100k > 144k，
      // 守卫永远解不开，回合死在墙前而不是提前换窗。只在存在真实换窗后
      // 基线时生效（首次评估不变）。
      // 防抖只能在「从换窗后基线增长到阈值」的这段余量内生效；否则阈值本身
      // 会被 100k 防抖推高到安全线之外，请求带着超大上下文发给 provider 并被
      // 断开（UND_ERR_SOCKET / 超时）。基线已达/超过阈值时 minAdded=0，立即换窗。
      const minAdded = guard?.active === true
        ? 0
        : (configuredMinAdded > 0 && baseline > 0
            ? Math.min(configuredMinAdded, Math.max(0, thresholdTokens - baseline))
            : configuredMinAdded)
      try {
        this.rolloverCfg.onEvaluate?.(measured)
      } catch { /* observability must never break the loop */ }
      if (minAdded > 0 && addedTokens < minAdded) {
        // 这里的沉默曾让整次诊断白跑：会话在阈值上方停 40 步，唯一的痕迹还是
        // 被另一个会话覆盖掉的全局状态槽。每个窗口代号只记录一次。
        const generation = this.generationOf(agent)
        if (this.debouncedGeneration.get(agent.session) !== generation) {
          this.debouncedGeneration.set(agent.session, generation)
          this.rolloverCfg.logger.info(`dsh-longscroll: automatic switch held back — only ${Math.round(addedTokens)} tokens added since the last switch (< ${minAdded} anti-churn floor); measured ${budget.totalTokens} ≥ threshold ${Math.round(thresholdTokens)} of window ${budget.contextWindow}`)
        }
        this.rolloverCfg.onSkip?.({ ...measured, reason: `only ${Math.round(addedTokens)} tokens added since the last switch (< ${minAdded})` })
        return null
      }
      const forceAt = thresholdTokens + this.rolloverCfg.fallbackBufferTokens
      if (budget.totalTokens >= forceAt) {
        // 可选写前门禁（requireNotes）：没有 ctx_notes 时先把自动换窗推迟到
        // 可用墙——绝不淘汰模型从没写下来的历史；真的到了墙前仍然换（否则
        // 下一步就是 provider 的硬拒绝）。溢出触发（new_context/溢出路径）
        // 不在此列：那两条路径必须能强制结束。
        if (this.rolloverCfg.requireNotes === true && budget.totalTokens < usableWall) {
          const noted = await this.notesPresent(agent.session.id)
          if (!noted) {
            const reason = `awaiting ctx_notes before automatic rollover (measured ${budget.totalTokens} < usable wall ${usableWall}; forced band ${Math.round(forceAt)})`
            const waitGeneration = this.generationOf(agent)
            if (this.notesWaitGeneration.get(agent.session) !== waitGeneration) {
              this.notesWaitGeneration.set(agent.session, waitGeneration)
              this.rolloverCfg.logger.info(`dsh-longscroll: automatic switch held back — ${reason}`)
            }
            this.rolloverCfg.onSkip?.({ ...measured, reason: 'awaiting ctx_notes (requireNotes) — rollover proceeds at the usable wall' })
            return null
          }
        }
        // 强制带就是一次换窗。优先「保留当前整个 turn」（keepCurrentTurn）：
        // 只把当前 turn 之前的表面节点装箱归档，本 turn 的用户消息与工具往返
        // 原样留在新窗口，工作不被打断；若当前 turn 太大、减少后仍高于阈值，
        // 或边界/事务校验失败，回退到基类的零留尾 overflow 选择（更激进）。
        let result = null
        const wantsTail = Number.isFinite(this.rolloverCfg.retainRecentTokens) && this.rolloverCfg.retainRecentTokens > 0
        if (this.rolloverCfg.keepCurrentTurn !== false || wantsTail)
          result = await this.tryCurrentTurnRollover(agent, signal, thresholdTokens)
        if (result === null)
          result = await super.compactIfNeeded(agent, 'context-overflow', signal)
        if (result === null) {
          // 强制带再低一层的沉默陷阱：这里曾返回 null 不记日志不记拒绝，导致
          // 「已经在墙上方却还没换窗」看起来与「低于阈值」一模一样。
          const reason = `forced band: nothing compactable at ${budget.totalTokens} tokens (window ${budget.contextWindow}, usable ${usableWall})`
          this.rolloverCfg.logger.warn(`dsh-longscroll: automatic switch refused — ${reason}`)
          this.noticeRefusal(reason, agent.session.id)
          return null
        }
        this.rememberPostRollover(agent, budget.totalTokens, result)
        this.noteRollover(agent, 'pressure', result)
        return result
      }
      // Grace 带：每个窗口代号提醒一次，继续工作。
      const generation = this.generationOf(agent)
      if (this.remindedGeneration.get(agent.session) !== generation) {
        this.remindedGeneration.set(agent.session, generation)
        this.rolloverCfg.logger.info(`dsh-longscroll: grace band entered for ${agent.session.id} (${budget.totalTokens}/${budget.contextWindow} tokens on ${budget.provider}${budget.model === undefined ? '' : '/' + budget.model}, forced rollover at ${Math.round(forceAt)}) — the model should write ctx_notes now`)
      }
      return null
    }
    const result = await super.compactIfNeeded(agent, trigger, signal)
    if (result !== null)
      this.noteRollover(agent, trigger, result)
    return result
  }

  /**
   * 零输出截断自愈要求换窗时的入口：与手动命令同一条无损路径，
   * 但记在独立触发源下，运维探针不会误报成人手动过。
   */
  async rolloverForContinuation(agent) {
    const result = await super.compactNow(agent, undefined, undefined)
    if (result !== null) {
      this.noteRollover(agent, 'continuation', result)
      try {
        const budget = await this.measure(agent)
        this.postRolloverTotals.set(agent.session, budget.totalTokens)
      } catch { /* best effort: the guard degrades to 0 baseline */ }
    }
    return result
  }

  /**
   * 手动 /longscroll 路径记账：基类的 compactNow 直接跑换窗事务
   * （selectCompactableRange + compactSurfaceRegion），不经过 compactIfNeeded，
   * 那里挂着所有 onRollover 钩子——所以过去一次成功的手动换窗对运维探针
   * 不可见（rolloverCount 永远 0）。包一层：成功时以 'manual' 触发源记账。
   * 返回 null（无可归档）或抛错是失配即报错，由命令回执暴露——那不是一次
   * 换窗，不得抬高 rolloverCount。
   */
  async compactNow(agent, signal, sourceCommandId) {
    const result = await super.compactNow(agent, signal, sourceCommandId)
    if (result !== null) {
      this.noteRollover(agent, 'manual', result)
      // 手动换窗重置防抖基线：用户刚刚要了新窗口，下一次自动换窗必须自己
      // 挣到新增量。
      try {
        const budget = await this.measure(agent, signal)
        this.postRolloverTotals.set(agent.session, budget.totalTokens)
      } catch { /* best effort */ }
    }
    return result
  }
}
