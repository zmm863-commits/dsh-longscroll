# 长卷 LongScroll

![长卷 LongScroll](assets/banner.png)

**长卷 LongScroll · `dsh-longscroll`** — 给 DeepSeek Harness 装上「自己管上下文窗口」的能力：窗口快满时零模型调用地换一张新窗，旧内容 100% 无损存档、随时逐字回查。**

Lossless, zero-model context rollover for DeepSeek Harness: switch to a fresh window before the provider wall, archive the old one verbatim, and let the model resume from notes instead of a degraded summary.

[English](README.en.md)

![输入框内的上下文 HUD 与白猫换窗按钮](screenshots/button.png)

![长卷设置界面（Settings → 长卷 LongScroll，1.11.0，41 项设置）](screenshots/settings.png)

![HUD 浮层：退化守卫、上下文税、费用估算、最近换窗复盘与交接/新会话按钮（1.11.0）](screenshots/hud-popover.png)

![Settings → 长卷 LongScroll 的旧的长输出自动精简与交接卡片（1.11.0：含实体感知剪枝、自动召回与自动骨架笔记；点开问号说明）](screenshots/prune-settings.png)

## 它能做什么

- **零模型调用换窗**：窗口到线时机械切换新窗口，全程不调用一次摘要模型——省钱、零幻觉、零延迟。
- **100% 无损归档**：旧窗口原封不动进入本地持久流，不是「压缩摘要」，任何时刻都能逐字回查。
- **交接锚点写具体内容**：新窗口第一条消息不再只有一句「窗口已换」——带 `Task:`、`Latest user request:`（最新真实用户请求摘录）、`Last action:`、`Last assistant reply:`（最后助手正文摘录），每条机械截断并强制脱敏；再叠加用户约束、固定规则与机械事实（files touched / commands run / last tool error），没写 `ctx_notes` 也能直接接上刚才在做什么。
- **笔记新鲜度门**：交接笔记落后于实际进度时，锚点降级为 ⚠️ STALE 警示 + 机械活动尾，绝不背书过期状态。
- **工作笔记 `ctx_notes`**：write / append / read / search / list 五操作，跨压缩、跨换窗存活。
- **无损回查 `ctx_history`**：窗口清单（含每窗卡片）、按 seq 精确回读、BM25 排序 + 条件过滤的全文检索归档内容。
- **预算可见 `get_context_remaining`**：实时读取当前会话的 total / window / remaining。
- **主动换窗 `new_context`**：模型自己请求开新窗，本步采样完成后生效，不打断当前步。
- **人工命令 `/longscroll`**：一条命令立即换窗，回执为人读中文，成功 ✅ / 失败 ❌，绝不静默降级；另有 `status|why|stats|notes|help` 只读诊断子命令。
- **一键换窗按钮**：输入框工具行 26px 正圆按钮（蓝底金环 + 白猫图案，与插件图标、README banner 同一只白猫），点击等同 `/longscroll`，草稿自动保护。
- **三带自动换窗**：quiet → grace 提醒 → forced 自动换窗，宿主事件驱动，阈值统一 0.75（含 provider 覆盖）；提醒不再只说「换窗」，而是带当前预算数字并明确列出要写进 `ctx_notes` 的 7 项具体内容。
- **预算方程阈值**：触发线 = min(ratio × 窗口, 可用墙 − 缓冲 − 安全余量)，可用墙 = 窗口 − 输出预留（max_tokens）；安全余量 = min(65536, 窗口 × 10%)，与宿主官方压缩的 headroom 对齐，不会在 provider 墙前空等，也不会贴着墙把超大请求发给 provider。
- **零输出截断自愈**：回合以 `max-tokens` 结束且既无正文也无工具调用时，先换窗再自动续跑，不再等人来敲「继续」。
- **截断后同轮续写（1.6.0，可选）**：回合以 `max-tokens` 结束但**已经写出部分正文/工具调用**时，在 `agent/turn-stopping` 用 `agent.steer()` 注入一条同轮续写提示，让模型接着把剩下的内容写完。默认关闭（`continueOnTruncation: true` 打开）；单轮上限 `maxTruncatedContinues`（默认 2，0–5），连续 2 次没有任何流式产出的续写自动停手；用户中止、已有排队输入、零输出回合、子代理/自动化会话（消息来源不是真实用户）不接管。真实 staging：600-token 上限下首段被截断后自动续写完成正文，`engine-state.json` 记录 `truncatedContinues: 1`。
- **笔记内联交接（1.6.0，可选）**：`inlineNotes: true` 时，换窗锚点在原有指针/机械内容之后附上当前 `ctx_notes` 原文（受 `maxNotesTokens` 限制），模型不调用 `ctx_notes read` 也能看到完整笔记；默认关闭，保持「指针 + 按需 read」的较小首条消息；可用性探针会把内联上限计入最坏模板计价。
- **精确路由阈值与绝对上限（1.6.0）**：`routeThresholds` 支持按精确 `provider/model` 覆盖比例（优先级：`provider/model` > provider > 全局）；可选 `thresholdTokens` 再给触发线加一个绝对 token 上限（0=关闭）。引擎、提醒、预算读数与状态探针共用同一优先级。
- **忙碌时 `/longscroll` 排队（1.6.0）**：智能体正忙时不再直接报错丢弃请求——初回执立即显示「已排队」，等本会话 `whenIdle` 后执行一次同样的零模型换窗；同一会话只排一条，插件卸载时取消等待。
- **子代理自动换窗实测（1.6.0）**：host 引擎会收到并评估进程内子代理会话的 `agent/pre-step`；staging 真机中子代理会话实现了自动零模型换窗（窗口推进到 #18）。Agent Teams 成员由 subagent 工具创建，走同一条子代理会话路径；截断续写/零输出自愈仅对含真实用户消息的会话生效，不会接管子代理。
- **选择真值修正**：窗口按「最近一次真实请求的 provider/model」计算——会话中途切模型（如 deepseek → azure）不再被旧模型窗口骗过去。
- **上下文 HUD（1.7.0）**：输入框白猫按钮旁新增水位胶囊，显示已用百分比、窗口号与笔记状态（无笔记/过期提示）；点开浮层可看压力带、上下文/阈值数字、自动换窗开关、累计换窗、最近一次评估跳过/被拒原因，并可直接点「现在换窗」触发无损换窗。HUD 与白猫按钮共用状态路由，探针失败时自动隐藏，不影响输入。
- **Handoff 2.0（1.7.0）**：新窗口锚点改为固定四段账本——`Goal & constraints` / `Attempts & dead ends` / `State & files` / `Next step & open questions`，顶部加一行确定性 `Handoff readiness` 就绪度（READY/PARTIAL/WEAK + 分数 + 笔记/目标/最新请求/最后回复/下一步/约束/失败计数）；机械抽取近期失败工具结果（首行、有界、脱敏）与最后回复中的显式下一步措辞。四段结构同时写进提醒文案，7 项笔记清单与四段账本互相映射。
- **只读诊断子命令（1.7.0）**：`/longscroll status`（当前窗口、已用/剩余、触发线/强制带、压力带、笔记、累计换窗）、`why`（为什么现在换/不换、最近跳过/被拒的原因）、`stats`（归档窗口/事件/token、零模型摘要计数、笔记段数）、`notes`（当前笔记摘要与正文）、`help`。不带参数的 `/longscroll` 和输入框白猫按钮仍保持一次回车/一键执行（命令声明 `input` hint 供带参数子命令识别，客户端用 `commandUi` bare-command 装饰保持裸命令一键语义）。
- **窗口卡与检索 2.0（1.7.0）**：`ctx_history list` 为每个归档窗口附一行确定性卡片（最新真实用户请求、文件、命令、最后错误、失败工具数）；`ctx_history search` 改为本地 BM25 词法相关性排序（多词 AND、长度归一、显示 score），并新增 `window` / `tool` / `file` / `errors` 过滤条件，可与 `limit`、`archivedOnly` 组合。
- **HMR 升级基建（1.7.0）**：preset 压缩后端改为 `lib/engine-isolated/` 自包含生成副本（`./engine` 导出指向它，`scripts/sync-engine-isolated.mjs` 维护并校验漂移）；host 与 preset 引擎不再共享任何本地模块 URL，避免修改共享模块时 host 被 preset Loader 条目卡在 pending。staging 实测 1.7.0→1.7.1-hmrprobe：修改 host+isolated `config.js` / `index.js` 并触发 HMR 后，Settings 版本与共享 `defaults.maxNotesTokens` 均刷新、`engineMounted: true`。
- **窗口内工具结果减重（1.8.0，可选，默认关闭）**：开启 `pruneToolResults` 后，上下文达到自动换窗触发线时，先把当前窗口里旧的大工具结果（非错误、最近 N 个以外、超过字符阈值）替换成保留结构/错误行的摘要，再让换窗引擎重新测量——能留在原窗口就少一次整窗换窗。按 JSON / 表格 / 日志 / 代码 / 泛文本做确定性结构摘要，保留所有错误结果与最近 N 个结果；每个替换必须字符数与估算 token 双降且至少省 64 tokens，否则原样放行。原始事件不删，摘要首行带原 seq 与 `ctx_history read seqs=[N]`；HUD 浮层、`/longscroll status|stats`、`get_context_remaining` 与 `engine-state.json` 的 `pruning` 都有读数。真实 staging 1.8.0：52,481 字符的 `read` 结果（seq 19）被替换为 1,517 字符结构摘要（seq 22）、估算省 12,741 tokens，引擎复测低于触发线，窗口保持 #1；默认关闭，可在 Settings →「长卷 LongScroll」→「旧的长输出自动精简」开启（需 `auto: true`）。
- **减重观察模式（1.9.0，可选，默认关闭）**：`pruneToolResultsObserve: true` 时，只在达到自动换窗触发线时计算「如果精简会动哪些旧工具结果、约省多少 token」，把候选数量与估算节省写入 `engine-state.json`、HUD、`/longscroll status|stats` 与 `get_context_remaining`；**不改会话、不改请求、不追加事件**。适合在打开真正的 `pruneToolResults` 前先看收益；两者同时打开时以应用模式为准。观察统计与已应用统计分开记账，绝不把候选计入已减重。
- **上下文账本 Context Ledger（1.9.0，只读）**：HUD 浮层、`/longscroll status|stats` 与 `get_context_remaining` 新增四类口径：① 宿主 `contextBreakdown` 投影给出的上下文构成（系统提示词 / 工具定义 / 其余消息，近似估算，非计费口径）；② 宿主 `tokenUsage` 投影的会话累计输入/输出、缓存读/写/未缓存与缓存命中率（provider 上报）；③ 当前窗口按估算 token 排序的工具输出 Top（来自 `tokenMeter.measure().nodes` 与事件，最多 5 条，标出工具名与错误）；④ 最近一次换窗的触发源、归档条数/token，以及该次换窗后新增的用量与缓存命中率。全部只读、零模型、零新增存储、不改提示词；不显示金额，不把估算当账单。
- **可编辑跨会话交接单 Handover Pack（1.9.0，零模型）**：`/longscroll handoff` 输出一份六段 Markdown 任务书——1 目标、2 已完成与死路、3 未完成与下一步、4 关键文件与位置、5 用户约束与偏好、6 验收标准，另附当前 `ctx_notes`（超过 32,000 字符会明示截断）；`/longscroll handoff --write` 额外写入 `~/.dsh/dsh-longscroll/handoffs/<session>-<UTC>.md`（目录 0700、文件 0600），HUD 浮层新增「复制交接单」按钮。它只做零模型机械摘录，所有自动字段与笔记原文强制脱敏；「未完成 / 验收标准」找不到显式原话时明确写未识别，不编造；不自动发送、不自动创建或切换会话、不改原会话。新会话没有原会话的 `ctx_history` 归档，交接单会提示回原会话或直接核对项目文件。HUD 使用的只读路由 `GET /dsh-longscroll/handoff?sessionId=…` 拒绝跨站/跨源请求。
- **任务卡 / 工作图（1.10.0，零模型）**：新增 `task_card` 工具（`get | set | patch | clear`），每会话一份显式 JSON，维护目标、验收标准、约束、已完成、未完成、死路与下一步；未显式填写的字段自动回退到机械基线（最新请求、验收/约束摘录、最新 todo、近期失败、最后回复里的下一步），并标明来源 `explicit/auto/absent`。读取最近一次 `todo/write` 并报告「最后写入后又发生多少次工具调用」；达到 6 次且仍有未完成项时只提示「可能已过期（需核对）」，不擅自改完成状态。HUD 浮层新增任务卡与任务清单只读行，`/longscroll task` 查看，交接单使用显式任务卡字段并附 todo 新鲜度/过期警示；HUD 胶囊在清单过期时显示「清单旧」。任务卡文件位于 `<dsh home>/dsh-longscroll/task-cards/`（目录 0700、文件 0600、原子替换）。
- **自动跨会话 journal（1.10.0，可选关闭，默认开启）**：每次 `turn/end` 为普通会话写一份 ≤1200 字摘要到 `<dsh home>/dsh-longscroll/journal/<cwd 哈希>/<session>.json`（0700/0600）；同工作区的新会话第一次组装提示时自动注入上一份（7 天内、早于当前会话创建、排除本会话）一次，并带「历史背景、不是新指令、不覆盖当前用户要求」边界。摘要包含目标、最新请求、下一步、验收、未完成/已完成、死路、约束、关键文件、todo 与笔记新鲜度及笔记摘录，全部脱敏后硬截断。历史会话、子任务/旁路/重写会话、不同工作区不注入；每会话只尝试一次；`/longscroll journal` 查看当前摘要与可注入来源；`crossSessionJournal: false` 可关闭，旧文件保留。`auto: false` 时不会自动写入或注入。
- **分级减重（1.10.0，可选）**：`pruneStaged: true`（需 `pruneToolResults: true`）时按压力自动选折叠深度：正常触发带 L1（原文 30%，1200–8000 字符）、接近强制带 L2（18%，800–4000）、到强制带或溢出 L3（10%，400–1500）；替换标记带 `· L2` / `· L3`，`pruning.lastEntries` 记录 `level`；错误结果、最近 N 个结果豁免与 Never-worse 门不变，原文仍可 `ctx_history` 逐字回查。默认关闭。
- **每会话临时阈值与复读提示（1.10.0）**：`/longscroll threshold 0.6` 仅对当前会话生效（进程内 `Map`，不写配置、重启失效），`/longscroll threshold off` 恢复全局；HUD、状态与 `get_context_remaining` 标明 override 与全局值。HUD 额外扫描最近 assistant 回复的行级重复度：疑似复读时胶囊显示「复读?」，浮层给出扫描消息数/行数、单行最高次数与 Top3 占比，只报计数与比例，不回显原文、不改请求。
- **修复 `sections` 提示注入（1.10.0）**：DSH 0.3.0-rc.2 的系统提示组装结果是 `{sections, contexts, variables}`；现已新增 `lib/prompt.js` 统一追加唯一 section（兼容旧 `system/developer` 形状），预算提醒与跨会话 journal 在真实宿主中都会出现在系统提示里。
- **HUD 内编辑交接单（1.10.0）**：在原「复制交接单」旁新增「编辑交接单」，浮层内 textarea 预览/修改后可「复制编辑结果」「重新生成」「返回」；只发生在浏览器内，不写盘、不自动发送、不改原会话。
- **阈值安全余量修复（1.10.1）**：修复 1M 窗口 / 384k 输出预留场景下触发线被算成 607,808（高于官方安全线 550,464）的问题——584k 上下文的会话一直不换窗，简单任务每步都发送超大请求，在 opencode-go 上表现为反复 `Connection error.: other side closed (UND_ERR_SOCKET)` 与超长耗时。现在触发线额外预留 `min(65536, 窗口 × 10%)` 安全余量（同场景为 542,272），防抖上限改为 `min(配置值, 触发线 − 换窗后基数)`，绝不把换窗推迟到触发线之后。staging 复现同一 584k 会话：触发自动换窗 #14（归档 492,398 tokens）后 3 秒内返回成功。
- **社区能力落地（1.11.0）**：
  - **推式自动召回 `autoRecall`**（默认开）：换窗时用当前窗口的最新用户请求 / 任务标题 / 触碰文件对已归档旧窗口做本地 BM25，把最相关的旧窗卡（提问、文件、命令、错误）附进交接锚点（最多 3 张、整块 ≤900 字符；零模型、只给指针、强制脱敏并计入最坏模板计价）。
  - **换窗经济账 `showCostEstimate`**（默认关）：按用户填写的本地参考单价（元 / 百万 token；默认 DeepSeek-V4.1-Flash 刊例峰价 0.04 / 2 / 8）估算会话累计、换窗后新增、当前每请求缓存费、换窗重读固定成本与回本请求数；明确标注「本地估算，不是账单」，HUD / 状态 / `get_context_remaining` / `/longscroll history` 共用同一口径。
  - **退化守卫 `degradationGuard`**（默认关）：只有在复读检测「明显」+ 已完成轮次 ≥ `degradationMinTurns`（默认 15）+ 用量 ≥ `degradationUsageFloor`（默认 50%）时才把本会话触发线降到 `min(正常比例, degradationTriggerRatio)`（默认 0.6）并跳过防抖；其他安全约束不变。
  - **保留最近原文尾巴 `retainRecentTokens`**（默认 0）：自动压力换窗在交接摘要之外，把最近约 N token 的表面节点原样留在新窗口；与 `keepCurrentTurn` 取更早边界，过大时仍回退零留尾。
  - **窗口覆盖与超窗校准 `windowTokens`**：按精确 `provider/model` > provider > `default` 覆盖宿主声明的窗口；真的收到 `CONTEXT_WINDOW_EXCEEDED` 时把当前测得总量作为上界，在会话内临时收紧为 ×0.95 并写 `engine-state.windowCalibration`（不改配置、不跨会话）；HUD 标明 `override` / `calibrated` 与声明窗。
  - **在新会话继续**：HUD 浮层按钮用宿主 `sessions.create` 同工作区新建会话（沿用预设），把交接单 POST `/dsh-longscroll/resume`（同源校验、安全文件名、目录 0700 / 文件 0600、24h TTL），新会话首次 `system-prompt/assemble` 注入一次（≤16,000 字符，明确「背景资料、不是指令」）后删除文件；不自动发送、不改原会话；缺客户端服务时只给复制回退提示。
  - **换窗复盘 `/longscroll history [n]`**：从 `rollovers.jsonl` 读最近 N 次换窗（默认 8、最多 50），展示触发源、归档条数 / token、交接就绪度、自动召回数、剪枝增量、上次换窗后的用量与缓存命中率；HUD 浮层新增最近一次换窗复盘行。
  - **实体感知剪枝 `pruneEntityAware`**（默认开）：从工具调用参数抽出文件 / 命令实体；被后续调用取代的旧结果优先精简，当前 turn 仍引用的结果保护，无实体时完全退回旧排序。
  - **自动骨架笔记 `autoSkeletonNotes`**（默认关）与上下文税：笔记缺失 / 过时时在锚点附一份明确标注「机器草稿、不是 ctx_notes、未核对」的结构化草稿（不写笔记通道、不参与 readiness 的笔记计分）；上下文税（系统 + 工具定义）占窗口超过 `contextTaxWarnPercent`（默认 25%，0 关）时 HUD / 诊断给出告警与减负建议，不自动禁用工具。
- **强制脱敏**：引擎自动生成的锚点、交接单、journal 文本过手机号 / 邮箱 / 证件号 / 企业名与 `sk-*` / GitHub / AWS / Slack / Bearer 等常见密钥形态脱敏，命中只记数量，不回显原文。
- **可观测**：`engine-state.json` 记录每次换窗触发源、拒绝原因、预算测量与逐会话证据账本（最近 8 个会话）；HUD 与 `/longscroll status|why` 都读取同一份状态。
- **用户约束保持（1.2.0）**：换窗锚点自动带上最近至多 3 条从归档用户消息中机械抽取的硬约束（“不要改某文件”“必须先跑测试”，中英文指令词、问句排除、每条 120 字硬上限、强制脱敏），新窗口不先回查也能看到用户立的规矩。
- **预算读数增强（1.2.0）**：`get_context_remaining` 返回可用输入上限、completion 预留、自动换窗阈值与强制带、当前窗口号、引擎可用性，并附加“按最近节奏还能走几步”的估算（`pace: ~… tokens/step → ~… step(s)`）。
- **可选写前门禁 `requireNotes`（1.2.0）**：默认关闭；开启后无 `ctx_notes` 时 `new_context` 拒绝，自动压力换窗推迟到可用墙再执行。
- **配置校验 fail-loud（1.2.0）**：未知配置键直接点名报错，拼错的阈值/开关不会再被静默忽略。
- **Web preset 统一接管（1.3.0）**：Web/Desktop 的每个 Agent preset 都隔离自己的 `compaction` 服务；`presets/longscroll.patch.yml` 把 standard/chat/ptc/minimal/cordis 五个 shipped preset 的摘要后端换成 `dsh-longscroll/engine`（engine-only、`auto:false`），自动压力/溢出换窗统一由 host 引擎驱动，preset 内 `/compact` 也走零模型换窗。
- **自动换窗保留当前 turn（1.3.0）**：`keepCurrentTurn` 默认开启——自动压力换窗只归档当前 turn 之前的表面节点，进行中的本 turn（用户消息 + 工具往返）原样留在新窗口；当前 turn 太大、减少后仍不下阈值时自动回退基类零留尾选择。
- **固定规则 `pinnedConstraints`（1.3.0）**：配置里钉住最多 8 条规则（每条 ≤240 字），每次换窗都写进锚点（强制脱敏、纳入最坏模板计价）。
- **机械事实附录（1.3.0）**：笔记缺失或过时时，锚点从工具调用/结果里提取 files touched / commands run / last tool error（每条硬上限、强制脱敏）。
- **审计账本 `rollovers.jsonl`（1.3.0）**：每次成功换窗追加一行 JSONL（触发源、会话、窗口号、归档事件数与 token），可被脚本消费。
- **工具增强（1.3.0）**：`ctx_history` 的 list 附归档时间与来源、search 支持 `limit`（1..200，总数完整统计）与 `archivedOnly`、新增 `windows` 别名；`new_context` 支持可选 `notes` 参数一次完成写笔记+换窗；`ctx_notes` 写入受 `maxNotesTokens` 约束、超限拒绝而非静默截断；`get_context_remaining` 增加 `notes: present|absent`（含 `requireNotes` 门禁状态）。
- **界面化设置（1.5.0 起，1.8.0 可读性升级，1.11.0 新增 16 项）**：**Settings →「长卷 LongScroll」** 可视化编辑全部常用配置（基础开关、阈值滑块、精确路由覆盖、固定规则列表、笔记上限与目录等）；**全部 41 个设置项的说明默认折叠在标题旁的小「?」按钮里**，点开才显示通俗解释（这是做什么的 / 关掉会怎样 / 怎么调），页面不再被长文案撑高；保存经 DSH 官方 `configEditor` 校验后写入 profile 的 `cordis.patch.yml` 并自动热重载；支持「恢复默认」、只读运行状态（版本 / 运行状态 / 累计换窗 / 当前换窗时机 / 换窗记录文件）与明确的中文错误提示。
- **类型与发布自检**：TypeScript 类型声明（`types/*.d.ts`、`npm run typecheck`）；`npm run preflight` 发布前自检（单测、preset 漂移、隔离副本校验、`npm pack` 干跑、图标 / README 引用 / 品牌检查等）；`.github/workflows/publish.yml` 提供 npm Trusted Publishing（OIDC + provenance）发布工作流，需要在 npmjs 包设置里一次性登记本仓库的 Trusted Publisher（见工作流注释）。市场条目不再手写 `npm:` 字段——当前市场规范会自动从 npm registry 采集映射，手写字段会被校验拒绝。

## 环境要求

- DeepSeek Harness `0.3.0-rc.2`（`engines.dsh: ^0.3.0-rc.2`）。
- Node.js `>=20`（`engines.node`；本机 Node 24.22.3 验证）。
- Web/Desktop profile：插件 `inject` 需要 `webServer`（按钮状态路由与设置页都靠它注册）；没有 `webServer` 的 headless profile 在 DSH 0.3.0-rc.2 真实启动时会停在 `waiting for service: webServer`，不会激活插件（插件内部对缺失 `webServer` 的跳过逻辑只是防御性降级）。
- 依赖宿主内置的 `tokenMeter`、`llm`、`sessions`、`sessionProjections`、`agents`、`tools`、`commands` 服务。

### 兼容矩阵

| 平台 / 版本 | 状态 |
|---|---|
| DSH 0.3.0-rc.2 + Web profile | ✅ 1.10.1 已发布（GitHub Release / Gitee Release `v1.10.1`，npm `latest=1.10.1`）；**1.11.0 已发布（GitHub / Gitee Release `v1.11.0`、npm `latest=1.11.0`；本地 / staging 已验证 41 项设置、自动召回、费用估算、退化守卫、换窗复盘、在新会话继续、窗口覆盖与实体感知剪枝）**；已验证（1.9.0 开发期，`/tmp/ls-home4` 真实 Chromium）：HUD 显示上下文构成（系统 ~1,605 / 工具定义 ~8,424 / 消息 ~1,521 tok）、会话累计缓存命中率 64.4%、工具输出 Top；手动换窗后 HUD 显示「上次换窗（manual）· 归档 6 条 / ~1,453 tokens」与「换窗后新增：尚无新的模型请求」；HUD「复制交接单」触发的 `GET /dsh-longscroll/handoff` 返回 200（1,698 字符），`/longscroll handoff --write` 真机写入 0600 文件、`/longscroll stats` 显示账本行；Settings 渲染 23 项 / 23 个「?」/ 初始 0 展开，观察开关经设置接口保存并热重载后 `observeEnabled:true`、`enabled:false`，恢复应用模式后 `enabled:true`；单测 230 项 / 28 文件。1.10.0 开发期：248 项 / 31 文件单测通过；staging（`/tmp/ls-home5`，1.10.0，真实 Chromium + opencode-go）已验证 25 项设置页、新配置热重载、HUD 任务卡/编辑后复制到剪贴板、`task_card` 模型回合、journal 新会话注入与关闭开关、历史/跨工作区/子会话不注入、`/longscroll threshold`、复读 HUD、L2/L3 分级减重；四张截图均已用 1.10.0 staging 重拍。此前 1.8.0 已验证窗口内工具结果减重（52,481 字符 read → 1,517 字符结构摘要、估算省 12,741 tokens、未换窗）与 22 项设置；1.7.0 已验证 HUD 浮层、`/longscroll status|why|stats|notes`、手动换窗、Handoff 2.0 与设置保存热重载；1.6.0 验证截断续写与子代理自动换窗；1.5.0 验证自动换窗、按钮与设置恢复。**DSH 0.3.0-rc.4 未验证**：本机仍为 0.3.0-rc.2，升级前需先跑 preset 同步与回归 |
| DSH 其他版本（<0.3.0-rc.2 或后续版本） | 未验证：`engines.dsh` 限定 `^0.3.0-rc.2`；升级 DSH 后先跑 `node scripts/sync-presets.mjs` 与 `npm run preflight`（`--check` 会点名 preset 漂移） |
| Node.js | ✅ `>=20`（本机 24.22.3） |
| 无 `webServer` 的 profile（如 headless） | ❌ 当前不激活：宿主等待 `webServer` 注入；请使用 Web/Desktop profile |

### 设计选择与默认行为

- **自动压力换窗保留当前整个 turn**：`keepCurrentTurn` 默认 `true`；当前 turn 太大、减少后仍超阈值时自动回退零留尾选择，避免把进行中的工作截断。
- **笔记写入有上限**：`maxNotesTokens` 默认 4000；`ctx_notes write/append` 与 `new_context(notes)` 超限会拒绝写入并提示合并，不做静默截断。
- **配置严格校验**：未知配置键点名报错；拼错的键不会被静默忽略。
- **preset 统一接管**：五个 shipped preset 的压缩组后端替换为 `dsh-longscroll/engine`（engine-only、`auto:false`），自动换窗由 host 引擎驱动，preset 内 `/compact` 也走零模型换窗。
- **数据与路径**：状态路由 `/dsh-longscroll/state`、设置路由 `/dsh-longscroll/settings`；笔记、任务卡、journal、探针与审计账本在 `<dsh home>/dsh-longscroll/`（task-cards/、journal/ 均为 0700/0600 本地文件）；按钮类 `.dls-btn`。
- **更多读取面**：`pinnedConstraints`、`requireNotes`、`rollovers.jsonl`、`ctx_history` 的卡片 / BM25 / 过滤 / `limit` / 时间与来源、`new_context(notes)`、`get_context_remaining` 的阈值 / 强制带 / 压力带 / 引擎 / 窗口 / pace / notes 行、HUD 的 `hud` 字段。
- **命令与输入控件**：`/longscroll` 带 `input` hint 以支持 `status|why|stats|notes|task|journal|handoff|threshold|help`；客户端注册 `commandUi` bare-command 装饰，保证裸 `/longscroll` 与白猫按钮/「现在换窗」依旧一键执行，不要求二次回车。
- **升级隔离**：`lib/engine-isolated/` 是由 `scripts/sync-engine-isolated.mjs` 生成的 preset 引擎自包含副本（`./engine` 导出指向它）；host 与 preset 引擎模块图零交集，`npm run check-engine` / preflight 校验生成物不漂移。

## 安装

从 npm 安装：

```sh
dsh plugin --profile web add dsh-longscroll
```

或从本地目录安装：

1. 把本目录复制或链接到 `<profile>/node_modules/dsh-longscroll`；
2. 在 profile 的 `cordis.patch.yml` 追加：

   ```yaml
   - insert:
       - id: dsh-longscroll
         name: dsh-longscroll
   ```

3. 重载 profile 或重启 DSH。

**开箱即用（零配置）**：所有配置键都可选，默认值即上线行为。

**重要：Web preset 接管。** `compaction` 服务是单槽；本插件安装后接管它。Web/Desktop 的每个 Agent preset 还会隔离自己的 `compaction` 组，其内置摘要引擎（阈值更低）会抢在 host 引擎之前做 LLM 压缩，所以本插件附带 `presets/longscroll.patch.yml`：按 DSH 支持的 preset 覆盖机制，重述 5 个 shipped preset 并只把压缩组后端替换为 `dsh-longscroll/engine`（engine-only、`auto:false`）。

- 作为 bundle 安装（`dsh.bundle.patch` 含该文件）时自动生效；
- 手工安装（本机免 pnpm 的复制方式）则把它的内容**追加一次**到 profile 的 `cordis.patch.yml`：

  ```sh
  cat presets/longscroll.patch.yml >> <profile>/cordis.patch.yml
  ```

生成物由本机已安装的 `@deepseek-ai/dsh-web-app` 生成：DSH 升级后运行 `node scripts/sync-presets.mjs` 重新生成，`node scripts/sync-presets.mjs --check` 校验漂移（测试也会核对仓库内生成物与当前安装一致）。已有会话保留旧 preset 修订，新会话才使用新后端。覆盖没到位也不静默输：出现非本插件署名的压缩摘要时会写入 `functioning.foreignCompactions` 并告警。

## 快速上手（30 秒）

1. 安装后启动 `dsh web`，引擎自动武装（`auto` 默认开启）。
2. 正常开一个会话干活，输入框右侧会出现白猫圆钮，旁边是上下文 HUD 水位胶囊（百分比 / 窗口号 / 笔记状态）；点开可看压力带与原因，并可直接「现在换窗」。
3. 上下文消耗到 25 / 50 / 75% 时，模型收到分级提醒：带当前已用比例、剩余 token 与窗口大小，并列出要写进 `ctx_notes` 的 7 项具体内容（目标、决策与约束、改动与文件、当前结果、下一步、未决问题、细节位置）。
4. 触发线之上、触发线 + 8192 tok 之内属于 grace 带：模型收到一次「现在写具体交接」的提醒（同样带 7 项清单与剩余 token），并被告知自动无损换窗已就绪、新窗口会带上最新用户请求/最后回复等机械内容。
5. 越过 grace 带即自动换窗：零模型调用，与手动 `/longscroll` 完全同一条通路。
6. 换窗后新窗口第一条消息就是交接锚点：注明窗口号、`Handoff readiness` 就绪度与四段账本（目标与约束 / 尝试与死路 / 状态与文件 / 下一步与未决问题）。
7. 新窗口用 `ctx_notes read` 接笔记，用 `ctx_history search`（支持 BM25 排序与窗口/工具/文件/错误过滤）回查旧细节；随时可用 `/longscroll status|why|stats|notes` 诊断。
8. 想把工作交给新会话：`/longscroll handoff` 打印六段交接单并复制（或点 HUD 浮层「复制交接单」），`/longscroll handoff --write` 另存到 `~/.dsh/dsh-longscroll/handoffs/`；新会话直接粘贴并核对，不自动发送、不自动建会话。
9. 随时 `cat ~/.dsh/dsh-longscroll/engine-state.json` 查运行模式、阈值与换窗计数。
10. 想改配置：打开 **Settings →「长卷 LongScroll」**，在界面里改开关、阈值与固定规则，点「保存」即自动热重载。看不懂某一项时点标题旁的「?」看通俗说明。
11. 不想要了：`dsh plugin --profile web remove dsh-longscroll`，卸载即净。

可选：如果希望旧的大工具输出少占窗口、减少整窗换窗次数，在 **Settings →「长卷 LongScroll」→「旧的长输出自动精简」** 打开开关并保存（默认关闭；需保持 `auto` 开启）。被替换的结果首行会给出原 seq 与 `ctx_history read seqs=[N]`，随时可逐字回查原文。拿不准要不要开时，先打开同卡片的 **「先观察：只统计能省多少（不改内容）」**（`pruneToolResultsObserve`，默认关闭）：到自动换窗触发线时只统计候选数与估算节省，不改请求；观察数字显示在 HUD 与 `/longscroll status|stats`。两个开关同时开时以「旧的长输出自动精简」为准。

## 设置界面

入口：**DSH 账户菜单 → Settings → 左侧「长卷 LongScroll」**。页面提供：

- **基础开关**：`enabled`、`auto`、`keepCurrentTurn`、`autoContinue`、`continueOnTruncation`。每项标题旁有小「?」按钮，点开才显示通俗说明（默认折叠）；开关标题也改为白话说法，例如「换窗时保留正在聊的这一轮」「空白回复时自动继续」「写一半断了自动接着写」。
- **换窗时机与次数**：`thresholdRatio`（滑块 + 数值，旁边把 0.75 显示成 75%）、`thresholdTokens`（固定上限，0=关闭）、`minAddedTokens`、`fallbackBufferTokens`、`maxConsecutiveRecoveries`、`maxTruncatedContinues`（单轮续写 0–5 次）、`maxToolOutputTokens`（`ctx_notes` / `ctx_history` 单次读取上限）。说明同样折叠在「?」里，统一用「这是做什么的 / 怎么调」。
- **窗口内工具结果减重（1.8.0，设置页卡片名「旧的长输出自动精简」；1.9.0 加观察开关；1.10.0 加分级折叠）**：`pruneToolResults`（默认关闭）、`pruneStaged`（默认关闭；分级减重 L1/L2/L3）、`pruneToolResultsObserve`（默认关闭，只统计不改请求；两者同时开时以应用模式为准）、`pruneToolResultMinChars`（默认 12000，≥512）、`pruneToolResultKeepRecent`（默认 3，0–20）。开关与两个数字输入的说明默认折叠在「?」里：仅当 `auto: true` 且长卷引擎接管压缩、聊天快满到自动换窗时机时才会精简旧的大工具结果（或只观察候选）；原始内容保留，模型可按编号回读。
- **交接与笔记**：`crossSessionJournal`（默认开启；同工作区新会话首次提示注入上一会话 ≤1200 字摘要，可关）、`requireNotes`、`inlineNotes`（把当前 `ctx_notes` 原文内联进新窗口锚点）、`pinnedConstraints`（最多 8 条，每条 ≤240 字，可逐条增删）、`maxNotesTokens`、`notesDir`
- **高级（一般不用改）**：`routeThresholds`（每行精确 `provider/model: 比例`）、`providerThresholds`（每行 `provider: 比例`，留空表示不覆盖）、只读运行状态（版本 / 运行状态 / 累计换窗 / 当前换窗时机 / 换窗记录文件）
- **操作**：「保存」经 DSH 官方 `configEditor` 校验后写入 profile 的 `cordis.patch.yml`，随后热重载并自动刷新当前值；「恢复默认」需二次确认，恢复出厂默认值；保存失败会在页面顶部显示具体原因。无 `configEditor` / 插件 entry 的 profile 自动降级为只读并给出说明。
- **关闭后仍可回来**：停用「启用长卷」并保存后，工具、命令、自动换窗、提醒、`new_context` 与输入框白猫按钮/上下文 HUD 都会停用或隐藏，但 Settings 设置页仍保留（状态显示「长卷：已停用」并给出提示），打开开关保存即可恢复，无需手改 YAML。**如果长卷是按 `cordis.patch.yml` 的用户层行安装（本机常见形态），Plugins 页的「插件包/bundle」总开关里长卷会显示为未启用，但单独那条 `dsh-longscroll` 行仍可运行，所以按钮还会出现**：请用本设置里的「启用长卷」开关，或在插件详情页把 `dsh-longscroll` 这一行停用；必要时刷新页面。
- **1.8.0/1.9.0/1.10.0 新增配置键**：1.8.0 的 `pruneToolResults`（默认 `false`）、`pruneToolResultMinChars`（默认 `12000`）、`pruneToolResultKeepRecent`（默认 `3`）；1.9.0 的 `pruneToolResultsObserve`（默认 `false`）；1.10.0 的 `pruneStaged`（默认 `false`）与 `crossSessionJournal`（默认 `true`）。任务卡与 `task_card` 工具无需配置；分级减重默认关闭，journal 默认开启且只作用于普通新会话的首个提示。`npm run preflight` 的隔离副本校验与单测保证生成物/行为一致。

仍可直接编辑 profile 的 `cordis.patch.yml`，与界面保存等价。

## 用法

- **看还剩多少预算**：对模型说「还剩多少上下文」，它会调用 `get_context_remaining` 返回 total / window / remaining。
- **手动立即换窗**：在输入框敲 `/longscroll`，一秒内归档旧窗口并开新窗，回执首行给出新窗口号与归档量。
- **点按钮换窗**：点输入框工具行的白猫圆钮，效果与 `/longscroll` 完全一致，未发送的草稿原样保留。
- **看 HUD 与快速换窗**：输入框尾部白猫按钮旁的小胶囊显示 `已用% · #窗口号 · 笔记状态`（过期清单/疑似复读时追加「清单旧」「复读?」）；点开浮层看压力带、已用/阈值/强制带、自动换窗设置、累计换窗、最近跳过/被拒原因、任务卡与任务清单、「窗口内减重」读数，点「现在换窗」等同一次 `/longscroll`（同样保留草稿）。「复制交接单」直接复制；「编辑交接单」先在浮层 textarea 中修改，再「复制编辑结果」。
- **回查被减重替换的原文**：开启窗口内减重后，旧的大工具结果会变成结构化摘要；摘要首行给出原 seq，`ctx_history read seqs=[原 seq]` 可逐字取回，`ctx_history search "关键词" archivedOnly=true` 也会搜到被替换下来的原文（替换事件在整窗换窗前仍算 live）。
- **诊断子命令**：`/longscroll status`（当前读数与压力带）、`/longscroll why`（为什么现在不换/何时会换、最近跳过/被拒原因）、`/longscroll stats`（归档窗口/事件/token、零模型摘要计数、笔记段数）、`/longscroll notes`（笔记状态 + 正文）、`/longscroll task`（当前任务卡）、`/longscroll journal`（当前会话摘要与可注入的上一份来源）、`/longscroll threshold 0.6` / `threshold off`（仅本会话临时阈值）、`/longscroll help`（用法）。不带参数仍立即换窗。
- **写交接笔记**：让模型 `ctx_notes write` 把当前任务、已改文件、下一步写成笔记——换窗后它就靠这份笔记继续；建议按提醒里的 7 项清单写：目标、决策与约束、改动与文件、当前结果、下一步、未决问题、细节位置。
- **没写笔记也有具体交接**：`Handoff readiness` 一行先说明交接覆盖率，再按四段账本依次给出 `Task:` / `Latest user request:` / `Last assistant reply:`（各 ≤180 字摘录）、`Last action:`、用户约束、固定规则、最近失败工具结果、机械事实（files touched / commands run / last tool error）与从最后回复抽出的下一步措辞；都经过强制脱敏与最坏模板计价。
- **追加一段笔记**：`ctx_notes append` 在笔记尾部追加一段（带标题），不覆盖先前内容。
- **读回笔记**：`ctx_notes read` 按段读取，跨窗口、跨会话都读得到。
- **列归档窗口**：`ctx_history list` 打印每个窗口的 seq 区间、事件数、估算 token 与**窗口卡**（ask / files / commands / last error / failed tools），并指出当前活窗口。
- **全文检索归档**：`ctx_history search "报错关键词"` 用本地 BM25 排序并显示 score；支持 `window=N`、`tool=...`、`file=...`、`errors=true` 过滤，可与 `limit`、`archivedOnly=false` 组合。
- **按 seq 精读**：`ctx_history read seqs=[12,13,14]` 逐字回读原始事件，一个字符都不少。
- **让模型自己换窗**：模型调用 `new_context`，当前步采样结束后立即换窗，适合「这个任务已收尾」的时刻。
- **查运行状态**：`cat ~/.dsh/dsh-longscroll/engine-state.json` 看模式、阈值、最近一次测量与拒绝原因。

- **归档窗口带时间与来源**：`ctx_history list`（别名 `windows`）每窗附归档时刻与来源。
- **限定检索 / 搜活窗口**：`ctx_history search "关键词" limit=20 archivedOnly=false`；总数完整统计，截断时明确提示。
- **一步写笔记+换窗**：`new_context` 可带可选 `notes` 参数，先完整替换 `ctx_notes` 再请求换窗。
- **笔记上限**：`maxNotesTokens`（默认 4000）超限时拒绝写入并提示合并，不会静默截断。
- **审计账本**：`<dsh home>/dsh-longscroll/rollovers.jsonl` 每次成功换窗追加一行 JSONL。

### 输入 / 输出示例

```
Input:  /longscroll
Output: ✅ 换窗完成：新窗口 #2 · 归档 223 条 (~121,034 tok)

Input:  /longscroll status
Output: 长卷 LongScroll 状态（v1.7.0） · 窗口 #2
        上下文: 已用 52,000 / 100,000 tokens (52%) · 剩余 48,000 · p/m
        阈值: 触发线 50,000 (ratio 0.75) · 强制带起点 58,192 · 当前: 收尾带…
        笔记: 过期（最后写入 …；其后有 4 条活动事件）
        换窗: 累计 2 次 · 最近 2026-…（pressure）

Input:  /longscroll why
Output: 为什么现在换/不换窗？
        - 当前: 收尾带（已用 52,000 / 触发线 50,000 / 强制带 58,192）
        - 处于收尾带：先补齐 ctx_notes，可手动 /longscroll 或调用 new_context…
        - 最近一次评估跳过: awaiting ctx_notes (requireNotes)（…）

Input:  ctx_history list
Output: window #1: seqs 10–827 (223 events, ~121034 tokens archived, at 2026-…, by rollover-template)
          card: ask: 修复设置页开关说明 · files: lib/client.js, README.md · commands: npm test · failed tools: 1
        live window: #2

Input:  换窗提交（任意触发源）
Output: 新窗口首条以 [longscroll rollover] Context window #2 opened. 开头，并带具体交接内容：
        Handoff readiness: READY 7/7 — notes=fresh; goal=yes; latest-request=yes; last-reply=yes; next-step=yes; constraints=1; failures=0.
        Ledger — Goal & constraints: Task: 修复设置页开关说明 · Latest user request: 开关要告诉用户干嘛、会影响什么
        Ledger — Attempts & dead ends: Recent failed tool results (mechanical…): Error: test failed…
        Ledger — State & files: Last action: 编辑 lib/client.js · Last assistant reply: 已补齐八个开关说明，下一步跑测试
        Ledger — Next step & open questions: Next step (mechanical, from last reply — verify): 下一步跑测试
        Constraints the user set: “不要改 package.json” · Pinned rules: “必须先跑测试”
        Recorded facts: files touched: lib/client.js; commands run: npm test

Input:  ctx_history search "报错关键词" errors=true window=1
Output: 3 hit(s):
        seq 42 · tool/result · score 4.12 · Error: test failed…
        seq 17 · tool/result · score 3.80 · …

Input:  笔记落后于活动时触发换窗
Output: 锚点降级为 ⚠️ Handoff notes are STALE — last ctx_notes write ...: 先 ctx_history 核对

Input:  cat ~/.dsh/dsh-longscroll/engine-state.json
Output: JSON 快照，含 version / effectiveThresholds / functioning.lastMeasure / functioning.sessions
```

## 测试

```sh
node --test tests/*.test.mjs            # 230 项 / 28 个文件：引擎三带/模板/Handoff 2.0/工具/宿主/约束/事实/账本/preset/压力/截断续写/命令与子命令/客户端纯函数+HUD/设置/生命周期/引擎隔离/窗口内工具结果减重/上下文账本/交接单/减重观察模式
node scripts/sync-presets.mjs --check   # preset 覆盖与当前 DSH 安装一致
node scripts/sync-engine-isolated.mjs --check  # preset 引擎隔离副本与 lib 源文件一致
npm run typecheck                       # 需先 npm install（typescript）：types/*.d.ts 消费者冒烟（TypeScript 5.9.3 验证）
npm run preflight                       # 发布前自检（单测 + preset 漂移 + 隔离副本 + npm pack 干跑 + 图标 / README / 第三方许可检查）
```

端到端验证摘要（截至 1.7.0）：① 独立 staging DSH_HOME（真实 provider、调小阈值、多步工具回合）确认自动换窗由 `rollover-template` 提交、`keepCurrentTurn` 保留当前 turn、多次换窗写账本且窗口号与锚点一致；② 主实例新会话直接执行官方 `/compact`：preset engine-only 后端提交零模型摘要（`provider:"rollover-template"`、`model:"none"`、锚点 `[longscroll rollover] Context window #2 opened.`），`engine-state.json`、`rollovers.jsonl` 与 UI 回执一致；③ 主实例与干净 staging 的 Settings 表单加载、保存并应用（`configEditor` 写 profile + 热重载）、恢复默认、七个开关说明、停用后设置页仍可打开并重新开启均已真机验证；④ 单测覆盖 7 项提醒清单、真实用户请求/最后回复摘录（截断、跳过非用户来源、脱敏）与最坏模板计价；⑤ 1.6.0 headless staging 验证截断后同轮续写（600-token 上限的 1200 字请求首段被截断，`agent.steer()` 续写完成，`truncatedContinues=1`；正常结束后不再续写）与 `inlineNotes` 端到端（`compaction/summary` 含笔记原文，过时仍标注 STALE）；⑥ headless staging 极低阈值（0.004）下两个 `subagent` 会话被 host 引擎自动零模型换窗（窗口号到 #18），来源为 `agent-message`；另一次 headless staging 通过测试用 Team 模式插件真实启用 Agent Teams，`teammate-one` 会话被 host 引擎自动换窗（11 次 pressure 换窗）；⑦ staging Web 忙碌排队真机通过（长任务中发送 `/longscroll` → 页面与 `command/done` 收到「⏳ 已排队…」，空闲后执行手动换窗，`rollovers.jsonl` 记录 `trigger:"manual"`）；⑧ 1.7.0 干净 staging Web（`/tmp/ls-home3`，1.7.0 文件与真实 Chromium）实测：输入框白猫旁出现 HUD 胶囊（`1% #1 无笔记` → 换窗后 `1% #2 无笔记`），浮层显示压力带/上下文/阈值/笔记/自动换窗/累计换窗，且整块抬到输入卡片上方并与 HUD 边缘对齐；`/longscroll status|why|stats|notes|help` 子命令经浏览器真实提交，`command/run` 与 `command/done` 均为对应子命令；HUD 浮层「现在换窗」经 `commandUi` 装饰触发 `/longscroll`，4 轮会话归档 10 条 / ~1,591 tok，`compaction/summary` 锚点包含 `Handoff readiness: PARTIAL 3/7 — notes=absent; goal=yes; …` 与四个 `Ledger — …` 段、约束行和末尾 `ctx_notes` 指针；`rollovers.jsonl` 追加 `trigger:"manual"`、`windowNo:2`，HUD/`status`/`stats` 同步显示窗口 #2；⑨ 1.7.0 Settings 真机开启「自动换窗」→ POST `/dsh-longscroll/settings` 返回 200 `{ok:true,saved:true}` → 8 秒后刷新页面显示 `v1.7.0` 与「自动换窗：开」；`screenshots/button.png`（1588×276，含 HUD）与 `screenshots/settings.png`（1656×1608，v1.7.0 面板）已替换为新截图；⑩ HMR 隔离实测：在运行中的 staging 1.7.0 上把 host+isolated 的 `config.js` 默认 `maxNotesTokens` 改为 4123、版本改为 `1.7.1-hmrprobe`、追加 `index.js`/`engine.js` 注释并触发 profile patch 重载，Settings 返回 `version:"1.7.1-hmrprobe"`、`defaults.maxNotesTokens: 4123`（配置显式值仍 4000）、`engineMounted:true`，证明 host 共享模块在热重载中真正刷新；单测 `engine-isolation` 静态断言 host 与 preset 引擎模块图零交集。

1.8.0 开发期验证（2026-12-18，干净 staging Web `/tmp/ls-home4`，真实 Chromium + `xiaomi-token-plan-cn / mimo-v2.6-flash`）：单次 `read` 工具调用读取 78,913 字节探针文件后，`tool/result seq 19`（52,481 字符）被 `compaction/prune seq 21` 影子化并替换为 `seq 22`（1,517 字符，`type: code · tool read`，首行含 `original seq 19` 与 `ctx_history read seqs=[19]`），原始事件未变且没有 `compaction/summary`；`engine-state.pruning` 记录 `passes=1, resultsPruned=1, charsRemoved=50,964, tokensSavedEstimate=12,741, lastEntries(19→22)`；减重后引擎复测 11,482 tokens，低于触发线 17,826，HUD 仍为 `1% #1 无笔记`、窗口未换。HUD 浮层与 `/longscroll status|stats` 显示「窗口内减重: 开 · 已减重 1 个工具结果 / 1 次 · 约 12,741 tokens 估算节省」；浏览器 `POST /dsh-longscroll/settings {patch:{pruneToolResultKeepRecent:3}}` 返回 200，热重载后 `GET` 返回 `keepRecent:3`、`pruneOn:true`、`version:"1.8.0"` 且 `pruning.enabled:true`。设置页可读性改版后在同一个 staging 上复测：页面渲染 22 个设置项、初始 0 个说明面板展开；22 个「?」按钮逐一点开/收起全部成功，`aria-expanded` 与 `aria-controls` 正确；通过真实数字输入框和「保存」按钮把 `pruneToolResultKeepRecent` 3→4→3，热重载后 `GET` 分别读到 4 与 3、prune 保持开启。`screenshots/button.png`（1588×276）、`screenshots/settings.png`（1656×1608，v1.8.0，22 项说明折叠）、`screenshots/hud-popover.png`（1440×1100，含减重读数）与 `screenshots/prune-settings.png`（1152×732，旧的长输出自动精简卡片，问号说明展开态）均为 1.8.0 真机截图；staging 为单次调用验证临时用 `pruneToolResultKeepRecent=0`，随后经设置接口保存为 3。

1.9.0 开发期验证（2026-12-21，`/tmp/ls-home4` staging 升级到 1.9.0，真实 Chromium + `xiaomi-token-plan-cn / mimo-v2.6-flash`）：① HUD 浮层在原有读数下新增「上下文构成 系统 ~1,605 · 工具定义 ~8,424 · 消息 ~1,521 tok（宿主估算）」「缓存与用量 会话累计 输入 22,468（缓存读 14,464 · 缓存写 0 · 未缓存 8,004）· 输出 138 · 缓存命中率 64.4%」「工具输出 Top #22 read ~388 tok」，并显示「复制交接单 / 现在换窗 / 关闭」三个按钮；点击「复制交接单」后按钮变为「已复制交接单」，页面无 `pageerror`。② 点击「现在换窗」手动换窗后当前窗口 #2，HUD 显示「上次换窗 2026-12-21T07:25:03.119Z（manual）· 归档 6 条 / ~1,453 tok」与「换窗后新增 尚无新的模型请求（或 provider 尚未上报）」；`GET /dsh-longscroll/handoff?sessionId=…` 由 HUD 按钮真实触发，返回 200 / 1,698 字符 Markdown。③ `/longscroll handoff --write` 在浏览器真实提交，生成 `~/.dsh/dsh-longscroll/handoffs/session-…-20261221T072552Z.md`（目录 0700、文件 0600、2,979 字节），包含六段、脱敏与 `PARTIAL 4/7` 就绪度；`/longscroll stats` 输出上下文构成、缓存与用量、上次换窗与换窗后新增账本行。④ Settings 初始渲染 **23** 个设置项 / 23 个「?」/ 0 个展开面板（新项 `pruneToolResultsObserve`「先观察：只统计能省多少（不改内容）」）；通过 `POST /dsh-longscroll/settings {patch:{pruneToolResults:false,pruneToolResultsObserve:true}}` 保存并热重载后，`GET` 返回 `apply:false / observe:true`、`pruning.enabled:false / observeEnabled:true / observeConfigured:true`；恢复 `{pruneToolResults:true, pruneToolResultsObserve:false}` 后回到 `enabled:true / observeEnabled:false`。⑤ 新截图：`screenshots/button.png`（1588×276）、`screenshots/settings.png`（1656×1608，v1.9.0，23 项）、`screenshots/hud-popover.png`（1986×1252，含账本与复制按钮）、`screenshots/prune-settings.png`（1168×886，含观察开关与展开的帮助）；均为真实 staging / Chromium 截图。⑥ 单测 **230 项 / 28 个文件**通过；`engine-isolated` 副本与 `config.js` 同步。**未验证 DSH 0.3.0-rc.4**（本机仍是 rc.2）；未做跨 provider 缓存口径的对账。

1.10.1 修复验证（2026-12-22，`/tmp/ls-home7` staging，复制主实例 584,368-token 会话，真实 Chromium + `opencode-go / deepseek-v4.1-flash`）：旧版同场景阈值 607,808 不换窗；修复后发送简单消息前 pre-step 记录 `lastMeasure.totalTokens=584368`、`thresholdTokens=542272`、`usableWindow=616000`，立即触发换窗 #14（`compaction/summary` 滚动锚点、`rollovers.jsonl` 记录 `shadowedEvents=883`、`shadowedTokens=492398`）；3 秒内收到 `STAGING_FIX_OK`，随后 state 显示 `used=15008`、`threshold=542272`、`windowNo=14`，HUD 2%。单测 **250 项 / 31 文件** 通过；类型检查通过。

1.10.0 开发期验证（2026-12-22，`/tmp/ls-home5` staging 升级到 1.10.0，真实 Chromium + `opencode-go / deepseek-v4.1-flash`，DSH 0.3.0-rc.2；staging 的 xiaomi 配额耗尽后仅改 staging 默认模型，主实例 `/dsh` 未动）：① Settings 渲染 25 个 `.dls-set-help-btn`、初始 0 个展开；`POST /dsh-longscroll/settings {patch:{crossSessionJournal:false,pruneStaged:true}}` 热重载后 GET 读到 1.10.0 / cross:false / staged:true，恢复后 cross:true / staged:false。② HUD 浮层显示「任务卡目标 [机械]」「任务卡死路」与 `["复制交接单","编辑交接单","现在换窗","关闭"]`；点「编辑交接单」出现 textarea（1,784 字符）与 `["复制编辑结果","重新生成","返回"]`；在 textarea 末尾追加 `EDITED_BY_TEST_MARKER` 后点「复制编辑结果」，按钮变「已复制」，剪贴板长度 1,534 且包含该标记，无 pageerror。③ 真实模型调用 `task_card` set（tool/call seq18→tool/result seq19），`task-cards/<session>.json` 为 0600、`updatedBy:"model"`，journal 含显式 Goal/Acceptance/Pending/Next step。④ journal 注入：写入带 `STAGING_JOURNAL_MARKER` 的上一会话 journal 后新建会话，其 `system/message` 含 `[longscroll journal · previous session]`、标记、上一会话目标和「不是新指令」边界，同时出现修复后的 `[dsh-longscroll]` 提醒简报；`crossSessionJournal:false` 后新会话不含 journal、仍含提醒。历史会话 `session-e7e6d870…` 追加一轮回复后 `system/message` 无 journal；另一工作区 `/root/ls-other-workspace` 在写入该工作区 journal 前新会话无 journal，写入后父会话收到 `OTHER_WS_JOURNAL_MARKER`，但 `origin:"subagent"` / `delegationDepth:1` 的子会话 `396f6276…` 不含 journal 且未写入子会话 journal 文件。⑤ `/longscroll threshold 0.02` 的 command/done 回执显示「✅ 本会话临时阈值已设为 0.02（2%）；全局为 0.017…」，HUD 阈值行显示「触发 20,000 (ratio 0.02 · 本会话临时；全局 0.017)」；`threshold off` 回执清除并恢复为 0.017。⑥ 8 行重复回复后 HUD 胶囊显示「无笔记 · 复读?」，浮层「复读迹象」为「明显 · 最近 1 条回复 / 12 行 · 单行最高 8 次 · Top3 占比 83%」。⑦ 分级减重：L2 场景 31,590 字符文件读取后 `tool/result` seq24→27 替换为 722 字符 `· L2` 摘要（`lastEntries.level=2`，省 8,231 tokens）；L3 场景 seq18→21 替换为 `· L3` 摘要（`level=3`，省 8,231 tokens）。⑧ 真实宿主 `system-prompt/assemble` 为 `{sections, contexts, variables}`，旧 `{system}/{developer}` 追加逻辑会静默跳过提醒/journal；已由 `lib/prompt.js` 修复并在此 staging 验证。⑨ 新截图：`button.png`（1592×280）、`settings.png`（1656×1608，25 项）、`hud-popover.png`（700×1080，含任务卡与复制/编辑按钮，动作行吸底）、`prune-settings.png`（1152×932，含分级减重开关与展开说明）。⑩ 248 项 / 31 文件单测通过，类型检查 `npx typescript@5.9.3 tsc` 通过。

## 配置

在 profile 的 `cordis.patch.yml` 里给插件行加 `config`（全部键可选，默认值即上线行为）：

| 键 | 默认值 | 说明 |
|---|---|---|
| `enabled` | `true` | 总开关；false 时插件完全静默 |
| `auto` | `true` | 自动换窗 + 提醒 + new_context；false 时只有手动 `/longscroll` 会换窗 |
| `thresholdRatio` | `0.75` | 自动换窗触发比例；必须低于官方引擎的 0.8 |
| `minAddedTokens` | `100000` | 防抖：距上次换窗新增不足该值不换；`0` = 关闭 |
| `autoContinue` | `true` | 零输出截断自愈开关 |
| `continueOnTruncation` | `false` | 截断后同轮续写开关（需 `auto: true`）；`max-tokens` 且已有可见输出时用 `agent.steer()` 同轮续写 |
| `maxTruncatedContinues` | `2` | 单个 turn 内同轮续写次数上限，0–5（0=不续写） |
| `maxConsecutiveRecoveries` | `2` | 同会话连续自愈上限（1–5） |
| `providerThresholds` | `{ "kiro-vision": 0.75 }` | 按供应商覆盖比例；`{}` = 全局统一 |
| `routeThresholds` | `{}` | 按精确 `provider/model` 覆盖比例（键须形如 `provider/model`）；优先级高于 provider 与全局 |
| `thresholdTokens` | `0` | 可选的绝对触发上限；0=关闭，或 ≥256 的整数；触发线取比例线、可用墙−缓冲−安全余量、本值三者最小值 |
| `fallbackBufferTokens` | `8192` | 缓冲带宽度；同时从可用墙中扣除（另有安全余量） |
| `maxToolOutputTokens` | `8192` | `ctx_notes` / `ctx_history` 单次读取的估算 token 上限（≥256）；**不是**工具输出折叠或自动截断；README 旧版描述有误，1.6.0 已更正 |
| `notesDir` | `<dsh home>/dsh-longscroll/notes` | 笔记目录 |
| `retainRatio` | 自动 `min(0.16, 有效阈值/2)` | 仅过 base 配置校验；换窗不按比例留尾 |
| `requireNotes` | `false` | 写前门禁：没有 `ctx_notes` 时拒绝 `new_context`，并把自动压力换窗推迟到可用墙（到墙仍换，避免 provider 硬拒绝） |
| `inlineNotes` | `false` | 换窗时把当前 `ctx_notes` 原文（≤`maxNotesTokens`）附在交接锚点末尾；关闭时只放指针 |
| `keepCurrentTurn` | `true` | 自动压力换窗保留当前整个 turn；当前 turn 太大以致减后仍超阈值时回退基类零留尾 |
| `pinnedConstraints` | `[]` | 固定规则数组（最多 8 条、每条 ≤240 字）：每次换窗都写进锚点并脱敏 |
| `maxNotesTokens` | `4000` | `ctx_notes` / `new_context(notes)` 写入上限（≥100）；超限拒绝并提示合并 |
| `pruneToolResults` | `false` | 窗口内工具结果减重开关（1.8.0，可选）；需 `auto: true` 且长卷引擎接管压缩。开启后在自动换窗触发线处先减重旧的大工具结果，再由引擎复测；默认关闭 |
| `pruneToolResultsObserve` | `false` | 减重观察开关（1.9.0，可选）：只在触发线处统计候选与估算可省 token/字符，不改请求、不追加事件；与 `pruneToolResults` 同时开时以应用模式为准 |
| `pruneStaged` | `false` | 分级减重开关（1.10.0，可选；需 `pruneToolResults: true`）：按压力自动使用 L1/L2/L3 折叠深度 |
| `crossSessionJournal` | `true` | 跨会话 journal（1.10.0）：同工作区新会话首次提示注入上一份 ≤1200 字摘要；`auto: false` 时自动写入/注入都停用 |
| `pruneToolResultMinChars` | `12000` | 单个工具结果达到多少字符（整数 ≥512）才进入减重候选；更小的输出不改 |
| `pruneToolResultKeepRecent` | `3` | 始终保留最近多少个工具结果不动（0–20）；`isError` 结果与已减重结果同样不替换 |
| `autoRecall` | `true` | 推式自动召回（1.11.0）：换窗时用最新请求 / 标题 / 触碰文件对已归档旧窗口做本地 BM25，把旧窗卡指针附进交接锚点 |
| `autoRecallTopK` | `3` | 自动召回最多附几张旧窗卡（0–5；0 = 关闭） |
| `autoRecallMaxChars` | `900` | 自动召回块硬字符上限（0–6000；0 = 关闭）；计入最坏模板计价 |
| `showCostEstimate` | `false` | 是否显示本地参考价费用估算（不是账单）；开启后 HUD / 诊断 / 复盘显示费用行 |
| `costCacheReadPerM` | `0.04` | 缓存命中参考单价（元 / 百万 token） |
| `costCacheMissPerM` | `2` | 缓存未命中 / 缓存写参考单价（元 / 百万 token） |
| `costOutputPerM` | `8` | 输出参考单价（元 / 百万 token） |
| `degradationGuard` | `false` | 退化守卫：复读「明显」且轮次 / 用量达标时提前触发换窗 |
| `degradationTriggerRatio` | `0.6` | 退化守卫生效时的提前触发比例（0–1；不会高于正常比例） |
| `degradationMinTurns` | `15` | 退化守卫要求的最少已完成轮次（`turn/end` 计数，0–1000） |
| `degradationUsageFloor` | `0.5` | 退化守卫要求的最低用量比例（0–1） |
| `retainRecentTokens` | `0` | 自动压力换窗保留最近 N token 原文尾巴（0–1,000,000；0 = 关闭） |
| `windowTokens` | `{}` | 窗口覆盖：`provider/model` → 整数、`provider` → 整数或 `default` → 整数（1024–10,000,000）；精确路由优先，其次 provider，最后 default |
| `pruneEntityAware` | `true` | 实体感知剪枝：被后续调用取代的旧文件 / 命令结果优先精简、当前 turn 引用保护 |
| `autoSkeletonNotes` | `false` | 笔记缺失 / 过时时在交接锚点附明确标注的机器骨架草稿（不写 ctx_notes、不参与 readiness 计分） |
| `contextTaxWarnPercent` | `25` | 上下文税（系统 + 工具定义占窗口 %）告警阈值（0–100；0 = 关闭） |

## 工作原理

上下文快满时不再「把旧对话压成摘要」，而是：把旧窗口整体**原封不动存档**（本来就有的会话持久化流，零新存储）→ 留 8192 token 缓冲让模型写交接笔记 → 开一张干净的新窗口，窗口里只放一段固定模板（「旧窗口已完整存档，当前状态在 ctx_notes，细节用 ctx_history 查」）。全程不调用一次摘要模型；旧内容无损、随时可精确回读。

锚点按笔记实况生成：写过 `ctx_notes` → 指向笔记；从未写过 → 明确声明「本会话至今没有笔记」并指示用 `ctx_history`（以及已落盘的项目记忆）重建上下文。锚点另附具体机械内容（零模型调用、定长截断）：`Task:` 取最近会话标题，`Latest user request:` 取最新真实用户消息摘录（≤180 字；跳过 runtime-context / skill-catalog / compact-checkpoint 等非用户来源），`Last action:` 取最新内容事件首行，`Last assistant reply:` 取最后一条助手正文摘录（≤180 字）；这些行与其它自动表面一样强制脱敏，并纳入可用性探针的最坏模板计价。锚点同时声明「最新一条消息仍保留在本窗口」。1.2.0 起锚点再带上至多 3 条从归档用户消息中机械抽取的硬约束（`Constraints the user set…`，中英文指令词匹配、问句排除、每条 ≤120 字符、强制脱敏），并纳入最坏模板计价。1.3.0 起锚点还增加 `Pinned rules…`（配置固定规则，始终出现）与 `Recorded facts…`（笔记缺失/过时时从工具调用与结果里提取 files touched / commands run / last tool error）；自动压力换窗默认 `keepCurrentTurn`，只归档当前 turn 之前的表面节点。1.6.0 起打开 `inlineNotes` 时，锚点末尾再附上当前 `ctx_notes` 原文（受 `maxNotesTokens` 限制；可用性探针按 `inlineNotes + maxNotesTokens` 的最坏模板计价）。1.7.0 起锚点顶部固定写入 `Handoff readiness:` 确定性就绪度（笔记新鲜 2 分/过时 1 分、目标/最新请求/最后回复/下一步/机械事实各 1 分；READY 需笔记新鲜且 ≥5，≥3 为 PARTIAL，否则 WEAK），正文按四段账本（`Goal & constraints` / `Attempts & dead ends` / `State & files` / `Next step & open questions`）组织，并新增近期失败工具结果（最多 2 条首行、去重、与 `last tool error` 去重）与从最后回复抽取的显式「下一步/next/then/TODO」措辞；这些新行同样脱敏并计入最坏模板计价。

窗口编号口径：handoff 头的 `Context window #N` 与会话内窗口序号一致（第一张窗口 = #1），`ctx_history list` 额外给出 `live window: #N`。

### 自动换窗三带

自动换窗是宿主事件驱动的独立通路：压缩引擎注册为宿主 compaction 服务，宿主在每一步边界（`agent/pre-step`）与窗口超限恢复点（`context-overflow`）调用它。

- **quiet**：低于触发线，什么都不做；
- **grace**：触发线 ~ 触发线 + 8192 tok，提醒一次写笔记，继续工作（每窗口代号只提醒一次）；
- **forced**：≥ 触发线 + 8192 tok，执行与手动 `/longscroll` 完全相同的机械换窗。

触发线是**预算方程**：`threshold = min(ratio × contextWindow, (contextWindow − completionReserve) − fallbackBufferTokens − headroom, thresholdTokens 若 > 0)`，其中 `headroom = min(65536, contextWindow × 10%)`，与宿主官方压缩的 headroom 对齐，避免阈值贴着 provider 可用墙。输出预留 `completionReserve` 取最近一次请求头里的 `max_tokens`，缺失时退回 adapter 的 `defaultMaxTokens`。`ratio` 依次取 `routeThresholds["provider/model"]` > `providerThresholds[provider]` > `thresholdRatio`；提醒、HUD、交接与 `get_context_remaining` 读取同一结果。

防抖（默认 100,000 tok）会封顶为 `min(配置值, 触发线 − 换窗后基数)`：既避免小窗口换完窗后立刻再换，也绝不让防抖把换窗推迟到触发线之后；若换窗后基数已高于触发线（例如只归档了很少历史），下一步立即再次换窗，而不会带着超大上下文继续请求。

### 上下文 HUD 与 `/longscroll` 诊断（1.7.0）

状态路由 `GET /dsh-longscroll/state?sessionId=…` 在原有 `ok / engineMounted / windowNo / archivable` 之外附带 `hud` 视图（预算测量 + 笔记新鲜度 + 运行账本；HUD 数据源失败时字段省略，按钮可用性不受影响）。浏览器半在 `conversation.input.right` 槽位注册一个小胶囊（与白猫按钮同槽、同类样式）：进度条 + 已用百分比 + `#窗口号` + 笔记提示（`无笔记` / `笔记旧` / `笔记?`）；点开浮层显示压力带、已用/剩余、触发线/强制带、笔记状态、自动换窗/门禁/内联开关、累计换窗与最近跳过/被拒原因，并可点「现在换窗」。浮层以 `position: fixed` 抬到输入卡片上方，按视口裁剪位置；HUD 每 6 秒轮询，失败或不可用（`disabled` / 引擎未挂载 / 旧宿主无 `hud`）时隐藏。

命令半新增只读子命令：`status`（当前读数）、`why`（带最近跳过/被拒原因的换窗解释）、`stats`（归档窗口/事件/token + 零模型摘要计数 + 笔记段数）、`notes`（状态 + 笔记正文）、`help`。DSH UI 只有在命令声明 `input` hint 时才会把带参数命令交给命令处理器，因此 `/longscroll` 注册了 `input.hint`；为保持裸 `/longscroll` 一次回车与白猫按钮一键执行，客户端通过 `commandUi.decorate({ name:'longscroll', ui:{ kind:'action', run } })` 把裸命令直接送到绑定会话的 `session.command('/longscroll')`；带参数的 `/longscroll status` 走宿主命令 claim 流程，一次回车即可执行。所有子命令只读，不触发换窗或状态写入（`help` 不带参数时直接返回用法）。

### 窗口内工具结果减重（1.8.0，可选）

`pruneToolResults: true`（默认 `false`）、`auto: true` 且长卷引擎接管压缩时，host 在 `agent/pre-step`、引擎测量之前运行减重管理器（`lib/prune.js`）。它从 `session.surface.nodes` 里选出候选 `tool/result`：最近 `pruneToolResultKeepRecent` 个结果、所有 `isError` 结果、已减重结果和小于 `pruneToolResultMinChars` 字符的结果跳过；其余按「旧 turn 优先、当前 turn 随后，同组字符数大者优先」尝试替换。只有上下文达到自动换窗触发线（`min(ratio×窗口, 可用墙−缓冲−安全余量, thresholdTokens)`）时才运行，目标是把估算用量压到 `触发线 − min(fallbackBufferTokens, 触发线×0.2)` 以下，然后让引擎重新测量；若仍超线，引擎照常执行整窗换窗。

每个替换遵循 DSH 真实的 `compaction/prune` 协议：先追加影子事件（`shadowedRange`、`shadowedSeqs`、`shadowedTokenCount`），再以 `surfaceOp: { op: 'replace', startSeq, endSeq }`、`sourceEventSeqs: [原 seq]` 追加新的 `tool/result`。原事件仍在持久会话流中，`ctx_history read seqs=[原 seq]` 可逐字取回；`ctx_history` 的 `archivedSeqs()` 同时纳入 prune 影子 seq，所以 `archivedOnly=true` 的检索不会因为减重而漏掉原文。替换文本以 `[longscroll] pruned tool output` 开头，带原 seq 与原字符数，并写明 `ctx_history read seqs=[N]`。

摘要完全确定性、零模型调用：

- **JSON**：输出键列表、错误/状态/消息/路径等优先键、标量值、数组长度与首项预览；不可解析为 JSON 的输出走其它类型。
- **表格**：Markdown 管道表 / TSV / CSV，保留表头、列数、行数、前至多 5 行与尾部行，省略行计数；行内 `failed` 等进入错误/失败行优先集合。
- **日志 / 测试 / 构建**：错误、失败、堆栈行与 `Test Files`、`Tests`、`passed/failed`、`error TS`、`npm ERR!`、`PASS/FAIL` 等摘要行优先保留，再附头尾样本；中间填充省略。
- **代码 / 文件读取**：保留声明/符号骨架（function/class/interface/type/const/let/var/def/struct/impl/import/export 等，支持带行号前缀的读取输出）与头尾行；**泛文本**保留错误/失败行与头尾行。
- 非 text 内容块（如图片）原样保留；摘要首行固定为恢复标记。错误/失败类行优先但受目标字符预算约束（原文 30%，1200–8000 字符；目标不小于原文或原文低于门槛时不做替换），极端巨量错误行会省略并显示计数。

**Never-worse 门与回退**：只有原文字符数下降、`tokenMeter.estimateMessage` 估算 token 严格下降且至少节省 64 tokens 才追加替换；目标预算不小于原文字符数直接跳过。追加 `compaction/prune` 或替换事件抛错时只记 warning 并停手，不把错误抛进 step。替换会改写模型可见前缀，可能降低 prompt cache 命中——这是该能力默认关闭、并且在设置页「影响」中明确提示的原因。管理器异常也由 pre-step 兜底捕获，不影响引擎评估。

### 上下文账本、交接单与观察模式（1.9.0）

- **上下文账本（只读）**：`lib/context-ledger.js` 读取宿主 `tokenMeter` 的 `contextBreakdown` / `tokenUsage` / `contextPressure` 投影与当前表面节点，组装成 HUD / 命令视图的 `contextLedger` 字段：① 构成（`contextBreakdown` 的 system / tools / messages 启发式估算）；② 会话累计用量（provider 上报的未缓存输入 / 缓存读 / 缓存写 / 输出与缓存命中率）；③ 当前窗口按估算 token 排序的工具结果 Top 5（工具名来自 `tool/call`，错误结果标出）；④ 上次换窗触发源、归档条数与最近一次换窗后的累计新增用量（用换窗时保存的 `tokenUsage` 基线与当前投影做差）。没有数据时各字段独立降级为 `null`/空数组；全部只读、零模型、不增加提示词，不显示金额。`/longscroll status`、`stats`、`get_context_remaining` 的文案与 HUD 浮层共用同一口径；`engine-state.json` 的 `rolloverLedger` 保存最近换窗与基线（含 `baselineUsage`，不存内容），换窗后的用量增量只在该会话匹配时展示。
- **交接单 Handover Pack（零模型）**：`lib/handover.js` 把 Handoff 2.0 的机械回顾扩展到跨会话场景——固定六段（目标 / 已完成与死路 / 未完成与下一步 / 关键文件与位置 / 用户约束与偏好 / 验收标准）加当前 `ctx_notes`；验收标准仅摘录用户消息中含「验收/完成标准/done when/acceptance criteria」等提示词的明确行（最多 3 条、≤200 字、问句排除、跳过 runtime-context 等非用户消息）。所有自动字段与笔记原文强制脱敏；缺失信息明说「未识别 / 请补充」，不推断任务完成，不编造下一步。笔记超过 32,000 字符明示截断。`/longscroll handoff` 打印 Markdown；`--write` 写入 `<dsh home>/dsh-longscroll/handoffs/<session>-<UTC>.md`（目录 0700、文件 0600）；HUD 浮层「复制交接单」通过 `GET /dsh-longscroll/handoff?sessionId=…` 取回只读 JSON 后写入剪贴板（优先 Clipboard API，失败回退 textarea/execCommand）。该路由拒绝跨站/跨源请求、只接受 GET、不落盘、不调模型；交接单不自动发送、不创建/切换会话、不改原会话。新会话没有原会话的 `ctx_history` 归档，交接单会提示回原会话核对原文。
- **减重观察模式**：`pruneToolResultsObserve`（默认 `false`）与 `pruneToolResults` 共用一个管理器：到自动换窗触发线时按相同候选/门禁算出「若开启会替换哪些结果、字符与估算 token 省多少」，但走只读分支、不 `session.append`、不追加 `compaction/prune` 或替换事件；`recordPruning` 把观察候选写入 `pruning.observe.*`（`passes/candidates/charsWouldRemove/tokensWouldSaveEstimate/lastEntries` 等），与已应用统计 `pruning.*` 分开，绝不把候选计入实际减重。两者同时开启时以 `pruneToolResults` 为准，避免双份工作。实际应用的 `lastEntries` 也补充 `toolName`。
- 行为边界：以上功能都不改变默认对话行为（观察开关默认关闭、交接单需显式调用/复制）；不调用模型；HUD/命令仅展示估算与 provider 上报，不保证金额或跨 provider 一致；`get_context_remaining` 仍受既有输出预算约束。

### Handoff 2.0（1.7.0）

- **四段账本**：所有换窗锚点（自动/手动/preset `/compact` 共用同一模板）按 `Goal & constraints` / `Attempts & dead ends` / `State & files` / `Next step & open questions` 四段输出；旧字段（`Task:`、`Latest user request:`、`Last action:`、`Last assistant reply:`、约束、固定规则、机械事实、`Handoff notes are STALE` 等）原样保留，因此 1.6.0 的测试与探针计价兼容。
- **就绪度**：`Handoff readiness: LEVEL score/7 — notes=…; goal=…; latest-request=…; last-reply=…; next-step=…; constraints=N; failures=N.`，WEAK/PARTIAL/READY 由确定性评分得出；笔记缺失不会被伪装成 READY。
- **死路与下一步**：`extractRecentFailures` 取最近最多 2 条失败的 `tool/result` 首行（去重、每条 ≤96 字；与机械事实里的 `last tool error` 不重复）；`deriveNextStep` 只认最后助手回复里显式提示词（下一步/接下来/然后/next/then/TODO 等）所在句并截到 ≤80 字，找不到就省略（不发明下一步）。两者都经过强制脱敏；最坏模板同步计入 2 条失败、下一步与就绪度行。
- **提醒统一**：`BRIEFING`、分级提醒与 grace 提醒仍列 7 项笔记清单，并明确要求按四段账本组织笔记；锚点就绪度与四段标签与提醒共用 `lib/handoff.js` 的常量。
- **零额外模型调用**：没有新增 LLM 调用；就绪度、死路、下一步都由持久事件确定性推导。

### 窗口卡与 BM25 检索（1.7.0）

`ctx_history list`（别名 `windows`）在每个窗口行下追加一个 `card:` 行：最新真实用户请求摘录、最多 4 个文件、最多 3 条命令、最后错误与失败工具数（由归档子集上的机械事实/失败抽取得到；单窗卡片为空则省略）。`ctx_history search` 支持关键词按空白分词（多词 AND），用本地 BM25（k1=1.2, b=0.75，按文档长度归一）排序并输出 `score`；过滤参数 `window`（1 起归档窗口号）、`tool`、`file`、`errors=true` 可自由组合，同时保留 `archivedOnly`（默认 true）、`limit`（1..200，总数完整统计）与既有输出格式。没有新增索引文件或持久化存储，每次从持久事件流派生。

### HMR：preset 引擎隔离副本（1.7.0）

1.6.0 及更早把 `lib/engine.js`（preset 压缩后端）与 host 插件放在同一个模块图里，两者共享 `config.js`/`rollover.js` 等本地模块；在这些文件更新时，preset Loader 条目仍引用旧模块 URL，Node ESM 不能替换被多处引用的模块，host 热重载因此停在 pending 或出现新旧混合。1.7.0 的修复：

- `scripts/sync-engine-isolated.mjs` 将 preset 引擎的完整本地依赖闭包（engine/config/notes/rollover/budget/history/new-context/redact/constraints/facts/handoff/runtime）复制到 `lib/engine-isolated/`；包导出 `./engine` 指向 `lib/engine-isolated/engine.js`，副本内部只 import 同目录文件，host 模块（`lib/*.js`）不再被 preset 条目引用。
- 副本与源文件的同步由 `npm run check-engine` / preflight 校验；`tests/engine-isolation.test.mjs` 静态展开两个入口的相对 import 图并断言交集为空（同时校验副本不向上引用 host 模块）。修改引擎闭包内源文件后运行 `npm run sync-engine`。
- 计数的是 host 与 preset 的模块 URL 集合；全局进程桥 `runtime.js` 在两边各有一份模块实例，但都通过 `Symbol.for('dsh-longscroll.runtime.v1')` 访问同一个 `globalThis` 桥，因此遥测仍汇聚到同一份 `engine-state.json` 与 `rollovers.jsonl`。
- 实测范围：1.7.0→1.7.1-hmrprobe 在运行中的 staging Web 完成 host 热重载验证（见上），1.8.0 又在独立 staging 与主实例（`/dsh`）实测从 1.6.0 直接热升级到 1.8.0（替换包文件并触发 profile HMR 后 host/客户端切到 v1.8.0、`engineMounted:true`）；第一次从 1.6.0 升级时运行中的旧 preset 引擎仍可能引用旧模块，建议在方便时重启一次 DSH 完成 preset 引擎首次切换，host 引擎与新界面已经可用。

### 零输出截断自愈

回合以 `max-tokens` 结束、且 assistant 消息既无正文也无工具调用时，这轮就是不可用的答案（模型把整个 completion 预算烧在 reasoning 上）。watcher 检测到该回合后：**先零模型换窗**（测量不可用或已达半条可用带即换），再走**唯一一条**续跑路径——有活跃 goal 且被解除时 `goals.resume()`，否则注入一条 `source.kind = plugin:dsh-longscroll` 的续跑消息。护栏：仅人类会话、仅空闲 agent、无排队消息、每回合最多一次、连续上限 `maxConsecutiveRecoveries`，完成回合或真实用户消息即重置。

### 截断后同轮续写（1.6.0，可选）

`continueOnTruncation: true`（需 `auto: true`）时，如果回合以 `max-tokens` 结束、但 assistant **已经写出了部分正文或工具调用**，默认行为是停在半截内容等人来继续说；本功能改为在宿主关闭回合前（`agent/turn-stopping`）用 `agent.steer()` 注入一条 `source.kind = plugin:dsh-longscroll`、`form: continuation` 的提示，让模型在同一步继续写。真实 staging 验证：把测试模型输出上限设到 600 token、要求写约 1200 字文章，第一段在 600 token 处被截断（`turn/end max-tokens`、1044 字正文），同轮 steer 后第二步写完全文；`engine-state.json` 的 `continuation.truncatedContinues` 变为 1，`lastAction` 为 `truncated-continue:1/2`。

- **触发条件**：`turn-stopping` 时最新一次 attempt 的 finish reason 是 `max-tokens`，最后一条 assistant 有可见正文/工具调用（零输出回合仍由上面的自愈路径处理），会话有真实用户消息，用户未中止，inbox 没有已排队的输入或别的 steer。
- **次数与空转守卫**：每个 turn 最多 `maxTruncatedContinues`（默认 2，0–5）；若一次 steer 之后新 attempt 没有任何非 `finish` 流式 chunk，记一次空转，连续 2 次空转即停手。次数用尽或停手只发生在当前 turn，下一 turn 重新计数。
- **不接管**：零输出 max-tokens（走原有先换窗后续跑路径）、用户中止、已有排队 next-turn 消息或别人已经 steer、子代理/自动化会话（`agent-message` 等非 `user` 来源，`state.human` 为 false）、`auto=false` 或 `continueOnTruncation=false`。
- **成本与可见性**：每次续写会多发一次模型请求、消耗额度；steer 消息在会话日志里是 `plugin:dsh-longscroll` 来源的 user/message，模型侧能看到「长卷 续写」提示。`engine-state.json` 的 `continuation.truncatedContinues` 与 `lastAction` 可观测。

### 子代理 / 多代理覆盖

host 引擎的 `agent/pre-step` 监听会收到预设与进程内子代理会话的事件。1.6.0 staging（headless + 真实 provider，极低阈值 0.004 仅为触发测试）中，`subagent` 工具派出的两个子代理会话都被 host 引擎评估并自动零模型换窗（窗口号一路推进到 #18，`rollovers.jsonl` 记录 `trigger: pressure` 与对应子代理 `sessionId`）。Agent Teams 的成员由 subagent 工具创建（`tool-agent-team` 的 README 口径），因此走同一条会话路径；本轮没有单独用 `team_task_*` 跑 Agent Teams 成员（未单独验证项）。子代理的用户来源是 `agent-message`/中继而非 `user`，所以零输出自愈与截断续写都不会接管子代理回合。注意：事务性换窗窗口必须有序，`rollovers.jsonl` 的 `windowNo` 与各子代理自身窗口号一致；极端阈值下可能出现极高频换窗，属测试参数副作用，不是默认行为。

### 选择真值：最近一次真实请求

窗口与输出预留都按 `session.requestHeader()` 计算，`agent.options`（会话创建时的种子模型）只在首步兜底。原因：模型选择器每次请求重写 header，options 不会随之更新——在 deepseek 上创建、中途切到 azure 后，旧逻辑仍按 1M 窗口算，阈值永远等不到 144,000 的墙。

### 强制脱敏

引擎**自动生成**的文本（锚点的 `Task:` / `Last action:` 两行）写入新窗口前强制过一遍脱敏：手机号、邮箱、18 位证件号、中英文企业名（按后缀识别）。命中只记数量与类别（`handoff anchors sanitized — N redaction(s)`），绝不回显原文。边界（刻意为之）：`ctx_history` 的逐字归档**不脱敏**——本机会话的无损回查是产品核心契约，脱敏只覆盖会自动传播的面。

### 与官方压缩引擎的竞速

官方 `dsh-compaction-basic` 默认阈值 0.8，与本插件同时挂在 `agent/pre-step`——谁先越线谁动手，所以本插件必须严格低于 0.8。Web profile 默认已禁用顶层 `compaction-basic`；每个 Agent preset 隔离的压缩组由 `presets/longscroll.patch.yml` 接管（见「安装」），preset 内的 `/compact` 也走 `dsh-longscroll/engine`。覆盖没到位也不静默输：会话里出现**非本插件署名**的压缩摘要时，写 `engine-state.json` 的 `functioning.foreignCompactions` 并告警。

### 可观测 `engine-state.json`

`functioning` 记录 `evaluations`、`lastMeasure`（含 provider / model / totalTokens / contextWindow / completionReserve / usableWindow / thresholdTokens）、`lastSkipReason`、`foreignCompactions`，以及最近 8 个会话的逐会话账本 `sessions`。配合 `effectiveThresholds`，「它到底在不在评估、被谁抢先、为什么没换」不需要探针版。

### 兼容性说明

- **从 1.6.0 升级到 1.7.0 建议重启一次 DSH**：运行中的 1.6.0 preset 引擎仍引用旧的共享模块，首次切换可能需要完整重启；1.7.0 起 host 与 preset 引擎模块图完全分离（`lib/engine-isolated/`），运行中 1.7.0→1.7.1-hmrprobe 的 host 热重载实测已通过（版本与共享默认值同时刷新）。正常 npm 安装新版本也会在下一次启动生效。
- **1.8.0 升级**：三个新键全部可选，`pruneToolResults` 默认 `false`，不开启时行为与 1.7.0 一致。1.8.0 已在独立 staging（1.6.0→1.8.0）与主实例（`/dsh`，1.6.0→1.8.0）验证运行中热升级：替换 1.8.0 插件包并触发 `cordis.patch.yml` 的 HMR 后，host `engine-state.version=1.8.0`、`engineMounted=true`，独立 staging 的前端设置页同时切到 v1.8.0（22 项/22 个「?」/0 展开）。主实例当前未重启，旧 preset 引擎实例可能保留 1.6 代码，建议方便时完整重启一次完成 preset 首次切换；这不影响新设置页、HUD 与 host 侧减重/换窗。正常 npm 安装新版本也会在下一次启动生效。
- **1.9.0 升级**：没有必填新配置；`pruneToolResultsObserve` 默认 `false`，上下文账本、交接单与 HUD 复制按钮无需配置。没有新增提示词或工具 schema 变更；交接单不会自动发送，`--write` 只写到 `<dsh home>/dsh-longscroll/handoffs/`。兼容性仅在 DSH 0.3.0-rc.2 上验证；升级 rc.4 前先跑 preset 同步、单测与 preflight。
- **1.10.0 升级**：`crossSessionJournal` 默认 `true`（普通新会话首次提示注入上一份约 1200 字摘要，本地 0700/0600 文件）；`pruneStaged` 默认 `false`（需同时开 `pruneToolResults`）；新增 `task_card` 工具与 `/longscroll task|journal` 子命令。任务卡/journal 写入均在 `<dsh home>/dsh-longscroll/` 下，不改原会话、不自动发送；`/longscroll threshold` 仅进程内有效。正式发布前仍需完成 staging 真机验证与截图更新。
- **`npm run check-engine` / preflight 会校验隔离副本漂移**：修改 `lib/engine.js` 或上述 12 个引擎闭包源文件后必须运行 `npm run sync-engine`；`lib/engine-isolated/` 随包发布，不能手改。
- **单槽优先**：`compaction` 服务是单槽，本插件安装后默认接管，要求在 profile bundles / 插入顺序里位于其它压缩引擎之前。
- **版本要求 dsh >= 0.3.0-rc.2**：依赖 `Session.snapshotEvents()` 与当前 cordis 严格 `inject` 规则；宿主不提供相应 API 时点名报错，绝不静默失忆。
- **与第三方 toolResultPruner 隔离**：引擎运行在 `ctx.isolate('toolResultPruner')` 子上下文上，永不咨询该服务。1.8.0 的窗口内减重由 host 的 `lib/prune.js` 自主完成，直接遵循 `compaction/prune` 事件协议，不依赖外部 pruner 服务。
- **换窗请求不被静默吞掉**：`new_context` 只在换窗真正提交时消费；被拒或报错时请求保留、逐步骤重试，原因写入 `lastRolloverRefusedAt` / `lastRolloverRefusedReason`。
- **宿主 token-meter 容错脚本**：`node scripts/patch-token-meter.mjs` 幂等修复 meter 重放抛错（自动备份 + 语法校验），每次升级 dsh 后按需重跑；脚本兼容 0.2 / 0.3 的 meter 文件布局。
- **数据目录**：笔记与探针写在 `<dsh home>/dsh-longscroll/`；如想沿用其它位置的既有笔记，在配置里设 `notesDir` 即可。

## 与同类对比

| 能力 | dsh-longscroll | 官方 dsh-compaction-basic | 宿主内置 /compact |
|---|---|---|---|
| 换窗方式 | 机械归档，零模型调用 | LLM 摘要压缩 | LLM 摘要压缩 |
| 旧内容是否可逐字回查 | ✅ `ctx_history` 按 seq 回读 | ❌ 只有摘要 | ❌ 同左 |
| 换窗 token 成本 | **0** | 一次摘要调用 | 一次摘要调用 |
| 触发线口径 | min(ratio×窗口, 窗口−max_tokens−缓冲)，默认 ratio 0.75 | 固定比例（默认 0.8） | 手动 |
| 中途切模型后仍准确 | ✅ 以最近一次请求 header 为准 | 引擎内部自行测量 | 不适用 |
| 交接任务定向 | ✅ `Task:` / `Last action:` 两行 | 无 | 无 |
| 笔记新鲜度门 | ✅ 落后即 ⚠️ STALE | 无 | 无 |
| 零输出截断自愈 | ✅ 先换窗再续跑 | 无 | 无 |
| 被输出上限截断且已有正文 | ✅ 可选同轮续写（1.6.0，`continueOnTruncation`） | 无 | 无 |
| 换窗时把当前笔记原文一起交接 | ✅ 可选 `inlineNotes`（1.6.0） | 无 | 无 |
| 上下文 HUD + 一键换窗浮层 | ✅ 输入框水位胶囊/原因浮层（1.7.0） | 无 | 无 |
| 窗口内大工具结果结构减重（可选） | ✅ 旧结果→结构摘要 + 原 seq 回查（1.8.0，默认关闭） | 固定头尾裁剪（可选 pruner 服务） | 无 |
| 交接就绪度 + 四段账本 + 死路/下一步 | ✅ Handoff 2.0（1.7.0） | 无 | 无 |
| 窗口卡 + BM25 排序/条件过滤检索 | ✅ `ctx_history`（1.7.0） | 无 | 无 |
| 人工入口 | `/longscroll` + 状态/原因/统计诊断 + 输入框按钮/HUD | `/compact` | `/compact` |
| 观测面 | engine-state.json + 逐会话账本 + HUD/命令 | 宿主日志 | 无 |

## 常见问题 FAQ

**上下文快满了会自动换窗吗？**
会。默认 auto 开启，越过触发线 + 8192 tok 即自动机械换窗，零模型调用；不想自动就设 `auto: false`，只留手动命令。

**自动换窗和「上下文压缩」有什么区别？**
压缩是把旧对话交给模型写成摘要（花一次摘要调用，且不可逆）；本插件是整窗归档 + 指针交接，旧内容一个字符都不丢，换窗 token 成本为 0。

**换窗之后上下文会丢吗？**
不会。旧窗口全量进入本地持久流，`ctx_history list` 看区间、`ctx_history read` 按 seq 逐字回读、`ctx_history search` 全文检索。

**装了这个插件还需要配置什么吗？**
不需要。所有键可选、默认即上线行为。窗口内工具结果减重（`pruneToolResults`）默认关闭；想尝试时在 Settings →「长卷 LongScroll」→「旧的长输出自动精简」打开即可。

**模型写到一半被输出上限截断，会自动接着写吗？**
默认不会（保持宿主行为，停在半截内容）。打开 `continueOnTruncation: true`（并保持 `auto: true`）后，长卷会在 `turn-stopping` 用 `agent.steer()` 注入一条同轮续写提示；单轮最多 `maxTruncatedContinues` 次（默认 2），连续 2 次没有流式产出就停手，用户中止/已有排队输入/零输出回合/子代理不接管。它会额外消耗模型请求与 token，所以默认关闭。

**`maxToolOutputTokens` 是限制工具输出的吗？**
不是。它是 `ctx_notes` / `ctx_history` **单次读取**的估算 token 上限（≥256，默认 8192）；工具原生日志、归档内容都不会在落盘或回查时被截断。1.5.0 README 曾把它写成「单次工具输出截断上限」，1.6.0 已更正。窗口内的工具结果减重是另一个独立能力：1.8.0 起由 `pruneToolResults`（默认关闭）控制，见上文「窗口内工具结果减重」。

**窗口内工具结果减重会丢内容吗？什么时候生效？**
不会丢原始内容：它只替换模型可见的 `tool/result` 表面，原事件仍在会话流里，`ctx_history read seqs=[原 seq]` 可逐字取回，`ctx_history search archivedOnly=true` 也能检索到被替换下来的原文。只在 `pruneToolResults: true`、`auto: true`、长卷引擎接管压缩且上下文达到自动换窗触发线时运行；最近 N 个结果（默认 3）、所有 `isError` 结果和小输出不动；每个替换必须字符数与估算 token 双降且至少省 64 tokens。它会改写前缀、可能降低 prompt cache 命中，所以默认关闭。

**和官方 compaction 冲突吗？**
顶层 `compaction-basic` 由 Web profile 禁用；各 Agent preset 隔离的压缩组由随包附带的 `presets/longscroll.patch.yml` 换成 `dsh-longscroll/engine`（engine-only、auto:false），自动换窗统一走 host 引擎；覆盖是否到位可在 `engine-state.json` 的 `functioning.foreignCompactions` 看到。

**为什么触发线不是简单的 85%？**
因为 provider 的预算是方程：输入 + 请求的 max_tokens ≤ 窗口。加大 max_tokens 时可用输入上限远低于比例线，纯百分比阈值会在墙前空等——所以用 min(ratio×窗口, 可用墙−缓冲−安全余量)；安全余量 `min(65536, 窗口×10%)` 与官方压缩 headroom 对齐，避免请求贴近 provider 墙而被断开。

**会话中途切模型（比如切到 azure）会失效吗？**
不会。窗口按最近一次真实请求的 provider/model 计算，切模型后下一步就用新窗口重新定阈值。

## 许可证

MIT © 2026 paopaocat

第三方许可声明（BSD 3-Clause 等）见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
