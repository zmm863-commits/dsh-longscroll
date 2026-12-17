/**
 * dsh-longscroll — 浏览器半。
 *
 * 只有一个槽位条目：`conversation.input.right` —— 圆形换窗按钮，紧挨在
 * 输入框发送键左侧。槽位是 list，宿主尾部簇是 margin-left:auto，已有按钮
 * 会自己左移；order 让按钮排在模型选择器/上下文表之后、发送键之前。
 *
 * 按钮没有宿主侧界面：点击时驱动标准 inputActions（setDraft + submit），
 * 与在输入框敲 `/longscroll` 再按回车走同一条宿主路径。
 */
window.__ModuleLoader__.load({
  id: 'dsh-longscroll',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    /** 文案：中文保持简洁；命令本身用英文。不做 navigator 语言猜测。 */
    const COPY = {
      aria: '一键换窗',
      title: '一键换窗 = /longscroll（归档本窗口、开新窗，草稿保留）',
    }
    const COMMAND = '/longscroll'
    /** 点击动画播放时长；纯装饰，不是执行耗时估计。 */
    const BUSY_MS = 1200
    /** 可用性路由的稳态轮询间隔（本地 JSON，便宜）。 */
    const POLL_MS = 4000
    /** 点击后的补查时刻：换窗异步提交，第一次刷新可能读到点击前的窗口。 */
    const CLICK_REFRESH_MS = [1350, 2600, 4200]

    /**
     * 拉取可用性路由。任何失败（路由缺失、无头 profile、瞬时抖动）都返回
     * null —— 调用方 fail open。非 2xx 也返回 null：状态路由只靠 body 说话。
     */
    async function fetchWindowState(sessionId, signal) {
      try {
        const res = await fetch('/dsh-longscroll/state?sessionId=' + encodeURIComponent(sessionId), { signal })
        if (!res.ok) return null
        const body = await res.json()
        return body !== null && typeof body === 'object' ? body : null
      } catch {
        return null
      }
    }

    /**
     * 惰性判定，单独抽出便于单测。状态缺失（路由缺失、拉取失败、首次加载
     * 进行中）一律 fail OPEN：按钮保持可点，点击后拿到宿主权威回执。
     */
    function isInert(propsMissing, state) {
      if (propsMissing) return true
      if (!state || state.ok !== true) return false
      if (state.disabled === true) return true
      if (state.engineMounted === false) return true
      return state.archivable === false
    }

    /** 当前状态的 tooltip；说清按钮为什么是惰性的。 */
    function buttonTitle(state) {
      if (state !== null && state !== undefined && state.ok === true) {
        if (state.disabled === true) return '换窗已停用：长卷当前已关闭（在 Settings → 长卷 LongScroll 重新开启）'
        if (state.engineMounted === false) return '换窗不可用：压缩槽位由' + (state.slotHolder ?? '其它压缩引擎') + '持有'
        if (state.archivable === false) return '窗口 #' + String(state.windowNo ?? '?') + ' 刚开、暂无可归档历史；发送下一条消息后可再次换窗'
      }
      return COPY.title
    }

    /**
     * 点击流，单独抽出便于单测：把命令塞进输入框、走宿主自己的发送路径、
     * 然后恢复非命令草稿。宿主输入机在提交时同步捕获草稿，而结算时的裸
     * token 消费只会清空文本仍等于 token 的输入框 —— 所以恢复的草稿能
     * 活过命令结算。
     */
    function runRollover(text, actions) {
      actions.setDraft(COMMAND)
      actions.submit()
      if (text !== '' && text !== COMMAND) actions.setDraft(text)
    }

    /** 读实时草稿，优先注入 hook，其次退回快照 prop。 */
    function readDraft(props) {
      if (typeof props.useInput === 'function') {
        const value = props.useInput((state) => {
          const s = state
          return s !== null && s !== undefined && typeof s.draft === 'string' ? s.draft : ''
        })
        if (typeof value === 'string') return value
      }
      const fallback = props.input !== undefined ? props.input.draft : undefined
      return typeof fallback === 'string' ? fallback : ''
    }

    /**
     * 换窗按钮：一次点击把命令写进输入框并走宿主的发送路径提交 —— 与敲入
     * `/longscroll` 按回车像素级同路（裁决、执行、回执渲染全归宿主）。
     *
     * 可用性：宿主报告「无可归档」（刚换过窗的新窗口）或外部压缩引擎占槽时
     * 惰性；通过轮询在下一条真实往来落地后自行恢复可点。
     *
     * 草稿安全：先行解析 token 的消费只在输入框文本仍等于 token 时清空，
     * 所以点击后立刻恢复的草稿能安然活过命令的异步结算。
     */
    function CompactButton(props) {
      const t = COPY
      const [busy, setBusy] = useState(false)
      const [windowState, setWindowState] = useState(null)
      const timers = useRef(new Set())

      useEffect(() => () => {
        for (const id of timers.current) window.clearTimeout(id)
        timers.current.clear()
      }, [])

      const propsMissing = props.sessionId === undefined || props.inputActions === undefined
      const inert = isInert(propsMissing, windowState)

      // 可用性轮询：每个会话先取一次，之后按慢节奏保鲜（自动换窗与其它
      // 窗口也会改变状态）。切换会话时清理定时器 —— 清理函数同时覆盖两条循环。
      useEffect(() => {
        if (typeof props.sessionId !== 'string') {
          setWindowState(null)
          return undefined
        }
        const sessionId = props.sessionId
        let alive = true
        const schedule = (fn, ms) => {
          const id = window.setTimeout(() => {
            timers.current.delete(id)
            if (alive) fn()
          }, ms)
          timers.current.add(id)
        }
        const tick = () => {
          (async () => {
            const state = await fetchWindowState(sessionId)
            if (!alive) return
            setWindowState(state)
            schedule(tick, POLL_MS)
          })()
        }
        tick()
        return () => { alive = false }
      }, [props.sessionId])

      const refresh = useCallback((sessionId) => {
        for (const ms of CLICK_REFRESH_MS) {
          const id = window.setTimeout(() => {
            timers.current.delete(id)
            ;(async () => {
              const state = await fetchWindowState(sessionId)
              setWindowState((previous) => (state === null ? previous : state))
            })()
          }, ms)
          timers.current.add(id)
        }
      }, [])

      const actions = props.inputActions
      const draft = readDraft(props)
      const onClick = useCallback(() => {
        if (busy || inert) return
        if (props.sessionId === undefined || actions === undefined) return
        runRollover(draft, actions)
        setBusy(true)
        refresh(props.sessionId)
        const id = window.setTimeout(() => {
          timers.current.delete(id)
          setBusy(false)
        }, BUSY_MS)
        timers.current.add(id)
      }, [actions, busy, draft, inert, props.sessionId, refresh])

      // 长卷在设置里被停用：状态路由回报 disabled 后不显示按钮，避免留下点了没反应的死按钮。
      if (windowState !== null && windowState.disabled === true) return null

      return h('button', {
        type: 'button',
        className: 'dls-btn',
        'data-busy': busy ? 'true' : 'false',
        'data-inert': inert ? 'true' : 'false',
        'aria-label': t.aria,
        'aria-disabled': inert ? 'true' : 'false',
        title: buttonTitle(windowState),
        onClick,
      },
      h('span', { className: 'dls-burst', 'aria-hidden': 'true', key: String(busy) }),
      )
    }

    /** 按钮白猫图（64×64 透明 PNG，内联为 data URI）：蓝盘金环里的那只白猫。 */
    const CAT_URI = 'data:image/png;base64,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'

    /**
     * 换窗按钮样式。
     *
     * 与输入框工具行同一套视觉语言：一排小圆形色片 + 清晰白色符号（发送键是
     * 旁边的蓝色圆）。换窗按钮用蓝底金环的圆盘，盘心是本插件的白猫（与插件
     * 图标、README banner 同一只）：悬停暖金光晕，点击白色冲击环。
     *
     * 图层自底向上：::before 悬停光晕 → 蓝底渐变 + 白猫图 → 点击冲击环。
     */
    const STYLE_ATTR = 'dsh-longscroll'
    const css = [
      // 盘面：蓝底金环 + 白猫；几何属性 !important 锁死，外加 clip-path 物理裁切。
      `button.dls-btn{position:relative !important;display:inline-flex !important;align-items:center !important;justify-content:center !important;flex:none !important;width:26px !important;height:26px !important;min-width:26px !important;max-width:26px !important;min-height:26px !important;max-height:26px !important;aspect-ratio:1/1;padding:0 !important;border-radius:999px !important;clip-path:circle(50% at 50% 50%) !important;overflow:hidden !important;cursor:pointer !important;border:1.5px solid rgba(255,214,140,.85);background:url("${CAT_URI}") center/92% 92% no-repeat, radial-gradient(circle at 32% 28%,#7398c2 0%,#486f9a 48%,#274a70 100%) !important;box-shadow:inset 0 1px 0 rgba(255,255,255,.35),inset 0 -5px 10px rgba(14,28,48,.38),0 1px 5px rgba(20,35,55,.5);transition:transform .18s ease,box-shadow .25s ease,-webkit-filter .25s ease,filter .25s ease;-webkit-user-select:none;user-select:none}`,
      `.dls-btn:hover{-webkit-filter:brightness(1.08);filter:brightness(1.08);transform:scale(1.06);box-shadow:inset 0 1px 0 rgba(255,255,255,.4),inset 0 -5px 10px rgba(14,28,48,.32),0 0 16px rgba(255,190,90,.5),0 1px 6px rgba(20,35,55,.55)}`,
      `.dls-btn:active{transform:scale(.92)}`,
      `.dls-btn:focus-visible{outline:2px solid rgba(255,190,80,.85);outline-offset:2px}`,
      `.dls-btn[data-inert='true']{opacity:.45;cursor:default !important}`,
      // 惰性必须读起来像惰性：无悬停发光、无悬停提亮、无按压放大。
      `.dls-btn[data-inert='true']:hover{-webkit-filter:none;filter:none;transform:none;box-shadow:inset 0 1px 0 rgba(255,255,255,.35),inset 0 -5px 10px rgba(14,28,48,.38),0 1px 5px rgba(20,35,55,.5)}`,
      `.dls-btn[data-inert='true']:hover::before{opacity:0}`,
      `.dls-btn[data-inert='true']:active{transform:none}`,
      `.dls-btn[data-busy='true']{cursor:progress;animation:dls-cat-pop .62s ease-out}`,
      // 光晕：仅悬停出现，盘面外侧（暖金衬蓝底白猫）。
      `.dls-btn::before{content:'';position:absolute;inset:-7px;border-radius:999px;background:radial-gradient(closest-side,rgba(255,190,90,.42),rgba(255,150,40,.16) 62%,transparent 78%);opacity:0;transition:opacity .28s ease;pointer-events:none}`,
      `.dls-btn:hover::before{opacity:1}`,
      // 冲击波：白色按压波纹，由 data-busy 翻转重新触发。
      `.dls-burst{position:absolute;inset:0;border-radius:999px;border:1.6px solid rgba(255,240,210,.95);opacity:0;transform:scale(.6);pointer-events:none}`,
      `.dls-btn[data-busy='true'] .dls-burst{animation:dls-burst .62s ease-out forwards}`,
      `@keyframes dls-cat-pop{0%{transform:scale(1)}35%{transform:scale(.93)}100%{transform:scale(1)}}`,
      `@keyframes dls-burst{0%{opacity:.9;transform:scale(.62)}100%{opacity:0;transform:scale(1.85)}}`,
      `@media (prefers-reduced-motion:reduce){.dls-btn:hover{transform:none}.dls-btn[data-busy='true']{animation:none}.dls-btn[data-busy='true'] .dls-burst{animation:none;opacity:0}}`,
      // 定位：宿主把每个槽位条目包在 <div data-slot=…> 里（SlotOutlet 锚点），
      // 按钮本身就是 .trailing 行的 flex 项（[input.right 条目…][模型选择器][上下文表][stop?][发送]），
      // 子项默认 order:0、按 DOM 顺序排。order 1 把按钮提到模型选择器与上下文表
      // 之前；发送键（尾部簇最后一个子项）用 :has() 钉到 order 2，于是按钮落在
      // 上下文表与发送键之间。@supports 让不支持 :has 的宿主保留原位置。
      `@supports selector(:has(*)){.dls-btn{order:1}*:has(>[data-slot='conversation.input.right'])>:last-child:not(.dls-btn){order:2}}`,

      // 设置界面（Settings → 长卷 LongScroll）：继承宿主主题变量，回退到可读的中性色。
      `.dls-set{display:flex;flex-direction:column;gap:12px;padding:4px 2px 18px;color:var(--dsw-alias-label-primary,#e8eef7);font-size:13px;line-height:1.5;max-width:820px}`,
      `.dls-set h2{font-size:17px;font-weight:650;margin:0;letter-spacing:.2px}`,
      `.dls-set h3{font-size:13px;font-weight:650;margin:0;opacity:.94}`,
      `.dls-set-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap}`,
      `.dls-set-sub{font-size:12px;opacity:.68;margin-top:2px}`,
      `.dls-set-statusline{display:flex;gap:6px;flex-wrap:wrap}`,
      `.dls-set-chip{font-size:11px;opacity:.82;border:1px solid var(--dsw-alias-border-secondary,rgba(140,160,190,.28));border-radius:999px;padding:2px 8px;white-space:nowrap}`,
      `.dls-set-card{border:1px solid var(--dsw-alias-border-secondary,rgba(140,160,190,.25));border-radius:12px;padding:12px 14px;display:flex;flex-direction:column;gap:10px;background:var(--dsw-alias-bg-secondary,rgba(120,140,170,.08))}`,
      `.dls-set-row{display:flex;gap:10px 14px;align-items:flex-start;justify-content:space-between;flex-wrap:wrap}`,
      `.dls-set-row-label{flex:1 1 240px;min-width:180px;display:flex;flex-direction:column;gap:1px}`,
      `.dls-set-label{font-size:13px;font-weight:550}`,
      `.dls-set-key{font-size:11px;opacity:.55;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}`,
      `.dls-set-desc{font-size:12px;opacity:.67}`,
      `.dls-set-purpose,.dls-set-impact{margin-top:3px;line-height:1.55;opacity:.72}`,
      `.dls-set-tag{display:inline-block;font-size:10px;line-height:1.5;padding:0 5px;border-radius:4px;margin-right:5px;vertical-align:1px;opacity:.95;border:1px solid var(--dsw-alias-border-secondary,rgba(140,160,190,.24));background:rgba(140,160,190,.14)}`,
      `.dls-set-impact .dls-set-tag{border-color:rgba(213,154,63,.34);background:rgba(213,154,63,.15)}`,
      `.dls-set-row-control{display:flex;align-items:center;gap:8px;justify-content:flex-end;flex-wrap:wrap;flex:0 1 300px;min-width:140px}`,
      `.dls-set-input,.dls-set textarea{box-sizing:border-box;width:100%;min-width:110px;padding:6px 8px;border-radius:8px;border:1px solid var(--dsw-alias-border-secondary,rgba(140,160,190,.3));background:var(--dsw-alias-bg-primary,rgba(20,30,45,.28));color:inherit;font:12px/1.45 inherit;outline:none}`,
      `.dls-set-input{max-width:190px}`,
      `.dls-set textarea{min-height:64px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}`,
      `.dls-set-input:focus,.dls-set textarea:focus{border-color:rgba(255,196,110,.8);box-shadow:0 0 0 2px rgba(255,196,110,.14)}`,
      `.dls-set input[type="range"]{width:140px;accent-color:#dfa84f;flex:none}`,
      `.dls-set-switch{appearance:none;-webkit-appearance:none;width:34px;height:20px;border-radius:999px;background:rgba(140,160,190,.35);position:relative;cursor:pointer;transition:background .15s ease;border:0;padding:0;flex:none;margin:0}`,
      `.dls-set-switch:checked{background:#d59a3f}`,
      `.dls-set-switch::after{content:'';position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.35);transition:transform .15s ease}`,
      `.dls-set-switch:checked::after{transform:translateX(14px)}`,
      `.dls-set-switch:focus-visible{outline:2px solid rgba(255,190,80,.85);outline-offset:2px}`,
      `.dls-set-switch:disabled,.dls-set-btn:disabled{opacity:.45;cursor:default}`,
      `.dls-set-btn{appearance:none;border:1px solid var(--dsw-alias-border-secondary,rgba(140,160,190,.32));background:var(--dsw-alias-bg-primary,rgba(120,140,170,.12));color:inherit;font-size:12px;padding:7px 12px;border-radius:8px;cursor:pointer;white-space:nowrap}`,
      `.dls-set-btn:hover:not(:disabled){border-color:rgba(255,196,110,.72)}`,
      `.dls-set-btn.primary{background:linear-gradient(180deg,#c98b2e,#996417);color:#fff;border-color:rgba(255,214,140,.55);font-weight:600}`,
      `.dls-set-btn.danger{border-color:rgba(230,120,100,.5)}`,
      `.dls-set-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}`,
      `.dls-set-actions-bottom{padding-top:2px}`,
      `.dls-set-msg{font-size:12px;padding:8px 10px;border-radius:8px;border:1px solid transparent;word-break:break-word}`,
      `.dls-set-msg.ok{background:rgba(60,170,110,.16);border-color:rgba(60,170,110,.3)}`,
      `.dls-set-msg.err{background:rgba(220,90,80,.17);border-color:rgba(220,90,80,.32)}`,
      `.dls-set-msg.info{background:rgba(120,140,170,.14);border-color:rgba(140,160,190,.22)}`,
      `.dls-set-rules{display:flex;flex-direction:column;gap:6px;width:100%}`,
      `.dls-set-rule{display:flex;gap:6px;align-items:center}`,
      `.dls-set-rule .dls-set-input{max-width:none;flex:1}`,
      `.dls-set-note{font-size:12px;opacity:.64}`,
      `.dls-set-kv{display:grid;grid-template-columns:max-content 1fr;gap:2px 14px;font-size:12px}`,
      `.dls-set-kv dt{opacity:.6}`,
      `.dls-set-kv dd{margin:0;word-break:break-word}`,
    ].join('\n')

    /** 注入样式节点，卸载时移除。 */
    function applyStyles() {
      if (typeof document === 'undefined') return undefined
      document.querySelectorAll('style[data-plugin="' + STYLE_ATTR + '"]').forEach((node) => {
        node.remove()
      })
      const style = document.createElement('style')
      style.dataset.plugin = STYLE_ATTR
      style.textContent = css
      document.head.appendChild(style)
      return () => { style.remove() }
    }

    /** 设置界面路由：读取/保存（宿主用 configEditor.edit 写 profile patch 并热重载）。 */
    const SETTINGS_ROUTE = '/dsh-longscroll/settings'
    const SETTINGS_MAX_RULES = 8
    const SETTINGS_MAX_RULE_CHARS = 240

    /** 当前生效配置 → 表单草稿（数字与开关都转成受控输入可用的值）。 */
    function settingsDraftFromConfig(config) {
      const c = config !== null && typeof config === 'object' ? config : {}
      const providers = c.providerThresholds !== null && typeof c.providerThresholds === 'object' && !Array.isArray(c.providerThresholds) ? c.providerThresholds : {}
      const routes = c.routeThresholds !== null && typeof c.routeThresholds === 'object' && !Array.isArray(c.routeThresholds) ? c.routeThresholds : {}
      return {
        enabled: c.enabled !== false,
        auto: c.auto !== false,
        thresholdRatio: String(c.thresholdRatio ?? 0.75),
        minAddedTokens: String(c.minAddedTokens ?? 100000),
        fallbackBufferTokens: String(c.fallbackBufferTokens ?? 8192),
        maxToolOutputTokens: String(c.maxToolOutputTokens ?? 8192),
        autoContinue: c.autoContinue !== false,
        continueOnTruncation: c.continueOnTruncation === true,
        maxTruncatedContinues: String(c.maxTruncatedContinues ?? 2),
        maxConsecutiveRecoveries: String(c.maxConsecutiveRecoveries ?? 2),
        requireNotes: c.requireNotes === true,
        inlineNotes: c.inlineNotes === true,
        keepCurrentTurn: c.keepCurrentTurn !== false,
        pinnedConstraints: Array.isArray(c.pinnedConstraints) ? c.pinnedConstraints.map((rule) => String(rule)) : [],
        maxNotesTokens: String(c.maxNotesTokens ?? 4000),
        providerThresholds: formatProviderThresholds(providers),
        routeThresholds: formatRouteThresholds(routes),
        thresholdTokens: String(c.thresholdTokens ?? 0),
        notesDir: typeof c.notesDir === 'string' ? c.notesDir : '',
      }
    }

    /** providerThresholds 对象 → 每行 `provider: 比例` 的文本。 */
    function formatProviderThresholds(providers) {
      if (providers === null || typeof providers !== 'object' || Array.isArray(providers))
        return ''
      return Object.entries(providers).map(([provider, ratio]) => `${provider}: ${ratio}`).join('\n')
    }

    /** 每行 `provider: 比例` → providerThresholds 对象（也接受逗号分隔与 `=`）。 */
    function parseProviderThresholds(text) {
      const result = {}
      const source = String(text ?? '').trim()
      if (source === '')
        return result
      for (const rawLine of source.split(/\r?\n|,/)) {
        const line = rawLine.trim()
        if (line === '')
          continue
        const match = /^([^:=]+?)\s*[:=]\s*(.+)$/.exec(line)
        if (match === null)
          throw new Error('providerThresholds 每行应为 "provider: 比例"，例如 "kiro-vision: 0.75"：' + line)
        const provider = match[1].trim()
        const ratio = Number(match[2].trim())
        if (provider === '' || !Number.isFinite(ratio))
          throw new Error('providerThresholds 行无效：' + line)
        result[provider] = ratio
      }
      return result
    }

    /** routeThresholds 对象 → 每行 `provider/model: 比例` 的文本。 */
    function formatRouteThresholds(routes) {
      if (routes === null || typeof routes !== 'object' || Array.isArray(routes))
        return ''
      return Object.entries(routes).map(([route, ratio]) => `${route}: ${ratio}`).join('\n')
    }

    /** 每行 `provider/model: 比例` → routeThresholds 对象（同样接受逗号与 `=`）。 */
    function parseRouteThresholds(text) {
      const result = {}
      const source = String(text ?? '').trim()
      if (source === '')
        return result
      for (const rawLine of source.split(/\r?\n|,/)) {
        const line = rawLine.trim()
        if (line === '')
          continue
        const match = /^([^:=]+?)\s*[:=]\s*(.+)$/.exec(line)
        if (match === null)
          throw new Error('routeThresholds 每行应为 "provider/model: 比例"，例如 "deepseek/deepseek-chat: 0.7"：' + line)
        const route = match[1].trim()
        const ratio = Number(match[2].trim())
        if (!/^[^/\s]+\/\S+$/.test(route) || !Number.isFinite(ratio))
          throw new Error('routeThresholds 行无效（需要精确 provider/model 与数字比例）：' + line)
        result[route] = ratio
      }
      return result
    }

    function settingsNumber(draft, key, label) {
      const raw = String(draft[key] ?? '').trim()
      const value = Number(raw)
      if (raw === '' || !Number.isFinite(value))
        throw new Error(label + ' 必须是数字')
      return value
    }

    /** 表单草稿 → POST 的 patch 对象；本地先拦明显错误，最终校验仍由宿主 resolveConfig 负责。 */
    function buildSettingsPatch(draft) {
      const rules = (Array.isArray(draft.pinnedConstraints) ? draft.pinnedConstraints : [])
        .map((rule) => String(rule).trim())
        .filter((rule) => rule !== '')
      if (rules.length > SETTINGS_MAX_RULES)
        throw new Error('固定规则最多 ' + SETTINGS_MAX_RULES + ' 条')
      for (const rule of rules) {
        if (rule.length > SETTINGS_MAX_RULE_CHARS)
          throw new Error('每条固定规则最长 ' + SETTINGS_MAX_RULE_CHARS + ' 字')
      }
      const notesDir = String(draft.notesDir ?? '').trim()
      return {
        enabled: Boolean(draft.enabled),
        auto: Boolean(draft.auto),
        thresholdRatio: settingsNumber(draft, 'thresholdRatio', '自动换窗阈值 thresholdRatio'),
        minAddedTokens: settingsNumber(draft, 'minAddedTokens', '防抖 token 数 minAddedTokens'),
        fallbackBufferTokens: settingsNumber(draft, 'fallbackBufferTokens', '强制带缓冲 fallbackBufferTokens'),
        maxToolOutputTokens: settingsNumber(draft, 'maxToolOutputTokens', '工具输出上限 maxToolOutputTokens'),
        autoContinue: Boolean(draft.autoContinue),
        continueOnTruncation: Boolean(draft.continueOnTruncation),
        maxTruncatedContinues: settingsNumber(draft, 'maxTruncatedContinues', '同轮续写上限 maxTruncatedContinues'),
        maxConsecutiveRecoveries: settingsNumber(draft, 'maxConsecutiveRecoveries', '连续自愈上限 maxConsecutiveRecoveries'),
        requireNotes: Boolean(draft.requireNotes),
        inlineNotes: Boolean(draft.inlineNotes),
        keepCurrentTurn: Boolean(draft.keepCurrentTurn),
        pinnedConstraints: rules,
        maxNotesTokens: settingsNumber(draft, 'maxNotesTokens', '笔记 token 上限 maxNotesTokens'),
        providerThresholds: parseProviderThresholds(draft.providerThresholds),
        routeThresholds: parseRouteThresholds(draft.routeThresholds),
        thresholdTokens: settingsNumber(draft, 'thresholdTokens', '绝对阈值 thresholdTokens'),
        notesDir: notesDir === '' ? null : notesDir,
      }
    }

    /** GET 设置：返回 { data } / { error } / { aborted }。 */
    async function fetchSettingsState(signal) {
      try {
        const res = await fetch(SETTINGS_ROUTE, { signal })
        let body = null
        try { body = await res.json() } catch { body = null }
        if (!res.ok || body === null || typeof body !== 'object' || body.ok !== true)
          return { error: (body && typeof body.error === 'string' && body.error) || ('读取设置失败（HTTP ' + res.status + '）') }
        return { data: body }
      } catch (error) {
        if (error !== null && typeof error === 'object' && error.name === 'AbortError')
          return { aborted: true }
        return { error: '无法读取设置：' + (error && error.message ? error.message : String(error)) }
      }
    }

    /** POST 设置：{ patch } 或 { reset: true }；返回 { ok } / { error }。 */
    async function postSettings(payload) {
      try {
        const res = await fetch(SETTINGS_ROUTE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
        let body = null
        try { body = await res.json() } catch { body = null }
        if (!res.ok || body === null || typeof body !== 'object' || body.ok !== true)
          return { error: (body && typeof body.error === 'string' && body.error) || ('保存失败（HTTP ' + res.status + '）') }
        return { ok: true, body }
      } catch (error) {
        return { error: '保存请求失败：' + (error && error.message ? error.message : String(error)) }
      }
    }

    function settingsLabelBlock(title, key, hint) {
      return h('div', { className: 'dls-set-row-label' },
        h('div', { className: 'dls-set-label' }, title),
        h('div', { className: 'dls-set-key' }, key),
        hint ? h('div', { className: 'dls-set-desc' }, hint) : null,
      )
    }

    function SettingsToggle({ checked, disabled, label, onChange, describedBy }) {
      return h('input', {
        type: 'checkbox',
        className: 'dls-set-switch',
        checked: Boolean(checked),
        disabled: Boolean(disabled),
        'aria-label': label,
        'aria-describedby': describedBy,
        onChange: (event) => onChange(event.target.checked),
      })
    }

    /**
     * 七个开关的「作用 / 影响」文案：直接显示在开关下方，说明它干嘛、何时生效、
     * 关掉会停用哪些能力与如何恢复。键名与配置键一一对应。
     */
    const SETTINGS_TOGGLES = Object.freeze({
      enabled: {
        label: '启用长卷',
        purpose: '长卷总开关：启用工具、/longscroll 命令、自动换窗与提醒、模型 new_context 与输入框白猫按钮。',
        impact: '关闭并保存后，ctx_notes / ctx_history / get_context_remaining / new_context 工具、/longscroll 命令、自动换窗与提醒、输入框白猫按钮都会停用；已保存的笔记、归档与账本不会被删除。设置页会保留，打开本开关并保存即可恢复。',
      },
      auto: {
        label: '自动换窗',
        purpose: '上下文接近阈值时先提醒写交接笔记，越过强制带自动做零模型无损换窗；同时允许模型主动调用 new_context。',
        impact: '关闭并保存后不再自动换窗、不再发分级提醒、不提供 new_context 工具，零输出截断自愈与截断续写也会随之停用；仍可用 /longscroll 命令或输入框白猫按钮手动换窗。',
      },
      keepCurrentTurn: {
        label: '保留当前整个 turn',
        purpose: '自动压力换窗只归档当前 turn 之前的内容，把进行中的本轮对话与工具往返留在新窗口（只在该换窗路径生效）。',
        impact: '开启时换窗更不打断当前工作；若当前 turn 太长、归档后仍降不到阈值，会自动回退为零留尾（归档整窗）。关闭后每次自动压力换窗都直接零留尾归档整窗。',
      },
      autoContinue: {
        label: '零输出截断自愈',
        purpose: '回合以 max-tokens 结束且既无正文也无工具调用时，自动先零模型换窗，再续跑一轮，代替你手动说「继续」。',
        impact: '仅在「自动换窗」也开启时生效；开启后会额外发一次模型请求，并用「连续自愈上限」限次（达到上限即停止并留下原因）。关闭后这种零输出回合会停在原地，等你手动继续。有活跃 goal 时优先恢复 goal，否则注入一条续跑消息。',
      },
      continueOnTruncation: {
        label: '截断后同轮续写',
        purpose: '回合以 max-tokens 结束但已经写出部分正文/工具调用时，在 turn-stopping 用 agent.steer() 往同一步注入续写提示，让模型接着写，而不是停在半句话或等你手动继续。',
        impact: '仅在「自动换窗」也开启时生效，且会额外发模型请求、消耗额度；单个 turn 最多按「同轮续写上限」（默认 2）次数续写，连续 2 次没有任何流式产出会停手；用户中止、已有排队输入、零输出回合与子代理/自动化会话不接管。关闭后截断回合保持宿主默认行为（停在原地）。',
      },
      requireNotes: {
        label: '写前门禁 requireNotes',
        purpose: '换窗前先要求本会话已有 ctx_notes 交接笔记：没有笔记时拒绝模型的 new_context，并把自动压力换窗往后推。',
        impact: '开启后模型必须先写笔记才能主动换窗；若一直没写笔记，自动压力换窗会等到可用墙（上下文上限前）才执行，不会无限卡住，但换窗会更晚。关闭后没笔记也照常换窗，只在锚点里提示笔记缺失。',
      },
      inlineNotes: {
        label: '笔记内联进交接',
        purpose: '换窗时把当前 ctx_notes 的原文（按「笔记 token 上限」截断）附在机械交接锚点末尾，模型即使不调用 ctx_notes read 也能立刻看到完整工作笔记。',
        impact: '会增加每个新窗口的首条消息体积（最多约 maxNotesTokens），可用性探针也会把它计入模板成本；笔记原文是会话自己写的、不经过自动脱敏，与逐字归档同等信任级别。关闭时锚点只放「去读 ctx_notes」的指针，模型需自己调用一次读取。',
      },
    })

    /** Settings → 长卷 LongScroll：编辑配置、恢复默认、查看只读运行状态。 */
    function SettingsSection() {
      const [phase, setPhase] = useState('loading')
      const [error, setError] = useState('')
      const [data, setData] = useState(null)
      const [draft, setDraft] = useState(null)
      const [message, setMessage] = useState(null)
      const [saving, setSaving] = useState(false)
      const [resetArmed, setResetArmed] = useState(false)
      const [tick, setTick] = useState(0)
      const timers = useRef(new Set())
      const alive = useRef(true)

      useEffect(() => {
        alive.current = true
        return () => {
          alive.current = false
          for (const id of timers.current) {
            try { window.clearTimeout(id) } catch { /* ignore */ }
          }
          timers.current.clear()
        }
      }, [])

      const scheduleReload = useCallback(() => {
        for (const ms of [2600, 5200]) {
          const id = window.setTimeout(() => {
            timers.current.delete(id)
            if (alive.current) setTick((value) => value + 1)
          }, ms)
          timers.current.add(id)
        }
      }, [])

      useEffect(() => {
        let mounted = true
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        setPhase('loading')
        fetchSettingsState(controller ? controller.signal : undefined).then((result) => {
          if (!mounted || result.aborted) return
          if (result.error) {
            setError(result.error)
            setPhase('error')
            return
          }
          setData(result.data)
          setDraft(settingsDraftFromConfig(result.data.config))
          setError('')
          setPhase('ready')
        })
        return () => {
          mounted = false
          if (controller) {
            try { controller.abort() } catch { /* ignore */ }
          }
        }
      }, [tick])

      const reload = useCallback(() => setTick((value) => value + 1), [])
      const update = useCallback((key, value) => {
        setDraft((previous) => (previous === null ? previous : { ...previous, [key]: value }))
      }, [])

      const onSave = useCallback(async () => {
        if (saving || draft === null || data === null)
          return
        let patch
        try {
          patch = buildSettingsPatch(draft)
        } catch (err) {
          setMessage({ kind: 'err', text: err.message })
          return
        }
        setSaving(true)
        setResetArmed(false)
        setMessage({ kind: 'info', text: '正在保存并应用…' })
        const result = await postSettings({ patch })
        setSaving(false)
        if (result.error) {
          setMessage({ kind: 'err', text: result.error })
          return
        }
        setMessage({ kind: 'ok', text: '已保存。插件正在热重载；几秒后会自动重新读取当前配置。' })
        scheduleReload()
      }, [data, draft, saving, scheduleReload])

      const onReset = useCallback(async () => {
        if (saving || data === null)
          return
        if (!resetArmed) {
          setResetArmed(true)
          setMessage({ kind: 'info', text: '再点一次「再次点击确认恢复默认」，将清空自定义配置并恢复出厂默认值。' })
          return
        }
        setResetArmed(false)
        setSaving(true)
        setMessage({ kind: 'info', text: '正在恢复默认配置…' })
        const result = await postSettings({ reset: true })
        setSaving(false)
        if (result.error) {
          setMessage({ kind: 'err', text: result.error })
          return
        }
        setMessage({ kind: 'ok', text: '已恢复默认配置。插件正在热重载；几秒后会自动重新读取。' })
        scheduleReload()
      }, [data, resetArmed, saving, scheduleReload])

      const header = h('div', { className: 'dls-set-head' },
        h('div', null,
          h('h2', null, '长卷 LongScroll 设置'),
          h('div', { className: 'dls-set-sub' }, '零模型无损换窗 · 保存经 DSH 配置编辑器写入 profile 并自动热重载'),
        ),
        h('div', { className: 'dls-set-actions' },
          h('button', { type: 'button', className: 'dls-set-btn', onClick: reload, disabled: saving }, '重新读取'),
        ),
      )

      if (phase === 'loading' && data === null) {
        return h('div', { className: 'dls-set' }, header, h('div', { className: 'dls-set-note' }, '正在读取当前配置…'))
      }
      if (phase === 'error' || data === null || draft === null) {
        return h('div', { className: 'dls-set' },
          header,
          h('div', { className: 'dls-set-msg err', role: 'alert' }, error || '设置暂不可用'),
          h('div', { className: 'dls-set-actions' },
            h('button', { type: 'button', className: 'dls-set-btn', onClick: reload }, '重试'),
          ),
        )
      }

      const writable = data.writable === true
      const disabled = !writable || saving
      const state = data.state !== null && typeof data.state === 'object' ? data.state : {}
      const rules = draft.pinnedConstraints
      const disabledNotice = draft.enabled === false
        ? h('div', { className: 'dls-set-msg info', role: 'status' }, state.disabled === true
          ? '长卷当前已停用：工具、/longscroll 命令、自动换窗与提醒、模型 new_context 及输入框白猫按钮均不启用；已保存的笔记、归档与账本不会被删除。打开上方「启用长卷」并保存即可恢复。'
          : '保存后长卷将停用：工具、/longscroll 命令、自动换窗与提醒、模型 new_context 及输入框白猫按钮都会停用；已保存的笔记、归档与账本不会被删除，之后仍可回到本页打开「启用长卷」恢复。')
        : null

      const toggleRow = (key) => {
        const help = SETTINGS_TOGGLES[key]
        const helpId = 'dls-set-help-' + key
        return h('div', { className: 'dls-set-row', key },
          h('div', { className: 'dls-set-row-label', id: helpId },
            h('div', { className: 'dls-set-label' }, help.label),
            h('div', { className: 'dls-set-key' }, key),
            h('div', { className: 'dls-set-desc dls-set-purpose' }, h('span', { className: 'dls-set-tag' }, '作用'), ' ', help.purpose),
            h('div', { className: 'dls-set-desc dls-set-impact' }, h('span', { className: 'dls-set-tag impact' }, '影响'), ' ', help.impact),
          ),
          h('div', { className: 'dls-set-row-control' },
            h(SettingsToggle, {
              checked: draft[key],
              disabled,
              label: help.label,
              describedBy: helpId,
              onChange: (value) => update(key, value),
            }),
          ),
        )
      }

      const numberRow = (key, title, hint, extra = {}) => h('div', { className: 'dls-set-row', key },
        settingsLabelBlock(title, key, hint),
        h('div', { className: 'dls-set-row-control' },
          h('input', {
            type: 'number',
            className: 'dls-set-input',
            value: draft[key],
            min: extra.min,
            max: extra.max,
            step: extra.step ?? 1,
            disabled,
            'aria-label': title,
            onChange: (event) => update(key, event.target.value),
          }),
        ),
      )

      const ratioRow = h('div', { className: 'dls-set-row', key: 'thresholdRatio' },
        settingsLabelBlock('自动换窗阈值', 'thresholdRatio', '触发自动换窗的上下文比例（0–1）。建议 0.75；需低于宿主官方压缩引擎的 0.8，避免被其抢先。'),
        h('div', { className: 'dls-set-row-control' },
          h('input', {
            type: 'range',
            min: 0.3,
            max: 0.9,
            step: 0.01,
            value: Number(draft.thresholdRatio) || 0.75,
            disabled,
            'aria-label': '自动换窗阈值滑块',
            onChange: (event) => update('thresholdRatio', event.target.value),
          }),
          h('input', {
            type: 'number',
            className: 'dls-set-input',
            style: { maxWidth: '84px' },
            min: 0.05,
            max: 0.99,
            step: 0.01,
            value: draft.thresholdRatio,
            disabled,
            'aria-label': '自动换窗阈值数值',
            onChange: (event) => update('thresholdRatio', event.target.value),
          }),
        ),
      )

      const baseCard = h('div', { className: 'dls-set-card' },
        h('h3', null, '基础开关'),
        toggleRow('enabled'),
        toggleRow('auto'),
        toggleRow('keepCurrentTurn'),
        toggleRow('autoContinue'),
        toggleRow('continueOnTruncation'),
      )

      const thresholdCard = h('div', { className: 'dls-set-card' },
        h('h3', null, '换窗阈值与提醒'),
        ratioRow,
        numberRow('thresholdTokens', '绝对 token 阈值', '可选的触发上限；0 关闭、只用比例阈值；设置后触发线取比例线、可用墙−缓冲与它三者最小值（0 或 ≥256）。', { min: 0, step: 1000 }),
        numberRow('minAddedTokens', '防抖 token 数', '距上次换窗新增不足该 token 数不自动换窗；0 关闭防抖。', { min: 0, step: 1000 }),
        numberRow('fallbackBufferTokens', '强制带缓冲', '越过触发线后额外等待多少 token 进入强制换窗带。', { min: 1, step: 512 }),
        numberRow('maxConsecutiveRecoveries', '连续自愈上限', '同一会话连续零输出自愈次数（1–5）。', { min: 1, max: 5, step: 1 }),
        numberRow('maxTruncatedContinues', '同轮续写上限', '单个 turn 内「截断后同轮续写」的最多次数（0–5，0=关闭）；需要同时打开上方「截断后同轮续写」并开启自动换窗。', { min: 0, max: 5, step: 1 }),
        numberRow('maxToolOutputTokens', '单次读取上限', 'ctx_notes / ctx_history 单次读取的估算 token 上限（≥256）；不是工具输出折叠开关。', { min: 256, step: 256 }),
      )

      const notesCard = h('div', { className: 'dls-set-card' },
        h('h3', null, '交接与笔记'),
        toggleRow('requireNotes'),
        toggleRow('inlineNotes'),
        h('div', { className: 'dls-set-row', key: 'pinnedConstraints' },
          settingsLabelBlock('固定规则', 'pinnedConstraints', '每次换窗都写入交接锚点并脱敏；最多 8 条，每条 ≤240 字。'),
        ),
        h('div', { className: 'dls-set-rules' },
          rules.map((rule, index) => h('div', { className: 'dls-set-rule', key: 'pinned-rule-' + index },
            h('input', {
              type: 'text',
              className: 'dls-set-input',
              value: rule,
              maxLength: 320,
              disabled,
              placeholder: '例如：不要修改配置文件；提交前必须先跑测试',
              'aria-label': '固定规则 ' + (index + 1),
              onChange: (event) => {
                const next = rules.slice()
                next[index] = event.target.value
                update('pinnedConstraints', next)
              },
            }),
            h('button', {
              type: 'button',
              className: 'dls-set-btn',
              disabled,
              onClick: () => update('pinnedConstraints', rules.filter((_, ruleIndex) => ruleIndex !== index)),
            }, '删除'),
          )),
          h('div', { className: 'dls-set-actions' },
            h('button', {
              type: 'button',
              className: 'dls-set-btn',
              disabled: disabled || rules.length >= SETTINGS_MAX_RULES,
              onClick: () => update('pinnedConstraints', [...rules, '']),
            }, '＋ 添加规则'),
            h('span', { className: 'dls-set-note' }, String(rules.filter((rule) => String(rule).trim() !== '').length) + ' / ' + SETTINGS_MAX_RULES + ' 条 · 每条 ≤' + SETTINGS_MAX_RULE_CHARS + ' 字'),
          ),
        ),
        numberRow('maxNotesTokens', '笔记 token 上限', 'ctx_notes / new_context(notes) 写入上限（≥100）；超限会拒绝并提示合并。', { min: 100, step: 100 }),
        h('div', { className: 'dls-set-row', key: 'notesDir' },
          settingsLabelBlock('笔记目录', 'notesDir', '留空表示使用默认目录（<dsh home>/dsh-longscroll/notes）；当前生效：' + String((data.config && data.config.notesDir) || data.defaults?.notesDir || '默认目录')),
          h('div', { className: 'dls-set-row-control' },
            h('input', {
              type: 'text',
              className: 'dls-set-input',
              style: { maxWidth: '240px' },
              value: draft.notesDir,
              disabled,
              placeholder: '留空 = 默认目录',
              'aria-label': '笔记目录',
              onChange: (event) => update('notesDir', event.target.value),
            }),
          ),
        ),
      )

      const advancedCard = h('div', { className: 'dls-set-card' },
        h('h3', null, '高级'),
        h('div', { className: 'dls-set-row', key: 'routeThresholds' },
          settingsLabelBlock('按 provider/model 覆盖阈值', 'routeThresholds', '每行一个精确 provider/model: 比例（如 deepseek/deepseek-chat: 0.7）；优先级高于 provider 覆盖与全局比例，留空表示不覆盖。'),
          h('div', { className: 'dls-set-row-control', style: { flex: '1 1 260px' } },
            h('textarea', {
              value: draft.routeThresholds,
              disabled,
              rows: 3,
              spellCheck: false,
              placeholder: 'deepseek/deepseek-chat: 0.7',
              'aria-label': '按 provider/model 覆盖阈值',
              onChange: (event) => update('routeThresholds', event.target.value),
            }),
          ),
        ),
        h('div', { className: 'dls-set-row', key: 'providerThresholds' },
          settingsLabelBlock('按 provider 覆盖阈值', 'providerThresholds', '每行一个 provider: 比例（如 kiro-vision: 0.75）；留空表示不覆盖。'),
          h('div', { className: 'dls-set-row-control', style: { flex: '1 1 260px' } },
            h('textarea', {
              value: draft.providerThresholds,
              disabled,
              rows: 3,
              spellCheck: false,
              placeholder: 'kiro-vision: 0.75',
              'aria-label': '按 provider 覆盖阈值',
              onChange: (event) => update('providerThresholds', event.target.value),
            }),
          ),
        ),
        h('div', { className: 'dls-set-kv' },
          h('dt', null, '版本'), h('dd', null, 'v' + String(state.version ?? '?')),
          h('dt', null, '压缩后端'), h('dd', null, state.disabled === true ? '已停用（enabled=false）' : state.engineMounted === false ? ('未挂载' + (state.slotHolder ? '（槽位由 ' + String(state.slotHolder) + ' 占用）' : '')) : '已挂载'),
          h('dt', null, '累计换窗'), h('dd', null, String(state.rolloverCount ?? 0) + ' 次' + (state.lastRolloverAt ? ' · 最近 ' + String(state.lastRolloverAt) : '')),
          h('dt', null, '生效阈值'), h('dd', null, '默认 ' + String((state.effectiveThresholds && state.effectiveThresholds.default) ?? draft.thresholdRatio) + '；provider/路由覆盖：' + (Object.keys(state.effectiveThresholds ?? {}).filter((key) => key !== 'default').map((key) => key + '=' + state.effectiveThresholds[key]).join('、') || '无') + (Number(draft.thresholdTokens) > 0 ? '；绝对 cap ' + String(draft.thresholdTokens) + ' tok' : '')),
          h('dt', null, '审计账本'), h('dd', null, String(state.ledgerFile ?? '—')),
        ),
      )

      return h('div', { className: 'dls-set' },
        header,
        h('div', { className: 'dls-set-statusline' },
          h('span', { className: 'dls-set-chip' }, 'v' + String(state.version ?? '?')),
          h('span', { className: 'dls-set-chip' }, state.disabled === true ? '压缩后端：已停用' : state.engineMounted === false ? '压缩后端：未挂载' : '压缩后端：已挂载'),
          h('span', { className: 'dls-set-chip' }, '累计换窗 ' + String(state.rolloverCount ?? 0) + ' 次'),
          h('span', { className: 'dls-set-chip' }, '自动换窗：' + (draft.auto ? '开' : '关')),
        ),
        writable ? null : h('div', { className: 'dls-set-msg err' }, String(data.reason ?? '当前 profile 不支持从界面保存配置。')),
        disabledNotice,
        message === null ? null : h('div', { className: 'dls-set-msg ' + (message.kind === 'ok' ? 'ok' : message.kind === 'err' ? 'err' : 'info'), role: 'status' }, message.text),
        baseCard,
        thresholdCard,
        notesCard,
        advancedCard,
        h('div', { className: 'dls-set-actions dls-set-actions-bottom' },
          h('button', { type: 'button', className: 'dls-set-btn primary', disabled, onClick: onSave }, saving ? '保存中…' : '保存并应用'),
          h('button', { type: 'button', className: 'dls-set-btn danger', disabled, onClick: onReset }, resetArmed ? '再次点击确认恢复默认' : '恢复默认配置'),
          h('span', { className: 'dls-set-note' }, '保存会经 DSH configEditor 写入 profile 的 cordis.patch.yml 并自动热重载；未知值会被拒绝并在上方提示。'),
        ),
      )
    }

    /** 客户端必需服务。 */
    const inject = ['slots']

    /**
     * 挂载浏览器半。
     * @param ctx - 带 `slots` 的客户端上下文。
     */
    function apply(ctx) {
      ctx.effect(() => applyStyles(), 'dsh-longscroll: styles')
      if (ctx.slots === undefined) {
        console.error('[dsh-longscroll] no slots service; composer button not registered')
        return
      }
      // 输入框工具行，尽量靠近发送键（order 高于所有兄弟）。
      ctx.effect(() => {
        try {
          return ctx.slots.inject('conversation.input.right', function* () {
            yield ctx.slots.register({
              name: 'conversation.input.right',
              id: 'dsh-longscroll-button',
              order: 90,
              inject: (sessionId) => ({ sessionId }),
            }, (slotProps) => h(CompactButton, slotProps))
          })
        } catch (error) {
          console.error('[dsh-longscroll] button slot registration failed', error)
          return () => {}
        }
      }, 'dsh-longscroll: composer button')
      // Settings → 长卷 LongScroll：配置表单（Settings 页导航 + 插件详情页入口由宿主提供）。
      ctx.effect(() => {
        try {
          return ctx.slots.inject('settings.section', function* () {
            yield ctx.slots.register({
              name: 'settings.section',
              id: 'longscroll',
              order: 60,
              label: () => '长卷 LongScroll',
              inject: () => ({}),
            }, SettingsSection)
          })
        } catch (error) {
          console.error('[dsh-longscroll] settings section registration failed', error)
          return () => {}
        }
      }, 'dsh-longscroll: settings section')
    }

    const module = { exports: {} }
    module.exports.apply = apply
    module.exports.inject = inject
    // 纯函数导出（无宿主/DOM 依赖，供 node:test 直接覆盖）：不改变浏览器半的
    // apply/inject 契约，只让可用性判定、标题、点击流、草稿读取与状态拉取可测。
    module.exports.COPY = COPY
    module.exports.COMMAND = COMMAND
    module.exports.isInert = isInert
    module.exports.buttonTitle = buttonTitle
    module.exports.runRollover = runRollover
    module.exports.readDraft = readDraft
    module.exports.fetchWindowState = fetchWindowState
    module.exports.SETTINGS_ROUTE = SETTINGS_ROUTE
    module.exports.settingsDraftFromConfig = settingsDraftFromConfig
    module.exports.formatProviderThresholds = formatProviderThresholds
    module.exports.parseProviderThresholds = parseProviderThresholds
    module.exports.formatRouteThresholds = formatRouteThresholds
    module.exports.parseRouteThresholds = parseRouteThresholds
    module.exports.buildSettingsPatch = buildSettingsPatch
    module.exports.fetchSettingsState = fetchSettingsState
    module.exports.postSettings = postSettings
    return module.exports
  },
})
