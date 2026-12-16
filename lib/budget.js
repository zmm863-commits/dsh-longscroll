/**
 * get_context_remaining：暴露当前会话实时的上下文窗口预算。
 * @module dsh-longscroll/budget
 */
/** 取 best-effort 的已路由模型目标；取不到时点名 agent 报错。 */
export function resolveModelTarget(agent) {
  const header = agent.session.requestHeader?.()?.config
  // 最近一次请求头记录的是「实际服务这段对话的模型」：模型选择器每次请求都会
  // 重写 header，而 agent.options 只是创建时的种子。优先 header 才能看见会话中途
  // 切模型（比如 deepseek → azure）后的真实窗口与输出预留。
  const provider = header?.provider ?? agent.options?.provider
  const model = header?.model ?? agent.options?.model
  if (!provider || !model) {
    throw new Error(`dsh-longscroll: cannot resolve the routed model for session ${agent.session.id} (no agent options and no request header)`)
  }
  return { provider, model }
}

/** 宿主为每次请求预留的 completion 额度（max_tokens），best effort。 */
export function resolveCompletionReserve(agent, defaultMaxTokens = 0) {
  // 同样 header 优先：header 是上一次请求真正携带的预留值，agent.options 是
  // 创建时的值。切换模型会改变预留（azure 128k vs deepseek 384k），用旧值会
  // 在可用墙的估算上偏差数倍。
  const header = agent.session.requestHeader?.()?.config
  const fromHeader = header?.maxTokens
  if (typeof fromHeader === 'number' && Number.isFinite(fromHeader) && fromHeader > 0)
    return fromHeader
  const fromOptions = agent.options?.maxTokens
  if (typeof fromOptions === 'number' && Number.isFinite(fromOptions) && fromOptions > 0)
    return fromOptions
  // 新窗口的第一份请求头在 pre-step 组装之后才落盘，此时只能退回 adapter 的
  // 每模型默认值；返回 0 会让阈值停在纯比例线上，可能高于 provider 的可用墙。
  if (typeof defaultMaxTokens === 'number' && Number.isFinite(defaultMaxTokens) && defaultMaxTokens > 0)
    return defaultMaxTokens
  return 0
}

/** 按已路由模型的窗口测量当前压力。 */
export async function measureBudget(ctx, agent, signal) {
  const measurement = ctx.tokenMeter.measure(agent.session)
  const target = resolveModelTarget(agent)
  const info = await ctx.llm.resolveModelInfo(target.provider, target.model, signal)
  const contextWindow = info.context?.contextWindow
  if (typeof contextWindow !== 'number' || contextWindow <= 0) {
    throw new Error(`dsh-longscroll: no context window configured for model ${target.provider}/${target.model}; set contextWindow on that adapter model`)
  }
  const completionReserve = resolveCompletionReserve(agent, info.defaultMaxTokens ?? 0)
  return {
    totalTokens: measurement.totalTokens,
    contextWindow,
    remaining: contextWindow - measurement.totalTokens,
    baselineKind: measurement.baseline.kind,
    provider: target.provider,
    model: target.model,
    completionReserve,
    usableWindow: Math.max(1, contextWindow - completionReserve),
  }
}

/**
 * 现在解析模型窗口，并交回一个同步的 meter 读取闭包（/longscroll 回执在
 * 换窗提交后无需 await 即可读「换窗后剩余预算」）。窗口未知时与
 * measureBudget 同样抛错。
 */
export async function prepareBudget(ctx, agent, signal) {
  const target = resolveModelTarget(agent)
  const info = await ctx.llm.resolveModelInfo(target.provider, target.model, signal)
  const contextWindow = info.context?.contextWindow
  if (typeof contextWindow !== 'number' || contextWindow <= 0) {
    throw new Error(`dsh-longscroll: no context window configured for model ${target.provider}/${target.model}; set contextWindow on that adapter model`)
  }
  const completionReserve = resolveCompletionReserve(agent, info.defaultMaxTokens ?? 0)
  return () => {
    const measurement = ctx.tokenMeter.measure(agent.session)
    return {
      totalTokens: measurement.totalTokens,
      contextWindow,
      remaining: contextWindow - measurement.totalTokens,
      baselineKind: measurement.baseline.kind,
      provider: target.provider,
      model: target.model,
      completionReserve,
      usableWindow: Math.max(1, contextWindow - completionReserve),
    }
  }
}

/** 会话进入换窗前 grace 带时的收尾建议。 */
export function wrapUpAdvice(remaining, fallbackBufferTokens) {
  if (remaining > fallbackBufferTokens)
    return null
  return 'Context is low. Write your handoff state with ctx_notes (goal, decisions, next steps, where details live) before the automatic rollover; cross-session constraints can be persisted by the user via the landfill-project workflow.'
}
