/**
 * 长卷 LongScroll 浏览器半（`dsh-longscroll/client`）类型声明。
 *
 * 浏览器入口通过 `window.__ModuleLoader__.load` 注册；apply/inject 是给宿主
 * 的契约。其余纯函数（isInert/buttonTitle/runRollover/readDraft/
 * fetchWindowState）同时挂在模块导出上，供 node:test 直接覆盖。
 */

/** 按钮可用性状态路由的 JSON 返回体。 */
export interface LongscrollWindowState {
  ok?: boolean
  engineMounted?: boolean
  slotHolder?: string | null
  windowNo?: number | null
  archivable?: boolean
  reason?: string
  [key: string]: unknown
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

/** 固定文案。 */
export declare const COPY: { aria: string; title: string }

/** 点击按钮注入的命令 token。 */
export declare const COMMAND: string

/** 设置界面路由（与按钮状态路由同源）。 */
export declare const SETTINGS_ROUTE: '/dsh-longscroll/settings'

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

/** 读取设置：成功 `{ data }`，失败 `{ error }`，中止 `{ aborted: true }`。 */
export declare function fetchSettingsState(signal?: AbortSignal): Promise<{ data?: LongscrollSettingsView; error?: string; aborted?: boolean }>

/** 保存设置或恢复默认：成功 `{ ok: true }`，失败 `{ error }`。 */
export declare function postSettings(payload: { patch?: Record<string, unknown>; reset?: boolean }): Promise<{ ok?: boolean; error?: string }>
