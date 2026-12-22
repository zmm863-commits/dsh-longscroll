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
  /** 按精确 `provider/model` 覆盖 thresholdRatio（优先级高于 provider 与全局）；默认 {}。 */
  routeThresholds?: Record<string, number>
  /** 可选的绝对触发 token 上限（0=关闭，或 ≥256）；触发线取比例线、可用墙−缓冲与它的最小值。默认 0。 */
  thresholdTokens?: number
  /** 零输出 max-tokens 截断自愈开关。默认 true。 */
  autoContinue?: boolean
  /** max-tokens 且有可见输出时的同轮截断续写开关（需要 auto=true）。默认 false。 */
  continueOnTruncation?: boolean
  /** 单个 turn 内同轮截断续写次数上限，0..5（0=关闭）。默认 2。 */
  maxTruncatedContinues?: number
  /** 同会话连续自愈上限，1..5。默认 2。 */
  maxConsecutiveRecoveries?: number
  /** 交给 base 引擎校验的留尾比例；未设置时自动取 min(0.16, 有效阈值/2)。 */
  retainRatio?: number
  /** 写前门禁：没有 ctx_notes 时拒绝 new_context，并把自动压力换窗推迟到可用墙。默认 false。 */
  requireNotes?: boolean
  /** 换窗时把当前 ctx_notes 原文（受 maxNotesTokens 限制）附在交接锚点末尾。默认 false。 */
  inlineNotes?: boolean
  /** 自动压力换窗保留当前整个 turn（过大时回退零留尾）。默认 true。 */
  keepCurrentTurn?: boolean
  /** 固定规则（始终写入锚点、脱敏）：最多 8 条，每条 ≤240 字。默认 []。 */
  pinnedConstraints?: string[]
  /** ctx_notes / new_context(notes) 写入上限（估算 token，整数 ≥100）。默认 4000。 */
  maxNotesTokens?: number
  /** 窗口内工具结果减重开关（需 auto=true 且长卷引擎接管压缩）。默认 false。 */
  pruneToolResults?: boolean
  /** 只观察候选与估算节省，不改写请求（需 auto=true；与 pruneToolResults 同时开时以后者为准）。默认 false。 */
  pruneToolResultsObserve?: boolean
  /** 单个工具结果达到多少字符才进入减重候选（整数 ≥512）。默认 12000。 */
  pruneToolResultMinChars?: number
  /** 始终保留最近多少个工具结果不动（0..20）。默认 3。 */
  pruneToolResultKeepRecent?: number
  /** 分级减重（阶段折叠）：接近强制带/溢出时用更深的折叠级别；需 pruneToolResults=true。默认 false。 */
  pruneStaged?: boolean
  /** 跨会话 journal：同工作区新会话首次提示注入上一份摘要（≤1200 字、每会话一次；私密本地文件）。默认 true。 */
  crossSessionJournal?: boolean
  /** 换窗时用最近请求/标题/文件对旧归档窗口做本地 BM25 召回，把窗口卡指针附进交接锚点。默认 true。 */
  autoRecall?: boolean
  /** 自动召回最多附几张旧窗卡（0..5，0=关闭）。默认 3。 */
  autoRecallTopK?: number
  /** 自动召回块的硬字符上限（0..6000，0=关闭）。默认 900。 */
  autoRecallMaxChars?: number
  /** 是否显示本地参考价的费用估算（不是账单）。默认 false。 */
  showCostEstimate?: boolean
  /** 缓存命中参考单价（元 / 百万 token）。默认 0.04。 */
  costCacheReadPerM?: number
  /** 缓存未命中/缓存写参考单价（元 / 百万 token）。默认 2。 */
  costCacheMissPerM?: number
  /** 输出参考单价（元 / 百万 token）。默认 8。 */
  costOutputPerM?: number
  /** 退化守卫：复读明显 + 轮次成熟 + 用量下限时提前换窗。默认 false。 */
  degradationGuard?: boolean
  /** 退化守卫生效时的提前触发比例（0..1）。默认 0.6。 */
  degradationTriggerRatio?: number
  /** 退化守卫要求的最少已完成轮次（turn/end 计数）。默认 15。 */
  degradationMinTurns?: number
  /** 退化守卫要求的最低用量比例（0..1）。默认 0.5。 */
  degradationUsageFloor?: number
  /** 自动压力换窗时保留最近 N token 的原文尾巴（0=关闭；0..1000000）。默认 0。 */
  retainRecentTokens?: number
  /** 窗口覆盖：`provider/model`、`provider` 或 `default` → 正整数 token 窗口。默认 {}。 */
  windowTokens?: Record<string, number>
  /** 实体感知剪枝：被后续调用取代的旧结果优先精简、当前轮引用保护。默认 true。 */
  pruneEntityAware?: boolean
  /** 笔记缺失/过时时在交接锚点附明确标注的机器骨架草稿（不写入 ctx_notes）。默认 false。 */
  autoSkeletonNotes?: boolean
  /** 上下文税（系统+工具定义占窗口）告警阈值百分比（0..100，0=关闭）。默认 25。 */
  contextTaxWarnPercent?: number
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
