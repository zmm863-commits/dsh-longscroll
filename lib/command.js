/**
 * /longscroll — 面向人的无缝换窗触发器。
 *
 * 语义：「100% 换窗」——命令只针对本插件的 RolloverCompactionEngine 执行
 * （其 compactNow 安装全新上下文窗口与零模型调用的交接模板）。如果压缩槽位
 * 被别的引擎持有，命令明确报错，绝不静默降级为有损摘要。
 *
 * 回执设计：成功回执以短首行开头（状态标记、新窗口号、归档量），一行 GUI
 * 截断也藏不住关键数字；首个换行之后的正文让派发 UI 把全文渲染为可展开卡片。
 * @module dsh-longscroll/command
 */
import { ManualCompactionError } from '@deepseek-ai/dsh-compaction'
import { deriveNotesFreshness } from './rollover.js'
import { sessionEvents } from './history.js'
import { renderHudStats, renderHudStatus, renderHudWhy } from './hud.js'

export const USAGE = '用法：/longscroll [status|why|stats|notes|help]（不带参数时立即换窗）'

/** 解析命令参数为换窗或只读诊断子命令。未知参数返回 error。 */
export function parseLongscrollInput(rawInput) {
  const raw = typeof rawInput === 'string' ? rawInput.trim() : ''
  if (raw === '')
    return { action: 'rollover' }
  const parts = raw.split(/\s+/)
  const head = parts[0].toLowerCase()
  const aliases = { '?': 'help', '-h': 'help', '--help': 'help' }
  const action = aliases[head] ?? head
  if (!['status', 'why', 'stats', 'notes', 'help'].includes(action))
    return { action: 'error' }
  if (parts.length > 1)
    return { action: 'error' }
  return { action }
}

/** 只读诊断子命令：任何探针失败都转成 ❌ 回执，不执行换窗。 */
async function runDiagnostic(action, deps, invocation) {
  if (action === 'help')
    return { kind: 'success', text: USAGE }
  try {
    if (action === 'notes') {
      if (typeof deps.getNotesDisplay !== 'function')
        return { kind: 'error', text: '❌ 无法读取笔记：当前宿主未提供笔记诊断入口。' }
      const display = await deps.getNotesDisplay(invocation.agent)
      return { kind: 'success', text: String(display?.text ?? '(notes unavailable)') }
    }
    if (typeof deps.getHudView !== 'function')
      return { kind: 'error', text: '❌ 无法读取长卷状态：诊断视图不可用（请确认长卷已加载且 engine 可用）。' }
    const view = await deps.getHudView(invocation.agent)
    if (view === null || view === undefined)
      return { kind: 'error', text: '❌ 无法读取长卷状态：预算测量失败（检查模型 contextWindow 配置或会话日志）。' }
    if (action === 'status')
      return { kind: 'success', text: renderHudStatus(view) }
    if (action === 'why')
      return { kind: 'success', text: renderHudWhy(view) }
    const summary = typeof deps.getHistorySummary === 'function' ? await deps.getHistorySummary(invocation.agent) : {}
    return { kind: 'success', text: renderHudStats({ view, ...(summary ?? {}) }) }
  } catch (error) {
    return { kind: 'error', text: `❌ 读取长卷诊断失败：${error instanceof Error ? error.message : String(error)}` }
  }
}

/** 把可预期的能力失败转成简洁的人读结果。 */
export function expectedFailure(error) {
  switch (error.code) {
    case 'busy': return { kind: 'error', text: '❌ 未执行换窗：智能体正忙（任务运行中）。等当前任务结束或停止后重试。' }
    case 'cancelled': return { kind: 'error', text: '❌ 换窗已取消。' }
    case 'changed': return { kind: 'error', text: '❌ 未执行换窗：待压缩的历史在替换前发生了变化。对话未被改动；本次尝试已记入会话日志。' }
    case 'summary': {
      // 本引擎唯一的摘要阶段失败是大小不变量：固定交接检查点必须严格小于被
      // shadow 的内容，所以刚换过窗（新内容太少）会在这里拒绝。直接暴露该
      // 原因而不是泛化措辞——数字来自引擎自己的诊断（cause.message）。
      const cause = error.cause
      const match = typeof cause?.message === 'string'
        ? /not smaller than the shadowed content \((\d+) estimated framed tokens >= (\d+)\)/.exec(cause.message)
        : null
      if (match !== null) {
        return {
          kind: 'error',
          text: `❌ 未执行换窗：当前窗口内容太少（交接检查点约 ${formatTokens(Number(match[1]))} tok，待归档仅 ${formatTokens(Number(match[2]))} tok）。多发几条消息后再换窗；对话未被改动。`,
        }
      }
      return { kind: 'error', text: '❌ 未执行换窗：无法生成交接检查点。对话未被改动；本次尝试已记入会话日志。' }
    }
    case 'commit': return { kind: 'error', text: '❌ 换窗未干净完成：部分会话历史可能已变化。请先检查当前会话状态再重试。' }
    case 'persistence': return { kind: 'error', text: '❌ 换窗已完成，但会话保存失败。' }
    default: return { kind: 'error', text: `❌ 换窗失败：${String(error.message ?? error)}` }
  }
}

function formatTokens(n) {
  try {
    return n.toLocaleString('en-US')
  } catch {
    return String(n)
  }
}

/** 从零模型交接模板（"Context window #N opened."）解析新窗口号。 */
function openedWindowNo(result) {
  for (const block of result.summary ?? []) {
    const text = block?.text
    if (typeof text !== 'string')
      continue
    const match = /Context window #(\d+) opened/.exec(text)
    if (match)
      return match[1]
  }
  return null
}

/** 剩余预算探针的异步半段（提交前）；任何闪失都丢掉这一行。 */
async function prepareRemainingLine(deps, agent) {
  if (!deps.prepareRemaining)
    return null
  try {
    const read = await deps.prepareRemaining(agent)
    return read === null ? null : () => remainingLine(read)
  } catch {
    return null
  }
}

/** 换窗后同步读取的「剩余预算」行；任何闪失只是丢掉这一行。 */
function remainingLine(read) {
  try {
    const budget = read()
    if (!budget || !(budget.contextWindow > 0))
      return null
    const pct = Math.round((budget.remaining / budget.contextWindow) * 100)
    return `当前剩余预算：约 ${pct}%（${formatTokens(budget.remaining)} / ${formatTokens(budget.contextWindow)} tok）。`
  } catch {
    return null
  }
}

/**
 * 已提交换窗的人读回执。首行短小并带齐所有关键数字（状态标记、新窗口号、
 * 归档量），一行 GUI 截断也藏不住；派发 UI 可展开卡片看全文。
 */
function successReceipt(result, remaining, notesAdvisory, staleAdvisory) {
  const windowNo = openedWindowNo(result)
  const head = `✅ 换窗完成：${windowNo ? `新窗口 #${windowNo}` : '新窗口已就绪'} · 归档 ${result.shadowedSeqs.length} 条 (~${formatTokens(result.shadowedTokenCount)} tok)`
  const body = [
    '旧窗口已 100% 机械归档（零模型调用、零摘要损耗）；细节用 ctx_history 逐字召回，工作笔记（若有）在 ctx_notes。',
    notesAdvisory,
    staleAdvisory,
    remaining,
  ].filter((line) => line !== null)
  return [head, ...body].join('\n')
}

/** 建议性「没写过笔记」行（提交前）；探针缺失、缺会话 id 或任何闪失都丢行。 */
async function missingNotesLine(deps, agent) {
  if (!deps.hasNotes)
    return null
  try {
    const sessionId = agent?.session?.id
    if (typeof sessionId !== 'string')
      return null
    if (await deps.hasNotes(sessionId))
      return null
    return '⚠️ 本会话至今未写过 ctx_notes：新窗口的交接锚点已按「ctx_history 召回」模式生成；重要任务建议换窗前先写笔记（关键结论若已落盘到项目记忆/STATE，新窗口可直接引用，无需重做）。'
  } catch {
    return null
  }
}

/**
 * 建议性「笔记过时」行（提交前：针对即将被归档的窗口测量，在检查点落地之前）
 * ——这是锚点里 ⚠️ 的回执侧镜像。只作建议：任何探针闪失都丢行。
 */
async function staleNotesLine(deps, agent) {
  if (!deps.lastNoteWrittenAt)
    return null
  try {
    const sessionId = agent?.session?.id
    if (typeof sessionId !== 'string')
      return null
    const events = sessionEvents(agent.session)
    const lastNoteAtMs = await deps.lastNoteWrittenAt(sessionId)
    const freshness = deriveNotesFreshness(events, lastNoteAtMs)
    if (!freshness.stale)
      return null
    const stamp = new Date(lastNoteAtMs ?? 0).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
    return `⚠️ 交接笔记滞后：最后一段笔记写于 ${stamp}，其后本窗口仍有 ${freshness.eventsAfter} 条活动事件；新窗口续接请先以 ctx_history 核对最新进度，勿直接信任笔记。`
  } catch {
    return null
  }
}

/** 执行一次不接受参数的换窗请求（永远是一次窗口切换）。 */
export async function executeLongscroll(deps, invocation) {
  const parsed = parseLongscrollInput(invocation.rawInput)
  if (parsed.action === 'error')
    return { kind: 'error', text: USAGE }
  if (parsed.action !== 'rollover')
    return runDiagnostic(parsed.action, deps, invocation)
  if (!deps.engine) {
    return { kind: 'error', text: `❌ 未执行换窗：压缩槽位由 ${deps.slotHolder ?? '其它压缩引擎'} 持有，无损换窗不可用。释放槽位的方法见 README。` }
  }
  // 历史事故（"This operation was aborted" 出现在已提交换窗上）：建议性探针原本
  // 在 compactNow 之后 await，留下 ~110ms 窗口让宿主的命令信号把已提交换窗的
  // 回执换成错误。现在每个异步探针都在换窗之前跑完；compactNow 之后同步组装
  // 回执并在同一个 tick 返回。
  const [readRemaining, notesAdvisory, staleAdvisory] = await Promise.all([
    prepareRemainingLine(deps, invocation.agent),
    missingNotesLine(deps, invocation.agent),
    staleNotesLine(deps, invocation.agent),
  ])
  try {
    const result = await deps.engine.compactNow(invocation.agent, invocation.signal, invocation.commandId)
    if (result === null)
      return { kind: 'error', text: '❌ 未执行换窗：当前对话还没有可归档的历史。' }
    return {
      kind: 'success',
      text: successReceipt(result, readRemaining?.() ?? null, notesAdvisory, staleAdvisory),
      sourceEventSeq: result.summarySeq,
    }
  } catch (error) {
    if (invocation.signal.aborted)
      return { kind: 'error', text: '❌ 换窗已取消。' }
    if (error instanceof ManualCompactionError && error.code === 'busy' && typeof deps.queueOnBusy === 'function') {
      // 忙碌时不丢请求：排进本会话的队列，等本会话空闲后由队列执行一次
      // 同样的零模型 compactNow；初回执立刻返回，用户不用稍后再记着敲一次。
      let accepted = false
      try {
        accepted = deps.queueOnBusy(invocation.agent) === true
      } catch (queueError) {
        deps.logger.warn(`dsh-longscroll: command queueing failed (${queueError instanceof Error ? queueError.message : String(queueError)})`)
      }
      if (accepted)
        return { kind: 'success', text: `⏳ ${deps.queueNote ?? '已排队：当前任务还在运行，等本会话空闲后会自动换窗。'}` }
    }
    if (error instanceof ManualCompactionError)
      return expectedFailure(error)
    // 预期之外的引擎/宿主失败（比如损坏流上的 token-meter 重放抛错）曾经以
    // 宿主的原始错误提示逃逸，还带着插件名。现在失配即报错，但在本插件自己
    // 的回执上：原样点名底层错误，栈留给会话日志。
    const message = error instanceof Error ? error.message : String(error)
    deps.logger.warn(`dsh-longscroll: command failed (${message})`)
    return { kind: 'error', text: `❌ 换窗失败：${message}。对话未被改动；详情见会话日志。` }
  }
}

/** 为每个已组合的人读命令适配器注册 /longscroll。 */
export function registerLongscrollCommand(ctx, deps) {
  const active = new Set()
  const queuedAgents = new WeakMap()
  const queueGates = new Set()
  let disposed = false
  const delay = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

  /**
   * 把一个忙碌时的 /longscroll 请求登记到本会话。同一会话只排一条；
   * 等 agent.whenIdle() 后执行；若在等待期间插件被卸载则放弃。
   */
  const queueOnBusy = (agent) => {
    if (disposed || agent === undefined || agent === null)
      return false
    const session = agent.session
    if (session === undefined || session === null)
      return false
    if (queuedAgents.has(session))
      return true
    if (!deps.engine || typeof deps.engine.compactNow !== 'function')
      return false
    const gate = { controller: new AbortController() }
    queuedAgents.set(session, gate)
    queueGates.add(gate)
    const run = async () => {
      try {
        for (let attempt = 0; attempt < 4; attempt++) {
          if (disposed)
            return
          try {
            if (typeof agent.whenIdle === 'function')
              await agent.whenIdle()
          } catch { /* fall through to the status/delay check */ }
          if (disposed)
            return
          if (agent.status !== undefined && agent.status !== 'idle') {
            await delay(250)
            continue
          }
          try {
            const result = await deps.engine.compactNow(agent, gate.controller.signal, undefined)
            if (result === null)
              deps.logger.info('dsh-longscroll: queued /longscroll found nothing to archive')
            else
              deps.logger.info('dsh-longscroll: queued /longscroll completed after the session became idle')
            return
          } catch (error) {
            if (error instanceof ManualCompactionError && error.code === 'busy') {
              await delay(250)
              continue
            }
            if (error instanceof ManualCompactionError && error.code === 'cancelled')
              return
            deps.logger.warn(`dsh-longscroll: queued /longscroll failed: ${error instanceof Error ? error.message : String(error)}`)
            return
          }
        }
        deps.logger.warn('dsh-longscroll: queued /longscroll gave up — the session did not become idle in time')
      } catch (error) {
        deps.logger.warn(`dsh-longscroll: queued /longscroll crashed: ${error instanceof Error ? error.message : String(error)}`)
      } finally {
        queuedAgents.delete(session)
        queueGates.delete(gate)
      }
    }
    void run()
    return true
  }

  const handler = (invocation) => {
    const operation = executeLongscroll({ ...deps, queueOnBusy }, invocation)
    active.add(operation)
    const retire = () => {
      active.delete(operation)
    }
    operation.then(retire, retire)
    return operation
  }
  ctx.effect(function* () {
    yield async () => {
      disposed = true
      for (const gate of queueGates)
        gate.controller.abort()
      queueGates.clear()
      await Promise.allSettled(active)
    }
    yield ctx.commands.register({
      name: 'longscroll',
      description: '无缝换窗（不带参数）与只读诊断 status/why/stats/notes；100% lossless window switch plus read-only diagnostics',
      input: { hint: 'status | why | stats | notes | help（留空并再次回车执行换窗）' },
      handler,
    })
  }, 'dsh-longscroll: command lifecycle')
}
