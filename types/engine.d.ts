/**
 * 长卷 LongScroll 的 preset 压缩后端入口（`dsh-longscroll/engine`）。
 *
 * 该入口只提供隔离域里的 `compaction` 服务（engine-only、auto:false），
 * 不注册工具/命令/提醒/路由；换窗与拒绝遥测经进程级桥回报 host 实例。
 */
import type { LongscrollConfig, LongscrollContext } from './index.js'

/** 引擎插件名。 */
export declare const name: 'dsh-longscroll-engine'

/** 注入列表（llm/tokenMeter/sessions/sessionProjections）。 */
export declare const inject: string[]

/** 配置 schema。 */
export declare const Config: unknown

/** 挂载 preset 压缩后端。 */
export declare function apply(ctx: LongscrollContext, config?: LongscrollConfig): void
