/**
 * 长卷上下文 HUD / 诊断命令的纯视图逻辑。
 *
 * 输入全部来自宿主已有的测量与运行状态（budget、notes、engine-state 账本），
 * 这里只做确定性整理与中文文案，不读文件、不调模型、不抛错。
 * 浏览器半从 /dsh-longscroll/state 的 `hud` 字段渲染小水位条；命令半用
 * 同一份视图渲染 /longscroll status、why、stats。
 * @module dsh-longscroll/hud
 */
import { normalizeContextLedger } from './context-ledger.js'
import { normalizeDegeneration } from './degeneration.js'
import { guardLine } from './guard.js'
import { costSummaryLine } from './cost.js'

/** 压力带中文标签。 */
export const BAND_LABELS = Object.freeze({
  quiet: '平静带（低于触发线）',
  grace: '收尾带（已过触发线，尚未到强制带）',
  forced: '强制带（下一步前会自动换窗）',
  unknown: '未知',
})

/** 笔记状态中文标签。 */
export const NOTES_LABELS = Object.freeze({
  fresh: '新鲜',
  stale: '过时',
  absent: '无笔记',
  unknown: '未知',
})

function num(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** 人类可读的 token 数（千分位；不引入本地化依赖）。 */
export function formatTokens(value) {
  const n = num(value, NaN)
  if (!Number.isFinite(n))
    return '?'
  try {
    return Math.round(n).toLocaleString('en-US')
  } catch {
    return String(Math.round(n))
  }
}

/** 当前压力带：先看强制带起点，再看触发线。 */
export function computeBand(usedTokens, thresholdTokens, forceAt) {
  const used = num(usedTokens, NaN)
  const threshold = num(thresholdTokens, NaN)
  const forced = num(forceAt, NaN)
  if (!Number.isFinite(used))
    return 'unknown'
  if (Number.isFinite(forced) && used >= forced)
    return 'forced'
  if (Number.isFinite(threshold) && used >= threshold)
    return 'grace'
  if (!Number.isFinite(threshold))
    return 'unknown'
  return 'quiet'
}

function normalizeNotes(notes) {
  const input = notes ?? {}
  let state = input.state
  if (state !== 'fresh' && state !== 'stale' && state !== 'absent' && state !== 'unknown') {
    if (input.present === false)
      state = 'absent'
    else if (input.present === null || input.present === undefined)
      state = 'unknown'
    else
      state = input.stale === true ? 'stale' : (input.lastWrittenAt === null || input.lastWrittenAt === undefined ? 'unknown' : 'fresh')
  }
  return {
    state,
    present: input.present === undefined ? state !== 'absent' : input.present,
    stale: state === 'stale',
    eventsAfter: Math.max(0, Math.round(num(input.eventsAfter, 0))),
    lastWrittenAt: input.lastWrittenAt ?? null,
  }
}

function normalizePruning(input) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const observeSource = source.observe !== null && typeof source.observe === 'object' ? source.observe : {}
  const entries = (list) => (Array.isArray(list) ? list.slice(0, 8).map((entry) => ({
    originalSeq: Number.isFinite(entry?.originalSeq) ? entry.originalSeq : null,
    replacementSeq: Number.isFinite(entry?.replacementSeq) ? entry.replacementSeq : null,
    toolName: typeof entry?.toolName === 'string' ? entry.toolName : null,
    charsBefore: num(entry?.charsBefore, 0),
    charsAfter: num(entry?.charsAfter, 0),
    savedTokens: num(entry?.savedTokens ?? entry?.tokensSaved, 0),
    kind: typeof entry?.kind === 'string' ? entry.kind : null,
  })) : [])
  return {
    enabled: source.enabled === true,
    observeEnabled: source.observeEnabled === true,
    configured: source.configured === true,
    observeConfigured: source.observeConfigured === true,
    passes: Math.max(0, Math.round(num(source.passes, 0))),
    resultsPruned: Math.max(0, Math.round(num(source.resultsPruned, 0))),
    tokensSavedEstimate: Math.max(0, Math.round(num(source.tokensSavedEstimate, 0))),
    charsRemoved: Math.max(0, Math.round(num(source.charsRemoved, 0))),
    lastAt: typeof source.lastAt === 'string' ? source.lastAt : null,
    lastMode: typeof source.lastMode === 'string' ? source.lastMode : null,
    lastEntries: entries(source.lastEntries),
    observe: {
      passes: Math.max(0, Math.round(num(observeSource.passes, 0))),
      candidates: Math.max(0, Math.round(num(observeSource.candidates, 0))),
      tokensWouldSaveEstimate: Math.max(0, Math.round(num(observeSource.tokensWouldSaveEstimate, 0))),
      charsWouldRemove: Math.max(0, Math.round(num(observeSource.charsWouldRemove, 0))),
      lastAt: typeof observeSource.lastAt === 'string' ? observeSource.lastAt : null,
      lastEntries: entries(observeSource.lastEntries),
    },
  }
}

/** 一行窗口内工具结果减重读数（HUD/status/why/stats 共用口径）。 */
export function pruningLine(pruning) {
  const p = normalizePruning(pruning)
  if (!p.enabled) {
    if (p.observeEnabled) {
      if (p.observe.candidates > 0)
        return `只观察未改写 · 若开启可减重 ${p.observe.candidates} 个工具结果 / 约 ${formatTokens(p.observe.tokensWouldSaveEstimate)} tokens（估算，尚未应用）${p.observe.lastAt ? ` · 最近 ${p.observe.lastAt}` : ''}`
      return '只观察未改写（达到自动换窗触发线时只统计候选，不改写请求；尚无候选）'
    }
    if (p.resultsPruned === 0)
      return '关（pruneToolResults=false；开启后仅在接近自动换窗触发线时减重旧的大工具输出）'
    return `关（pruneToolResults=false；历史累计减重 ${p.resultsPruned} 个工具结果 / 约 ${formatTokens(p.tokensSavedEstimate)} tokens 估算节省）`
  }
  if (p.resultsPruned === 0)
    return '开（尚未减重：仅当上下文达到自动换窗触发线且存在旧的大工具结果时才会替换）'
  return `开 · 已减重 ${p.resultsPruned} 个工具结果 / ${p.passes} 次 · 约 ${formatTokens(p.tokensSavedEstimate)} tokens 估算节省${p.lastAt ? ` · 最近 ${p.lastAt}` : ''}`
}

function formatPercent(value) {
  return typeof value === 'number' && Number.isFinite(value) ? `${value}%` : '—'
}

/** 上下文税（系统提示词 + 工具定义）视图：占窗口比例与告警。 */
export function contextTaxView(breakdown, contextWindow, warnPercent = 25) {
  if (breakdown === null || breakdown === undefined || typeof breakdown !== 'object')
    return null
  const systemTokens = num(breakdown.systemTokens, 0)
  const toolsTokens = num(breakdown.toolsTokens, 0)
  const messageTokens = num(breakdown.messageTokens, 0)
  const window = num(contextWindow, 0)
  const taxTokens = systemTokens + toolsTokens
  const totalTokens = systemTokens + toolsTokens + messageTokens
  const percent = window > 0 ? Math.round((taxTokens / window) * 1000) / 10 : null
  const warnAt = num(warnPercent, 25)
  return {
    systemTokens,
    toolsTokens,
    messageTokens,
    taxTokens,
    totalTokens,
    percent,
    warnPercent: warnAt,
    warn: percent !== null && warnAt > 0 && percent >= warnAt,
  }
}

/** 上下文账本的命令行文案（HUD/status/stats 共用口径；成本估算仅在显式开启时另起一行）。 */
export function ledgerLines(rawLedger, options = {}) {
  const ledger = normalizeContextLedger(rawLedger)
  if (ledger === null)
    return []
  const lines = []
  if (ledger.breakdown !== null) {
    const b = ledger.breakdown
    lines.push(`上下文构成（宿主估算）: 系统 ~${formatTokens(b.systemTokens)} · 工具定义 ~${formatTokens(b.toolsTokens)} · 消息 ~${formatTokens(b.messageTokens)} tokens`)
    const tax = contextTaxView(b, options.contextWindow, options.contextTaxWarnPercent ?? 25)
    if (tax !== null && tax.percent !== null)
      lines.push(`上下文税（系统 + 工具定义）: ~${formatTokens(tax.taxTokens)} tokens · 占窗口 ${tax.percent}%${tax.warn ? ` ⚠️ 高于 ${tax.warnPercent}% 告警线 — 可考虑关掉不用的工具/技能或改为按需加载` : ''}`)
  }
  if (ledger.usage !== null && ledger.usage.inputTokens !== undefined) {
    const u = ledger.usage
    lines.push(`缓存与用量（provider 上报，会话累计）: 输入 ${formatTokens(u.inputTokens)}（缓存读 ${formatTokens(u.cacheReadTokens)} · 缓存写 ${formatTokens(u.cacheWriteTokens)} · 未缓存 ${formatTokens(u.uncachedInputTokens)}）· 输出 ${formatTokens(u.outputTokens)} · 缓存命中率 ${formatPercent(u.cacheHitPercent)}`)
  }
  if (ledger.topToolOutputs.length > 0) {
    const top = ledger.topToolOutputs.map((item) => `#${item.seq ?? '?'} ${item.toolName ?? 'tool'} ~${formatTokens(item.tokens)} tok${item.isError ? '(错误)' : ''}`).join(' · ')
    lines.push(`工具输出 Top（当前窗口，按估算 token）: ${top}`)
  }
  if (ledger.lastRollover !== null) {
    const r = ledger.lastRollover
    lines.push(`上次换窗: ${r.at}${r.trigger ? `（${r.trigger}）` : ' '}· 归档 ${r.shadowedEvents} 条 / ~${formatTokens(r.shadowedTokens)} tokens`)
  }
  if (ledger.afterRollover !== null && ledger.afterRollover.inputTokens !== undefined) {
    if (ledger.afterRollover.inputTokens === 0 && ledger.afterRollover.outputTokens === 0)
      lines.push('换窗后新增用量: 尚无新的模型请求（或 provider 尚未上报）')
    else
      lines.push(`换窗后新增用量: 输入 ${formatTokens(ledger.afterRollover.inputTokens)}（未缓存 ${formatTokens(ledger.afterRollover.uncachedInputTokens)} · 缓存读 ${formatTokens(ledger.afterRollover.cacheReadTokens)} · 缓存写 ${formatTokens(ledger.afterRollover.cacheWriteTokens)}）· 输出 ${formatTokens(ledger.afterRollover.outputTokens)} · 缓存命中率 ${formatPercent(ledger.afterRollover.cacheHitPercent)}`)
  }
  return lines
}

const DEGENERATION_LABELS = Object.freeze({ none: '未发现', watch: '关注', likely: '明显' })

/** 复读只读信号的一行描述（只报计数/比例，不回显原文）。 */
export function degenerationLine(raw) {
  const d = normalizeDegeneration(raw)
  if (!d.available)
    return '未检测（暂无 assistant 推理/回复内容）'
  const base = `复读迹象: ${DEGENERATION_LABELS[d.level]} · 最近 ${d.messagesScanned} 条回复 / ${d.linesScanned} 行 · 单行最高 ${d.topLineCount} 次 · Top3 占比 ${Math.round(d.top3Ratio * 100)}% · 重复行占比 ${Math.round(d.repeatedRatio * 100)}%`
  return d.level === 'likely' ? `${base}（只读提示；可考虑 /longscroll 或 /longscroll why）` : base
}

/**
 * 构造 HUD 视图（可 JSON 序列化）。
 * @param {object} input
 */
export function buildHudView(input = {}) {
  const usedTokens = Math.max(0, Math.round(num(input.usedTokens, 0)))
  const contextWindow = Math.max(0, Math.round(num(input.contextWindow, 0)))
  const thresholdTokens = Math.max(0, Math.round(num(input.thresholdTokens, 0)))
  const forceAt = Math.max(thresholdTokens, Math.round(num(input.forceAt, thresholdTokens)))
  const remainingTokens = Math.max(0, Math.round(num(input.remainingTokens, contextWindow - usedTokens)))
  const percentUsed = contextWindow > 0 ? Math.max(0, Math.min(100, Math.round((usedTokens / contextWindow) * 100))) : null
  const band = computeBand(usedTokens, thresholdTokens, forceAt)
  const notes = normalizeNotes(input.notes)
  const rollover = input.rollover ?? {}
  const pruning = normalizePruning(input.pruning)
  const contextLedger = normalizeContextLedger(input.contextLedger)
  const guardSource = input.guard !== null && typeof input.guard === 'object' ? input.guard : {}
  const guard = {
    enabled: guardSource.enabled === true,
    active: guardSource.active === true,
    level: guardSource.level === 'watch' || guardSource.level === 'likely' ? guardSource.level : 'none',
    turns: Math.max(0, Math.round(num(guardSource.turns, 0))),
    minTurns: Math.max(0, Math.round(num(guardSource.minTurns, 0))),
    usageFraction: num(guardSource.usageFraction, 0),
    usageFloor: num(guardSource.usageFloor, 0),
    triggerRatio: num(guardSource.triggerRatio, 0.6),
    normalRatio: num(guardSource.normalRatio, 0.75),
    effectiveRatio: num(guardSource.effectiveRatio, 0.75),
    reason: typeof guardSource.reason === 'string' ? guardSource.reason : 'off',
  }
  const contextTax = input.contextTaxWarnPercent !== undefined
    ? contextTaxView(contextLedger?.breakdown, contextWindow, input.contextTaxWarnPercent)
    : null
  const reviewRows = input.review !== null && typeof input.review === 'object' && Array.isArray(input.review.rows)
    ? input.review.rows.slice(0, 5)
    : []
  return {
    version: typeof input.version === 'string' ? input.version : 'unknown',
    provider: typeof input.provider === 'string' ? input.provider : null,
    model: typeof input.model === 'string' ? input.model : null,
    usedTokens,
    contextWindow,
    declaredWindow: typeof input.declaredWindow === 'number' && Number.isFinite(input.declaredWindow) ? input.declaredWindow : null,
    windowSource: typeof input.windowSource === 'string' ? input.windowSource : 'host',
    remainingTokens,
    thresholdTokens,
    forceAt,
    thresholdRatio: typeof input.thresholdRatio === 'number' && Number.isFinite(input.thresholdRatio) ? input.thresholdRatio : null,
    thresholdNormalRatio: typeof input.thresholdNormalRatio === 'number' && Number.isFinite(input.thresholdNormalRatio) ? input.thresholdNormalRatio : null,
    thresholdOverride: input.thresholdOverride === true,
    thresholdGlobalRatio: typeof input.thresholdGlobalRatio === 'number' && Number.isFinite(input.thresholdGlobalRatio) ? input.thresholdGlobalRatio : null,
    percentUsed,
    toThreshold: Math.max(0, thresholdTokens - usedTokens),
    toForced: Math.max(0, forceAt - usedTokens),
    band,
    auto: input.auto !== false,
    requireNotes: input.requireNotes === true,
    inlineNotes: input.inlineNotes === true,
    engineMounted: input.engineMounted !== false,
    slotHolder: input.slotHolder ?? null,
    windowNo: Number.isFinite(input.windowNo) ? input.windowNo : null,
    archivable: input.archivable === true,
    notes,
    rollover: {
      count: Math.max(0, Math.round(num(rollover.count, 0))),
      lastAt: typeof rollover.lastAt === 'string' ? rollover.lastAt : null,
      lastTrigger: typeof rollover.lastTrigger === 'string' ? rollover.lastTrigger : null,
    },
    lastSkip: input.lastSkip?.reason ? { reason: String(input.lastSkip.reason), at: input.lastSkip.at ?? null } : null,
    lastRefusal: input.lastRefusal?.reason ? { reason: String(input.lastRefusal.reason), at: input.lastRefusal.at ?? null } : null,
    pruning,
    contextLedger,
    contextTax,
    guard,
    cost: input.cost !== null && typeof input.cost === 'object' ? input.cost : null,
    review: { rows: reviewRows },
    degeneration: normalizeDegeneration(input.degeneration),
    taskCard: input.taskCard !== null && typeof input.taskCard === 'object' ? input.taskCard : null,
  }
}

/** 笔记状态的一行中文描述。 */
export function notesLine(notes) {
  const view = normalizeNotes(notes)
  if (view.state === 'absent')
    return '无笔记（交接锚点走机械回顾 + ctx_history）'
  if (view.state === 'unknown')
    return '未知（无法读取笔记新鲜度）'
  if (view.state === 'stale')
    return `过时（最后写入 ${view.lastWrittenAt ?? '?'}；其后有 ${view.eventsAfter} 条活动事件）`
  return `新鲜${view.lastWrittenAt ? `（最后写入 ${view.lastWrittenAt}）` : ''}`
}

function bandAdvice(view) {
  if (!view.engineMounted)
    return `压缩引擎未挂载${view.slotHolder ? `（槽位由 ${view.slotHolder} 持有）` : ''}；无损换窗不可用。`
  if (!view.auto)
    return '自动换窗已关闭（auto=false）；仍可用 /longscroll 手动换窗。'
  if (view.band === 'forced')
    return `已越过强制带起点（${formatTokens(view.forceAt)}）：下一步开始前会自动尝试换窗。`
  if (view.band === 'grace')
    return `处于收尾带：已越过触发线 ${formatTokens(view.thresholdTokens)}，距强制带起点还差 ${formatTokens(view.toForced)} tokens；先补齐 ctx_notes，可手动 /longscroll 或调用 new_context。`
  if (view.band === 'quiet')
    return `低于触发线：还差 ${formatTokens(view.toThreshold)} tokens 才到 ${formatTokens(view.thresholdTokens)}；自动换窗不会触发。`
  return '当前预算或阈值不可用，无法判断压力带。'
}

/** /longscroll status 的完整多行回执。 */
export function renderHudStatus(view) {
  const v = view ?? buildHudView()
  const lines = [
    `长卷 LongScroll 状态（v${v.version}）${v.windowNo !== null ? ` · 窗口 #${v.windowNo}` : ''}`,
    `引擎: ${v.engineMounted ? '已挂载' : `未挂载${v.slotHolder ? `（槽位由 ${v.slotHolder} 占用）` : ''}`} · 自动换窗: ${v.auto ? '开' : '关'} · 当前归档可用: ${v.archivable ? '是' : '否'}`,
    `上下文: 已用 ${formatTokens(v.usedTokens)} / ${formatTokens(v.contextWindow)} tokens${v.percentUsed === null ? '' : ` (${v.percentUsed}%)`} · 剩余 ${formatTokens(v.remainingTokens)}${v.windowSource && v.windowSource !== 'host' ? ` · 窗口来源 ${v.windowSource}${v.declaredWindow !== null ? `（声明 ${formatTokens(v.declaredWindow)}）` : ''}` : ''}${v.provider ? ` · ${v.provider}${v.model ? '/' + v.model : ''}` : ''}`,
    `阈值: 触发线 ${formatTokens(v.thresholdTokens)}${v.thresholdRatio === null ? '' : ` (ratio ${v.thresholdRatio}${v.thresholdOverride ? `；本会话临时，全局 ${v.thresholdGlobalRatio ?? '?'}` : ''})`} · 强制带起点 ${formatTokens(v.forceAt)} · 当前: ${BAND_LABELS[v.band] ?? v.band}`,
    `进度: 距触发线 ${formatTokens(v.toThreshold)} · 距强制带 ${formatTokens(v.toForced)}`,
    `笔记: ${notesLine(v.notes)}`,
    `换窗: 累计 ${v.rollover.count} 次${v.rollover.lastAt ? ` · 最近 ${v.rollover.lastAt}` : ''}${v.rollover.lastTrigger ? `（${v.rollover.lastTrigger}）` : ''}`,
    `窗口内减重: ${pruningLine(v.pruning)}`,
    ...ledgerLines(v.contextLedger, { contextWindow: v.contextWindow, contextTaxWarnPercent: v.contextTax?.warnPercent ?? 25 }),
    ...(v.guard?.enabled === true ? [guardLine(v.guard)] : []),
    ...(v.cost !== null ? [`费用估算: ${costSummaryLine(v.cost)}`] : []),
    ...(v.degeneration.available ? [degenerationLine(v.degeneration)] : []),
  ]
  return lines.join('\n')
}

/** /longscroll why 的完整多行回执：直接回答「为什么还没换/何时会换」。 */
export function renderHudWhy(view) {
  const v = view ?? buildHudView()
  const lines = [
    '为什么现在换/不换窗？',
    `- 当前: ${BAND_LABELS[v.band] ?? v.band}（已用 ${formatTokens(v.usedTokens)} / 触发线 ${formatTokens(v.thresholdTokens)} / 强制带 ${formatTokens(v.forceAt)}）`,
    `- ${bandAdvice(v)}`,
    `- 笔记: ${notesLine(v.notes)}${v.requireNotes ? ' · requireNotes 门禁已开（自动换窗会等到有笔记或到达可用墙）' : ''}`,
  ]
  if (v.guard?.enabled === true)
    lines.push(`- ${guardLine(v.guard)}`)
  if (v.cost !== null)
    lines.push(`- 费用估算: ${costSummaryLine(v.cost)}`)
  if (v.lastSkip)
    lines.push(`- 最近一次评估跳过: ${v.lastSkip.reason}${v.lastSkip.at ? `（${v.lastSkip.at}）` : ''}`)
  if (v.lastRefusal)
    lines.push(`- 最近一次换窗被拒: ${v.lastRefusal.reason}${v.lastRefusal.at ? `（${v.lastRefusal.at}）` : ''}`)
  lines.push('- 手动立即换窗: 输入 /longscroll（或点击输入框白猫按钮）；可用性: ' + (v.archivable ? '当前可归档' : '当前窗口历史太少，暂无可用归档') + '。')
  return lines.join('\n')
}

/**
 * /longscroll stats 的统计回执。所有数字来自归档账本/换窗计数，不做金额或
 * 「节省 token」之类的臆测。
 */
export function renderHudStats(stats = {}) {
  const view = stats.view ?? null
  const windowsCount = Math.max(0, Math.round(num(stats.windowsCount, 0)))
  const archivedEvents = Math.max(0, Math.round(num(stats.archivedEvents, 0)))
  const archivedTokens = Math.max(0, Math.round(num(stats.archivedTokens, 0)))
  const notesSegments = Number.isFinite(stats.notesSegments) ? stats.notesSegments : null
  const notesTokens = Number.isFinite(stats.notesTokens) ? stats.notesTokens : null
  const lines = [
    '长卷 LongScroll 统计',
    `- 已归档窗口: ${windowsCount} 个（当前窗口 #${windowsCount + 1}）；归档事件 ${archivedEvents} 条，累计 ~${formatTokens(archivedTokens)} tokens`,
    `- 本插件换窗计数: ${view?.rollover?.count ?? 0} 次${view?.rollover?.lastAt ? ` · 最近 ${view.rollover.lastAt}${view.rollover.lastTrigger ? `（${view.rollover.lastTrigger}）` : ''}` : ''}`,
    '- 摘要模型调用: 0 次（零模型交接模板 provider=rollover-template; model=none）',
  ]
  if (notesSegments !== null)
    lines.push(`- 当前笔记: ${notesSegments} 段${notesTokens !== null ? ` · ~${formatTokens(notesTokens)} tokens` : ''}${view ? ` · ${notesLine(view.notes)}` : ''}`)
  else if (view)
    lines.push(`- 当前笔记: ${notesLine(view.notes)}`)
  if (view) {
    lines.push(`- 窗口内减重: ${pruningLine(view.pruning)}`)
    lines.push(`- 上下文: 已用 ${formatTokens(view.usedTokens)} / ${formatTokens(view.contextWindow)}${view.percentUsed === null ? '' : ` (${view.percentUsed}%)`} · 窗口 #${view.windowNo ?? '?'}`)
    for (const line of ledgerLines(view.contextLedger, { contextWindow: view.contextWindow, contextTaxWarnPercent: view.contextTax?.warnPercent ?? 25 }))
      lines.push(`- ${line}`)
    if (view.guard?.enabled === true)
      lines.push(`- ${guardLine(view.guard)}`)
    if (view.cost !== null)
      lines.push(`- 费用估算: ${costSummaryLine(view.cost)}`)
    if (Array.isArray(view.review?.rows) && view.review.rows.length > 0) {
      const last = view.review.rows.at(-1)
      lines.push(`- 最近换窗复盘: 窗口 #${last.windowNo ?? '?'} ← ${last.at ?? '时间未知'} · 触发 ${last.trigger} · 归档 ${last.shadowedEvents ?? '?'} 条 / ~${formatTokens(last.shadowedTokens)} tok${last.readiness?.level ? ` · 就绪度 ${last.readiness.level}${typeof last.readiness.score === 'number' ? ` ${last.readiness.score}/${last.readiness.max ?? 7}` : ''}` : ''}${typeof last.recallCount === 'number' ? ` · 召回 ${last.recallCount}` : ''}（完整：/longscroll history）`)
    }
    if (view.degeneration.available)
      lines.push(`- ${degenerationLine(view.degeneration)}`)
  }
  return lines.join('\n')
}
