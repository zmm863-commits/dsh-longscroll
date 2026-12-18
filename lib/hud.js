/**
 * 长卷上下文 HUD / 诊断命令的纯视图逻辑。
 *
 * 输入全部来自宿主已有的测量与运行状态（budget、notes、engine-state 账本），
 * 这里只做确定性整理与中文文案，不读文件、不调模型、不抛错。
 * 浏览器半从 /dsh-longscroll/state 的 `hud` 字段渲染小水位条；命令半用
 * 同一份视图渲染 /longscroll status、why、stats。
 * @module dsh-longscroll/hud
 */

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
  return {
    enabled: source.enabled === true,
    passes: Math.max(0, Math.round(num(source.passes, 0))),
    resultsPruned: Math.max(0, Math.round(num(source.resultsPruned, 0))),
    tokensSavedEstimate: Math.max(0, Math.round(num(source.tokensSavedEstimate, 0))),
    charsRemoved: Math.max(0, Math.round(num(source.charsRemoved, 0))),
    lastAt: typeof source.lastAt === 'string' ? source.lastAt : null,
    lastMode: typeof source.lastMode === 'string' ? source.lastMode : null,
  }
}

/** 一行窗口内工具结果减重读数（HUD/status/why/stats 共用口径）。 */
export function pruningLine(pruning) {
  const p = normalizePruning(pruning)
  if (!p.enabled) {
    if (p.resultsPruned === 0)
      return '关（pruneToolResults=false；开启后仅在接近自动换窗触发线时减重旧的大工具输出）'
    return `关（pruneToolResults=false；历史累计减重 ${p.resultsPruned} 个工具结果 / 约 ${formatTokens(p.tokensSavedEstimate)} tokens 估算节省）`
  }
  if (p.resultsPruned === 0)
    return '开（尚未减重：仅当上下文达到自动换窗触发线且存在旧的大工具结果时才会替换）'
  return `开 · 已减重 ${p.resultsPruned} 个工具结果 / ${p.passes} 次 · 约 ${formatTokens(p.tokensSavedEstimate)} tokens 估算节省${p.lastAt ? ` · 最近 ${p.lastAt}` : ''}`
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
  return {
    version: typeof input.version === 'string' ? input.version : 'unknown',
    provider: typeof input.provider === 'string' ? input.provider : null,
    model: typeof input.model === 'string' ? input.model : null,
    usedTokens,
    contextWindow,
    remainingTokens,
    thresholdTokens,
    forceAt,
    thresholdRatio: typeof input.thresholdRatio === 'number' && Number.isFinite(input.thresholdRatio) ? input.thresholdRatio : null,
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
    `上下文: 已用 ${formatTokens(v.usedTokens)} / ${formatTokens(v.contextWindow)} tokens${v.percentUsed === null ? '' : ` (${v.percentUsed}%)`} · 剩余 ${formatTokens(v.remainingTokens)}${v.provider ? ` · ${v.provider}${v.model ? '/' + v.model : ''}` : ''}`,
    `阈值: 触发线 ${formatTokens(v.thresholdTokens)}${v.thresholdRatio === null ? '' : ` (ratio ${v.thresholdRatio})`} · 强制带起点 ${formatTokens(v.forceAt)} · 当前: ${BAND_LABELS[v.band] ?? v.band}`,
    `进度: 距触发线 ${formatTokens(v.toThreshold)} · 距强制带 ${formatTokens(v.toForced)}`,
    `笔记: ${notesLine(v.notes)}`,
    `换窗: 累计 ${v.rollover.count} 次${v.rollover.lastAt ? ` · 最近 ${v.rollover.lastAt}` : ''}${v.rollover.lastTrigger ? `（${v.rollover.lastTrigger}）` : ''}`,
    `窗口内减重: ${pruningLine(v.pruning)}`,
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
  }
  return lines.join('\n')
}
