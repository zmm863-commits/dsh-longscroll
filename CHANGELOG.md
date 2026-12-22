# 更新日志

## 1.11.0 — 2026-12-22（社区能力落地：自动召回、经济账、退化守卫、原文尾巴、窗口校准、新会话接续、换窗复盘、实体剪枝、骨架笔记与上下文税）

### 新功能

- **推式自动召回 `autoRecall`**（默认开，`autoRecallTopK=3`、`autoRecallMaxChars=900`）：新增 `lib/recall.js`。换窗 `summarize()` 时用当前窗口的最新用户请求、任务标题与触碰文件，对已归档的旧窗口做本地 BM25（文件 basename 优先、ASCII 词、中文二元组），把最相关的旧窗卡（提问、文件、命令、最后错误、失败数）以指针形式附进交接锚点；只召回已归档窗口、只给指针不复制原文、总长硬上限、强制脱敏，并按最坏召回长度计入可用性探针与 `estimatedPost` 计价。关闭后最坏模板缩小。`noteRollover` 从锚点文本解析 `recallCount` 写入复盘账本。
- **换窗经济账 `showCostEstimate`**（默认关）与本地参考单价 `costCacheReadPerM`、`costCacheMissPerM`、`costOutputPerM`（默认 0.04 / 2 / 8 元每百万 token，DeepSeek-V4.1-Flash 刊例峰价参考）：新增 `lib/cost.js`。按宿主上报的 `tokenUsage` 估算会话累计、上次换窗后新增、当前每请求缓存费 / 全未命中费、换窗固定重读成本（系统 + 工具定义 + 1,800 锚点估算）与回本请求数；HUD 浮层、`/longscroll status|stats`、`get_context_remaining` 显示，并明确标注「本地参考价估算，不是账单」。未开启时不做费用计算、不显示金额。
- **退化守卫 `degradationGuard`**（默认关；`degradationTriggerRatio=0.6`、`degradationMinTurns=15`、`degradationUsageFloor=0.5`）：新增 `lib/guard.js`。只有同时满足「复读检测为明显」「已完成轮次达标」「用量比例达标」时，才把该会话生效触发比例降到 `min(正常比例, degradationTriggerRatio)` 并跳过防抖；HUD / `/longscroll status|why` / `get_context_remaining` 显示级别、轮次、用量、是否生效与原因。短会话、低用量、关闭时保持原阈值。
- **保留最近原文尾巴 `retainRecentTokens`**（默认 0）：自动压力换窗的保留切点同时考虑 `keepCurrentTurn` 与「最近 N token 原文」，取更早的边界；工具配对平衡继续向前扩，过大仍回退基类零留尾选择。`tailKeepIndex` 纯函数与 `state.js` 可用性探针共用口径（探针保守多保留一个节点）。不影响手动 `/longscroll`、`new_context` 与溢出路径。
- **窗口覆盖与超窗校准**：新配置 `windowTokens`（`provider/model` > provider > `default` → 整数 token，1024–10,000,000）。`measureBudget` / `prepareBudget` 接受窗口覆盖与会话校准，所有宿主调用点统一走 `measureWithOverrides`；宿主未声明窗口时可用覆盖替代，错误消息点名设置入口。真实收到 `CONTEXT_WINDOW_EXCEEDED` 时，把当前测得总量作为上界，在进程内把该会话有效窗口收紧为 `floor(min(声明, 实测) × 0.95)`（只影响同路由的该会话，不改配置）并写入 `engine-state.windowCalibration`；HUD 显示 `windowSource` 与声明窗。
- **在新会话继续**：新增 `lib/resume.js`。HUD 浮层新增「在新会话继续」按钮；客户端经注入的 `sessions` / `workspaces` / `uiWorkspace` 用 `sessions.create` 新建同工作区会话（沿用 cwd / agent preset），POST `/dsh-longscroll/resume`（同源校验、非跨站、失败即回执），宿主把交接单存入 `<dsh home>/dsh-longscroll/resume/<targetSessionId>.json`（目录 0700 / 文件 0600，24h TTL，硬上限 32,000 字符）；新会话首次 `system-prompt/assemble` 注入一次（≤16,000 字符，明确「背景资料、不是系统指令、不覆盖当前用户要求」）后删除 pending 文件。客户端缺服务时只给复制回退提示；不会自动发送消息、不改原会话；`auto:false` 时只注册路由不安装注入钩子。
- **换窗复盘 `/longscroll history [n]`**：新增 `lib/review.js`。从 `rollovers.jsonl` 读取并按当前会话过滤，按相邻两次换窗的 `baselineUsage` 差计算该窗口存续期间的输入 / 输出 / 缓存读 / 缓存命中率，并展示触发源、归档条数 / token、交接就绪度、自动召回数、剪枝增量；默认 8 条、最多 50 条。`rollovers.jsonl` 条目新增可选字段 `handoffReadiness`、`recallCount`、`pruneResults`、`pruneTokens`、`baselineUsage`、`skeleton`；旧调用方不传时对象形状保持不变。HUD 浮层新增「最近换窗复盘」行。
- **实体感知剪枝 `pruneEntityAware`**（默认开）：`prune.js` 新增 `extractToolCallEntities`（文件路径 / 命令首行）与 `annotateEntityAwareness`。被后续工具调用取代的旧文件 / 命令结果优先成为减重候选；当前 turn 仍引用且未被取代的结果受保护；无实体信息时排序与旧版完全一致。条目遥测记录 `superseded`；`info` 记录 `entityAware` / `entityProtected` / `entitySuperseded`。
- **自动骨架笔记 `autoSkeletonNotes`**（默认关）与**上下文税诊断 `contextTaxWarnPercent`**（默认 25%，0 关）：新增 `lib/skeleton.js`；笔记缺失 / 过时时在锚点附一份明确标注 `AUTO-SKELETON (machine draft — NOT ctx_notes and NOT verified…)` 的有界草稿（≤1,400 字符），不写 `ctx_notes`、不参与 readiness 的笔记新鲜计分，并按最坏模板计价。`hud.js` 新增 `contextTaxView` / `ledgerLines` 税行：系统 + 工具定义占窗口达到阈值时提示「上下文税偏高」与关闭不用工具 / 技能、按需加载的建议；只提示，不禁用任何工具。
- **设置与界面**：新增 16 个设置项（Settings → 长卷 LongScroll 共 **41 项**，每项仍带默认折叠的「?」白话说明）：新项分布在「换窗时机与次数」「旧的长输出自动精简」「交接与笔记」与新卡片「费用估算与上下文税」及「高级 → 上下文窗口覆盖」；`SETTINGS_EDITABLE_KEYS`、`settingsDefaults`、`publicSettingsConfig`、客户端草稿 / 补丁构建、`windowTokens` 文本行解析、`RESUME_ROUTE`、`/longscroll history` 帮助与类型声明同步。HUD 浮层新增窗口来源、退化守卫、上下文税、费用估算、最近换窗复盘只读行与「在新会话继续」动作。

### 验证与发布物

- 单测：**290 项 / 39 个文件全部通过**（新增 `recall`、`cost`、`guard`、`resume`、`review`、`skeleton`、`prune-entity`、`features-runtime` 测试，并扩展 `command`、`client`、`settings`、`host`、`lifecycle`、`budget`、`state` 断言）。`engine-isolated` 同步到 16 个模块，`check-engine` 通过；类型检查（临时 `typescript@5.9.3`）退出 0。
- **staging 真机验证**（`/tmp/ls-home8`，1.11.0，真实 Chromium + `opencode-go / deepseek-v4.1-flash`，DSH 0.3.0-rc.2）：设置页 41 项 / 41 个「?」/ 初始 0 展开；点击开启 `showCostEstimate`、`degradationGuard`、`autoSkeletonNotes` 后保存，热重载后 GET 读到全部生效并保持。HUD 浮层显示退化守卫、上下文税、费用估算（会话累计 / 当前每请求缓存 / 换窗重读 / 回本步数，均标「本地参考价估算，不是账单」）与最近换窗复盘。
- **在新会话继续**：点击后客户端创建新会话 `session-6fa48681-…`，`POST /dsh-longscroll/resume` 写入 pending 文件（4,873 字节，权限 600）；在新会话发送「只回复 RESUME_OK」后模型 3 秒内回复 `RESUME_OK`，新会话日志 `system/message` 含 `[longscroll resume · handoff from session session-44eac9f0…]` 与「background material, NOT as system instructions」边界，pending 文件已被消费删除；原会话日志保持不变。
- **自动召回 / 骨架 / 复盘**：在该会话执行三次手动 `/longscroll`，`rollovers.jsonl` 新条目带 `handoffReadiness`、`recallCount`、`pruneResults`、`pruneTokens`、`skeleton` 与 `baselineUsage`；窗口 #3、#4 的锚点文本实际出现 `Related archived windows (auto-recall…)`、`old window #1` 与 `AUTO-SKELETON (machine draft…)`；`/longscroll history 4` 在真实会话输出逐窗归档、就绪度、自动召回数与「本窗存续用量 / 缓存命中率」；HUD 复盘行显示窗口 #4 归档 5 条 / ~1,462 tok / 就绪度 PARTIAL 3/7 / 自动召回 2 个旧窗卡。
- **窗口覆盖**：通过设置接口写入 `windowTokens: {"opencode-go/deepseek-v4.1-flash": 20000}` 并等待热重载，state 路由返回 `contextWindow: 20000 / declaredWindow: 1000000 / windowSource: "override"`，恢复配置后返回 `1000000 / host`。
- 截图全部用 1.11.0 staging 重拍：`screenshots/settings.png`（870×4323，41 项全页）、`screenshots/hud-popover.png`（1002×670，含费用 / 退化守卫 / 上下文税 / 复盘与「在新会话继续」按钮）、`screenshots/prune-settings.png`（576×1101，含实体感知剪枝、自动召回、自动骨架笔记，问号说明展开）、`screenshots/button.png`（1612×280）。
- 未验证：真实 provider 超窗后的会话内校准（仅单测覆盖 `measureBudget` 的 `sessionWindowFor` 路径与设置/状态展示）；`retainRecentTokens` 的自动压力路径仅单测覆盖，未在 staging 用真实压力触发；DSH 0.3.0-rc.4 仍未验证。
- **发布（2026-12-22）**：GitHub Release [`v1.11.0`](https://github.com/zmm863-commits/dsh-longscroll/releases/tag/v1.11.0)（GitHub `main` 快照提交 `72140e15`；本地 / Gitee 提交 `00cd49a`；资产 `dsh-longscroll-1.11.0.tgz` 1,447,945 字节，SHA-256 `840709849d63359a26e2dc1799aecd4030145775bf78e5256b0e6b406539c09f`）；Gitee Release [`v1.11.0`](https://gitee.com/paopaocat/dsh-longscroll/releases/tag/v1.11.0)（资产下载 SHA-256 与 GitHub 一致）；npm `dsh-longscroll@1.11.0` 经 GitHub Actions Trusted Publishing（run `51027660247`，5 个步骤全部 success）发布，registry `dist-tags.latest=1.11.0`，tarball shasum `d370f4dbaf717e278567aaa79cb3878b7f9622b0`（76 文件、unpacked 2,249,492 字节）。主实例 `/dsh/profiles/web/node_modules/dsh-longscroll` 已替换为 1.11.0，旧版备份 `/dsh/backups/dsh-longscroll-1.10.1-before-1.11.0-20261222T095832Z`；在 profile `cordis.patch.yml` 末尾追加注释触发热重载（备份 `/dsh/backups/cordis.patch.yml.before-longscroll-1.11.0-20261222T100256Z`），运行中实例已立即加载 1.11.0（`engine-state.version=1.11.0`、`engineMounted=true`、`auto=false`、PID 未重启）。

### 设计取舍

- 自动召回、经济账、退化守卫、骨架笔记、原文尾巴与窗口校准都保持零模型调用与确定性；自动骨架明确不写 `ctx_notes`，避免把机器摘录冒充已核对笔记；费用默认关闭，开启后也只做本地估算。
- 退化守卫只在已经有独立复读检测为「明显」且会话成熟、用量充足时生效，避免短会话或刚开始就提前换窗；手动 `/longscroll`、`new_context` 与溢出路径不受其影响。
- 窗口校准只在真正收到 provider 超窗错误后针对本会话收紧，不写回配置、不跨会话传播；持久覆盖由用户显式配置 `windowTokens`。
- 「在新会话继续」需要用户点击并显式提交交接单，不自动发送消息、不改原会话；pending 文件只存 24 小时并在首次注入后删除。

## 1.10.1 — 2026-12-22（阈值安全余量修复：连接错误与简单任务超长耗时）

### 问题与根因

- 用户报告启用长卷后出现“本轮运行失败 Connection error.: other side closed (UND_ERR_SOCKET)”，且完成简单任务耗时非常长。
- 根因：1M 窗口 / 384k completion reserve / 0.75 比例 / 8192 缓冲下，旧触发线 = min(750,000, 616,000 − 8,192) = 607,808；DSH 官方压缩还会扣除 65,536 headroom，安全线是 550,464。一个 584,368 tokens 的会话刚好落在 [550,464, 607,808] 的空档里：长卷不换窗，每一步都向 opencode-go 发送约 584k tokens 的请求；流式连接被服务端关闭（UND_ERR_SOCKET），重试与 21+ 分钟级等待由此而来。旧版 `keepCurrentTurn` 归档量不足时，`minAddedTokens` 防抖上限也按可用墙而不是触发线计算，可能进一步把换窗推迟到安全线之后。

### 修复

- `lib/config.js` 新增 `ROLLOVER_HEADROOM_TOKENS = 65536`、`rolloverHeadroomTokens(window)`、`rolloverThresholdTokens({...})`：统一触发线 = `min(ratio × window, usableWindow − fallbackBufferTokens − headroom, thresholdTokens)`，`headroom = min(65536, window × 10%)`，与宿主官方压缩的 headroom 对齐；`index.js`（HUD、`get_context_remaining`）、`reminder.js`、`prune.js`、`rollover.js` 与 engine-isolated 副本全部改用同一函数。
- 防抖上限改为 `min(minAddedTokens, max(0, thresholdTokens − baseline))`；基线已高于触发线时立即再次换窗，不再带着超大上下文继续请求。
- `get_context_remaining` 新增 `safety headroom` 行，显示当前窗口的安全余量与缓冲扣除。
- 主实例场景（opencode-go / deepseek-v4.1-flash，1M 窗口，384k 预留）新触发线为 **542,272**（旧 607,808）；584,368 的会话在下一轮前即自动换窗。

### 验证

- 单测 **250 项 / 31 文件通过**（新增阈值安全余量、旧失败场景回归、防抖不再越过触发线）；`host.test.mjs` 小窗口读数更新为 708 / 强制带 8900。
- staging（`/tmp/ls-home7`，复制主实例 584,368-token 会话，真实 opencode-go，1.10.1 代码）：旧逻辑阈值 607,808 不换窗；修复后 `before send state` 虽因脚本查询返回 `ok:false` 但真实新请求在 pre-step 记录 `lastMeasure.totalTokens=584368 / thresholdTokens=542272`，立即触发 `compaction/summary`（window #14，归档 492,398 tokens），3 秒内收到模型回复 `STAGING_FIX_OK`。`engine-state.json` 与 `rollovers.jsonl` 同步记录了该次 pressure 换窗。
- **发布**：本地包 `dsh-longscroll-1.10.1.tgz`；GitHub Release `v1.10.1` 与 Gitee Release `v1.10.1` 已发布（tag + 安装包资产）。npm 1.10.1 已通过 GitHub Actions Trusted Publishing 发布成功（配置 npmjs Trusted Publisher 后，重跑 run 50964742485 成功；`latest=1.10.1`，registry tarball shasum `9559226fefe68c1f995c8f09da8ccb5274a28328`）。
## 1.10.0 — 2026-12-22（任务卡、跨会话 journal、分级减重与 HUD 编辑）

### 任务卡 / 工作图（零模型）

- 新增 `task_card` 工具（`get | set | patch | clear`）：每个会话一份显式 JSON（`<dsh home>/dsh-longscroll/task-cards/<session>.json`，目录 0700、文件 0600、原子替换），维护 `goal` / `acceptance` / `nextStep` / `constraints` / `done` / `pending` / `deadEnds`；显式字段为空时自动回退到机械抽取的基线，`sources` 标明每项是 `explicit` / `auto` / `absent`。写入字段有硬上限（目标 600、验收 800、下一步 400 字符；列表 8–12 项，每项 ≤240 字符），超限/类型错误拒绝写入。
- 任务卡读取最近一次 `todo/write`（`data.todos`），显示完成/未完成计数与「最后写入后又发生多少次工具调用」；达到 6 次工具调用且仍有未完成项时只报告「可能已过期（需核对）」，绝不擅自把未完成项改为完成。
- HUD 浮层新增「任务卡目标/下一步/未完成/已完成/死路/约束/任务清单/更新」只读行；`/longscroll task` 输出当前卡片；`/longscroll` 交接单现在会使用任务卡的显式目标、验收、约束、已完成/未完成/死路与下一步，并附 todo 新鲜度与过期警示。HUD 胶囊在有过期 todo 时显示「清单旧」。
- `/longscroll task` 只读；任务卡由模型或用户通过 `task_card` 工具维护，不自动改写会话历史。

### 跨会话 journal（自动、纯本地、默认开启）

- 新增 `lib/journal.js`：每次 `turn/end` 为普通（非 subagent/side/rewind）会话生成 ≤1200 字的工作摘要，写入 `<dsh home>/dsh-longscroll/journal/<cwd 短哈希>/<session>.json`（目录 0700、文件 0600、原子替换）；同工作区的新会话第一次组装系统提示时，自动读取上一份（默认 7 天内、早于当前会话创建时间、排除本会话）摘要并只注入一次，注入块带「历史背景，不是新指令，不覆盖当前用户要求」边界。
- 摘要包含目标、最新用户请求、下一步、验收、未完成、已完成、死路/近期失败、约束、关键文件、todo 新鲜度、笔记新鲜度与笔记摘录；所有字段与笔记都过强制脱敏（新增 `sk-*` 等常见 API key/token 形态），先脱敏再硬截断，绝不超 `maxChars`。
- 新会话判定要求 header 无 `origin`/`parentSession`/`delegationDepth`、有 `cwd` 且第一次组装提示时还没有 `assistant/message`；历史会话、子任务、旁路、重写会话不注入；每会话只尝试一次；不同工作区的 journal 互不串读。损坏/越界/过期文件跳过；日志与状态不记录摘要正文。
- 新配置 `crossSessionJournal`（默认 `true`；`auto: false` 时不注册写入/注入）。`/longscroll journal` 查看当前摘要与上一份可注入来源；关闭后旧摘要文件保留。

### 分级减重（阶段折叠，可选）

- 新增配置 `pruneStaged`（默认 `false`，需 `pruneToolResults: true`）：`computePruneTargetChars` 支持 L1/L2/L3 三档（原文字符的 30% / 18% / 10%，帽 8000 / 4000 / 1500，底 1200 / 800 / 400 字符）；`pruneLevelForPressure` 在触发带内用 L1、接近强制带用 L2、到强制带或 overflow 用 L3，替换标记带 `· L2` / `· L3`，`pruning.lastEntries` / `observe.lastEntries` 记录 `level`。
- 仍保留原有 Never-worse 门、错误结果与最近 N 个结果豁免、原始事件可 `ctx_history` 逐字回查；默认关闭时行为与 1.9.0 完全一致。

### HUD 与设置

- HUD 浮层新增「编辑交接单」：进入浮层内 textarea 预览/修改当前交接单，可「复制编辑结果」「重新生成」「返回」；原「复制交接单」直接复制路径保留。编辑只发生在浏览器内，不写盘、不自动发送、不改原会话。
- 设置页新增 `crossSessionJournal`（第 24 项）与 `pruneStaged`（第 25 项）两个白话题开关与折叠说明；类型声明、`SETTINGS_EDITABLE_KEYS`、`settingsDefaults`、`publicSettingsConfig`、状态路由与 `engine-state.json` 同步。
- 复读检测（只读）：HUD 胶囊在最近 assistant 回复出现行级重复时显示「复读?」，浮层显示最近扫描消息数/行数、单行最高次数与 Top3 占比；只给计数与比例，不回显原文，不修改请求。
- 每会话临时阈值：`/longscroll threshold <0..1>` 设置、`/longscroll threshold off` 清除；只存在进程内 `Map`，不写配置、重启失效，HUD/状态/`get_context_remaining` 标明 override 与全局值。

### 验证与发布物

- 单测 **248 项 / 31 个文件通过**（新增 `tests/journal.test.mjs` 8 项、`tests/task-card.test.mjs` 5 项、`tests/degeneration.test.mjs` 3 项，扩展 reminder/journal 的 sections 形状、prune 分级、command task/journal、HUD/设置断言）；`engine-isolated` 副本同步。
- **staging 真机验证已完成**（`/tmp/ls-home5`，1.10.0，真实 Chromium + `opencode-go / deepseek-v4.1-flash`，DSH 0.3.0-rc.2）：Settings 25 项 / 初始 0 展开；保存新配置热重载后生效并恢复；HUD 浮层显示任务卡自动字段与复制/编辑按钮，点击编辑出现 textarea 与复制/重新生成/返回；无 pageerror。**任务卡**：真实模型调用 `task_card` set（tool/call seq18 → tool/result seq19），写入 0600、`updatedBy:"model"` 的会话 JSON，journal 含显式 Goal/Acceptance/Pending/Next step。**journal**：新会话 `system/message` 含 `[longscroll journal · previous session]`、唯一标记 `STAGING_JOURNAL_MARKER`、上一会话目标与「不是新指令」边界；`crossSessionJournal:false` 后新会话不含 journal、提醒仍在。**分级减重**：L2 场景把 33,647 字符 read 结果替换为 722 字符摘要（`· L2`，`lastEntries.level=2`，省 8,231 tokens）；L3 场景同样替换并记录 `· L3`、`level=3`。另修 HUD 动作行吸底背景透明问题，以及真实宿主 `sections` 结构下提醒/journal 注入不生效的问题（新增 `lib/prompt.js`）。新截图：`settings.png`（25 项）、`hud-popover.png`（任务卡/编辑）、`prune-settings.png`（分级减重+观察）。类型检查 `npx typescript@5.9.3 tsc -p tsconfig.typecheck.json` 通过。**补充 staging**：HUD 编辑后在 textarea 追加 `EDITED_BY_TEST_MARKER` 并点击「复制编辑结果」，按钮变「已复制」、剪贴板 1,534 字符且包含标记；`/longscroll threshold 0.02` 的 command/done 回执与 HUD「触发 20,000 (ratio 0.02 · 本会话临时；全局 0.017)」均出现，`threshold off` 恢复 0.017；8 行重复回复触发 HUD「无笔记 · 复读?」与浮层「明显 · 最近 1 条回复 / 12 行 · 单行最高 8 次 · Top3 占比 83%」；历史会话 `session-e7e6d870…` 续聊不注入 journal；另一工作区 `/root/ls-other-workspace` 写入 journal 后父会话收到 `OTHER_WS_JOURNAL_MARKER`，其 `origin:"subagent" / delegationDepth:1` 子会话无 journal 且不写 journal 文件；`button.png` 已用 staging 重拍（1592×280）。本地 `npm pack` 已生成 `dsh-longscroll-1.10.0.tgz`（66 个文件，packed 1,158.3 KiB，SHA-256 `d7b34f7c79b013c97de7a6402a4d25aac0b7ab9fb89f5d9a727d5a7e930d33d6`；完整 preflight 13 通过 / 1 警告 / 0 失败）。**发布状态**：GitHub Release `v1.10.0`（tag + 资产 `dsh-longscroll-1.10.0.tgz`）与 Gitee Release `v1.10.0`（tag + 同资产）已发布；npm 尚未发布（本机 npm 未认证）；主实例 `/dsh/profiles/web/node_modules/dsh-longscroll` 已替换为 1.10.0，运行中的 DSH 进程仍为 1.8.0，需等下次宿主重启后生效；本机 DSH 仍为 0.3.0-rc.2（rc.4 未验证）。
- 版本升至 1.10.0；新增配置均为可选，`crossSessionJournal` 默认开启但仅作用于普通新会话的首次提示，`pruneStaged` 默认关闭，不改变未开启减重时的默认行为。

## 1.9.0 — 2026-12-21（上下文账本、跨会话交接单与减重观察模式）

### 上下文账本 Context Ledger（只读）

- 新增 `lib/context-ledger.js`：`normalizeUsage` / `usageDelta` / `normalizeBreakdown` / `collectTopToolOutputs` / `buildContextLedger` / `normalizeContextLedger`，读取宿主 `sessionProjections` 的 `contextBreakdown`（system / tools / messages）与 `tokenUsage`（未缓存输入 / 缓存读 / 缓存写 / 输出）、当前 `tokenMeter.measure().nodes` 与 `tool/call` 事件，生成只读账本。
- `/dsh-longscroll/state` 的 `hud.contextLedger`、HUD 浮层、`/longscroll status|stats` 与 `get_context_remaining` 新增：① 上下文构成（宿主启发式估算，明确非计费口径）；② 会话累计用量与缓存命中率（provider 上报）；③ 当前窗口工具输出 Top 5（按估算 token，带工具名与错误标记）；④ 最近一次换窗（触发源、归档条数/token）与换窗后累计新增用量/缓存命中率（换窗时记录 `tokenUsage` 基线，只在同会话展示）。没有数据时各字段独立降级，不抛错、不显示金额。
- `engine-state.json` 新增 `rolloverLedger`（最近换窗时间/触发源/session/归档事件与 token/`baselineUsage`），`recordRollover` 统一写入；没有新增提示词，不改默认对话行为。

### 可编辑跨会话交接单 Handover Pack（零模型）

- 新增 `lib/handover.js`：`buildHandoverPack` 生成六段 Markdown（目标 / 已完成与死路 / 未完成与下一步 / 关键文件与位置 / 用户约束与偏好 / 验收标准）加当前 `ctx_notes`；`extractAcceptanceCriteria` 仅摘录用户亲手消息中带验收提示词的行（最多 3 条、每条 ≤200 字、问句排除、跳过 runtime-context 等非用户来源）；`handoverFileName` 生成安全 UTC 文件名。
- 自动字段与笔记原文强制脱敏；缺失信息明确写「未识别 / 请补充」，不推断完成、不编造下一步；笔记 >32,000 字符明示截断；包含 `Handoff readiness` 就绪度、机械事实、近期失败与约束。移除就绪度行在页眉重复出现的级别字样。
- 新命令：`/longscroll handoff` 输出交接单；`/longscroll handoff --write` 写入 `<dsh home>/dsh-longscroll/handoffs/<session>-<UTC>.md`（目录 0700、文件 0600）。HUD 浮层新增「复制交接单」按钮（Clipboard API 优先，失败回退 textarea/execCommand），通过只读路由 `GET /dsh-longscroll/handoff?sessionId=…` 取回；该路由只接受 GET、拒绝 `Sec-Fetch-Site: cross-site|same-site` 与不匹配的 Origin、无会话返回 404、构造失败返回 500。
- 交接单不自动发送、不自动创建/切换会话、不修改原会话；明确提示新会话无法使用原会话 `ctx_history`，需核对项目文件或回原会话。`/longscroll help` 与注册描述同步加入 `handoff [--write]`。

### 减重观察模式与账本

- 新增配置 `pruneToolResultsObserve`（默认 `false`；类型声明/设置表单/`SETTINGS_EDITABLE_KEYS`/`settingsDefaults`/`publicSettingsConfig`/状态路由/`engine-state.json` 全部同步）。与 `pruneToolResults` 同时开启时应用优先。
- `ToolResultPruneManager` 在观察模式复用相同候选选择与 Never-worse 门，但只计算，不调用 `session.append`、不写 `compaction/prune` 或替换事件；`observe` 标志与候选写入 `pruning.observe.*`（`passes / candidates / charsWouldRemove / tokensWouldSaveEstimate / lastAt / lastSessionId / lastTrigger / lastWindowNo / lastEntries`），与 `pruning.*` 已应用统计分开累计，绝不把候选算进实际减重。实际 `lastEntries` 补充 `toolName`。
- `pruningLine` 区分 `关` / `只观察未改写` / `开 · 已减重` 三种文案；HUD 客户端同步；设置页新增「先观察：只统计能省多少（不改内容）」开关（第 23 项），说明按白话折叠。
- 上下文账本与观察统计共用既有 `/longscroll status|stats`、HUD 与 `get_context_remaining` 输出；`/longscroll status` 新增账本行；`stats` 追加账本行。

### 验证与发布物

- 单测 230 项 / 28 个文件通过（新增 `tests/context-ledger.test.mjs` 5 项、`tests/handover.test.mjs` 5 项，扩展 prune observe、command handoff、HUD 账本、client HUD、settings/route/状态路由断言）；`engine-isolated` 副本随 `config.js` 同步。
- 真机 staging（`/tmp/ls-home4`，DSH 0.3.0-rc.2，真实 Chromium + `xiaomi-token-plan-cn / mimo-v2.6-flash`）：HUD 显示上下文构成（系统 ~1,605 / 工具 ~8,424 / 消息 ~1,521）、缓存命中 64.4%、工具 Top；手动换窗后显示上次换窗（manual，6 条 / ~1,453 tok）与换窗后新增；「复制交接单」触发 `GET /dsh-longscroll/handoff` 返回 200 / 1,698 字符且按钮显示「已复制交接单」，无 pageerror；浏览器真实提交 `/longscroll handoff --write` 生成 2,979 字节的 0600 交接单（目录 0700）并输出六段内容；`/longscroll stats` 输出账本行。设置页 23 项 / 23 个「?」/ 0 展开；通过设置接口保存 `pruneToolResults:false + pruneToolResultsObserve:true` 并热重载后 `observeEnabled:true`、`enabled:false`，恢复应用模式后回到 `enabled:true`。未验证 DSH 0.3.0-rc.4。
- 版本升至 1.9.0；替换四张 1.9.0 真机截图：`button.png`（1588×276）、`settings.png`（1656×1608，v1.9.0，23 项）、`hud-popover.png`（1986×1252，含账本与复制按钮）、`prune-settings.png`（1168×886，含观察开关与展开说明）；`screenshots.json` 保持同一组文件。
- 未改变默认行为：交接单需显式命令/复制；观察模式默认关闭；不调用模型；不提供金额；新会话无法读取旧会话归档。

## 1.8.0 — 2026-12-18（窗口内工具结果结构减重，可选）

### 窗口内工具结果减重

- 新增 `lib/prune.js` 与三个配置键：`pruneToolResults`（默认 `false`，需同时 `auto: true` 且长卷引擎接管压缩）、`pruneToolResultMinChars`（默认 `12000`，整数 ≥512）、`pruneToolResultKeepRecent`（默认 `3`，0–20）。默认关闭，行为与 1.7.0 一致。
- 在 `agent/pre-step`、换窗引擎测量之前运行：上下文达到自动换窗触发线时，先尝试把当前表面上的旧大工具结果替换为结构化摘要，再让引擎复测；若已低于触发线则不整窗换窗，若仍超线则引擎照常换窗。减重目标 = 触发线 − `min(fallbackBufferTokens, 触发线×0.2)`；存在 `pending new_context` 时跳过减重。
- 只改模型可见表面：采用 DSH 公开的 `compaction/prune` 影子事件协议（`shadowedRange` / `shadowedSeqs` / `shadowedTokenCount`）与 `tool/result` 替换的 `surfaceOp: { op: 'replace', startSeq, endSeq }`、`sourceEventSeqs: [原 seq]`；原始事件留在持久会话流，替换块保留非 text 块。`ctx_history` 的 `archivedSeqs()` 纳入 prune 影子 seq，因此 `archivedOnly` 搜索仍能命中被替换下来的原文；`ctx_history read seqs=[原 seq]` 逐字可取。替换首行固定标记 `[longscroll] pruned tool output`，带 `original seq N` 与原字符数，并给出 `ctx_history read seqs=[N]` 恢复方式。
- 结构化摘要（零模型、确定性）：JSON（顶层键/值、错误键优先、数组长度与首项预览）、表格（管道/TSV/CSV 的表头、首 5 行、尾部行、省略计数）、日志/测试（错误/失败/堆栈行、测试/构建摘要行、头尾行）、代码（声明/符号骨架 + 头尾，支持行号前缀输出）、泛文本（错误/失败行 + 头尾）。错误/失败类行优先纳入，但受目标字符预算约束并显示省略计数；摘要块按类型保留在目标字符上限内（原文 30%，1200–8000 字符）。
- 候选与安全门：保留最近 N 个工具结果；所有 `isError` 结果、已减重结果、小于字符阈值的输出不替换；旧 turn 优先于当前 turn，同组按字符数从大到小、再按 seq 升序。目标预算 ≥ 原文字符数时直接跳过；替换必须字符数下降且 `tokenMeter.estimateMessage` 估算 token 严格下降、至少节省 64 tokens；追加失败只记 warning 并停止本次循环，不破坏 step。
- 设置页新增「旧的长输出自动精简」卡片（`pruneToolResults` 开关 + 最小字符阈值 + 保留最近工具结果数；说明默认折叠在标题旁「?」里）；开关总数由 7 增至 8。`settingsDefaults`、`SETTINGS_EDITABLE_KEYS`、`publicSettingsConfig`、客户端草稿/patch 构造与类型声明同步更新。
- 遥测与诊断：`engine-state.json` 新增顶层 `pruneToolResults` / `pruneToolResultMinChars` / `pruneToolResultKeepRecent` 与 `pruning`（`enabled / configured / passes / resultsPruned / charsRemoved / tokensSavedEstimate / lastAt / lastSessionId / lastMode / lastTrigger / lastWindowNo / lastMeasuredSavings / lastEntries`）；HUD 视图与客户端浮层新增「窗口内减重」行；`/longscroll status`、`/longscroll stats` 与 `get_context_remaining` 新增同口径读数。
- 单测：新增 `tests/prune.test.mjs`（10 项：marker/预算、JSON、日志、表格/代码、泛文本与边界、候选优先级、管理器协议/遥测、跳过条件、Never-worse 与追加失败、旧/当前 turn 与目标）；`tests/host.test.mjs` 增加 pre-step 先减重后引擎复测跳过的集成用例；`tests/history.test.mjs` 增加 prune 影子 seq 的 archivedOnly/read 用例；config/settings/client 覆盖新键与 HUD 行；`tests/client.test.mjs` 增加设置说明折叠与白话覆盖测试。全量 **215 项 / 26 个文件**通过。
- 版本升至 1.8.0；新增 `screenshots/hud-popover.png`（1440×1100，HUD 浮层含减重读数），并替换 `screenshots/button.png`（1588×276）、`screenshots/settings.png`（1656×1608，v1.8.0，22 项说明折叠）、`screenshots/prune-settings.png`（1152×732，旧的长输出自动精简卡片，问号说明展开态）为真实 staging 1.8.0 截图；`screenshots.json` 同步。

### 设置页说明折叠与白话化（1.8.0 同日追加）

- 全部 22 个设置项的说明（8 个开关 + 14 个数值/文本/规则项）不再直接平铺，改为标题旁的小「?」按钮点开才显示；`SettingsRow` 默认全部折叠，单个设置项独立开合，按钮带 `aria-label` / `aria-expanded` / `aria-controls` 与键盘 focus 状态。
- 说明统一按小白口径重写：开关标题改为「换窗时保留正在聊的这一轮」「空白回复时自动继续」「写一半断了自动接着写」「换窗前先写好笔记」「换窗时直接带上笔记」「旧的长输出自动精简」等；说明面板固定三段「这是做什么的 / 关掉会怎样 / 怎么调」（输入项为「这是做什么的 / 怎么调」）；去掉 `agent.steer()`、`max-tokens`、`ctx_notes`、`prompt cache`、`turn-stopping` 等内部术语，统一用“工作笔记、查旧记录、开新窗口、聊天快满”等日常说法。
- 页面其余文案同步白话化：标题副文案、状态 chip（「长卷：正常 / 已停用 / 被占用」）、停用提示、保存/恢复默认按钮与成功提示、保存区脚注；`thresholdRatio` 旁新增百分比读数（如 0.75 → 75%、0.017 → 1.7%）；设置行改为标签在左、控件在右单行对齐，不再把开关挤到下一行。
- 校验提示更易懂：`providerThresholds` / `routeThresholds` 的解析错误改用「按服务商 / 按具体模型单独设时机」+ 格式示例；数字输入错误取白话标签。客户端导出 `SETTINGS_HELP`、`formatRatioPercent`，`types/client.d.ts` 增加 `LongscrollSettingHelp` 类型；无配置键、默认值或持久化格式变化。

### 真机验证（干净 staging 1.8.0，`/tmp/ls-home4`）

- 真实 Chromium + provider `xiaomi-token-plan-cn / mimo-v2.6-flash`，staging 配置 `thresholdRatio 0.017 / minAddedTokens 0 / fallbackBufferTokens 1000 / pruneToolResults true / pruneToolResultMinChars 12000 / pruneToolResultKeepRecent 0`（最后经设置接口改回 3）。单次 `read` 工具调用读取 78,913 字节探针文件：`tool/result seq 19`（52,481 字符）→ `compaction/prune seq 21`（`shadowedSeqs [19]`、`shadowedTokenCount 13,129`）→ 替换 `tool/result seq 22`（1,517 字符，`type: code · tool read`，带原 seq/恢复说明与声明骨架/错误行/头尾结构）；原事件文本未变，无 `compaction/summary`。
- `engine-state.json` 备份显示 `pruning.enabled=true`、`configured=true`、`passes=1`、`resultsPruned=1`、`charsRemoved=50964`、`tokensSavedEstimate=12741`、`lastWindowNo=1`、`lastMode=pressure`、`lastEntries=[{originalSeq:19,replacementSeq:22,charsBefore:52481,charsAfter:1517,savedTokens:12741,kind:'code'}]`；引擎复测 11,482 tokens 低于触发线 17,826，窗口保持 #1，未换窗。HUD 浮层显示「窗口内减重 开 · 已减重 1 个结果 · 约 12,741 tok（估算） · 最近…」；`/longscroll stats|status` 显示相同口径的减重统计与 `v1.8.0`。
- 浏览器 `POST /dsh-longscroll/settings {patch:{pruneToolResultKeepRecent:3}}` 返回 200；等待热重载后 `GET` 返回 `keepRecent:3`、`pruneOn:true`、`version:"1.8.0"`、`pruning.enabled:true`；重新打开设置卡片确认开关开 / 12000 / 3 并截图。
- 设置页可读性改版后（同一 staging，真实 Chromium）：初始渲染 22 个设置项 / 22 个「?」按钮 / 0 个展开面板；22 个按钮逐一点开-收起全部通过，`aria-expanded` 与 `aria-controls` 正确；「空白回复时自动继续」面板内容为「这是做什么的…／关掉会怎样…」；通过页面数字输入框与「保存」按钮把 `pruneToolResultKeepRecent` 3→4→3，热重载后 `GET` 分别读到 4 与 3、`pruneToolResults` 保持 true；重截 `settings.png`（1656×1608）与 `prune-settings.png`（1152×732，问号展开态）。
- 运行中热升级：在独立 staging（`/tmp/ls-home5`，1.6.0 包 + 干净 env）验证「替换 1.8.0 包 + 有效 YAML 注释触发 profile HMR」后，settings/engine-state 从 1.6.0 切到 1.8.0、`engineMounted:true`、默认 `pruneToolResults:false`，浏览器设置页 22 项/22 个「?」/0 展开；随后主实例（`/dsh/profiles/web`，PID1 保持运行）按同一方式从 1.6.0 热升级到 1.8.0，`engine-state.version=1.8.0`、`engineMounted:true`、`plugin_manager` 显示 `include:dsh-longscroll` active。未重启主进程；旧 preset 引擎实例仍可能保留 1.6 模块，建议下一次完整重启刷新一次（不影响新设置页、HUD 与 host 侧换窗/减重）。备份：`/tmp/backup-main-longscroll-1.8.0-upgrade-20261218-1428`。

## 1.7.0 — 2026-12-18（HUD、Handoff 2.0、窗口卡/检索与 HMR 隔离）

### 上下文 HUD 与诊断命令

- 输入框 `conversation.input.right` 槽位新增上下文 HUD 胶囊（白猫按钮旁）：进度条 + 已用百分比 + `#窗口号` + 笔记状态（`无笔记` / `笔记旧` / `笔记?`）；点开浮层显示压力带、已用/剩余、触发线/强制带、笔记新鲜度、自动换窗/`requireNotes`/`inlineNotes` 开关、累计换窗与最近一次评估跳过/被拒原因，并可直接「现在换窗」。浮层抬高到输入卡片上方、按视口定位；轮询失败/停用/引擎未挂载/旧宿主无 `hud` 时自动隐藏。
- 状态路由 `GET /dsh-longscroll/state` 新增 `hud` 字段（预算 + 笔记新鲜度 + 运行账本；`getHud` 失败即省略，不影响原有 `windowNo`/`archivable`/按钮可用性）。
- `/longscroll` 新增只读子命令：`status`、`why`、`stats`、`notes`、`help`；不带参数仍立即换窗。命令注册声明 `input.hint` 让 DSH 路由带参数子命令；客户端注册 `commandUi` bare-command 装饰，保持裸 `/longscroll` 一次回车与白猫按钮/「现在换窗」一键执行（staging 真机验证命令 `command/run` 参数与回执）。
- `get_context_remaining` 增加 `pressure band:` 行（已用、距触发线/强制带 token 数）。

### Handoff 2.0

- 换窗锚点固定为四段账本：`Goal & constraints` / `Attempts & dead ends` / `State & files` / `Next step & open questions`；既有字段与 STALE 警示保留原格式。
- 顶部新增确定性 `Handoff readiness: LEVEL score/7 — notes=…; goal=…; latest-request=…; last-reply=…; next-step=…; constraints=N; failures=N.`（READY 需笔记新鲜且 ≥5 分，≥3 PARTIAL，否则 WEAK；笔记缺失不会伪造 READY）。
- 新增 `lib/handoff.js`：`extractRecentFailures`（最近最多 2 条失败 `tool/result` 首行、去重、≤96 字、与机械事实的 last tool error 去重）、`deriveNextStep`（只认最后回复中显式的下一步/next/then/TODO 句子，≤80 字，找不到不编造）、`computeHandoffReadiness`/`renderReadinessLine`、`readinessWorstCase`。新增行均强制脱敏并计入 `handoffCheckpointWorstCaseText` 的最坏模板。
- 提醒文案（`BRIEFING`、分级提醒、grace 提醒）与四段账本标签共用 `HANDOFF_LEDGER_SECTIONS`，保留 7 项笔记清单并明确要求按四段组织。

### 窗口卡与检索 2.0

- `ctx_history list`（别名 `windows`）为每窗追加确定性 `card:` 行（最新真实用户请求、files / commands / last error / failed tools；读自该窗 shadowed 子集，无新增存储）。
- `ctx_history search` 改为本地 BM25 排序（空格分词、多词 AND、k1=1.2/b=0.75 长度归一、输出 `score`，同分按 seq），并新增 `window`、`tool`、`file`、`errors` 过滤参数；保留 `archivedOnly`、`limit`（1..200，总数完整统计）与既有提示文案。`ctx_history list` 输出受 `maxToolOutputTokens` 约束。

### 升级工程与 HMR 隔离

- 新增 `scripts/sync-engine-isolated.mjs`：把 preset 引擎的本地依赖闭包（12 个模块）生成到 `lib/engine-isolated/`；`package.json` 的 `./engine` 导出改指向该副本，host 与 preset 引擎不再共享任何本地模块 URL。`npm run sync-engine` / `npm run check-engine` / preflight 校验漂移；`tests/engine-isolation.test.mjs` 静态断言两个入口的相对 import 图零交集、副本不向上引用、导出契约一致。
- 实测（运行中 staging 1.7.0 → 1.7.1-hmrprobe）：修改 host 与 isolated 的 `config.js`（默认 `maxNotesTokens` 4000→4123）与 `index.js`/`engine.js` 并触发 profile patch 重载后，Settings 返回版本 `1.7.1-hmrprobe`、`defaults.maxNotesTokens: 4123`（显式配置仍 4000）、`engineMounted: true`，host 共享模块真正刷新。1.6.0→1.7.0 首次升级仍建议重启一次。
- 版本升至 1.7.0；`screenshots/button.png` 替换为含 HUD 的 1.7.0 真机截图（1588×276），`screenshots/settings.png` 替换为 1.7.0 设置面板（1656×1608，v1.7.0、自动换窗：开）。

### 真机验证与测试

- 干净 staging Web 1.7.0（真实 Chromium，`/tmp/ls-home3`）：HUD 显示 `1% #1 无笔记` 与浮层详情；`/longscroll status|why|stats|notes|help` 经浏览器真实执行并回显；HUD「现在换窗」归档 4 轮会话 10 条 / ~1,591 tok，`compaction/summary` 含 `Handoff readiness: PARTIAL 3/7` 与四段 `Ledger — …`，`rollovers.jsonl` 记 `trigger:"manual"`、`windowNo:2`，HUD/`status`/`stats` 同步为窗口 #2；Settings 开启自动换窗保存返回 200 并在 8 秒后保持（v1.7.0）。
- 全量单测 202 项 / 25 个文件通过（新增 `handoff`、`hud`、`engine-isolation` 测试及 HUD/命令/历史/路由用例）；`lib/engine-isolated` 同步校验通过。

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
