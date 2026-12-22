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
export function pickWindowOverride(provider, model, overrides) {
  if (overrides === null || typeof overrides !== 'object' || Array.isArray(overrides))
    return undefined
  const routeKey = typeof provider === 'string' && provider !== '' && typeof model === 'string' && model !== ''
    ? `${provider}/${model}`
    : undefined
  const candidates = [routeKey === undefined ? undefined : overrides[routeKey], provider === undefined ? undefined : overrides[provider], overrides.default]
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 1024)
      return Math.floor(value)
  }
  return undefined
}

function resolveWindowInfo({ provider, model, sessionId, info, options }) {
  const declaredRaw = info?.context?.contextWindow
  const declaredWindow = typeof declaredRaw === 'number' && Number.isFinite(declaredRaw) && declaredRaw > 0 ? declaredRaw : null
  let sessionWindow
  try {
    if (typeof options?.sessionWindowFor === 'function')
      sessionWindow = options.sessionWindowFor(provider, model, sessionId)
  } catch {
    sessionWindow = undefined
  }
  if (!(typeof sessionWindow === 'number' && Number.isFinite(sessionWindow) && sessionWindow >= 1024))
    sessionWindow = undefined
  const override = pickWindowOverride(provider, model, options?.windowOverrides)
  let contextWindow
  let windowSource
  if (sessionWindow !== undefined) {
    contextWindow = Math.floor(sessionWindow)
    windowSource = 'calibrated'
  } else if (override !== undefined) {
    contextWindow = override
    windowSource = 'override'
  } else if (declaredWindow !== null) {
    contextWindow = declaredWindow
    windowSource = 'host'
  } else {
    throw new Error(`dsh-longscroll: no context window configured for model ${provider}/${model} — declare contextWindow on that adapter model, or set windowTokens (${provider}/${model}, ${provider}, or default) in Settings → LongScroll`)
  }
  return { contextWindow, declaredWindow, windowSource }
}

/** 按已路由模型的窗口测量当前压力（支持 windowTokens 覆盖与会话内实测校准）。 */
export async function measureBudget(ctx, agent, signal, options = {}) {
  const measurement = ctx.tokenMeter.measure(agent.session)
  const target = resolveModelTarget(agent)
  const info = await ctx.llm.resolveModelInfo(target.provider, target.model, signal)
  const resolved = resolveWindowInfo({
    provider: target.provider,
    model: target.model,
    sessionId: agent.session?.id,
    info,
    options,
  })
  const { contextWindow, declaredWindow, windowSource } = resolved
  const completionReserve = resolveCompletionReserve(agent, info.defaultMaxTokens ?? 0)
  return {
    totalTokens: measurement.totalTokens,
    contextWindow,
    declaredWindow,
    windowSource,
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
export async function prepareBudget(ctx, agent, signal, options = {}) {
  const target = resolveModelTarget(agent)
  const info = await ctx.llm.resolveModelInfo(target.provider, target.model, signal)
  const { contextWindow, declaredWindow, windowSource } = resolveWindowInfo({
    provider: target.provider,
    model: target.model,
    sessionId: agent.session?.id,
    info,
    options,
  })
  const completionReserve = resolveCompletionReserve(agent, info.defaultMaxTokens ?? 0)
  return () => {
    const measurement = ctx.tokenMeter.measure(agent.session)
    return {
      totalTokens: measurement.totalTokens,
      contextWindow,
      declaredWindow,
      windowSource,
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
