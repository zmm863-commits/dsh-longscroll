/**
 * 长卷 LongScroll（dsh-longscroll）宿主入口类型声明。
 *
 * 插件本体是原生 ESM JavaScript；本声明覆盖根入口导出的 name / inject /
 * Config / apply 与全部配置键，供 TypeScript 宿主与工具链使用。
 */

/** profile `cordis.patch.yml` 里本插件行的 `config`；全部键可选。未知键会点名报错。 */
export interface LongscrollConfig {
  /** 总开关；false 时插件完全静默（不注册工具、命令、路由、引擎）。 */
  enabled?: boolean
  /** 自动换窗 + 提醒 + new_context；false 时只有手动 `/longscroll` 会换窗。 */
  auto?: boolean
  /** 自动换窗触发比例；必须低于官方引擎 0.8。默认 0.75。 */
  thresholdRatio?: number
  /** 防抖：距上次换窗新增不足该值不换；0 = 关闭。默认 100000。 */
  minAddedTokens?: number
  /** 强制带宽度（触发线之后多少 token 进入 forced）。默认 8192。 */
  fallbackBufferTokens?: number
  /** 单次工具输出（ctx_notes/ctx_history read）估算 token 上限。默认 8192。 */
  maxToolOutputTokens?: number
  /** 笔记根目录；默认 `<dsh home>/dsh-longscroll/notes`。 */
  notesDir?: string
  /** 按 provider 覆盖 thresholdRatio；默认 `{ "kiro-vision": 0.75 }`。 */
  providerThresholds?: Record<string, number>
  /** 零输出 max-tokens 截断自愈开关。默认 true。 */
  autoContinue?: boolean
  /** 同会话连续自愈上限，1..5。默认 2。 */
  maxConsecutiveRecoveries?: number
  /** 交给 base 引擎校验的留尾比例；未设置时自动取 min(0.16, 有效阈值/2)。 */
  retainRatio?: number
  /** 写前门禁：没有 ctx_notes 时拒绝 new_context，并把自动压力换窗推迟到可用墙。默认 false。 */
  requireNotes?: boolean
  /** 自动压力换窗保留当前整个 turn（过大时回退零留尾）。默认 true。 */
  keepCurrentTurn?: boolean
  /** 固定规则（始终写入锚点、脱敏）：最多 8 条，每条 ≤240 字。默认 []。 */
  pinnedConstraints?: string[]
  /** ctx_notes / new_context(notes) 写入上限（估算 token，整数 ≥100）。默认 4000。 */
  maxNotesTokens?: number
}

/** 日志面最小结构（DSH 传入的 ctx.logger 满足）。 */
export interface LongscrollLogger {
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
  error(...args: unknown[]): void
  debug?(...args: unknown[]): void
}

/** 宿主上下文的最小结构；只描述本插件实际用到的字段。 */
export interface LongscrollContext {
  logger?: LongscrollLogger
  effect?(callback: () => unknown, label?: string): unknown
  on?(event: string, listener: (...args: any[]) => unknown): unknown
  get?(name: string): unknown
  [key: string]: unknown
}

/** 插件名。 */
export declare const name: 'dsh-longscroll'

/** Cordis 注入列表（tools/commands/llm/tokenMeter/sessions/sessionProjections/webServer/agents）。 */
export declare const inject: string[]

/** 配置 schema（@deepseek-ai/schemastery 对象）。 */
export declare const Config: unknown

/** 挂载插件：注册工具/命令/状态路由、挂载换窗压缩引擎、提醒、自愈与遥测。 */
export declare function apply(ctx: LongscrollContext, config?: LongscrollConfig): void
