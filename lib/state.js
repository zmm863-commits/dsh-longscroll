/**
 * 输入框换窗按钮的状态路由与逐会话账本。
 * @module dsh-longscroll/state
 */
import { SessionArchiveReader, eventText, sessionEvents } from './history.js'
import { handoffCheckpointWorstCaseText, tailKeepIndex } from './rollover.js'

/** 账本保留的会话数（最新在最后）。 */
export const SESSION_LEDGER_LIMIT = 8

/**
 * 把一个会话的测量并入有界账本。
 *
 * 状态文件过去只有一个全局 lastMeasure/lastSkip 槽位，谁最后写谁覆盖别人——
 * 2026-11-03 那个会话连续 40 次静默压力评估因此无法追回。新条目留在最后，
 * 最旧的丢弃。
 */
export function mergeSessionLedger(existing, sessionId, patch, limit = SESSION_LEDGER_LIMIT) {
  const next = { ...(existing ?? {}) }
  const previous = next[sessionId]
  // Undefined 字段不覆盖先前写下的值；部分补丁（只有拒绝、没有新测量）
  // 依然保持诚实。
  const merged = { ...previous, ...patch }
  delete next[sessionId]
  next[sessionId] = merged
  const keys = Object.keys(next)
  const overflow = keys.length - Math.max(1, limit)
  for (const key of keys.slice(0, Math.max(0, overflow)))
    delete next[key]
  return next
}

/**
 * 框起来的检查点 token 成本，只估算一次：检查点是一条 user 消息，带三个
 * 文本块（前导+开标签、本插件的固定交接模板、闭标签），由宿主 meter 计价，
 * 再加安全余量让探针偏向「不可点」——误点一次买来一张红色回执，误禁用
 * 一次零成本（命令仍然可用）。
 */
export function framedCheckpointTokenEstimate(estimateMessage, options = {}) {
  // 引擎可能框出的最长模板：无笔记措辞、较晚的窗口号、两条定向行都顶到
  // 硬上限——所以真实锚点（更短或缺行）永远计价不高于这个上界，探针保持
  // 偏向「不可点」。
  const template = handoffCheckpointWorstCaseText(options)
  const blocks = [
    { type: 'text', text: 'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context.\n\n<compacted-summary>' },
    { type: 'text', text: template },
    { type: 'text', text: '</compacted-summary>' },
  ]
  let base
  if (typeof estimateMessage === 'function') {
    try {
      base = estimateMessage({ role: 'user', content: blocks })
    } catch {
      base = Math.ceil(template.length / 4)
    }
  } else {
    base = Math.ceil(template.length / 4)
  }
  // 余量覆盖宿主框定漂移，并让比较严格偏向拒绝无用的点击。
  return base + 48
}

/**
 * 用「与引擎手动路径选择时同一个已计价表面」从持久事件流计算按钮可用性。
 * 手动路径选择 retain=0，区间永远比最新一个表面节点少一个
 * （selectCompactableRange 的 keepFromIdx 落在最后一个下标，再在
 * keepFromIdx-1 结束）——最新消息绝不被 shadow。点击有用的充要条件是该
 * 区间的 token 质量大于框起来的检查点估价（引擎在 >= 时拒绝）。测量为 null
 * （meter 不可用）时降级为旧的「有没有文本」启发式，fail-open。
 */
export function windowAvailability(events, pricedNodes, framedTemplateTokens = framedCheckpointTokenEstimate(), options = {}) {
  const windows = new SessionArchiveReader(events, 0).listWindows()
  const windowNo = windows.length + 1
  if (pricedNodes === null || pricedNodes.length === 0) {
    const archived = new Set(windows.flatMap((w) => w.shadowedSeqs))
    const live = events.filter((e) => !e.type.startsWith('compaction/') && !archived.has(e.seq))
    return { windowNo, archivable: live.some((e) => eventText(e) !== '') }
  }
  const bySeq = new Map(events.map((e) => [e.seq, e]))
  const headEvent = bySeq.get(pricedNodes[0].seq)
  const firstIdx = headEvent !== undefined && headEvent.type === 'system/message' ? 1 : 0
  // keepFromIdx 以最后一个下标为界；区间在 keepFromIdx-1 结束，因此系统头之后
  // 少于两个已计价节点意味着空区间 → 引擎返回 null（「无可归档历史」）。
  if (pricedNodes.length - 1 <= firstIdx)
    return { windowNo, archivable: false }
  const retainTokens = Number.isFinite(options?.retainRecentTokens) ? Math.max(0, Math.floor(options.retainRecentTokens)) : 0
  let tailKeep = pricedNodes.length - 1
  if (retainTokens > 0) {
    const tail = tailKeepIndex(pricedNodes, firstIdx, retainTokens)
    if (tail === null)
      return { windowNo, archivable: false }
    // 实际选点还会因工具配对平衡继续向前扩；探针保守再向前多保留一个节点。
    tailKeep = Math.max(firstIdx, tail - 1)
  }
  if (tailKeep <= firstIdx)
    return { windowNo, archivable: false }
  let shadowedRouteTokens = 0
  for (let index = firstIdx; index < tailKeep; index += 1)
    shadowedRouteTokens += pricedNodes[index].tokens
  return { windowNo, archivable: shadowedRouteTokens > framedTemplateTokens }
}

/** 唯一的路由路径；客户端同源获取。 */
export const STATE_ROUTE = '/dsh-longscroll/state'
/** 交接单只读路由：GET ?sessionId=...，不写盘、不调模型。 */
export const HANDOVER_ROUTE = '/dsh-longscroll/handoff'

/**
 * 提供 GET /dsh-longscroll/state?sessionId=...，返回 JSON：
 * { ok, engineMounted, windowNo, archivable, disabled? }。
 *
 * 仅在 profile 确实带 webServer 服务时注册（无头 profile 没有——客户端拿不到
 * 状态就 fail-open 到始终可点）。注册挂在 ctx.effect 上，插件卸载时路由随
 * fiber 一起删除（无热重载残留）。
 */
export function registerStateRoute(ctx, deps) {
  // web 服务器通过插件 inject 列表到达（与其它面板 API 同模式）——绑定的是
  // 已经在监听的根实例。曾试过 scope-chain get() 探针被拒：在这个 cordis 上
  // 它会强制实例化插件 scope 上的第二个 WebServer，初始化又会死在端口占用
  // 上，弄坏整个插件 fiber。
  let webServer
  try {
    webServer = ctx.webServer
  } catch {
    webServer = undefined
  }
  if (webServer === undefined || typeof webServer.register !== 'function') {
    deps.logger.info('dsh-longscroll: no webServer service in this profile — button state route skipped (button stays click-through)')
    return
  }
  const agents = ctx.agents
  const tokenMeter = ctx.tokenMeter
  const respond = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  const handler = async (req, res) => {
    if ((req.method ?? 'GET') !== 'GET') {
      respond(res, 405, { ok: false, reason: 'method-not-allowed' })
      return
    }
    if (deps.disabled) {
      respond(res, 200, { ok: true, engineMounted: false, slotHolder: null, disabled: true, windowNo: null, archivable: false })
      return
    }
    const url = new URL(req.url ?? '/', 'http://localhost')
    const sessionId = url.searchParams.get('sessionId') ?? ''
    if (sessionId === '') {
      respond(res, 400, { ok: false, reason: 'missing-sessionId' })
      return
    }
    if (!deps.engineMounted) {
      respond(res, 200, { ok: true, engineMounted: false, slotHolder: deps.slotHolder ?? null, windowNo: null, archivable: false })
      return
    }
    const agent = agents?.get(sessionId)
    if (agent === undefined) {
      // 未知/冷会话：fail open——客户端保持按钮可用，点击后由命令路径给出权威回执。
      respond(res, 200, { ok: false, reason: 'no-live-agent' })
      return
    }
    try {
      const events = sessionEvents(agent.session)
      let pricedNodes = null
      try {
        // 与引擎手动路径计价用的是同一个 meter 实例。
        pricedNodes = tokenMeter?.measure(agent.session)?.nodes ?? null
      } catch {
        pricedNodes = null
      }
      const framed = framedCheckpointTokenEstimate(tokenMeter?.estimateMessage?.bind(tokenMeter), {
        pinnedCount: deps.pinnedCount ?? 0,
        inlineNotes: deps.inlineNotes === true,
        maxNotesTokens: deps.maxNotesTokens,
        autoRecall: deps.autoRecall,
        autoRecallTopK: deps.autoRecallTopK,
        autoRecallMaxChars: deps.autoRecallMaxChars,
        autoSkeletonNotes: deps.autoSkeletonNotes,
      })
      const { windowNo, archivable } = windowAvailability(events, pricedNodes, framed, { retainRecentTokens: deps.retainRecentTokens })
      // HUD 数据：可选、失败即省略（客户端隐藏水位条），绝不弄坏按钮可用性。
      let hud = null
      if (typeof deps.getHud === 'function') {
        try {
          hud = await deps.getHud(sessionId, agent, { windowNo, archivable })
        } catch {
          hud = null
        }
      }
      respond(res, 200, { ok: true, engineMounted: true, windowNo, archivable, ...(hud ? { hud } : {}) })
    } catch (error) {
      respond(res, 200, { ok: false, reason: 'events-unavailable', detail: error instanceof Error ? error.message : String(error) })
    }
  }
  const cordis = ctx
  cordis.effect(() => {
    try {
      const dispose = webServer.register({ kind: 'exact', path: STATE_ROUTE, handler })
      deps.logger.info('dsh-longscroll: button state route registered at ' + STATE_ROUTE)
      return typeof dispose === 'function' ? dispose : undefined
    } catch (error) {
      // 路由冲突绝不能弄坏插件 fiber：按钮只是保持可点（fail-open），
      // 事故写进日志。
      deps.logger.warn('dsh-longscroll: button state route registration failed — ' + (error instanceof Error ? error.message : String(error)))
      return undefined
    }
  }, 'dsh-longscroll: button state route')
}

/**
 * 提供 GET /dsh-longscroll/handoff?sessionId=...，返回一段供复制/查看的
 * 交接单 Markdown。只读、不落盘、不调模型。拒绝浏览器跨站请求（Sec-Fetch-Site
 * 或 Origin 与 Host 不一致）；非浏览器本机调用保持可用（与其它只读路由一致）。
 */
export function registerHandoffRoute(ctx, deps) {
  let webServer
  try {
    webServer = ctx.webServer
  } catch {
    webServer = undefined
  }
  if (webServer === undefined || typeof webServer.register !== 'function') {
    deps.logger.info('dsh-longscroll: no webServer service in this profile — handoff route skipped')
    return
  }
  const agents = ctx.agents
  const respond = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  const handler = async (req, res) => {
    if ((req.method ?? 'GET') !== 'GET') {
      respond(res, 405, { ok: false, reason: 'method-not-allowed' })
      return
    }
    const headers = req.headers ?? {}
    const site = typeof headers['sec-fetch-site'] === 'string' ? headers['sec-fetch-site'] : ''
    if (site === 'cross-site' || site === 'same-site') {
      respond(res, 403, { ok: false, reason: 'cross-site-not-allowed' })
      return
    }
    if (typeof headers.origin === 'string' && headers.origin !== '') {
      try {
        if (new URL(headers.origin).host !== headers.host) {
          respond(res, 403, { ok: false, reason: 'cross-origin-not-allowed' })
          return
        }
      } catch {
        respond(res, 403, { ok: false, reason: 'bad-origin' })
        return
      }
    }
    if (deps.disabled === true) {
      respond(res, 200, { ok: false, reason: 'disabled' })
      return
    }
    const url = new URL(req.url ?? '/', 'http://localhost')
    const sessionId = url.searchParams.get('sessionId') ?? ''
    if (sessionId === '') {
      respond(res, 400, { ok: false, reason: 'missing-sessionId' })
      return
    }
    const agent = agents?.get(sessionId)
    if (agent === undefined) {
      respond(res, 404, { ok: false, reason: 'no-live-agent' })
      return
    }
    try {
      const pack = await deps.getHandoverPack(agent)
      if (pack === null || pack === undefined || typeof pack.markdown !== 'string' || pack.markdown.trim() === '') {
        respond(res, 500, { ok: false, reason: 'empty-handover' })
        return
      }
      respond(res, 200, {
        ok: true,
        markdown: pack.markdown,
        generatedAt: typeof pack.generatedAt === 'string' ? pack.generatedAt : null,
        chars: pack.markdown.length,
        readiness: pack.readiness?.level ?? null,
      })
    } catch (error) {
      respond(res, 500, { ok: false, reason: 'handover-failed', detail: error instanceof Error ? error.message : String(error) })
    }
  }
  const cordis = ctx
  cordis.effect(() => {
    try {
      const dispose = webServer.register({ kind: 'exact', path: HANDOVER_ROUTE, handler })
      deps.logger.info('dsh-longscroll: handoff route registered at ' + HANDOVER_ROUTE)
      return typeof dispose === 'function' ? dispose : undefined
    } catch (error) {
      deps.logger.warn('dsh-longscroll: handoff route registration failed — ' + (error instanceof Error ? error.message : String(error)))
      return undefined
    }
  }, 'dsh-longscroll: handoff route')
}
