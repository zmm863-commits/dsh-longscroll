/**
 * 预算分级提醒：通过 system-prompt 瀑布往系统提示里注入使用指引与阈值提醒。
 * 全部状态 fiber 级（以 session 为键的 WeakMap），卸载即丢；
 * 每个会话独立跟踪自己的分级进度。
 * @module dsh-longscroll/reminder
 */
import { HANDOFF_LEDGER_SECTIONS } from './handoff.js'

/** 四段账本的提醒用一行引导（与交接锚点的段落标签同源）。 */
export const HANDOFF_LEDGER_GUIDE = HANDOFF_LEDGER_SECTIONS.join(' / ')
/** 消耗分级（占上下文窗口的比例）。 */
export const TIERS = [
  { fraction: 0.25, label: '25%' },
  { fraction: 0.5, label: '50%' },
  { fraction: 0.75, label: '75%' },
]

/**
 * 交接笔记应写到的具体内容清单（提醒、测试与文档共用同一份，避免只喊一句
 * “写笔记”却不说写什么）。顺序即建议的落笔顺序：目标 → 决策/约束 → 改动 →
 * 当前结果 → 下一步 → 未决问题 → 细节在哪。
 */
export const HANDOFF_CONTENT_ITEMS = Object.freeze([
  'Goal and what the user is trying to achieve',
  'Decisions and constraints (exact user rules)',
  'Changes made and files touched',
  'Current status and last concrete result',
  'Next steps',
  'Open questions and risks',
  'Where details live (paths, commands, archive pointers)',
])

/** 上述清单的一行版（供提醒文案直接嵌入）。 */
export const HANDOFF_CHECKLIST = HANDOFF_CONTENT_ITEMS.map((item, index) => `${index + 1}) ${item}`).join('; ')

export const BRIEFING = `[dsh-longscroll] This session runs Codex-style context window management:
- get_context_remaining: check your remaining context budget any time.
- ctx_notes: your working notes (goal / decisions / next steps / where details live). Write here BEFORE context pressure hits — notes survive rollover.
- ctx_history: after a rollover, recall exact original events (list windows, read seqs, search).
- new_context: you may request a fresh window when the current one is no longer useful.
- Handoff: the next window opens with your ctx_notes plus a concrete mechanical recap (latest user request and last assistant reply, Task/Last action, constraints, files/commands, recent failures, next-step cue) and a Handoff readiness line; write notes under the four ledger sections (${HANDOFF_LEDGER_GUIDE}); the full archive stays searchable via ctx_history.
Archive is lossless: nothing summarized away is ever lost.`

function budgetDetails(extra) {
  if (extra === null || typeof extra !== 'object')
    return ''
  const parts = []
  if (Number.isFinite(extra.remaining))
    parts.push(`${extra.remaining} tokens remaining`)
  if (Number.isFinite(extra.contextWindow))
    parts.push(`window ${extra.contextWindow}`)
  return parts.length > 0 ? `; ${parts.join(' / ')}` : ''
}

export function tierNudge(usedFraction, label, extra) {
  return `[dsh-longscroll] Context consumption reached ${label} (${Math.round(usedFraction * 100)}% used${budgetDetails(extra)}). Write a concrete handoff into ctx_notes now if any item below is missing: ${HANDOFF_CHECKLIST}. The archive stays lossless; the next window starts from your notes plus a mechanical recap (latest user request and last reply, Task/Last action, constraints, files/commands, recent failures, next step) and a Handoff readiness line — never only a notice that the window changed. Group the notes under the four ledger sections: ${HANDOFF_LEDGER_GUIDE}.`
}

/**
 * 越过可用墙后下一次请求已经没有 completion 预算：模型只吐 reasoning 并在
 * 输出上限处无声死掉。告诉它现在收尾，并在干净点调用 new_context（零模型
 * 调用的无损换窗）。
 */
export function wallNudge(totalTokens, usableWindow) {
  return `[dsh-longscroll] The window is full: measured ${totalTokens} tokens exceed the ${usableWindow}-token ceiling this provider accepts (window minus reserved completion). The next answer gets no room and will be cut off with nothing visible. Land the current finding in your reply now, put it into ctx_notes (current status, key decisions, next step), then call new_context at the next clean point (lossless switch, no model call).`
}

export function graceNudge(remaining, extra) {
  const windowNote = extra !== null && typeof extra === 'object' && Number.isFinite(extra.contextWindow) ? `; window ${extra.contextWindow}` : ''
  return `[dsh-longscroll] LOW CONTEXT (${remaining} tokens remaining${windowNote}) — automatic lossless rollover is armed. Write concrete handoff content into ctx_notes NOW: ${HANDOFF_CHECKLIST}. The next window starts from these notes; even if notes are missing it still carries the latest user request and last assistant reply, Task/Last action, user constraints, recorded facts, recent failed tools and a next-step cue, plus a Handoff readiness line. Group notes under the four ledger sections: ${HANDOFF_LEDGER_GUIDE}.`
}

/**
 * 在 system-prompt 瀑布上注册提醒。所有状态都是 fiber 局部（以会话为键的
 * WeakMap），卸载时全部丢弃；每个会话独立跟踪自己的分级进度。
 */
export function attachReminder(ctx, deps) {
  let warnedNoField = false
  const briefed = new WeakSet()
  const tiersDone = new WeakMap()
  const graceDone = new WeakMap()
  const wallDone = new WeakMap()
  const noBudgetSeen = new WeakSet()
  const observe = (observation) => {
    try {
      deps.onObservation?.(observation)
    } catch {
      // Observability must never break the reminder pass.
    }
  }
  const appendTo = (assembled, text) => {
    if (typeof assembled?.system === 'string')
      return { ...assembled, system: `${assembled.system}\n\n${text}` }
    if (typeof assembled?.developer === 'string')
      return { ...assembled, developer: `${assembled.developer}\n\n${text}` }
    return null
  }
  ctx.on('system-prompt/assemble', async (...args) => {
    const next = args[args.length - 1]
    const assembled = await next()
    try {
      const context = (args.length >= 2 ? args[args.length - 2] : undefined)
      const session = context?.agent?.session
      if (!session)
        return assembled
      const budget = await deps.getBudget(session)
      if (!budget || budget.contextWindow <= 0) {
        if (!noBudgetSeen.has(session)) {
          noBudgetSeen.add(session)
          observe({ kind: 'no-budget' })
        }
        return assembled
      }
      const usedFraction = 1 - budget.remaining / budget.contextWindow
      const pieces = []
      if (!briefed.has(session)) {
        briefed.add(session)
        pieces.push(BRIEFING)
        observe({ kind: 'briefed' })
      }
      const done = tiersDone.get(session) ?? new Set()
      for (const tier of TIERS) {
        if (usedFraction >= tier.fraction && !done.has(tier.label)) {
          done.add(tier.label)
          pieces.push(tierNudge(usedFraction, tier.label, { remaining: budget.remaining, contextWindow: budget.contextWindow }))
          observe({ kind: 'tier', label: tier.label })
        }
      }
      tiersDone.set(session, done)
      const ratio = deps.thresholdFor?.(budget.provider, budget.model) ?? deps.thresholdRatio
      // 与引擎带区同一条方程：provider 在 input + 请求的 completion 超过窗口
      // 后拒绝，所以 grace 提醒必须尊重可用天花板，而不只是裸比例。
      const usableWall = budget.usableWindow ?? budget.contextWindow
      const absoluteCap = typeof deps.thresholdTokens === 'number' && deps.thresholdTokens > 0 ? deps.thresholdTokens : Infinity
      const triggerTokens = Math.min(budget.contextWindow * ratio, Math.max(1, usableWall - deps.fallbackBufferTokens), absoluteCap)
      if (budget.totalTokens >= usableWall) {
        let generation = 0
        try {
          generation = deps.getWindowGeneration(session)
        } catch { /* degrade to once per session */ }
        if (wallDone.get(session) !== generation + 1) {
          wallDone.set(session, generation + 1)
          pieces.push(wallNudge(budget.totalTokens, usableWall))
          observe({ kind: 'wall' })
        }
      } else if (budget.totalTokens >= triggerTokens) {
        // 把窗口代号探针隔离出来：数不了窗口的宿主不能把 briefing 与分级提醒
        // 一起拖下水（它们共享这个 try 块）。降级 = grace 提醒每会话一次，并告警。
        let generation = 0
        try {
          generation = deps.getWindowGeneration(session)
        } catch (error) {
          deps.logger.warn(`[${deps.pluginName}] window-generation probe failed: ${error.message}; grace nudge will not repeat this session`)
        }
        if (graceDone.get(session) !== generation) {
          graceDone.set(session, generation)
          pieces.push(graceNudge(budget.remaining, { contextWindow: budget.contextWindow }))
          observe({ kind: 'grace' })
        }
      }
      if (pieces.length === 0)
        return assembled
      const text = pieces.join('\n\n')
      const patched = appendTo(assembled, text)
      if (patched)
        return patched
      if (!warnedNoField) {
        warnedNoField = true
        deps.logger.info(`[${deps.pluginName}] reminder could not find a system/developer field on the assembled prompt; falling back to log-only reminders`)
      }
      deps.logger.info(text)
      return assembled
    } catch (error) {
      observe({ kind: 'pass-failed', reason: error.message ?? String(error) })
      deps.logger.warn(`[${deps.pluginName}] reminder pass failed: ${error.message}; continuing with the unmodified prompt`)
      return assembled
    }
  })
}
