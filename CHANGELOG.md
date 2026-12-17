# 更新日志

## 1.6.0 — 2026-12-17（社区改进落地）

### 新增：截断后同轮续写（可选）

- 新增 `continueOnTruncation`（默认 `false`）与 `maxTruncatedContinues`（默认 `2`，0–5）：回合以 `max-tokens` 结束且已经有可见正文或工具调用时，在 `agent/turn-stopping` 用 `agent.steer()` 注入一条 `plugin:dsh-longscroll` 续写提示，让模型在同一轮接着写完；原有「零输出 → 先零模型换窗再续跑」路径保持不变。
- 守卫：尊重用户中止；已有 next-step steer 或 next-turn 排队消息、零输出回合、子代理/自动化会话（无真实用户消息）、`auto=false` 不接管；每个 turn 按 `maxTruncatedContinues` 限次，连续 2 次续写没有任何非 finish 流式 chunk 自动停手；下一 turn 重新计数。
- 可观测：`engine-state.json` 的 `continuation.truncatedContinues` 与 `lastAction` 记录同轮续写；升版后核对的真实 staging 中，600-token 上限截断的 1200 字请求被同轮续写完成（`truncatedContinues: 1`）；第二轮正常结束后不再续写（按最新 attempt 的 finish reason 判定，而非被 loop 保持为 max-tokens 的 turn reason）。

### 新增：笔记内联交接 `inlineNotes`

- `inlineNotes`（默认 `false`）：换窗时把当前 `ctx_notes` 原文按 `maxNotesTokens` 限制附在机械锚点末尾（`ctx_notes (current working notes, included verbatim):`），模型不调用 `ctx_notes read` 也能直接看到完整笔记；默认仍只放指针。
- 可用性探针、当前 turn 保留的成本估算与 `handoffCheckpointWorstCaseText` 在 `inlineNotes: true` 时把 `maxNotesTokens` 计入最坏模板；笔记读取失败/为空自动退回纯指针锚点。

### 新增：精确路由阈值与绝对上限

- 新增 `routeThresholds`（对象，键为精确 `provider/model`，值 0–1）：优先级 `routeThresholds["provider/model"]` > `providerThresholds[provider]` > `thresholdRatio`；引擎、提醒、`get_context_remaining` 与状态探针统一使用。
- 新增 `thresholdTokens`（默认 `0`）：0 关闭，或 ≥256 的整数；触发线 = `min(ratio × window, 可用墙 − 缓冲, thresholdTokens)`；提醒与引擎带区同步。
- 设置页新增对应输入项、客户端解析/格式化和宿主校验；`effectiveThresholds` 暴露路由覆盖；`retainRatio` 校验也覆盖路由阈值。

### 新增：忙碌时 `/longscroll` 排队

- 智能体正忙时 `/longscroll` 不再只报错：初回执立即显示「⏳ 已排队…」，同一会话只排一条；等 `agent.whenIdle()` 后执行一次零模型 `compactNow`，仍忙时短暂重试，插件卸载时取消。命令保持无参数语义，未排队成功时仍返回原错误回执。

### 修复与文档

- 更正 `maxToolOutputTokens` 的口径：实现一直是 `ctx_notes` / `ctx_history` 单次读取的估算 token 上限，README 配置表此前的「单次工具输出截断上限」描述已修正（中英文同步），设置页标签同步为「单次读取上限」。
- Settings 页新增 `continueOnTruncation`、`inlineNotes` 两个开关与 `maxTruncatedContinues`、`thresholdTokens`、`routeThresholds` 输入；开关说明从五个扩为七个。
- 子代理与 Agent Teams 覆盖实测：headless staging（测试用 `webServer` 占位与极低阈值）中，host 引擎评估了两个 `subagent` 会话并对其自动零模型换窗（窗口号推进到 #18）；子代理消息来源 `agent-message`/中继不属于真实用户消息，自动续跑/截断续写不会接管。另一次 headless staging 通过测试用 Team 模式开启插件真实启用 Agent Teams：Lead 用 `team_task_create` 建任务、用 `subagent` 派 `teammate-one`、任务板显示 `owner: teammate-one`；队友 Session 被 host 引擎自动换窗（账本 11 次 pressure 换窗），来源 `agent-message`。真实 headless profile 在没有 `webServer` 时会让插件停在注入等待（测试使用 staging-only 占位服务），README 已移除「无 webServer 仍可用」的错误承诺。
- 真机补充（2026-12-17）：`inlineNotes` 在 headless staging 多轮会话中真机触发换窗，`compaction/summary` 含 `ctx_notes (current working notes, included verbatim):` 与笔记原句；`/longscroll` 在 staging Web 长任务运行中排队真机通过（页面与 `command/done` 收到「⏳ 已排队…」，空闲后自动执行手动换窗，`rollovers.jsonl` 为 `trigger:"manual"`），`compaction/start/end` 落账。
- Settings 真机与截图：干净启动的 staging Web 1.6.0 经无头浏览器验证 7 个开关与新字段渲染、保存新字段（HTTP 200）、热重载后保持、恢复默认（HTTP 200）；`screenshots/settings.png` 已替换为 1.6.0 面板（浅色主题，1620×1400）。主实例 1.5.0→1.6.0 热更新实测出现 HMR 混合模块（共享 `lib/config.js` 未刷新、新键保存被旧校验拒绝；在禁用 preset 引擎后再次尝试仍在主进程内保留旧的共享模块），已回滚主实例至 1.5.0 并保持可用；1.6.0 需完整重启 DSH 后生效（README 兼容性说明已注明）。
- 测试覆盖新增：`tests/truncation.test.mjs`、命令排队、路由/绝对阈值、inline notes、提醒优先级、设置/配置/类型声明；测试与 preflight 通过数见 README「测试」节。

## 1.5.0 — 2026-12-16（首个公开版本）

### 新增：Settings 可视化设置界面

- DSH 的 **Settings →「长卷 LongScroll」** 新增设置分区：编辑全部常用配置——`enabled`、`auto`、`keepCurrentTurn`、`autoContinue`；`thresholdRatio` 滑块与数值、`minAddedTokens`、`fallbackBufferTokens`、`maxConsecutiveRecoveries`、`maxToolOutputTokens`；`requireNotes`、`pinnedConstraints` 列表（最多 8 条、每条 ≤240 字、逐条增删）、`maxNotesTokens`、`notesDir`；`providerThresholds`（每行 `provider: 比例`）。
- 五个开关均直接显示「作用 / 影响」两行说明（带 `作用`/`影响` 标签并关联 `aria-describedby`）：`enabled` 说明总开关范围、停用影响与恢复方式；`auto`、`keepCurrentTurn`、`autoContinue`、`requireNotes` 分别说明生效条件、额外请求/换窗延迟等代价与关闭后的行为。
- 只读运行状态：版本、压缩后端是否挂载（含槽位占用者）、累计换窗次数、最近换窗时间、生效阈值、审计账本路径；「重新读取」可手动刷新。
- 保存通过 DSH 官方 `configEditor.edit` 校验后写入 profile 的 `cordis.patch.yml` 并自动热重载；「恢复默认配置」二次确认后写入出厂默认；非法值、未知键、`configEditor` 拒绝都会在页面顶部显示明确原因；无 `configEditor` / 插件 entry 的 profile 自动降级为只读并说明；路由在无 `webServer` 时跳过、注册失败仅告警，不影响插件其余功能。
- 新增宿主路由 `GET/POST /dsh-longscroll/settings`（`lib/settings.js`），客户端设置组件与纯函数（草稿转换、provider 阈值解析、patch 构造与本地校验），类型声明 `types/client.d.ts` 同步。
- 修复 `enabled=false` 的界面死锁并隐藏死按钮：停用时宿主仍注册设置路由与 `disabled` 状态路由，Settings 页可加载并重新开启（显示「压缩后端：已停用」与停用提示，保存前也提示将停用哪些能力）；输入框白猫按钮按状态隐藏、恢复后重现；其余工具/命令/引擎/提醒/自动续跑仍全部不注册。

### 品牌独立化与对外体验

- 人工换窗命令统一为 **`/longscroll`**（输入框白猫按钮、回执、文档、类型与测试同步）；不保留旧命令别名（1.5.0 为首个公开版本，没有历史用户兼容负担）。
- 清理旧摘要标记兼容与源码、测试、脚本中的历史品牌残留；对外 README / CHANGELOG / package / locale 改为长卷自述式文档，移除竞品对比章节与旧测试数字残留（如「70 项」）。
- 新增 `THIRD-PARTY-NOTICES.md`：依 BSD 3-Clause 要求保留第三方版权与许可全文，随 npm 包发布；README 许可证段给出链接。
- `package.json` 的 `files` 不再包含内部文档目录；开发周期、发布说明与对比材料仅保存在本地内部目录（不进入公开仓库与发布包）。另备公开导出流程用于生成干净的公开目录。
- 截图与资产：新增真实设置界面截图 `screenshots/settings.png`；插件图标、README banner、输入框按钮均为白猫主题。
- 此前 1.0.0–1.4.1 属内部迭代、从未对外发布，其功能全部并入本版本。

### 本版首次公开的能力

- 零模型机械换窗、100% 无损归档、交接锚点、`ctx_notes`、`ctx_history`、`get_context_remaining`、`new_context`、`/longscroll` 与输入框白猫按钮、三带自动换窗、预算方程阈值、零输出截断自愈、选择真值、强制脱敏。
- **交接写具体内容**：交接锚点新增 `Latest user request:`（最新真实用户请求摘录）与 `Last assistant reply:`（最后助手正文摘录），每条 ≤180 字、跳过 runtime-context / skill-catalog / compact-checkpoint 等非用户来源、强制脱敏并纳入最坏模板计价；与 `Task:` / `Last action:` / 用户约束 / 固定规则 / 机械事实一起，让新窗口即使没有 `ctx_notes` 也能看到具体上下文，而不是只有一句「窗口已换」。
- **提醒写具体清单**：25/50/75% 分级提醒与 grace / wall 提醒带当前预算数字（已用比例、剩余 token、窗口大小），并明确列出要写进 `ctx_notes` 的 7 项内容（Goal；Decisions & constraints；Changes & files；Current status & last result；Next steps；Open questions & risks；Where details live）；`BRIEFING` 同步说明新窗口的交接来自笔记 + 机械摘要，而不仅是换窗通知。
- Web preset 统一接管：`presets/longscroll.patch.yml` 把 standard / chat / ptc / minimal / cordis 的隔离压缩组后端替换为 `dsh-longscroll/engine`（engine-only、`auto:false`），自动换窗由 host 引擎驱动，preset 内 `/compact` 也走零模型换窗；`scripts/sync-presets.mjs --check` 防漂移。
- `keepCurrentTurn`（自动压力换窗保留当前整个 turn，过大时回退零留尾）、`pinnedConstraints` 固定规则、用户约束行、机械事实附录（files touched / commands run / last tool error）、`rollovers.jsonl` 审计账本、未知配置键 fail-loud、低阈值 `retainRatio` 兜底、`maxNotesTokens` 上限、`ctx_history` 的 `windows` 别名 / `limit` / 总数 / 时间与来源、`new_context(notes)`、`get_context_remaining` 的阈值 / 强制带 / 引擎 / 窗口 / pace / notes 行、`requireNotes` 写前门禁。
- 类型声明 `types/*.d.ts` 与 `npm run typecheck`（TypeScript 5.9.3 通过）；发布前自检 `npm run preflight`（单测、preset 漂移、`npm pack` 干跑、图标 / banner / 按钮白猫 / README 链接 / 第三方许可 / 品牌检查）。

### 测试与验证

- 全量 **165 项**单测（21 个测试文件），连续 3 轮通过；新增 `tests/settings.test.mjs` 11 项（设置纯函数与路由协议、`configEditor.edit` 保存/恢复默认/拒绝路径、只读降级、注册失败、500 错误与 disposer、`enabled=false` 下设置仍可写与状态路由回报 disabled）、客户端设置辅助函数 2 项（`client` 测试 14 项；覆盖服务状态、槽位契约、样式/资产一致性、设置草稿/解析/patch/fetch/post，以及 disabled 状态的 inert/title）、提醒清单/实时预算数字 2 项（`tests/reminder.test.mjs`）与具体交接摘录 1 项（`tests/rollover.test.mjs`：Latest user request / Last assistant reply 的截断、非用户来源过滤、强制脱敏与最坏模板计价），以及生命周期 8 项（`auto=false`、`autoContinue=false`、无 `webServer`、路由注册与 effect 失败、状态路由协议、槽位被占、全部 effect 清理与 runtime 桥退订、fresh host 重新订阅）。
- 真机端到端：staging（真实 provider、多步工具回合）验证自动换窗、`keepCurrentTurn` 与重复换窗账本；主实例新会话执行 DSH 官方 `/compact` 得到零模型摘要 `provider:"rollover-template"` / `model:"none"`、21 events / 12,474 tokens、窗口 #2，`engine-state.json`、`rollovers.jsonl` 与 UI 回执一致；主实例 **Settings →「长卷 LongScroll」** 真机验证表单加载、保存并应用（经 `configEditor` 写 profile 并热重载）、恢复默认配置、五个开关逐项显示「作用 / 影响」说明，以及关闭「启用长卷」后设置页仍可重新开启（按钮隐藏→重现，状态路由/设置路由均返回 disabled/可写）。
- 类型检查：TypeScript 5.9.3 下 `tsc -p tsconfig.typecheck.json` 通过（含未知配置键必须被类型拒绝的负例）。

### 兼容与已知限制

- 已验证环境：DSH 0.3.0-rc.2 + Web profile、Node.js 24.22.3（要求 `>=20`）；其他 DSH 版本未验证，`engines.dsh` 限定 `^0.3.0-rc.2`。
- DSH 升级后需重跑 `node scripts/sync-presets.mjs` 与 `npm run preflight`；已有会话保留旧 preset 修订，新会话才使用新后端。
- `/compact` 真机验证覆盖默认 standard preset 新会话；chat / ptc / minimal / cordis 由生成器测试与 `--check` 保证文本一致。
- `keepCurrentTurn` 只在自动压力带生效，当前 turn 自身过大时回退零留尾；`rollovers.jsonl` 不轮转；约束 / 事实抽取为启发式。
