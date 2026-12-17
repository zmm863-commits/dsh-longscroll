# 长卷 LongScroll

![长卷 LongScroll](assets/banner.png)

**长卷 LongScroll · `dsh-longscroll`** — 给 DeepSeek Harness 装上「自己管上下文窗口」的能力：窗口快满时零模型调用地换一张新窗，旧内容 100% 无损存档、随时逐字回查。**

Lossless, zero-model context rollover for DeepSeek Harness: switch to a fresh window before the provider wall, archive the old one verbatim, and let the model resume from notes instead of a degraded summary.

[English](README.en.md)

![输入框内的换窗按钮](screenshots/button.png)

![长卷设置界面（Settings → 长卷 LongScroll）](screenshots/settings.png)

## 它能做什么

- **零模型调用换窗**：窗口到线时机械切换新窗口，全程不调用一次摘要模型——省钱、零幻觉、零延迟。
- **100% 无损归档**：旧窗口原封不动进入本地持久流，不是「压缩摘要」，任何时刻都能逐字回查。
- **交接锚点写具体内容**：新窗口第一条消息不再只有一句「窗口已换」——带 `Task:`、`Latest user request:`（最新真实用户请求摘录）、`Last action:`、`Last assistant reply:`（最后助手正文摘录），每条机械截断并强制脱敏；再叠加用户约束、固定规则与机械事实（files touched / commands run / last tool error），没写 `ctx_notes` 也能直接接上刚才在做什么。
- **笔记新鲜度门**：交接笔记落后于实际进度时，锚点降级为 ⚠️ STALE 警示 + 机械活动尾，绝不背书过期状态。
- **工作笔记 `ctx_notes`**：write / append / read / search / list 五操作，跨压缩、跨换窗存活。
- **无损回查 `ctx_history`**：窗口清单、按 seq 精确回读、全文检索归档内容。
- **预算可见 `get_context_remaining`**：实时读取当前会话的 total / window / remaining。
- **主动换窗 `new_context`**：模型自己请求开新窗，本步采样完成后生效，不打断当前步。
- **人工命令 `/longscroll`**：一条命令立即换窗，回执为人读中文，成功 ✅ / 失败 ❌，绝不静默降级。
- **一键换窗按钮**：输入框工具行 26px 正圆按钮（蓝底金环 + 白猫图案，与插件图标、README banner 同一只白猫），点击等同 `/longscroll`，草稿自动保护。
- **三带自动换窗**：quiet → grace 提醒 → forced 自动换窗，宿主事件驱动，阈值统一 0.75（含 provider 覆盖）；提醒不再只说「换窗」，而是带当前预算数字并明确列出要写进 `ctx_notes` 的 7 项具体内容。
- **预算方程阈值**：触发线 = min(ratio × 窗口, 可用墙 − 缓冲)，可用墙 = 窗口 − 输出预留（max_tokens），不会在 provider 墙前空等。
- **零输出截断自愈**：回合以 `max-tokens` 结束且既无正文也无工具调用时，先换窗再自动续跑，不再等人来敲「继续」。
- **截断后同轮续写（1.6.0，可选）**：回合以 `max-tokens` 结束但**已经写出部分正文/工具调用**时，在 `agent/turn-stopping` 用 `agent.steer()` 注入一条同轮续写提示，让模型接着把剩下的内容写完。默认关闭（`continueOnTruncation: true` 打开）；单轮上限 `maxTruncatedContinues`（默认 2，0–5），连续 2 次没有任何流式产出的续写自动停手；用户中止、已有排队输入、零输出回合、子代理/自动化会话（消息来源不是真实用户）不接管。真实 staging：600-token 上限下首段被截断后自动续写完成正文，`engine-state.json` 记录 `truncatedContinues: 1`。
- **笔记内联交接（1.6.0，可选）**：`inlineNotes: true` 时，换窗锚点在原有指针/机械内容之后附上当前 `ctx_notes` 原文（受 `maxNotesTokens` 限制），模型不调用 `ctx_notes read` 也能看到完整笔记；默认关闭，保持「指针 + 按需 read」的较小首条消息；可用性探针会把内联上限计入最坏模板计价。
- **精确路由阈值与绝对上限（1.6.0）**：`routeThresholds` 支持按精确 `provider/model` 覆盖比例（优先级：`provider/model` > provider > 全局）；可选 `thresholdTokens` 再给触发线加一个绝对 token 上限（0=关闭）。引擎、提醒、预算读数与状态探针共用同一优先级。
- **忙碌时 `/longscroll` 排队（1.6.0）**：智能体正忙时不再直接报错丢弃请求——初回执立即显示「已排队」，等本会话 `whenIdle` 后执行一次同样的零模型换窗；同一会话只排一条，插件卸载时取消等待。
- **子代理自动换窗实测（1.6.0）**：host 引擎会收到并评估进程内子代理会话的 `agent/pre-step`；staging 真机中子代理会话实现了自动零模型换窗（窗口推进到 #18）。Agent Teams 成员由 subagent 工具创建，走同一条子代理会话路径；截断续写/零输出自愈仅对含真实用户消息的会话生效，不会接管子代理。
- **选择真值修正**：窗口按「最近一次真实请求的 provider/model」计算——会话中途切模型（如 deepseek → azure）不再被旧模型窗口骗过去。
- **强制脱敏**：引擎自动生成的锚点文本过手机号 / 邮箱 / 证件号 / 企业名脱敏，命中只记数量，不回显原文。
- **可观测**：`engine-state.json` 记录每次换窗触发源、拒绝原因、预算测量与逐会话证据账本（最近 8 个会话）。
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
- **界面化设置（1.5.0 起）**：**Settings →「长卷 LongScroll」** 可视化编辑全部常用配置（基础开关、阈值滑块、精确路由覆盖、固定规则列表、笔记上限与目录等）；**七个开关各自直接显示「作用 / 影响」两行说明**（它干嘛、何时生效、关闭后停用哪些能力、怎么恢复）；保存经 DSH 官方 `configEditor` 校验后写入 profile 的 `cordis.patch.yml` 并自动热重载；支持「恢复默认配置」、只读运行状态（版本 / 压缩后端 / 累计换窗 / 生效阈值 / 审计账本路径）与明确的中文错误提示。
- **类型与发布自检**：TypeScript 类型声明（`types/*.d.ts`、`npm run typecheck`）；`npm run preflight` 发布前自检（单测、preset 漂移、`npm pack` 干跑、图标 / README 引用 / 品牌检查等）。

## 环境要求

- DeepSeek Harness `0.3.0-rc.2`（`engines.dsh: ^0.3.0-rc.2`）。
- Node.js `>=20`（`engines.node`；本机 Node 24.22.3 验证）。
- Web/Desktop profile：插件 `inject` 需要 `webServer`（按钮状态路由与设置页都靠它注册）；没有 `webServer` 的 headless profile 在 DSH 0.3.0-rc.2 真实启动时会停在 `waiting for service: webServer`，不会激活插件（插件内部对缺失 `webServer` 的跳过逻辑只是防御性降级）。
- 依赖宿主内置的 `tokenMeter`、`llm`、`sessions`、`sessionProjections`、`agents`、`tools`、`commands` 服务。

### 兼容矩阵

| 平台 / 版本 | 状态 |
|---|---|
| DSH 0.3.0-rc.2 + Web profile | ✅ 已验证（1.6.0 开发期）：独立 staging 真实跑通截断后同轮续写（600-token 上限被截断 → steer → 续写完成，`truncatedContinues: 1`）与子代理会话自动换窗（窗口推进到 #18）；1.5.0 已验证自动换窗、`keepCurrentTurn`、手动按钮、preset 内 `/compact`、Settings 保存/恢复默认/停用重开、五（现七）开关作用与影响说明、具体交接内容与提醒清单、账本/状态一致 |
| DSH 其他版本（<0.3.0-rc.2 或后续版本） | 未验证：`engines.dsh` 限定 `^0.3.0-rc.2`；升级 DSH 后先跑 `node scripts/sync-presets.mjs` 与 `npm run preflight`（`--check` 会点名 preset 漂移） |
| Node.js | ✅ `>=20`（本机 24.22.3） |
| 无 `webServer` 的 profile（如 headless） | ❌ 当前不激活：宿主等待 `webServer` 注入；请使用 Web/Desktop profile |

### 设计选择与默认行为

- **自动压力换窗保留当前整个 turn**：`keepCurrentTurn` 默认 `true`；当前 turn 太大、减少后仍超阈值时自动回退零留尾选择，避免把进行中的工作截断。
- **笔记写入有上限**：`maxNotesTokens` 默认 4000；`ctx_notes write/append` 与 `new_context(notes)` 超限会拒绝写入并提示合并，不做静默截断。
- **配置严格校验**：未知配置键点名报错；拼错的键不会被静默忽略。
- **preset 统一接管**：五个 shipped preset 的压缩组后端替换为 `dsh-longscroll/engine`（engine-only、`auto:false`），自动换窗由 host 引擎驱动，preset 内 `/compact` 也走零模型换窗。
- **数据与路径**：状态路由 `/dsh-longscroll/state`、设置路由 `/dsh-longscroll/settings`；笔记、探针与审计账本在 `<dsh home>/dsh-longscroll/`；按钮类 `.dls-btn`。
- **更多读取面**：`pinnedConstraints`、`requireNotes`、`rollovers.jsonl`、`ctx_history` 的 `windows` / `limit` / 时间与来源、`new_context(notes)`、`get_context_remaining` 的阈值 / 强制带 / 引擎 / 窗口 / pace / notes 行。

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
2. 正常开一个会话干活，输入框右侧会出现白猫圆钮，旁边是实时的上下文消耗表。
3. 上下文消耗到 25 / 50 / 75% 时，模型收到分级提醒：带当前已用比例、剩余 token 与窗口大小，并列出要写进 `ctx_notes` 的 7 项具体内容（目标、决策与约束、改动与文件、当前结果、下一步、未决问题、细节位置）。
4. 触发线之上、触发线 + 8192 tok 之内属于 grace 带：模型收到一次「现在写具体交接」的提醒（同样带 7 项清单与剩余 token），并被告知自动无损换窗已就绪、新窗口会带上最新用户请求/最后回复等机械内容。
5. 越过 grace 带即自动换窗：零模型调用，与手动 `/longscroll` 完全同一条通路。
6. 换窗后新窗口第一条消息就是交接锚点，注明窗口号与归档区间。
7. 新窗口用 `ctx_notes read` 接笔记，用 `ctx_history search` 回查旧细节。
8. 随时 `cat ~/.dsh/dsh-longscroll/engine-state.json` 查运行模式、阈值与换窗计数。
9. 想改配置：打开 **Settings →「长卷 LongScroll」**，在界面里改开关、阈值与固定规则，点「保存并应用」即自动热重载。
10. 不想要了：`dsh plugin --profile web remove dsh-longscroll`，卸载即净。

## 设置界面

入口：**DSH 账户菜单 → Settings → 左侧「长卷 LongScroll」**。页面提供：

- **基础开关**：`enabled`、`auto`、`keepCurrentTurn`、`autoContinue`、`continueOnTruncation`；每个开关下方都直接标出 **作用**（它做什么、何时生效）与 **影响**（关闭后会停用哪些能力、有什么代价、如何恢复）。
- **换窗阈值与提醒**：`thresholdRatio`（滑块 + 数值）、`thresholdTokens`（绝对上限，0=关闭）、`minAddedTokens`、`fallbackBufferTokens`、`maxConsecutiveRecoveries`、`maxTruncatedContinues`（单轮续写 0–5 次）、`maxToolOutputTokens`（`ctx_notes` / `ctx_history` 单次读取上限）
- **交接与笔记**：`requireNotes`、`inlineNotes`（把当前 `ctx_notes` 原文内联进新窗口锚点）、`pinnedConstraints`（最多 8 条，每条 ≤240 字，可逐条增删）、`maxNotesTokens`、`notesDir`
- **高级**：`routeThresholds`（每行精确 `provider/model: 比例`）、`providerThresholds`（每行 `provider: 比例`，留空表示不覆盖）、只读运行状态（版本 / 压缩后端 / 累计换窗 / 生效阈值 / 审计账本路径）
- **操作**：「保存并应用」经 DSH 官方 `configEditor` 校验后写入 profile 的 `cordis.patch.yml`，随后热重载并自动刷新当前值；「恢复默认配置」需二次确认，恢复出厂默认值；保存失败会在页面顶部显示具体原因。无 `configEditor` / 插件 entry 的 profile 自动降级为只读并给出说明。
- **关闭后仍可回来**：停用「启用长卷」并保存后，工具、命令、自动换窗、提醒、`new_context` 与输入框白猫按钮都会停用或隐藏，但 Settings 设置页仍保留（状态显示「压缩后端：已停用」并给出提示），打开开关保存即可恢复，无需手改 YAML。

仍可直接编辑 profile 的 `cordis.patch.yml`，与界面保存等价。

## 用法

- **看还剩多少预算**：对模型说「还剩多少上下文」，它会调用 `get_context_remaining` 返回 total / window / remaining。
- **手动立即换窗**：在输入框敲 `/longscroll`，一秒内归档旧窗口并开新窗，回执首行给出新窗口号与归档量。
- **点按钮换窗**：点输入框工具行的白猫圆钮，效果与 `/longscroll` 完全一致，未发送的草稿原样保留。
- **写交接笔记**：让模型 `ctx_notes write` 把当前任务、已改文件、下一步写成笔记——换窗后它就靠这份笔记继续；建议按提醒里的 7 项清单写：目标、决策与约束、改动与文件、当前结果、下一步、未决问题、细节位置。
- **没写笔记也有具体交接**：锚点自带 `Latest user request:` / `Last assistant reply:`（各 ≤180 字摘录）+ `Task:` / `Last action:` + 用户约束 + 固定规则 + 机械事实（files touched / commands run / last tool error），都经过强制脱敏与最坏模板计价。
- **追加一段笔记**：`ctx_notes append` 在笔记尾部追加一段（带标题），不覆盖先前内容。
- **读回笔记**：`ctx_notes read` 按段读取，跨窗口、跨会话都读得到。
- **列归档窗口**：`ctx_history list` 打印每个窗口的 seq 区间、事件数与估算 token，并指出当前活窗口。
- **全文检索归档**：`ctx_history search "报错关键词"` 在全部归档内容里搜，返回命中事件与 seq。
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

Input:  ctx_history list
Output: window #1: seqs 10–827 (223 events, ~121034 tokens archived) · live window: #2

Input:  换窗提交（任意触发源）
Output: 新窗口首条以 [longscroll rollover] Context window #2 opened. 开头，并带具体交接内容：
        Task: 修复设置页开关说明 · Latest user request: 开关要告诉用户干嘛、会影响什么
        Last action: 编辑 lib/client.js · Last assistant reply: 已补齐七个开关说明，下一步跑测试
        Constraints the user set: “不要改 package.json” · Pinned rules: “必须先跑测试”
        Recorded facts: files touched: lib/client.js; commands run: npm test

Input:  ctx_history search <关键词>
Output: 跨窗命中 23 条，逐条给出事件 seq 与摘要行

Input:  笔记落后于活动时触发换窗
Output: 锚点降级为 ⚠️ Handoff notes are STALE — last ctx_notes write ...: 先 ctx_history 核对

Input:  cat ~/.dsh/dsh-longscroll/engine-state.json
Output: JSON 快照，含 version / effectiveThresholds / functioning.lastMeasure / functioning.sessions
```

## 测试

```sh
node --test tests/*.test.mjs            # 182 项 / 22 个文件：引擎三带/模板/工具/宿主/约束/事实/账本/preset/压力/截断续写/命令排队/客户端纯函数/设置/生命周期
node scripts/sync-presets.mjs --check   # preset 覆盖与当前 DSH 安装一致
npm run typecheck                       # 需先 npm install（typescript）：types/*.d.ts 消费者冒烟（TypeScript 5.9.3 验证）
npm run preflight                       # 发布前自检（单测 + preset 漂移 + npm pack 干跑 + 图标 / README / 第三方许可检查）
```

端到端验证摘要：① 独立 staging DSH_HOME（真实 provider、调小阈值、多步工具回合）确认自动换窗由 `rollover-template` 提交、`keepCurrentTurn` 保留当前 turn、多次换窗写账本且窗口号与锚点一致；② 主实例新会话直接执行官方 `/compact`：preset 的 engine-only 后端提交零模型摘要（`provider:"rollover-template"`、`model:"none"`、21 events / 12,474 tokens、锚点 `[longscroll rollover] Context window #2 opened.`），`engine-state.json`、`rollovers.jsonl` 与 UI 回执一致；③ 主实例 **Settings →「长卷 LongScroll」** 真机验证表单加载、保存并应用（经 `configEditor` 写入 profile 并热重载）、恢复默认配置、五个开关的「作用 / 影响」说明，以及关闭「启用长卷」后设置页仍可打开并重新开启（输入框白猫按钮随停用隐藏、恢复后重现）；④ 单测覆盖换窗提醒的 7 项具体内容与实时预算数字、`Latest user request` / `Last assistant reply` 摘录（截断、跳过非用户来源、强制脱敏）以及最坏模板计价；⑤ 1.6.0 staging（headless + 测试用 `webServer` 占位 + 真实 Agnes provider）验证截断后同轮续写：600-token 上限的 1200 字请求首段被截断，`agent.steer()` 续写完成（`continuation.truncatedContinues=1`），下一段正常结束后不再续写；⑥ 同 staging 极低阈值（0.004）下两个 `subagent` 会话被 host 引擎自动零模型换窗（窗口号至 #18），子代理消息来源为 `agent-message`；另一次 headless staging 通过测试用 Team 模式开启插件真实启用 Agent Teams：Lead 用 `team_task_create` 建任务、用 `subagent` 派 `teammate-one`、任务板显示 `owner: teammate-one`，该队友 Session 被 host 引擎自动换窗（账本记录 11 次 pressure 换窗），来源仍为 `agent-message`；⑦ 干净启动的 staging Web 1.6.0 经无头浏览器真机验证 Settings：7 个开关与新字段（`continueOnTruncation`、`inlineNotes`、`maxTruncatedContinues`、`thresholdTokens`、`routeThresholds`）渲染、保存新字段返回 200 并在热重载后保持、恢复默认返回 200 且字段复位；README 的 `screenshots/settings.png` 已更新为 1.6.0 面板（浅色主题，1620×1400）。主实例 1.5.0→1.6.0 的热更新实测遇到 HMR 模块混合限制（共享 `lib/config.js` 未刷新），已回滚保持 1.5.0 可用；1.6.0 需完整重启 DSH 后生效；⑧ headless staging 真机验证 `inlineNotes`：多轮会话写入 `ctx_notes` 后以低阈值触发换窗，`compaction/summary` 包含 `ctx_notes (current working notes, included verbatim):` 与笔记原句（笔记早于新用户消息时标注 STALE，但仍内联）；⑨ staging Web 真机验证忙碌排队：长任务运行中发送 `/longscroll`，页面与 `command/done` 均收到「⏳ 已排队…」，回合完成空闲后自动执行手动换窗，`rollovers.jsonl` 记录 `trigger:"manual"` 且 `compaction/start/end` 落账。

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
| `thresholdTokens` | `0` | 可选的绝对触发上限；0=关闭，或 ≥256 的整数；触发线取比例线、可用墙−缓冲、本值三者最小值 |
| `fallbackBufferTokens` | `8192` | 缓冲带宽度 |
| `maxToolOutputTokens` | `8192` | `ctx_notes` / `ctx_history` 单次读取的估算 token 上限（≥256）；**不是**工具输出折叠或自动截断；README 旧版描述有误，1.6.0 已更正 |
| `notesDir` | `<dsh home>/dsh-longscroll/notes` | 笔记目录 |
| `retainRatio` | 自动 `min(0.16, 有效阈值/2)` | 仅过 base 配置校验；换窗不按比例留尾 |
| `requireNotes` | `false` | 写前门禁：没有 `ctx_notes` 时拒绝 `new_context`，并把自动压力换窗推迟到可用墙（到墙仍换，避免 provider 硬拒绝） |
| `inlineNotes` | `false` | 换窗时把当前 `ctx_notes` 原文（≤`maxNotesTokens`）附在交接锚点末尾；关闭时只放指针 |
| `keepCurrentTurn` | `true` | 自动压力换窗保留当前整个 turn；当前 turn 太大以致减后仍超阈值时回退基类零留尾 |
| `pinnedConstraints` | `[]` | 固定规则数组（最多 8 条、每条 ≤240 字）：每次换窗都写进锚点并脱敏 |
| `maxNotesTokens` | `4000` | `ctx_notes` / `new_context(notes)` 写入上限（≥100）；超限拒绝并提示合并 |

## 工作原理

上下文快满时不再「把旧对话压成摘要」，而是：把旧窗口整体**原封不动存档**（本来就有的会话持久化流，零新存储）→ 留 8192 token 缓冲让模型写交接笔记 → 开一张干净的新窗口，窗口里只放一段固定模板（「旧窗口已完整存档，当前状态在 ctx_notes，细节用 ctx_history 查」）。全程不调用一次摘要模型；旧内容无损、随时可精确回读。

锚点按笔记实况生成：写过 `ctx_notes` → 指向笔记；从未写过 → 明确声明「本会话至今没有笔记」并指示用 `ctx_history`（以及已落盘的项目记忆）重建上下文。锚点另附具体机械内容（零模型调用、定长截断）：`Task:` 取最近会话标题，`Latest user request:` 取最新真实用户消息摘录（≤180 字；跳过 runtime-context / skill-catalog / compact-checkpoint 等非用户来源），`Last action:` 取最新内容事件首行，`Last assistant reply:` 取最后一条助手正文摘录（≤180 字）；这些行与其它自动表面一样强制脱敏，并纳入可用性探针的最坏模板计价。锚点同时声明「最新一条消息仍保留在本窗口」。1.2.0 起锚点再带上至多 3 条从归档用户消息中机械抽取的硬约束（`Constraints the user set…`，中英文指令词匹配、问句排除、每条 ≤120 字符、强制脱敏），并纳入最坏模板计价。1.3.0 起锚点还增加 `Pinned rules…`（配置固定规则，始终出现）与 `Recorded facts…`（笔记缺失/过时时从工具调用与结果里提取 files touched / commands run / last tool error）；自动压力换窗默认 `keepCurrentTurn`，只归档当前 turn 之前的表面节点。1.6.0 起打开 `inlineNotes` 时，锚点末尾再附上当前 `ctx_notes` 原文（受 `maxNotesTokens` 限制；可用性探针按 `inlineNotes + maxNotesTokens` 的最坏模板计价）。

窗口编号口径：handoff 头的 `Context window #N` 与会话内窗口序号一致（第一张窗口 = #1），`ctx_history list` 额外给出 `live window: #N`。

### 自动换窗三带

自动换窗是宿主事件驱动的独立通路：压缩引擎注册为宿主 compaction 服务，宿主在每一步边界（`agent/pre-step`）与窗口超限恢复点（`context-overflow`）调用它。

- **quiet**：低于触发线，什么都不做；
- **grace**：触发线 ~ 触发线 + 8192 tok，提醒一次写笔记，继续工作（每窗口代号只提醒一次）；
- **forced**：≥ 触发线 + 8192 tok，执行与手动 `/longscroll` 完全相同的机械换窗。

触发线是**预算方程**：`threshold = min(ratio × contextWindow, (contextWindow − completionReserve) − 8192, thresholdTokens 若 > 0)`。输出预留 `completionReserve` 取最近一次请求头里的 `max_tokens`，缺失时退回 adapter 的 `defaultMaxTokens`。`ratio` 依次取 `routeThresholds["provider/model"]` > `providerThresholds[provider]` > `thresholdRatio`；提醒与 `get_context_remaining` 读取同一结果。

防抖（默认 100,000 tok）在小窗口上会被封顶为 `min(配置值, 可用墙 − 换窗后基数 − 缓冲)`，否则小窗口换完窗就永久锁死、只能等墙。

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

- **从 1.5.0 热更新到 1.6.0 需要重启 DSH**：实测配置热重载/文件热替换只刷新部分模块，preset 引擎共享的 `lib/config.js` 仍是旧版，导致新配置键保存被旧校验拒绝。全新启动/重启后 1.6.0 正常（staging Web 干净启动与 headless 实测均已验证）。升级后请重启一次 DSH；正常 npm 安装新版本也会在下一次启动生效。
- **单槽优先**：`compaction` 服务是单槽，本插件安装后默认接管，要求在 profile bundles / 插入顺序里位于其它压缩引擎之前。
- **版本要求 dsh >= 0.3.0-rc.2**：依赖 `Session.snapshotEvents()` 与当前 cordis 严格 `inject` 规则；宿主不提供相应 API 时点名报错，绝不静默失忆。
- **与第三方 toolResultPruner 隔离**：引擎运行在 `ctx.isolate('toolResultPruner')` 子上下文上，永不咨询该服务。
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
| 人工入口 | `/longscroll` + 输入框按钮 | `/compact` | `/compact` |
| 观测面 | engine-state.json + 逐会话账本 | 宿主日志 | 无 |

## 常见问题 FAQ

**上下文快满了会自动换窗吗？**
会。默认 auto 开启，越过触发线 + 8192 tok 即自动机械换窗，零模型调用；不想自动就设 `auto: false`，只留手动命令。

**自动换窗和「上下文压缩」有什么区别？**
压缩是把旧对话交给模型写成摘要（花一次摘要调用，且不可逆）；本插件是整窗归档 + 指针交接，旧内容一个字符都不丢，换窗 token 成本为 0。

**换窗之后上下文会丢吗？**
不会。旧窗口全量进入本地持久流，`ctx_history list` 看区间、`ctx_history read` 按 seq 逐字回读、`ctx_history search` 全文检索。

**装了这个插件还需要配置什么吗？**
不需要。所有键可选、默认即上线行为。

**模型写到一半被输出上限截断，会自动接着写吗？**
默认不会（保持宿主行为，停在半截内容）。打开 `continueOnTruncation: true`（并保持 `auto: true`）后，长卷会在 `turn-stopping` 用 `agent.steer()` 注入一条同轮续写提示；单轮最多 `maxTruncatedContinues` 次（默认 2），连续 2 次没有流式产出就停手，用户中止/已有排队输入/零输出回合/子代理不接管。它会额外消耗模型请求与 token，所以默认关闭。

**`maxToolOutputTokens` 是限制工具输出的吗？**
不是。它是 `ctx_notes` / `ctx_history` **单次读取**的估算 token 上限（≥256，默认 8192）；工具原生日志、归档内容都不会在落盘或回查时被截断。1.5.0 README 曾把它写成「单次工具输出截断上限」，1.6.0 已更正。窗口内的工具结果折叠是另一个独立能力，本版本未实现。

**和官方 compaction 冲突吗？**
顶层 `compaction-basic` 由 Web profile 禁用；各 Agent preset 隔离的压缩组由随包附带的 `presets/longscroll.patch.yml` 换成 `dsh-longscroll/engine`（engine-only、auto:false），自动换窗统一走 host 引擎；覆盖是否到位可在 `engine-state.json` 的 `functioning.foreignCompactions` 看到。

**为什么触发线不是简单的 85%？**
因为 provider 的预算是方程：输入 + 请求的 max_tokens ≤ 窗口。加大 max_tokens 时可用输入上限远低于比例线，纯百分比阈值会在墙前空等——所以用 min(ratio×窗口, 可用墙−缓冲)。

**会话中途切模型（比如切到 azure）会失效吗？**
不会。窗口按最近一次真实请求的 provider/model 计算，切模型后下一步就用新窗口重新定阈值。

## 许可证

MIT © 2026 paopaocat

第三方许可声明（BSD 3-Clause 等）见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
