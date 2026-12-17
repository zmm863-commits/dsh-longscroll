/**
 * 输出预算截断自愈（零输出 + 部分截断同轮续写）。
 *
 * reasoning 模型在 completion 预算被夹到几乎为 0 时只吐 reasoning token 并以
 * finish_reason=length 停止：回合以 max-tokens 结束，**没有任何可见输出**——
 * 无正文、无工具调用。宿主会因这个原因解除 goal 且不重试，会话就此停摆，
 * 直到人来敲「继续」。
 *
 * 策略（一条规则、两条路径、一个上限）：
 *   - 触发：turn/end === max-tokens 且最后一条 assistant 消息既无正文也无工具调用。
 *     其它情况全部保持宿主原有策略。
 *   - 测量已越过可用墙（未知也算）时：先零模型无损换窗，再续跑。
 *   - 续跑：有 active 且被解除的 goal 时走 goals.resume()，否则注入一条续跑消息——
 *     永不同时走两条。
 *   - 同一会话连续自愈达到 maxConsecutiveRecoveries 即放弃；完成回合或真实
 *     用户消息重置计数。
 *   - 可选的「截断续写」（continueOnTruncation）：max-tokens 且有可见输出时，
 *     在 agent/turn-stopping 用 agent.steer() 让同一轮继续；有单轮上限、空转
 *     守卫、尊重中止与排队输入；零输出现有路径保持不变。
 * @module dsh-longscroll/continue
 */
import { createUserMessage } from '@deepseek-ai/dsh-llm'

/** 续跑消息的生产者自有 source kind（不能是字面量 "plugin"）。 */
export const CONTINUATION_SOURCE_KIND = 'plugin:dsh-longscroll'

function asRecord(value) {
  return typeof value === 'object' && value !== null ? value : null
}

/** 按 assistant 消息实际携带的块类型归类。 */
export function summarizeAssistantContent(content) {
  const blocks = Array.isArray(content) ? content : []
  let hasText = false
  let hasToolCall = false
  for (const block of blocks) {
    const record = asRecord(block)
    if (record === null)
      continue
    if (record.type === 'text') {
      const text = typeof record.text === 'string' ? record.text : ''
      if (text.trim() !== '')
        hasText = true
    } else if (record.type === 'tool-call') {
      hasToolCall = true
    }
  }
  return { hasText, hasToolCall }
}

/**
 * 唯一的触发条件：输出预算停止且没有任何可见输出。max-tokens 但产出了正文
 * 或工具调用的回合属于「没做完的工作」，完全交给宿主既有策略。
 */
export function isDegenerateTurnEnd(event, lastAssistant) {
  if (event.type !== 'turn/end')
    return false
  const data = asRecord(event.data)
  const reason = asRecord(data?.reason)
  if (reason?.kind !== 'max-tokens')
    return false
  if (lastAssistant === null)
    return false
  return !lastAssistant.hasText && !lastAssistant.hasToolCall
}

/** 走消息路径时注入的续跑提示。 */
export function recoveryPrompt(options = {}) {
  const switched = typeof options.rollover === 'number' && options.rollover > 0 ? `，已机械换窗 #${options.rollover}` : ''
  return `[长卷 续跑] 上一轮在输出上限处结束且没有产生可见输出（输出预算被夹到几乎为 0）${switched}。直接继续当前任务：结论先写进正文，不要重复前面的推理；需要停下来时明确说明。`
}

/** 同轮截断续写注入的提示。 */
export function truncationPrompt(options = {}) {
  const attempt = typeof options.attempt === 'number' && options.attempt > 0 ? options.attempt : 1
  const max = typeof options.max === 'number' && options.max > 0 ? options.max : attempt
  return `[长卷 续写] 上一轮在输出上限处被截断，还有后续内容没写完（同轮续写 ${attempt}/${max}）。请从断点继续当前任务，不要重复已写内容；需要时先说结论，再补细节。`
}

/** 构造续跑消息（生产者自有 source，会话格式 v4 才接受）。 */
export function buildContinuationMessage(prompt) {
  return createUserMessage({
    content: [{ type: 'text', text: prompt }],
    source: { kind: CONTINUATION_SOURCE_KIND, form: 'continuation' },
  })
}

function emptyState() {
  return {
    lastAssistant: null,
    streak: 0,
    lastHandledTurn: null,
    human: false,
    gaveUp: false,
    lastAction: null,
    lastRecoverAt: null,
    // 截断续写（同轮）状态：每个 turn 独立计数，回退/完成时清空。
    lastFinishKind: null,
    truncTurn: null,
    truncAttempts: 0,
    truncIdle: 0,
    truncAfterSteer: false,
    truncFrames: 0,
    truncGaveUp: false,
  }
}

/** 连续多少次「续写后没有新的流式产出」就停手。 */
export const TRUNCATION_IDLE_LIMIT = 2

/** 有界的逐会话状态表（每个活跃会话一条；最旧的丢弃）。 */
const MAX_TRACKED_SESSIONS = 32

export class ContinuationWatch {
  deps
  states = new Map()
  /** 正在进行的自愈（可经 drain 等待，比如卸载/测试前）。 */
  inFlight = null

  constructor(deps) {
    this.deps = deps
  }

  /** 某会话的当前状态（测试/可观测性只读视图）。 */
  inspect(sessionId) {
    return this.states.get(sessionId)
  }

  stateOf(sessionId) {
    let state = this.states.get(sessionId)
    if (state === undefined) {
      if (this.states.size >= MAX_TRACKED_SESSIONS) {
        const oldest = this.states.keys().next()
        if (!oldest.done)
          this.states.delete(oldest.value)
      }
      state = emptyState()
      this.states.set(sessionId, state)
    }
    return state
  }

  /**
   * 喂入一个会话事件。按契约保持同步：宿主发布会话事件不 await 监听器，
   * 自愈在后台启动，慢测量绝不阻塞事件循环。
   */
  observe(session, event) {
    if (typeof session?.id !== 'string' || event === null || typeof event.type !== 'string')
      return
    const state = this.stateOf(session.id)
    const data = asRecord(event.data)
    switch (event.type) {
      case 'turn/start':
        state.lastAssistant = null
        state.lastFinishKind = null
        state.truncTurn = typeof data?.turn === 'number' ? data.turn : null
        state.truncAttempts = 0
        state.truncIdle = 0
        state.truncAfterSteer = false
        state.truncFrames = 0
        state.truncGaveUp = false
        return
      case 'assistant/message': {
        const message = asRecord(data?.message)
        const content = message?.content ?? data?.content
        state.lastAssistant = summarizeAssistantContent(content)
        return
      }
      case 'user/message': {
        const source = asRecord((asRecord(data?.message)?.source) ?? data?.source)
        if (source?.kind === 'user') {
          state.human = true
          state.streak = 0
          state.gaveUp = false
        }
        return
      }
      case 'turn/end': {
        const reason = asRecord(data?.reason)
        if (reason?.kind === 'completed') {
          state.streak = 0
          state.gaveUp = false
          state.lastAssistant = null
          state.truncAfterSteer = false
          state.truncFrames = 0
          state.truncGaveUp = false
          return
        }
        if (!isDegenerateTurnEnd(event, state.lastAssistant))
          return
        if (this.deps.autoContinue === false)
          return
        const turn = typeof data?.turn === 'number' ? data.turn : null
        if (turn !== null && state.lastHandledTurn === turn)
          return
        if (turn !== null)
          state.lastHandledTurn = turn
        if (state.gaveUp)
          return
        if (!state.human) {
          this.deps.logger.info(`dsh-longscroll: degenerate turn in ${session.id} ignored — no human message in this session (subagent/automation)`)
          return
        }
        if (state.streak >= this.deps.maxConsecutiveRecoveries) {
          state.gaveUp = true
          this.giveUp(session.id, `${state.streak} consecutive recoveries did not produce visible output`)
          return
        }
        state.streak += 1
        state.lastRecoverAt = new Date().toISOString()
        const task = this.recover(session.id, state).catch((error) => {
          this.deps.logger.warn(`dsh-longscroll: continuation recovery failed for ${session.id}: ${error instanceof Error ? error.message : String(error)}`)
        })
        this.inFlight = task
        void task
        return
      }
      default:
        return
    }
  }

  /** 等待进行中的自愈（测试、优雅卸载）。 */
  async drain() {
    const current = this.inFlight
    if (current !== null)
      await current
  }

  /**
   * 喂入 agent/assistant-stream 帧。只记录终止原因与该次尝试是否产生过
   * 非 finish 的流式 chunk（空转守卫）；不保存内容、不发任何模型请求。
   */
  observeStreamFrame(agent, frame) {
    const sessionId = agent?.session?.id
    if (typeof sessionId !== 'string' || frame === null || typeof frame !== 'object')
      return
    const state = this.stateOf(sessionId)
    if (frame.type === 'start') {
      state.lastFinishKind = null
      return
    }
    if (frame.type !== 'chunk')
      return
    const chunk = asRecord(frame.chunk)
    if (chunk === null)
      return
    if (chunk.type === 'finish') {
      const reason = asRecord(chunk.reason)
      state.lastFinishKind = typeof reason?.kind === 'string' ? reason.kind : null
      return
    }
    if (state.truncAfterSteer)
      state.truncFrames += 1
  }

  /**
   * agent/turn-stopping：在宿主真正关闭一个 max-tokens 回合之前，决定是否
   * steer 一条同轮续写。返回 'steered' | 'skipped' | 'gave-up'（测试可观测）。
   *
   * 只在再没有别的东西让这轮继续时动手：已有 next-step steering、用户排队
   * 消息、用户中止、零输出回合（交给既有 after-turn 自愈）、子代理/自动化
   * 会话、或本轮次数/空转达到上限时都不接管。
   */
  onTurnStopping(payload) {
    if (this.deps.continueOnTruncation !== true)
      return 'skipped'
    const agent = payload?.agent
    const sessionId = agent?.session?.id
    if (typeof sessionId !== 'string')
      return 'skipped'
    const state = this.stateOf(sessionId)
    const turn = typeof payload?.turn === 'number' ? payload.turn : null
    if (turn !== null && state.truncTurn !== null && state.truncTurn !== turn) {
      state.truncTurn = turn
      state.truncAttempts = 0
      state.truncIdle = 0
      state.truncAfterSteer = false
      state.truncFrames = 0
      state.truncGaveUp = false
    } else if (turn !== null && state.truncTurn === null) {
      state.truncTurn = turn
    }
    if (state.truncGaveUp)
      return 'gave-up'
    if (payload?.signal?.aborted === true)
      return 'skipped'
    if (!state.human)
      return 'skipped'
    if (state.lastFinishKind !== 'max-tokens')
      return 'skipped'
    // 零输出回合不走这里：它在 turn/end 之后由既有自愈路径先零模型换窗再续跑。
    if (state.lastAssistant === null)
      return 'skipped'
    if (!state.lastAssistant.hasText && !state.lastAssistant.hasToolCall)
      return 'skipped'
    // 另一个 listener 已经 steer，或用户已有排队消息：让宿主/人的决定优先。
    if ((agent.inbox?.nextStep?.length ?? 0) > 0 || (agent.inbox?.nextTurn?.length ?? 0) > 0)
      return 'skipped'
    // 上一次 steer 若没有产生任何非 finish 的流式 chunk，记一次空转。
    if (state.truncAfterSteer) {
      if (state.truncFrames === 0)
        state.truncIdle += 1
      else
        state.truncIdle = 0
      state.truncAfterSteer = false
      state.truncFrames = 0
      if (state.truncIdle >= TRUNCATION_IDLE_LIMIT) {
        state.truncGaveUp = true
        this.deps.logger.warn(`dsh-longscroll: truncated continuation stopped for ${sessionId} — no stream progress for ${TRUNCATION_IDLE_LIMIT} consecutive attempts (turn ${turn ?? '?'})`)
        try {
          this.deps.onTruncatedGaveUp?.({ sessionId, reason: `no stream progress for ${TRUNCATION_IDLE_LIMIT} consecutive attempts` })
        } catch { /* observability must never break the continuation */ }
        return 'gave-up'
      }
    }
    const max = Number.isInteger(this.deps.maxTruncatedContinues) ? this.deps.maxTruncatedContinues : 2
    if (max <= 0 || state.truncAttempts >= max) {
      state.truncGaveUp = true
      return 'gave-up'
    }
    if (typeof agent.steer !== 'function') {
      state.truncGaveUp = true
      this.deps.logger.warn(`dsh-longscroll: truncated continuation gave up for ${sessionId} — agent has no steer()`)
      return 'gave-up'
    }
    try {
      agent.steer(buildContinuationMessage(truncationPrompt({ attempt: state.truncAttempts + 1, max })))
    } catch (error) {
      state.truncGaveUp = true
      this.deps.logger.warn(`dsh-longscroll: truncated continuation steer failed for ${sessionId}: ${error instanceof Error ? error.message : String(error)}`)
      return 'gave-up'
    }
    state.truncAttempts += 1
    state.truncAfterSteer = true
    state.truncFrames = 0
    state.lastAction = `truncated-continue:${state.truncAttempts}/${max}`
    state.lastRecoverAt = new Date().toISOString()
    this.deps.logger.info(`dsh-longscroll: truncated continuation steered for ${sessionId} (turn ${turn ?? '?'}, attempt ${state.truncAttempts}/${max})`)
    try {
      this.deps.onTruncatedContinue?.({ sessionId, turn, attempt: state.truncAttempts, max })
    } catch { /* observability must never break the continuation */ }
    return 'steered'
  }

  async recover(sessionId, state) {
    const agent = this.deps.agents.get(sessionId)
    if (agent === undefined || agent.session?.id !== sessionId)
      return
    // 绝不与活跃回合竞速：driver 在停泊前先发布 turn/end。
    try {
      if (agent.status !== 'idle' && typeof agent.whenIdle === 'function')
        await agent.whenIdle()
    } catch { /* best effort */ }
    if (agent.status !== undefined && agent.status !== 'idle') {
      this.record(sessionId, state, 'skipped', null, 'agent did not become idle')
      return
    }
    let rollover = null
    if (this.deps.rollover !== undefined) {
      try {
        const budget = this.deps.measure === undefined ? null : await this.deps.measure(agent)
        // 退化回合本身就是输出预算耗尽的证据，所以这一下换窗不能被「看起来
        // 还有余量」的测量否决。未知（null）也换：未知不是有余量的证据。
        // 半条可用带是「死在输出上限」与「窗口真的满了」无法区分时最保守的点。
        const exhausted = budget === null || budget.totalTokens >= budget.usableWindow * 0.5
        if (exhausted) {
          rollover = await this.deps.rollover(agent)
          this.deps.logger.info(`dsh-longscroll: mechanical window switch before continuing ${sessionId} (window #${rollover ?? 'unchanged'}${budget === null ? ', measurement unavailable' : `, measured ${budget.totalTokens}/${budget.usableWindow} usable`})`)
        }
      } catch (error) {
        this.deps.logger.warn(`dsh-longscroll: pre-continuation window switch failed for ${sessionId}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const goal = this.readGoal(agent)
    if (goal.kind === 'disarmed') {
      try {
        this.deps.goals?.()?.resume(agent, { id: goal.id, revision: goal.revision })
        this.record(sessionId, state, 'goal-resume', rollover)
        return
      } catch (error) {
        this.giveUp(sessionId, `goal resume rejected: ${error instanceof Error ? error.message : String(error)}`)
        state.gaveUp = true
        return
      }
    }
    if (goal.kind === 'armed') {
      // 宿主已经重新武装 goal 并在自己驱动下一轮。
      this.record(sessionId, state, 'goal-already-armed', rollover)
      return
    }
    if (goal.kind === 'paused') {
      // 人暂停/完成了 goal：那不是我们该重启的。
      this.record(sessionId, state, 'skipped', rollover, 'goal is paused or complete (human decision)')
      return
    }
    const queued = agent.inbox?.nextTurn?.length ?? 0
    if (queued > 0) {
      this.record(sessionId, state, 'skipped', rollover, `${queued} message(s) already queued`)
      return
    }
    if (typeof agent.followup !== 'function') {
      this.giveUp(sessionId, 'agent has no followup() to continue through')
      state.gaveUp = true
      return
    }
    const message = buildContinuationMessage(recoveryPrompt({ rollover }))
    agent.followup(message)
    if (this.deps.flush !== undefined) {
      try {
        await this.deps.flush(agent)
      } catch { /* durability is best effort; the message is already queued */ }
    }
    this.record(sessionId, state, 'message', rollover)
  }

  readGoal(agent) {
    let service
    try {
      service = this.deps.goals?.()
    } catch {
      service = undefined
    }
    if (service === undefined)
      return { kind: 'none' }
    let view
    try {
      view = service.get(agent)
    } catch {
      return { kind: 'none' }
    }
    if (view === undefined)
      return { kind: 'none' }
    if (view.phase !== 'active')
      return { kind: 'paused' }
    if (view.activation === 'armed')
      return { kind: 'armed' }
    return { kind: 'disarmed', id: view.id, revision: view.revision }
  }

  record(sessionId, state, action, rollover, reason) {
    state.lastAction = action
    state.lastRecoverAt = new Date().toISOString()
    this.deps.logger.info(`dsh-longscroll: continuation ${action} for ${sessionId}${rollover === null ? '' : ` after window #${rollover}`}${reason === undefined ? '' : ` (${reason})`}`)
    try {
      this.deps.onRecovered?.({ sessionId, action, rollover, ...(reason === undefined ? {} : { reason }) })
    } catch { /* observability must never break the recovery */ }
  }

  giveUp(sessionId, reason) {
    this.deps.logger.warn(`dsh-longscroll: continuation gave up for ${sessionId} — ${reason}`)
    try {
      this.deps.onGaveUp?.({ sessionId, reason })
    } catch { /* observability must never break the recovery */ }
  }
}
