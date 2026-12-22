/**
 * 长卷 LongScroll 浏览器半（`dsh-longscroll/client`）类型声明。
 *
 * 浏览器入口通过 `window.__ModuleLoader__.load` 注册；apply/inject 是给宿主
 * 的契约。其余纯函数（isInert/buttonTitle/runRollover/readDraft/
 * fetchWindowState）同时挂在模块导出上，供 node:test 直接覆盖。
 */

/** 上下文 HUD 视图（宿主 GET /dsh-longscroll/state 的 `hud` 字段）。 */
export interface LongscrollHudView {
  version: string
  provider: string | null
  model: string | null
  usedTokens: number
  contextWindow: number
  remainingTokens: number
  thresholdTokens: number
  forceAt: number
  thresholdRatio: number | null
  thresholdOverride?: boolean
  thresholdGlobalRatio?: number | null
  percentUsed: number | null
  toThreshold: number
  toForced: number
  band: 'quiet' | 'grace' | 'forced' | 'unknown'
  auto: boolean
  requireNotes: boolean
  inlineNotes: boolean
  engineMounted: boolean
  slotHolder: string | null
  windowNo: number | null
  archivable: boolean
  notes: { state: 'fresh' | 'stale' | 'absent' | 'unknown'; present: boolean; stale: boolean; eventsAfter: number; lastWrittenAt: string | null }
  rollover: { count: number; lastAt: string | null; lastTrigger: string | null }
  lastSkip: { reason: string; at: string | null } | null
  lastRefusal: { reason: string; at: string | null } | null
  pruning?: LongscrollPruningView
  contextLedger?: LongscrollContextLedger | null
  degeneration?: { available: boolean; level: 'none' | 'watch' | 'likely'; messagesScanned: number; linesScanned: number; topLineCount: number; top3Count: number; top3Ratio: number; repeatedRatio: number; uniqueLines: number }
  [key: string]: unknown
}

/** HUD 上下文账本（只读；构成/用量/Top/换窗增量）。 */
export interface LongscrollContextLedger {
  breakdown: { systemTokens: number; toolsTokens: number; messageTokens: number; totalTokens: number } | null
  usage: { uncachedInputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; inputTokens: number; totalTokens: number; cacheHitPercent: number | null } | null
  topToolOutputs: Array<{ seq: number | null; toolName: string | null; tokens: number; chars: number; isError: boolean }>
  lastRollover: { at: string; trigger: string | null; shadowedEvents: number; shadowedTokens: number } | null
  afterRollover: { uncachedInputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; inputTokens: number; totalTokens: number; cacheHitPercent: number | null } | null
  sources?: { composition: string; usage: string; topToolOutputs: string }
}

/** 窗口内工具结果减重的 HUD 读数。 */
export interface LongscrollPruningView {
  enabled: boolean
  observeEnabled?: boolean
  configured?: boolean
  observeConfigured?: boolean
  passes: number
  resultsPruned: number
  tokensSavedEstimate: number
  charsRemoved: number
  lastAt: string | null
  lastMode: string | null
  observe?: { passes: number; candidates: number; tokensWouldSaveEstimate: number; charsWouldRemove: number; lastAt: string | null }
}

/** 按钮可用性状态路由的 JSON 返回体。 */
export interface LongscrollWindowState {
  ok?: boolean
  engineMounted?: boolean
  disabled?: boolean
  slotHolder?: string | null
  windowNo?: number | null
  archivable?: boolean
  hud?: LongscrollHudView | null
  reason?: string
  [key: string]: unknown
}

/** HUD 胶囊摘要（隐藏时 hudSummary 返回 null）。 */
export interface LongscrollHudSummary {
  percent: number | null
  label: string
  band: string
  bandLabel: string
  noteState: string
  noteMark: string
  windowNo: number | null
  windowLabel: string
  title: string
  noteLabel: string
}

/** HUD 浮层里的一行详情。 */
export interface LongscrollHudRow {
  label: string
  value: string
}

/** 宿主输入机的动作面（点击流只调用这两个方法）。 */
export interface LongscrollInputActions {
  setDraft(text: string): void
  submit(): void
}

/** 按钮组件收到的 slot props 子集。 */
export interface LongscrollCompactButtonProps {
  sessionId?: string
  inputActions?: LongscrollInputActions
  useInput?: (selector: (state: { draft?: unknown } | null | undefined) => unknown) => unknown
  input?: { draft?: string }
  [key: string]: unknown
}

/** 浏览器入口注入列表。 */
export declare const inject: string[]

/** 注册样式与输入框工具行按钮。 */
export declare function apply(ctx: {
  effect?: (callback: () => unknown, label?: string) => unknown
  slots?: {
    inject?: (name: string, factory: (...args: any[]) => Iterable<unknown>) => unknown
    register?: (definition: Record<string, unknown>, render: (...args: any[]) => unknown) => unknown
  }
  [key: string]: unknown
}): void

/** 惰性判定：状态缺失一律 fail-open（返回 false）。 */
export declare function isInert(propsMissing: boolean, state: LongscrollWindowState | null | undefined): boolean

/** 当前状态的 tooltip；说清按钮为什么惰性。 */
export declare function buttonTitle(state: LongscrollWindowState | null | undefined): string

/** 点击流：先把 `/longscroll` 写进草稿并提交，再恢复原草稿。 */
export declare function runRollover(text: string, actions: LongscrollInputActions): void

/** 读取实时草稿（优先宿主 useInput hook，其次快照 prop）。 */
export declare function readDraft(props: Pick<LongscrollCompactButtonProps, 'useInput' | 'input'>): string

/** 拉取按钮可用性状态；任何失败都返回 null（调用方 fail-open）。 */
export declare function fetchWindowState(sessionId: string, signal?: AbortSignal): Promise<LongscrollWindowState | null>

/** 拉取可复制的交接单（只读路由）；失败抛错。 */
export declare function fetchHandover(sessionId: string, signal?: AbortSignal): Promise<{ ok: true; markdown: string; generatedAt?: string | null; chars?: number; readiness?: string | null }>

/** 复制文本：优先 Clipboard API，失败时回退 textarea + execCommand。 */
export declare function copyToClipboard(text: string): Promise<boolean>

/** HUD 轮询间隔（毫秒）。 */
export declare const HUD_POLL_MS: number

/** 取出可见的 HUD 视图；停用/未挂载/旧宿主/失败返回 null。 */
export declare function hudView(state: LongscrollWindowState | null | undefined): LongscrollHudView | null

/** HUD 胶囊摘要；应隐藏时返回 null。 */
export declare function hudSummary(state: LongscrollWindowState | null | undefined): LongscrollHudSummary | null

/** HUD 浮层详情行；无视图时返回空数组。 */
export declare function hudDetails(state: LongscrollWindowState | null | undefined): LongscrollHudRow[]

/** 窗口内工具结果减重的 HUD 文案。 */
export declare function hudPruningLabel(pruning: LongscrollPruningView | null | undefined): string

/** 固定文案。 */
export declare const COPY: { aria: string; title: string }

/** 点击按钮注入的命令 token。 */
export declare const COMMAND: string

/** 设置界面路由（与按钮状态路由同源）。 */
export declare const SETTINGS_ROUTE: '/dsh-longscroll/settings'

/** 设置项的折叠说明：标题、做什么、关掉后的影响或调整建议。 */
export interface LongscrollSettingHelp {
  label: string
  what: string
  impact?: string
  tip?: string
}

/** 设置页全部设置项的通俗说明，点标题旁的「?」才展开。 */
export declare const SETTINGS_HELP: Readonly<Record<string, LongscrollSettingHelp>>

/** 设置表单草稿：布尔/文本字段（数字也以字符串保存，便于受控输入）。 */
export interface LongscrollSettingsDraft {
  enabled: boolean
  auto: boolean
  thresholdRatio: string
  minAddedTokens: string
  fallbackBufferTokens: string
  maxToolOutputTokens: string
  autoContinue: boolean
  continueOnTruncation: boolean
  maxTruncatedContinues: string
  maxConsecutiveRecoveries: string
  requireNotes: boolean
  inlineNotes: boolean
  keepCurrentTurn: boolean
  pinnedConstraints: string[]
  maxNotesTokens: string
  providerThresholds: string
  routeThresholds: string
  thresholdTokens: string
  notesDir: string
  pruneToolResults: boolean
  pruneToolResultsObserve: boolean
  pruneToolResultMinChars: string
  pruneToolResultKeepRecent: string
  pruneStaged: boolean
  crossSessionJournal: boolean
  autoRecall: boolean
  autoRecallTopK: string
  autoRecallMaxChars: string
  autoSkeletonNotes: boolean
  showCostEstimate: boolean
  costCacheReadPerM: string
  costCacheMissPerM: string
  costOutputPerM: string
  degradationGuard: boolean
  degradationTriggerRatio: string
  degradationMinTurns: string
  degradationUsageFloor: string
  retainRecentTokens: string
  windowTokens: string
  pruneEntityAware: boolean
  contextTaxWarnPercent: string
}

/** 宿主 `GET /dsh-longscroll/settings` 返回体。 */
export interface LongscrollSettingsView {
  ok: true
  route: string
  config: Record<string, unknown>
  defaults: Record<string, unknown>
  state: Record<string, unknown>
  writable: boolean
  reason?: string
}

/** 当前生效配置 → 设置表单草稿。 */
export declare function settingsDraftFromConfig(config: Record<string, unknown> | null | undefined): LongscrollSettingsDraft

/** providerThresholds 对象 → 每行 `provider: 比例` 文本。 */
export declare function formatProviderThresholds(providers: Record<string, number> | null | undefined): string

/** 每行 `provider: 比例` 文本 → providerThresholds 对象（非法行抛错）。 */
export declare function parseProviderThresholds(text: string): Record<string, number>

/** routeThresholds 对象 → 每行 `provider/model: 比例` 文本。 */
export declare function formatRouteThresholds(routes: Record<string, number> | null | undefined): string

/** 每行 `provider/model: 比例` 文本 → routeThresholds 对象（非法行抛错）。 */
export declare function parseRouteThresholds(text: string): Record<string, number>

/** 表单草稿 → 提交给宿主的 patch（本地先做类型/上限检查）。 */
export declare function buildSettingsPatch(draft: LongscrollSettingsDraft): Record<string, unknown>

/** 比例数字 → 直观的百分比（同时保留原始小数，如 `75%（0.75）`）。 */
export declare function formatRatioPercent(value: unknown): string

/** 读取设置：成功 `{ data }`，失败 `{ error }`，中止 `{ aborted: true }`。 */
export declare function fetchSettingsState(signal?: AbortSignal): Promise<{ data?: LongscrollSettingsView; error?: string; aborted?: boolean }>

/** 保存设置或恢复默认：成功 `{ ok: true }`，失败 `{ error }`。 */
export declare function postSettings(payload: { patch?: Record<string, unknown>; reset?: boolean }): Promise<{ ok?: boolean; error?: string }>
