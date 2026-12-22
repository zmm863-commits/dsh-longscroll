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
    /** 1.11.0：由 apply() 注入的「在新会话继续」桥；不可用时为 null（按钮给出复制回退提示）。 */
    const resumeBridge = { create: null }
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

    /** 拉取可复制的交接单（只读；不落盘、不调模型）。 */
    async function fetchHandover(sessionId, signal) {
      const res = await fetch('/dsh-longscroll/handoff?sessionId=' + encodeURIComponent(sessionId), {
        signal,
        headers: { accept: 'application/json' },
      })
      let body = null
      try {
        body = await res.json()
      } catch {
        body = null
      }
      if (!res.ok || body === null || typeof body !== 'object' || body.ok !== true || typeof body.markdown !== 'string')
        throw new Error(body && typeof body.reason === 'string' ? body.reason : '交接单不可用（HTTP ' + res.status + '）')
      return body
    }

    /** 复制文本：优先 Clipboard API，失败时退回隐藏 textarea + execCommand。 */
    async function copyToClipboard(text) {
      const value = String(text ?? '')
      if (value === '')
        return false
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(value)
          return true
        }
      } catch { /* fall through to execCommand for non-secure http origins */ }
      try {
        if (typeof document === 'undefined')
          return false
        const area = document.createElement('textarea')
        area.value = value
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.top = '-1000px'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false
        area.remove()
        return ok === true
      } catch {
        return false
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
      `.dls-set-card{border:1px solid var(--dsw-alias-border-secondary,rgba(140,160,190,.25));border-radius:12px;padding:12px 14px;display:flex;flex-direction:column;gap:2px;background:var(--dsw-alias-bg-secondary,rgba(120,140,170,.08))}`,
      `.dls-set-card>h3{margin-bottom:8px}`,
      `.dls-set-item{display:flex;flex-direction:column;gap:8px;padding-top:10px}`,
      `.dls-set-item+.dls-set-item{border-top:1px solid var(--dsw-alias-border-secondary,rgba(140,160,190,.16))}`,
      `.dls-set-row{display:flex;gap:10px 14px;align-items:flex-start;justify-content:space-between;flex-wrap:wrap}`,
      `.dls-set-row-label{flex:1 1 180px;min-width:0;display:flex;flex-direction:column;gap:1px}`,
      `.dls-set-title-line{display:flex;align-items:center;gap:6px;flex-wrap:wrap}`,
      `.dls-set-label{font-size:13px;font-weight:550}`,
      `.dls-set-key{font-size:11px;opacity:.55;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}`,
      `.dls-set-help-btn{appearance:none;-webkit-appearance:none;box-sizing:border-box;width:16px;height:16px;min-width:16px;padding:0;margin:0;display:inline-flex;align-items:center;justify-content:center;flex:none;border-radius:50%;border:1px solid var(--dsw-alias-border-secondary,rgba(140,160,190,.42));background:transparent;color:inherit;font:600 10px/1 ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif;opacity:.62;cursor:pointer;transition:opacity .15s ease,border-color .15s ease,background .15s ease}`,
      `.dls-set-help-btn:hover{opacity:1;border-color:rgba(213,154,63,.72);background:rgba(213,154,63,.12)}`,
      `.dls-set-help-btn[aria-expanded='true']{opacity:1;border-color:rgba(213,154,63,.85);background:rgba(213,154,63,.2)}`,
      `.dls-set-help-btn:focus-visible{outline:2px solid rgba(255,190,80,.85);outline-offset:2px}`,
      `.dls-set-help{font-size:12px;line-height:1.65;opacity:.88;padding:8px 10px 8px 11px;border-left:2px solid rgba(213,154,63,.65);border-radius:0 8px 8px 0;background:rgba(140,160,190,.09)}`,
      `.dls-set-help p{margin:0}`,
      `.dls-set-help p+p{margin-top:4px}`,
      `.dls-set-help strong{font-weight:600;opacity:.95}`,
      `.dls-set-row-control{display:flex;align-items:center;gap:8px;justify-content:flex-end;flex-wrap:wrap;flex:0 0 auto;min-width:0;max-width:100%}`,
      `.dls-set-input,.dls-set textarea{box-sizing:border-box;width:100%;min-width:110px;padding:6px 8px;border-radius:8px;border:1px solid var(--dsw-alias-border-secondary,rgba(140,160,190,.3));background:var(--dsw-alias-bg-primary,rgba(20,30,45,.28));color:inherit;font:12px/1.45 inherit;outline:none}`,
      `.dls-set-input{max-width:190px}`,
      `.dls-set-row-control>.dls-set-input{width:190px;flex:none}`,
      `.dls-set-ratio-pct{font-size:12px;opacity:.7;min-width:38px;text-align:right;font-variant-numeric:tabular-nums}`,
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

      // 上下文 HUD：输入框尾部、白猫按钮旁的小水位胶囊；点开是详情浮层。
      `.dls-hud-wrap{position:relative;display:inline-flex;align-items:center;flex:none;order:1}`,
      `button.dls-hud{box-sizing:border-box;display:inline-flex !important;align-items:center;gap:5px;height:24px;min-height:24px;padding:0 8px 0 7px;margin:0;border-radius:999px;border:1px solid var(--dsw-alias-border-secondary,rgba(140,160,190,.34));background:var(--dsw-specific-selector,rgba(140,160,190,.16));color:var(--dsw-alias-label-secondary,#526176);font:500 11px/1 ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif;font-variant-numeric:tabular-nums;white-space:nowrap;cursor:pointer;flex:none;transition:background .15s ease,border-color .15s ease,transform .15s ease}`,
      `button.dls-hud:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(140,160,190,.24));border-color:var(--dsw-alias-border-primary,rgba(140,160,190,.5))}`,
      `button.dls-hud:active{transform:scale(.97)}`,
      `button.dls-hud:focus-visible{outline:2px solid rgba(255,190,80,.85);outline-offset:2px}`,
      `.dls-hud-bar{display:inline-block;position:relative;width:26px;height:4px;border-radius:999px;background:var(--dsw-alias-bg-tertiary,rgba(140,160,190,.3));overflow:hidden;flex:none}`,
      `.dls-hud-fill{display:block;height:100%;border-radius:999px;background:var(--dsw-alias-chart-system,#5aa4e0);transition:width .3s ease,background .3s ease}`,
      `button.dls-hud[data-band='grace'] .dls-hud-fill{background:var(--dsw-alias-state-warning-primary,#e0a44a)}`,
      `button.dls-hud[data-band='forced'] .dls-hud-fill{background:var(--dsw-alias-state-error-primary,#e0645a)}`,
      `button.dls-hud[data-band='forced']{border-color:rgba(224,100,90,.55)}`,
      `.dls-hud-pct{font-weight:650;color:var(--dsw-alias-label-primary,inherit)}`,
      `.dls-hud-win{opacity:.68}`,
      `.dls-hud-note{font-size:10px;font-weight:600;color:var(--dsw-alias-state-warning-primary,#d18b2c);opacity:.95}`,
      `.dls-hud-pop{position:fixed;z-index:1200;box-sizing:border-box;width:min(330px,calc(100vw - 24px));max-height:min(70vh,520px);overflow:auto;padding:12px 13px;border-radius:14px;border:1px solid var(--dsw-alias-border-l1,rgba(140,160,190,.32));background:var(--dsw-specific-menu,#ffffff);color:var(--dsw-alias-label-primary,#1f2937);box-shadow:var(--dsw-elevation-prominent,0 10px 32px rgba(15,23,42,.22));font-size:12px;line-height:1.5;text-align:left}`,
      `.dls-hud-pop-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px;font-size:13px}`,
      `.dls-hud-band{font-size:11px;font-weight:600;padding:1px 8px;border-radius:999px;border:1px solid rgba(90,164,224,.4);background:rgba(90,164,224,.12);white-space:nowrap}`,
      `.dls-hud-band[data-band='grace']{border-color:rgba(224,164,74,.5);background:rgba(224,164,74,.14)}`,
      `.dls-hud-band[data-band='forced']{border-color:rgba(224,100,90,.5);background:rgba(224,100,90,.14)}`,
      `.dls-hud-rows{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:4px 10px;margin:0 0 10px;font-size:12px}`,
      `.dls-hud-rows dt{opacity:.6;white-space:nowrap}`,
      `.dls-hud-rows dd{margin:0;word-break:break-word}`,
      `.dls-hud-actions{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:8px;margin:10px -13px -12px;padding:8px 13px 12px;border-top:1px solid var(--dsw-alias-border-l2,rgba(140,160,190,.2));background:var(--dsw-alias-bg-layer-1,#fff);position:sticky;bottom:-12px;z-index:1}`,
      `button.dls-hud-action{appearance:none;border:1px solid var(--dsw-alias-border-secondary,rgba(140,160,190,.35));background:var(--dsw-alias-bg-primary,transparent);color:inherit;border-radius:8px;padding:5px 10px;font-size:12px;cursor:pointer}`,
      `button.dls-hud-action.primary{border-color:rgba(213,154,63,.55);background:rgba(213,154,63,.16);font-weight:600}`,
      `button.dls-hud-action:disabled{opacity:.42;cursor:default}`,
      `.dls-hud-editor{box-sizing:border-box;width:100%;min-height:230px;max-height:42vh;resize:vertical;border:1px solid var(--dsw-alias-border-secondary,rgba(140,160,190,.35));border-radius:8px;background:var(--dsw-alias-bg-primary,transparent);color:inherit;font:11.5px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace;padding:8px}`,
      `.dls-hud-editor-hint{color:var(--dsw-alias-label-tertiary,#778);font-size:10.5px;line-height:1.5;margin:0}`,
      `@media (max-width:720px){.dls-hud-win{display:none}}`,
      `@media (prefers-reduced-motion:reduce){button.dls-hud{transition:none}.dls-hud-fill{transition:none}}`,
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

    // ── 上下文 HUD（紧挨白猫按钮的小水位胶囊）────────────────────────────
    /** HUD 自己的稳态轮询间隔（比按钮略慢；本地 JSON，便宜）。 */
    const HUD_POLL_MS = 6000

    function formatTokens(n) {
      if (typeof n !== 'number' || !Number.isFinite(n)) return '?'
      try { return Math.round(n).toLocaleString('en-US') } catch { return String(Math.round(n)) }
    }

    /** 从状态路由返回体取出 HUD 视图；不可见/旧宿主/停用/未挂载一律 null。 */
    function hudView(state) {
      if (state === null || state === undefined || state.ok !== true) return null
      if (state.disabled === true || state.engineMounted === false) return null
      const hud = state.hud
      return hud !== null && typeof hud === 'object' ? hud : null
    }

    function hudBandLabel(band) {
      if (band === 'quiet') return '平静带'
      if (band === 'grace') return '收尾带'
      if (band === 'forced') return '强制带'
      return '未知'
    }

    function hudNotesLabel(notes) {
      const state = notes && typeof notes.state === 'string' ? notes.state : 'unknown'
      if (state === 'fresh') return '新鲜'
      if (state === 'stale') return '过期' + (Number.isFinite(notes.eventsAfter) && notes.eventsAfter > 0 ? '（其后 ' + notes.eventsAfter + ' 条活动）' : '')
      if (state === 'absent') return '无笔记（走机械回顾 + ctx_history）'
      return '未知'
    }

    /**
     * HUD 胶囊摘要（纯函数，便于单测）。返回 null 表示应隐藏；否则包含
     * 百分比、窗口号、压力带与笔记提示。
     */
    function hudSummary(state) {
      const h = hudView(state)
      if (h === null) return null
      const percent = typeof h.percentUsed === 'number' && Number.isFinite(h.percentUsed) ? h.percentUsed : null
      const band = typeof h.band === 'string' ? h.band : 'unknown'
      const noteState = h.notes && typeof h.notes.state === 'string' ? h.notes.state : 'unknown'
      const noteMarkBase = noteState === 'stale' ? '笔记旧' : noteState === 'absent' ? '无笔记' : noteState === 'unknown' ? '笔记?' : ''
      const degLevel = h.degeneration && typeof h.degeneration === 'object' && typeof h.degeneration.level === 'string' ? h.degeneration.level : 'none'
      const degMark = degLevel === 'likely' || degLevel === 'watch' ? '复读?' : ''
      const todoMark = h.taskCard && h.taskCard.todo && h.taskCard.todo.stale === true ? '清单旧' : ''
      const noteMark = [noteMarkBase, degMark, todoMark].filter((part) => part !== '').join(' · ')
      const windowNo = typeof h.windowNo === 'number' && Number.isFinite(h.windowNo) ? h.windowNo : null
      const label = percent === null ? '—' : String(percent) + '%'
      const windowLabel = windowNo === null ? '' : '#' + windowNo
      const noteTitle = noteState === 'absent'
        ? '无笔记（走机械回顾 + ctx_history）'
        : '笔记' + hudNotesLabel(h.notes)
      const title = '长卷上下文 · ' + label + ' · ' + hudBandLabel(band)
        + (windowLabel ? ' · 窗口 ' + windowLabel : '')
        + ' · ' + noteTitle
        + (degMark !== '' ? ' · 检测到复读迹象' : '')
        + (todoMark !== '' ? ' · 任务清单可能过期' : '')
        + ' · 点击查看原因与立即换窗'
      return { percent, label, band, bandLabel: hudBandLabel(band), noteState, noteMark, windowNo, windowLabel, title, noteLabel: hudNotesLabel(h.notes), noteTitle }
    }

    /** 窗口内工具结果减重的 HUD 文案（纯函数，便于单测）。 */
    function hudPruningLabel(pruning) {
      if (pruning === null || pruning === undefined || typeof pruning !== 'object') return '关'
      const results = typeof pruning.resultsPruned === 'number' && Number.isFinite(pruning.resultsPruned) ? pruning.resultsPruned : 0
      const tokens = typeof pruning.tokensSavedEstimate === 'number' && Number.isFinite(pruning.tokensSavedEstimate) ? pruning.tokensSavedEstimate : 0
      const observe = pruning.observe !== null && typeof pruning.observe === 'object' ? pruning.observe : {}
      const observeCandidates = typeof observe.candidates === 'number' && Number.isFinite(observe.candidates) ? observe.candidates : 0
      const observeTokens = typeof observe.tokensWouldSaveEstimate === 'number' && Number.isFinite(observe.tokensWouldSaveEstimate) ? observe.tokensWouldSaveEstimate : 0
      if (pruning.enabled !== true && pruning.observeEnabled === true) {
        if (observeCandidates > 0) {
          return '观察中（不改内容）· 若开启可减 ' + observeCandidates + ' 个结果 / 约 ' + formatTokens(observeTokens) + ' tok（估算，未应用）'
            + (typeof observe.lastAt === 'string' && observe.lastAt !== '' ? ' · 最近 ' + observe.lastAt : '')
        }
        return '观察中（不改内容）· 尚无候选；达到自动换窗触发线时只统计'
      }
      if (pruning.enabled !== true)
        return results > 0 ? '关 · 历史累计减重 ' + results + ' 个结果 / 约 ' + formatTokens(tokens) + ' tok' : '关'
      const parts = ['开']
      if (results > 0) parts.push('已减重 ' + results + ' 个结果', '约 ' + formatTokens(tokens) + ' tok（估算）')
      else parts.push('尚未触发')
      if (typeof pruning.lastAt === 'string' && pruning.lastAt !== '') parts.push('最近 ' + pruning.lastAt)
      return parts.join(' · ')
    }

    /** 金额显示（与宿主半 cost.js 同一规则：小额保留两位有效数字）。 */
    function formatCostAmount(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      if (value === 0) return '¥0'
      if (value < 0.01) return '¥' + Number(value.toPrecision(2)).toString()
      return '¥' + value.toFixed(2)
    }

    /** HUD 费用估算一行（纯函数，便于单测）。 */
    function formatHudCost(cost) {
      if (cost === null || cost === undefined || typeof cost !== 'object' || cost.available !== true) return ''
      const parts = []
      if (typeof cost.sessionCost === 'number') parts.push('会话累计 ' + formatCostAmount(cost.sessionCost))
      if (typeof cost.afterRolloverCost === 'number') parts.push('换窗后 ' + formatCostAmount(cost.afterRolloverCost))
      parts.push('当前每请求缓存约 ' + formatCostAmount(cost.currentRequestCacheCost))
      if (typeof cost.rolloverFixedCost === 'number') parts.push('换窗重读约 ' + formatCostAmount(cost.rolloverFixedCost))
      if (typeof cost.breakevenRequests === 'number') parts.push('约 ' + cost.breakevenRequests + ' 个请求回本')
      return parts.join(' · ') + '（本地参考价估算，不是账单）'
    }

    /** HUD 浮层里的详情行（纯函数，便于单测）。 */
    function hudDetails(state) {
      const h = hudView(state)
      if (h === null) return []
      const pct = typeof h.percentUsed === 'number' && Number.isFinite(h.percentUsed) ? h.percentUsed : null
      const rollover = h.rollover !== null && typeof h.rollover === 'object' ? h.rollover : {}
      const rows = [
        { label: '压力带', value: hudBandLabel(h.band) },
        { label: '上下文', value: formatTokens(h.usedTokens) + ' / ' + formatTokens(h.contextWindow) + ' tok' + (pct === null ? '' : ' (' + pct + '%)') + ' · 剩余 ' + formatTokens(h.remainingTokens) },
        { label: '阈值', value: '触发 ' + formatTokens(h.thresholdTokens) + (typeof h.thresholdRatio === 'number' ? ' (ratio ' + h.thresholdRatio + (h.thresholdOverride === true ? ' · 本会话临时；全局 ' + (h.thresholdGlobalRatio ?? '?') : '') + ')' : '') + ' · 强制 ' + formatTokens(h.forceAt) + ' · 距强制 ' + formatTokens(h.toForced) },
        { label: '笔记', value: hudNotesLabel(h.notes) },
        { label: '自动换窗', value: (h.auto === false ? '关' : '开') + (h.requireNotes === true ? ' · requireNotes 门禁开' : '') + (h.inlineNotes === true ? ' · 笔记内联开' : '') },
        { label: '累计换窗', value: String(rollover.count ?? 0) + ' 次' + (rollover.lastAt ? ' · ' + rollover.lastAt : '') + (rollover.lastTrigger ? '（' + rollover.lastTrigger + '）' : '') },
        ...(h.windowSource === 'override' || h.windowSource === 'calibrated'
          ? [{ label: '窗口来源', value: (h.windowSource === 'calibrated' ? '超窗后会话内实测校准' : '配置覆盖') + '：' + formatTokens(h.contextWindow) + ' tok（宿主声明 ' + formatTokens(h.declaredWindow ?? '?') + '）' }]
          : []),
      ]
      if (h.guard !== null && typeof h.guard === 'object' && h.guard.enabled === true) {
        const g = h.guard
        const level = g.level === 'likely' ? '明显' : g.level === 'watch' ? '关注' : '未发现'
        const rawReason = String(g.reason ?? '')
        const reasonText = rawReason === 'active' || rawReason === 'off'
          ? ''
          : rawReason.startsWith('degeneration:')
            ? '复读未到“明显”'
            : rawReason.startsWith('immature:')
              ? '已完成轮次不足'
              : rawReason.startsWith('below-floor:')
                ? '用量未到下限'
                : rawReason
        rows.push({
          label: '退化守卫',
          value: '开 · 复读 ' + level + ' · ' + String(g.turns ?? 0) + '/' + String(g.minTurns ?? 0) + ' 轮 · 用量 ' + Math.round((typeof g.usageFraction === 'number' ? g.usageFraction : 0) * 100) + '%'
            + (g.active === true ? ' · 已提前触发线至 ' + String(g.effectiveRatio) + '（正常 ' + String(g.normalRatio) + '）' : ' · 未触发' + (reasonText === '' ? '' : '（' + reasonText + '）')),
        })
      }
      if (h.contextTax !== null && typeof h.contextTax === 'object' && typeof h.contextTax.percent === 'number') {
        rows.push({
          label: '上下文税',
          value: '系统 + 工具定义 ~' + formatTokens(h.contextTax.taxTokens) + ' tok · 占窗口 ' + h.contextTax.percent + '%'
            + (h.contextTax.warn === true ? ' · ⚠️ 高于 ' + h.contextTax.warnPercent + '% 告警线（可考虑关掉不用的工具/技能或按需加载）' : ''),
        })
      }
      if (h.cost !== null && typeof h.cost === 'object' && h.cost.available === true)
        rows.push({ label: '费用估算', value: formatHudCost(h.cost) })
      if (h.review !== null && typeof h.review === 'object' && Array.isArray(h.review.rows) && h.review.rows.length > 0) {
        const last = h.review.rows[h.review.rows.length - 1]
        const parts = [
          '窗口 #' + String(last.windowNo ?? '?') + ' ← ' + String(last.at ?? '时间未知'),
          '触发 ' + String(last.trigger ?? 'unknown'),
          '归档 ' + String(last.shadowedEvents ?? '?') + ' 条 / ~' + formatTokens(last.shadowedTokens) + ' tok',
        ]
        if (last.readiness && last.readiness.level) parts.push('就绪度 ' + last.readiness.level + (typeof last.readiness.score === 'number' ? ' ' + last.readiness.score + '/' + (last.readiness.max ?? 7) : ''))
        if (typeof last.recallCount === 'number') parts.push('自动召回 ' + last.recallCount + ' 个旧窗卡')
        if (typeof last.windowCacheHitPercent === 'number') parts.push('本窗缓存命中 ' + last.windowCacheHitPercent + '%')
        rows.push({ label: '最近换窗复盘', value: parts.join(' · ') + '（/longscroll history 查看更多）' })
      }
      if (h.lastSkip && typeof h.lastSkip.reason === 'string')
        rows.push({ label: '最近跳过', value: h.lastSkip.reason + (h.lastSkip.at ? '（' + h.lastSkip.at + '）' : '') })
      if (h.lastRefusal && typeof h.lastRefusal.reason === 'string')
        rows.push({ label: '最近被拒', value: h.lastRefusal.reason + (h.lastRefusal.at ? '（' + h.lastRefusal.at + '）' : '') })
      if (h.pruning !== null && h.pruning !== undefined && typeof h.pruning === 'object')
        rows.push({ label: '窗口内减重', value: hudPruningLabel(h.pruning) })
      const ledger = h.contextLedger !== null && typeof h.contextLedger === 'object' ? h.contextLedger : null
      if (ledger !== null) {
        const pct = (value) => (typeof value === 'number' && Number.isFinite(value) ? value + '%' : '—')
        if (ledger.breakdown !== null && typeof ledger.breakdown === 'object') {
          rows.push({
            label: '上下文构成',
            value: '系统 ~' + formatTokens(ledger.breakdown.systemTokens)
              + ' · 工具定义 ~' + formatTokens(ledger.breakdown.toolsTokens)
              + ' · 消息 ~' + formatTokens(ledger.breakdown.messageTokens)
              + ' tok（宿主估算）',
          })
        }
        if (ledger.usage !== null && typeof ledger.usage === 'object') {
          rows.push({
            label: '缓存与用量',
            value: '会话累计 输入 ' + formatTokens(ledger.usage.inputTokens)
              + '（缓存读 ' + formatTokens(ledger.usage.cacheReadTokens)
              + ' · 缓存写 ' + formatTokens(ledger.usage.cacheWriteTokens)
              + ' · 未缓存 ' + formatTokens(ledger.usage.uncachedInputTokens)
              + '）· 输出 ' + formatTokens(ledger.usage.outputTokens)
              + ' · 缓存命中率 ' + pct(ledger.usage.cacheHitPercent),
          })
        }
        if (Array.isArray(ledger.topToolOutputs) && ledger.topToolOutputs.length > 0) {
          rows.push({
            label: '工具输出 Top',
            value: ledger.topToolOutputs.map((item) => '#' + String(item.seq ?? '?') + ' ' + String(item.toolName ?? 'tool')
              + ' ~' + formatTokens(item.tokens) + ' tok' + (item.isError === true ? '（错误）' : '')).join(' · '),
          })
        }
        if (ledger.lastRollover !== null && typeof ledger.lastRollover === 'object' && typeof ledger.lastRollover.at === 'string') {
          rows.push({
            label: '上次换窗',
            value: ledger.lastRollover.at
              + (typeof ledger.lastRollover.trigger === 'string' ? '（' + ledger.lastRollover.trigger + '）' : '')
              + ' · 归档 ' + String(ledger.lastRollover.shadowedEvents ?? 0) + ' 条 / ~' + formatTokens(ledger.lastRollover.shadowedTokens) + ' tok',
          })
        }
        if (ledger.afterRollover !== null && typeof ledger.afterRollover === 'object') {
          const input = typeof ledger.afterRollover.inputTokens === 'number' && Number.isFinite(ledger.afterRollover.inputTokens) ? ledger.afterRollover.inputTokens : 0
          const output = typeof ledger.afterRollover.outputTokens === 'number' && Number.isFinite(ledger.afterRollover.outputTokens) ? ledger.afterRollover.outputTokens : 0
          rows.push({
            label: '换窗后新增',
            value: input === 0 && output === 0
              ? '尚无新的模型请求（或 provider 尚未上报）'
              : '输入 ' + formatTokens(input) + '（未缓存 ' + formatTokens(ledger.afterRollover.uncachedInputTokens)
                + ' · 缓存读 ' + formatTokens(ledger.afterRollover.cacheReadTokens)
                + ' · 缓存写 ' + formatTokens(ledger.afterRollover.cacheWriteTokens) + '）· 输出 ' + formatTokens(output)
                + ' · 缓存命中率 ' + pct(ledger.afterRollover.cacheHitPercent),
          })
        }
      }
      const taskCard = h.taskCard !== null && typeof h.taskCard === 'object' ? h.taskCard : null
      if (taskCard !== null) {
        const srcLabel = (key) => taskCard.sources?.[key] === 'explicit' ? '显式' : taskCard.sources?.[key] === 'auto' ? '机械' : '未设'
        if (typeof taskCard.goal === 'string' && taskCard.goal !== '')
          rows.push({ label: '任务卡目标', value: '[' + srcLabel('goal') + '] ' + taskCard.goal })
        if (typeof taskCard.nextStep === 'string' && taskCard.nextStep !== '')
          rows.push({ label: '任务卡下一步', value: '[' + srcLabel('nextStep') + '] ' + taskCard.nextStep })
        if (Array.isArray(taskCard.pending) && taskCard.pending.length > 0)
          rows.push({ label: '任务卡未完成', value: '[' + srcLabel('pending') + '] ' + taskCard.pending.join(' | ') })
        if (Array.isArray(taskCard.done) && taskCard.done.length > 0)
          rows.push({ label: '任务卡已完成', value: '[' + srcLabel('done') + '] ' + taskCard.done.join(' | ') })
        if (Array.isArray(taskCard.deadEnds) && taskCard.deadEnds.length > 0)
          rows.push({ label: '任务卡死路', value: taskCard.deadEnds.join(' | ') })
        if (Array.isArray(taskCard.constraints) && taskCard.constraints.length > 0)
          rows.push({ label: '任务卡约束', value: '[' + srcLabel('constraints') + '] ' + taskCard.constraints.join(' | ') })
        if (taskCard.todo && taskCard.todo.present === true) {
          const t = taskCard.todo
          rows.push({
            label: '任务清单',
            value: t.completed + '/' + t.total + ' 项完成' + (t.openCount > 0 ? ' · ' + t.openCount + ' 项未完成（进行中 ' + t.inProgress + ' / 待办 ' + t.pending + '）' : '')
              + ' · 最后写入后 ' + t.toolCallsSince + ' 次工具调用'
              + (t.stale === true ? ' · ⚠️ 可能已过期（达到 ' + t.staleAfterToolCalls + ' 次门槛）' : ''),
          })
        }
        if (taskCard.updatedAt)
          rows.push({ label: '任务卡更新', value: taskCard.updatedAt + (taskCard.updatedBy ? '（' + taskCard.updatedBy + '）' : '') })
      }
      const degeneration = h.degeneration !== null && typeof h.degeneration === 'object' && h.degeneration.available === true ? h.degeneration : null
      if (degeneration !== null) {
        const levelLabel = degeneration.level === 'likely' ? '明显' : degeneration.level === 'watch' ? '关注' : '未发现'
        const pct = (value) => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) + '%' : '—')
        rows.push({
          label: '复读迹象',
          value: levelLabel + ' · 最近 ' + String(degeneration.messagesScanned ?? 0) + ' 条回复 / ' + String(degeneration.linesScanned ?? 0)
            + ' 行 · 单行最高 ' + String(degeneration.topLineCount ?? 0) + ' 次 · Top3 占比 ' + pct(degeneration.top3Ratio),
        })
      }
      return rows
    }

    /**
     * 上下文 HUD 胶囊：显示已用百分比 / 窗口号 / 笔记过期提示；点开浮层看
     * 压力带详情、最近一次跳过/被拒原因，并可立即触发一次 /longscroll。
     * 数据来自与白猫按钮相同的状态路由；失败时隐藏（不影响输入框）。
     */
    function ContextHud(props) {
      const [state, setState] = useState(null)
      const [open, setOpen] = useState(false)
      const [pos, setPos] = useState(null)
      const [copyState, setCopyState] = useState('idle')
      const [handoff, setHandoff] = useState(null)
      const [handoffLoading, setHandoffLoading] = useState(false)
      const [resumeState, setResumeState] = useState('idle')
      const [resumeNote, setResumeNote] = useState('')
      const rootRef = useRef(null)

      useEffect(() => {
        setHandoff(null)
        setResumeState('idle')
        setResumeNote('')
        if (typeof props.sessionId !== 'string') {
          setState(null)
          return undefined
        }
        let alive = true
        let timer = null
        const tick = () => {
          (async () => {
            const next = await fetchWindowState(props.sessionId)
            if (!alive) return
            setState(next)
            if (alive) {
              timer = window.setTimeout(tick, HUD_POLL_MS)
            }
          })()
        }
        tick()
        return () => {
          alive = false
          if (timer !== null) window.clearTimeout(timer)
        }
      }, [props.sessionId])

      useEffect(() => {
        if (!open) return undefined
        const onDown = (event) => {
          if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false)
        }
        const onKey = (event) => {
          if (event.key === 'Escape') setOpen(false)
        }
        const onResize = () => setOpen(false)
        if (typeof document !== 'undefined') {
          document.addEventListener('mousedown', onDown)
          document.addEventListener('keydown', onKey)
        }
        if (typeof window !== 'undefined') window.addEventListener('resize', onResize)
        return () => {
          if (typeof document !== 'undefined') {
            document.removeEventListener('mousedown', onDown)
            document.removeEventListener('keydown', onKey)
          }
          if (typeof window !== 'undefined') window.removeEventListener('resize', onResize)
        }
      }, [open])

      useEffect(() => {
        if (copyState !== 'copied' && copyState !== 'failed') return undefined
        const timer = window.setTimeout(() => setCopyState('idle'), 2600)
        return () => window.clearTimeout(timer)
      }, [copyState])

      // readDraft 可能调用宿主注入的 useInput hook —— 必须位于任何条件 return
      // 之前，否则首帧（HUD 尚不可见）与后续帧的 hook 数量不同，触发 React #310。
      const draft = readDraft(props)
      const summary = hudSummary(state)
      if (summary === null) return null
      const rows = hudDetails(state)
      const actions = props.inputActions
      const canRollover = actions !== undefined && props.sessionId !== undefined && state?.archivable !== false
      const onToggle = (event) => {
        if (open) {
          setOpen(false)
          return
        }
        const root = rootRef.current
        const trigger = event !== null && event !== undefined && event.currentTarget !== null && event.currentTarget !== undefined && typeof event.currentTarget.getBoundingClientRect === 'function'
          ? event.currentTarget
          : (root !== null ? root.querySelector?.('.dls-hud') : null)
        if (trigger !== null && trigger !== undefined && typeof trigger.getBoundingClientRect === 'function' && typeof window !== 'undefined') {
          const rect = trigger.getBoundingClientRect()
          // 浮层整体抬到输入框卡片上方，避免盖住正在输入的草稿；右缘与 HUD 对齐。
          let anchorTop = rect.top
          const card = typeof root?.closest === 'function' ? root.closest('[data-composer-card]') : null
          if (card !== null && card !== undefined && typeof card.getBoundingClientRect === 'function') {
            const cardRect = card.getBoundingClientRect()
            if (Number.isFinite(cardRect.top) && cardRect.top < anchorTop) anchorTop = cardRect.top
          }
          const popWidth = 330
          const maxLeft = Math.max(12, Math.round(window.innerWidth - popWidth - 12))
          setPos({
            left: Math.max(12, Math.min(maxLeft, Math.round(rect.right - popWidth))),
            bottom: Math.max(12, Math.round(window.innerHeight - anchorTop + 10)),
          })
        }
        setOpen(true)
      }
      const onQuickRollover = () => {
        if (!canRollover) return
        runRollover(draft, actions)
        setOpen(false)
      }
      const onCopyHandoff = async () => {
        if (typeof props.sessionId !== 'string' || copyState === 'copying') return
        setCopyState('copying')
        try {
          const pack = await fetchHandover(props.sessionId)
          const ok = await copyToClipboard(pack.markdown)
          setCopyState(ok ? 'copied' : 'failed')
        } catch {
          setCopyState('failed')
        }
      }
      const onEditHandoff = async () => {
        if (typeof props.sessionId !== 'string' || handoffLoading) return
        setHandoffLoading(true)
        try {
          const pack = await fetchHandover(props.sessionId)
          setHandoff({ draft: pack.markdown })
          setCopyState('idle')
        } catch {
          setCopyState('failed')
        } finally {
          setHandoffLoading(false)
        }
      }
      const onCopyEditedHandoff = async () => {
        if (handoff === null || copyState === 'copying') return
        setCopyState('copying')
        try {
          const ok = await copyToClipboard(handoff.draft)
          setCopyState(ok ? 'copied' : 'failed')
        } catch {
          setCopyState('failed')
        }
      }
      const onResumeInNewSession = async () => {
        if (typeof props.sessionId !== 'string' || resumeState === 'working') return
        if (resumeBridge.create === null) {
          setResumeState('failed')
          setResumeNote('当前界面不支持自动新建会话：请先复制交接单，再手动新建会话粘贴。')
          return
        }
        setResumeState('working')
        setResumeNote('')
        try {
          const markdown = handoff !== null
            ? handoff.draft
            : (await fetchHandover(props.sessionId)).markdown
          await resumeBridge.create({ fromSessionId: props.sessionId, markdown })
          setResumeState('done')
          setOpen(false)
        } catch (error) {
          setResumeState('failed')
          setResumeNote('新建会话失败：' + (error && error.message ? error.message : String(error)))
        }
      }
      const copyLabel = copyState === 'copying' ? '生成中…' : copyState === 'copied' ? '已复制交接单' : copyState === 'failed' ? '复制失败，用命令' : '复制交接单'
      const editLabel = handoffLoading ? '生成中…' : '编辑交接单'
      const resumeLabel = resumeState === 'working' ? '正在新建会话…' : '在新会话继续'
      return h('div', { className: 'dls-hud-wrap', ref: rootRef },
        h('button', {
          type: 'button',
          className: 'dls-hud',
          'data-band': summary.band,
          'aria-label': '长卷上下文：' + summary.label + '，' + summary.bandLabel + '，' + summary.noteTitle,
          'aria-expanded': open ? 'true' : 'false',
          title: summary.title,
          onClick: onToggle,
        },
          h('span', { className: 'dls-hud-bar', 'aria-hidden': 'true' },
            h('span', { className: 'dls-hud-fill', style: { width: (summary.percent ?? 0) + '%' } }),
          ),
          h('span', { className: 'dls-hud-pct' }, summary.label),
          summary.windowLabel !== '' ? h('span', { className: 'dls-hud-win' }, summary.windowLabel) : null,
          summary.noteMark !== '' ? h('span', { className: 'dls-hud-note' }, summary.noteMark) : null,
        ),
        open ? h('div', {
          className: 'dls-hud-pop',
          role: 'dialog',
          'aria-label': '长卷上下文详情',
          style: pos === null ? undefined : { left: pos.left + 'px', bottom: pos.bottom + 'px' },
        },
          h('div', { className: 'dls-hud-pop-head' },
            h('strong', null, '长卷 · 上下文 HUD'),
            h('span', { className: 'dls-hud-band', 'data-band': summary.band }, summary.bandLabel),
          ),
          handoff !== null
            ? h('div', null,
                h('p', { className: 'dls-hud-editor-hint' }, '可直接修改下面的交接单；复制的是编辑后的文本（不会自动发送、不写盘、不改原会话）。'),
                h('textarea', {
                  className: 'dls-hud-editor',
                  'aria-label': '可编辑交接单',
                  spellCheck: false,
                  value: handoff.draft,
                  onChange: (event) => setHandoff({ draft: String(event?.target?.value ?? '') }),
                }),
              )
            : h('dl', { className: 'dls-hud-rows' },
                rows.flatMap((row) => [
                  h('dt', { key: row.label + '-dt' }, row.label),
                  h('dd', { key: row.label + '-dd' }, row.value),
                ]),
              ),
          resumeNote !== '' ? h('p', { className: 'dls-hud-editor-hint', role: 'status' }, resumeNote) : null,
          handoff !== null
            ? h('div', { className: 'dls-hud-actions' },
                h('button', {
                  type: 'button',
                  className: 'dls-hud-action primary',
                  disabled: copyState === 'copying' || handoff.draft.trim() === '',
                  title: '复制编辑后的交接单文本',
                  onClick: onCopyEditedHandoff,
                }, copyState === 'copying' ? '复制中…' : copyState === 'copied' ? '已复制' : copyState === 'failed' ? '复制失败' : '复制编辑结果'),
                h('button', { type: 'button', className: 'dls-hud-action', disabled: handoffLoading, onClick: onEditHandoff }, handoffLoading ? '生成中…' : '重新生成'),
                h('button', {
                  type: 'button',
                  className: 'dls-hud-action',
                  disabled: resumeState === 'working' || handoff.draft.trim() === '',
                  title: '用当前编辑稿新建同工作区会话，并把交接单作为新会话背景注入一次（不自动发送消息）',
                  onClick: onResumeInNewSession,
                }, resumeLabel),
                h('button', { type: 'button', className: 'dls-hud-action', onClick: () => setHandoff(null) }, '返回'),
              )
            : h('div', { className: 'dls-hud-actions' },
                h('button', {
                  type: 'button',
                  className: 'dls-hud-action',
                  disabled: copyState === 'copying',
                  title: '复制可编辑的跨会话交接单（零模型；新会话没有原会话归档，原文请回原会话查）',
                  onClick: onCopyHandoff,
                }, copyLabel),
                h('button', {
                  type: 'button',
                  className: 'dls-hud-action',
                  disabled: handoffLoading,
                  title: '先在浮层里预览和修改交接单，再复制编辑后的文本',
                  onClick: onEditHandoff,
                }, editLabel),
                h('button', {
                  type: 'button',
                  className: 'dls-hud-action',
                  disabled: resumeState === 'working',
                  title: '新建同工作区会话，并把交接单作为新会话背景注入一次（不自动发送消息；原会话保持不变）',
                  onClick: onResumeInNewSession,
                }, resumeLabel),
                h('button', {
                  type: 'button',
                  className: 'dls-hud-action primary',
                  disabled: !canRollover,
                  title: state?.archivable === false ? '当前窗口暂无可归档历史' : '立即执行 /longscroll 换窗',
                  onClick: onQuickRollover,
                }, '现在换窗'),
                h('button', { type: 'button', className: 'dls-hud-action', onClick: () => setOpen(false) }, '关闭'),
              ),
        ) : null,
      )
    }

    /** 设置界面路由：读取/保存（宿主用 configEditor.edit 写 profile patch 并热重载）。 */
    const SETTINGS_ROUTE = '/dsh-longscroll/settings'
    const SETTINGS_MAX_RULES = 8
    const SETTINGS_MAX_RULE_CHARS = 240

    /**
     * 设置项文案（通俗版）：标题、默认折叠的说明。
     * 说明只在用户点标题旁的「?」时展开，避免把页面拉得很长。
     * 开关用 what + impact（关掉会怎样），输入项用 what + tip（怎么调）。
     */
    const SETTINGS_HELP = Object.freeze({
      enabled: {
        label: '启用长卷',
        what: '长卷是帮你管理聊天长度的小助手：快聊满时自动开新窗口，还会保存工作笔记、提醒进度，让你随时查回旧内容。输入框旁的白猫按钮也由它提供。',
        impact: '关闭后，自动换窗、提醒、工作笔记、查旧内容、输入框旁的白猫按钮等都会停用；已经保存的笔记和旧记录不会被删除。以后想恢复，回到这里重新打开并保存即可。',
      },
      auto: {
        label: '自动换窗',
        what: '聊天内容快到上限时，自动帮你开一个新窗口继续，并把之前的重点带过去。快满前会先提醒，到了必须换的时候不用你操作。模型想换窗时也可以自己提出。',
        impact: '关闭后不会自动换窗，也不会提醒；但还能用白猫按钮手动换窗。下面的「空白回复时自动继续」和「写一半断了自动接着写」也会一起停用，因为它们要靠自动换窗工作。',
      },
      keepCurrentTurn: {
        label: '换窗时保留正在聊的这一轮',
        what: '自动换窗时，正在进行的一轮对话（你的问题、对方的回答和中间的查资料过程）会留在新窗口，不会聊到一半被切走。',
        impact: '关闭后，每次自动换窗都会把当前这一轮也归到旧窗口，新窗口只从交接信息开始。打开更连贯；如果这一轮实在太长，换完还是放不下，会自动改成全部归档后再开新窗口。',
      },
      autoContinue: {
        label: '空白回复时自动继续',
        what: '如果模型这次没写出任何内容（连工具也没有调用），长卷会先开一个新窗口，再让它重新回答一次，不用你手动输入“继续”。',
        impact: '需要打开「自动换窗」。每次自动重试都会多调用一次模型、多花一点额度；连续次数由「空回复最多自动重试几次」限制，到上限就停下并说明原因。关闭后，遇到空白回复会停在原地等你处理。',
      },
      continueOnTruncation: {
        label: '写一半断了自动接着写',
        what: '回答写到一半碰到单次长度上限时，自动提醒模型接着把剩下的写完，而不是停在半句话。',
        impact: '需要打开「自动换窗」，也会多调用模型、多花额度。每轮最多自动续写几次由「写一半最多自动续写几次」决定；如果连续两次都没有新内容，就会停手。你点停止、已有排队消息、空白回复、子任务或自动任务时不接管。关闭后，写一半被截断会停在原处，等你手动继续。',
      },
      pruneToolResults: {
        label: '旧的长输出自动精简',
        what: '模型查文件、跑命令后会留下大段内容。聊天快满时，长卷会先把较早、很长又不太急的内容缩成短摘要，腾出空间，尽量不换新窗口；只是剪短，不会额外调用模型。',
        impact: '需要打开「自动换窗」。开启后会让模型看到的旧内容变短，多数时候更省空间，但可能让模型的缓存优惠失效、费用略增。原始内容不会丢，可以按编号查回；报错、最近几个结果和小段内容都不会动。关闭后，旧内容保持原样，快满时直接换新窗口。',
      },
      pruneStaged: {
        label: '快满时自动加深折叠（分级减重）',
        what: '旧的长输出被精简时，按当前有多满自动选折叠深度：正常时保留较多结构（L1）；接近必须换窗时折得更短（L2）；已经到强制带或溢出时只留关键摘要（L3）。原文始终留在会话日志里，可按编号查回。',
        impact: '需要打开「旧的长输出自动精简」。折叠越深省得越多，但模型看到的旧细节越少；不影响报错、最近几个结果和小段内容。关闭后所有情况都用 L1（原来的统一比例）。',
      },
      pruneToolResultsObserve: {
        label: '先观察：只统计能省多少（不改内容）',
        what: '聊天快满时，只计算“如果把旧的长工具输出缩成短摘要，能少多少内容、大概省多少空间”，把候选数量和估算节省显示在输入框旁的 HUD 与长卷状态、统计里；不改模型看到的内容。',
        impact: '适合在决定要不要开「旧的长输出自动精简」之前先试。只读统计，不改请求、不额外调用模型；数字来自估算。若上面的「旧的长输出自动精简」也开着，以那个为准（会直接精简；观察模式不生效）。关闭后不再统计。',
      },
      crossSessionJournal: {
        label: '新会话自动带上上一会话的摘要',
        what: '在同一个工作区开一个新会话时，长卷会把上一会话留下的简短工作摘要（最多约 1200 字）附在第一次提问的背景里，帮你接着做，不用从头翻旧会话。摘要只保存在本机，写入前会隐去常见的密钥/令牌。',
        impact: '不会修改或发送任何东西，也不会把别的工作区的内容带过来；新会话只会读一次，按工作区和时间挑选上一份摘要。子任务、旁路和重写会话不会注入。关闭后不再自动写入或注入，旧摘要文件保留，也可以用 /longscroll journal 手动查看。',
      },
      requireNotes: {
        label: '换窗前先写好笔记',
        what: '换窗口前，要求模型先把当前进度写进「工作笔记」。模型想主动换窗时，如果还没写就会被拒绝；自动换窗也会尽量等笔记写好再换。',
        impact: '打开后，交接更不容易丢信息，但换窗可能会晚一点。如果一直没写，到了实在不能再等的时候还是会换，不会卡死。关闭后，没写笔记也会照常换窗，只在交接里说明没有笔记。',
      },
      inlineNotes: {
        label: '换窗时直接带上笔记',
        what: '开新窗口时，把当前工作笔记的内容直接放进交接提示，让模型马上看到，不用再自己翻一次笔记。',
        impact: '交接更完整，但新窗口的第一条消息会变长一些（最多到「工作笔记最多存多少」的上限）。笔记是你自己保存的内容，不会自动隐藏手机号、邮箱等信息。关闭后，交接里只告诉模型“去读笔记”，需要时它再自己读。',
      },
      thresholdRatio: {
        label: '自动换窗时机',
        what: '聊天内容用到多少时开始自动换窗，按总容量的比例算。比如 0.75 就是用到约 75% 时开始准备换窗。',
        tip: '建议保持 0.75（75%）。调小会更早换窗、更保险；调大能更充分地使用当前窗口，但可能太晚。不要设到 80% 或以上，否则 DSH 自带的压缩可能会先动手。',
      },
      thresholdTokens: {
        label: '最多用到多少就换（token）',
        what: '除了按百分比判断，还可以设一个固定上限：聊天内容一旦超过这个数，就一定换窗。',
        tip: '填 0 表示不用这一条，只看百分比。token 是模型计数的单位，不用自己换算；想提前换窗时再填。',
      },
      minAddedTokens: {
        label: '两次换窗的最小间隔（token）',
        what: '刚换过窗口后，新聊的内容至少要增加这么多，才会再次自动换窗，避免刚换完又换。',
        tip: '默认 100000，填 0 表示不限制。数字越小，换窗可能越频繁；数字越大，两次换窗之间隔得越久。',
      },
      fallbackBufferTokens: {
        label: '换窗缓冲（token）',
        what: '给换窗留出的余量。用量达到「自动换窗时机」后，会先进入准备阶段；再多用一些内容，就必须换窗了。',
        tip: '默认 8192。数字越大，自动换窗开始得越早、准备时间越充足；数字越小，换窗越靠近上限才发生。',
      },
      maxConsecutiveRecoveries: {
        label: '空回复最多自动重试几次',
        what: '连续遇到空白回复时，最多自动重试几次（1–5，默认 2）。',
        tip: '到上限就会停下并说明原因，避免一直反复调用模型。',
      },
      maxTruncatedContinues: {
        label: '写一半最多自动续写几次',
        what: '每一轮对话里，回答被单次长度上限截断后，最多自动接着写几次（0–5，默认 2）。',
        tip: '填 0 等于不续写。这个次数只在打开「写一半断了自动接着写」和「自动换窗」后才有用。',
      },
      maxToolOutputTokens: {
        label: '单次读取内容的上限（token）',
        what: '模型用“工作笔记”和“查旧记录”这两个工具时，每次最多读回多少内容（默认 8192）。',
        tip: '它只限制读取的多少，不会删除或改动原有记录。数字太小可能一次读不完整；太大则更占聊天空间。',
      },
      pruneToolResultMinChars: {
        label: '多长才算“大段内容”（字符）',
        what: '一个工具输出至少有这么多个字符（默认 12000），才会被选中精简。更短的内容保持原样。',
        tip: '数字越大，能精简的内容越少；数字越小，越短的内容也可能被精简。建议先用默认值。',
      },
      pruneToolResultKeepRecent: {
        label: '最近几个结果保持不动',
        what: '最近这么多个工具结果不会被精简（0–20，默认 3），因为模型可能马上还要用。',
        tip: '填 0 表示一个也不强制保留。报错的结果无论多旧都不会被精简。',
      },
      pinnedConstraints: {
        label: '固定规则',
        what: '每次换窗都会带给模型看的规矩，例如“不要改配置文件”“提交前必须先跑测试”。',
        tip: '最多 8 条，每条 240 字以内。手机号、邮箱等敏感信息会自动隐藏，不会写进交接。',
      },
      maxNotesTokens: {
        label: '工作笔记最多存多少（token）',
        what: '模型写工作笔记时，内容最多可以占多大（默认 4000）。写超了会提示它合并精简，不会偷偷截掉。',
        tip: '太小可能记不全，太大则更占空间。一般保持默认即可。',
      },
      notesDir: {
        label: '笔记保存位置',
        what: '工作笔记存在电脑上的哪个文件夹。留空就使用默认位置。',
        tip: '一般不用改；想把笔记放到别的文件夹时，填完整路径。默认放在 DSH 数据目录下的 dsh-longscroll/notes。',
      },
      routeThresholds: {
        label: '按具体模型单独设时机',
        what: '某个具体模型需要不同的换窗时机时，在这里单独设置。每行写“服务商/模型: 比例”，比例写法同上面的“自动换窗时机”。',
        tip: '例如 deepseek/deepseek-chat: 0.7。这里优先级最高，留空表示不单独设置；一般不用填。',
      },
      providerThresholds: {
        label: '按服务商单独设时机',
        what: '某个服务商下的模型都想用不同的换窗时机时，在这里设置。每行写“服务商: 比例”，比例写法同上面的“自动换窗时机”。',
        tip: '例如 kiro-vision: 0.75。留空表示不覆盖；一般不用填。',
      },
      retainRecentTokens: {
        label: '换窗时保留最近多少原文（token）',
        what: '自动换窗时，除了交接摘要，还把最近一段对话原文原样留在新窗口里，方便模型直接看到最近的细节。',
        tip: '填 0 表示不保留（默认）；填例如 4000 表示尽量保留最近约 4000 token 的原文。填太大会让新窗口一开始就占很多空间，触发不了换窗时会退回旧行为。',
      },
      windowTokens: {
        label: '上下文窗口覆盖（按路由）',
        what: '宿主给模型声明的窗口不准确、或没有声明时，在这里手动指定上下文窗口，换窗时机与校准都按它算。每行写“服务商/模型: token 数”、“服务商: token 数”或“default: token 数”。',
        tip: '精确路由优先，其次服务商，最后 default。例如 deepseek/deepseek-v4-pro: 272000。会话中真的撞到超窗错误后，长卷还会临时收紧本会话的有效窗口（不改配置）。',
      },
      autoRecall: {
        label: '换窗时自动带回旧窗口线索',
        what: '换窗时用你最近的问题、任务标题和碰过的文件，在本机旧窗口里做一次关键词匹配，把最相关的几张旧窗口卡片（提问、文件、命令、错误）附在新的交接里。',
        tip: '零模型调用、只在换窗时做一次、结果有长度上限。它只是“旧内容在哪”的指针，不会复制全文；不需要可以关掉。',
      },
      autoRecallTopK: {
        label: '自动带回最多几个旧窗口',
        what: '一次换窗最多附上几张旧窗口卡片（0–5，默认 3）。',
        tip: '填 0 等于关闭自动召回；数字越大越可能带回相关旧窗口，但交接内容会变长。',
      },
      autoRecallMaxChars: {
        label: '自动召回最多占多少字符',
        what: '自动召回块最多写这么多字符（默认 900，0 关闭）。',
        tip: '太小可能只放得下一两张卡片；太大交接会变长。一般保持 600–1200 即可。',
      },
      autoSkeletonNotes: {
        label: '没写笔记时附一份机器草稿',
        what: '换窗时如果工作笔记缺失或过时，把已经能核对的目标、现场、失败、下一步整理成一份“机器草稿”附在交接里，供新窗口参考后自己写正式笔记。',
        tip: '草稿明确标注未核对，不会写进真正的工作笔记，也不会算作“笔记新鲜”。默认关闭，需要时打开。',
      },
      degradationGuard: {
        label: '发现明显复读时提前换窗',
        what: '当检测到最近回复明显复读，而且这个会话已经聊了足够多轮、上下文也用了一定比例时，把本会话的自动换窗触发线提前（默认提前到 60%）。',
        tip: '只在复读级别为“明显”时生效，仍会遵守窗口上限。默认关闭；短任务或对提前换窗敏感时不要开。',
      },
      degradationTriggerRatio: {
        label: '退化守卫提前到多少（比例）',
        what: '退化守卫生效时，用这个比例（0–1，默认 0.6）作为提前触发线；不会高于正常触发线。',
        tip: '例如 0.6 表示用到约 60% 就换；调大更保守，调小换得更早。',
      },
      degradationMinTurns: {
        label: '退化守卫至少完成多少轮',
        what: '已完成多少轮对话后才允许退化守卫触发（默认 15 轮），避免刚开始就误换窗。',
        tip: '按会话里已完成的轮次数算；填 0 表示不设轮次门槛。',
      },
      degradationUsageFloor: {
        label: '退化守卫最低用量',
        what: '上下文用量达到窗口的多少比例后才允许退化守卫生效（0–1，默认 0.5）。',
        tip: '用量很低时即使检测到复读也不提前换窗；调到 0 表示不设用量下限。',
      },
      showCostEstimate: {
        label: '显示费用估算（本地参考价）',
        what: '打开后，HUD、诊断命令和 /longscroll history 会按你填写的单价估算会话花费、当前每请求缓存费用、换窗重读成本和大约几个请求回本。',
        tip: '只是本地估算，不是厂商账单，默认关闭。单价按「元 / 百万 token」填；不显示金额时不会进行任何费用计算。',
      },
      costCacheReadPerM: {
        label: '缓存命中单价（元/百万 token）',
        what: '每百万个“缓存已命中”的输入 token 按多少元估算。默认 0.04（DeepSeek-V4.1-Flash 刊例峰的参考值）。',
        tip: '按你实际使用的模型/渠道单价修改；不同模型价格不同。',
      },
      costCacheMissPerM: {
        label: '缓存未命中单价（元/百万 token）',
        what: '每百万个未命中缓存（含缓存写入）的输入 token 按多少元估算。默认 2。',
        tip: '按你实际使用的模型/渠道单价修改。',
      },
      costOutputPerM: {
        label: '输出单价（元/百万 token）',
        what: '每百万个输出 token 按多少元估算。默认 8。',
        tip: '按你实际使用的模型/渠道单价修改。',
      },
      contextTaxWarnPercent: {
        label: '上下文税告警线（窗口百分比）',
        what: '系统提示词与工具定义占上下文窗口的比例超过这个值时，HUD 和诊断会提示“上下文税偏高”，建议关掉不用的工具/技能或按需加载。',
        tip: '默认 25%，填 0 关闭告警。数字只影响提示，不会自动禁用任何工具。',
      },
      pruneEntityAware: {
        label: '实体感知剪枝',
        what: '开启“旧的长输出自动精简”后，被后续调用取代的旧文件/命令结果优先精简；当前这一轮还在引用的结果会被保护，避免剪掉马上要用的内容。',
        tip: '默认开启。没有识别到文件或命令的普通结果不受影响；关闭后恢复只按新旧和大小排序的旧逻辑。',
      },
    })

    /** 当前生效配置 → 表单草稿（数字与开关都转成受控输入可用的值）。 */
    function settingsDraftFromConfig(config) {
      const c = config !== null && typeof config === 'object' ? config : {}
      const providers = c.providerThresholds !== null && typeof c.providerThresholds === 'object' && !Array.isArray(c.providerThresholds) ? c.providerThresholds : {}
      const routes = c.routeThresholds !== null && typeof c.routeThresholds === 'object' && !Array.isArray(c.routeThresholds) ? c.routeThresholds : {}
      const windows = c.windowTokens !== null && typeof c.windowTokens === 'object' && !Array.isArray(c.windowTokens) ? c.windowTokens : {}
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
        pruneToolResults: c.pruneToolResults === true,
        pruneToolResultsObserve: c.pruneToolResultsObserve === true,
        pruneStaged: c.pruneStaged === true,
        pruneToolResultMinChars: String(c.pruneToolResultMinChars ?? 12000),
        pruneToolResultKeepRecent: String(c.pruneToolResultKeepRecent ?? 3),
        crossSessionJournal: c.crossSessionJournal !== false,
        autoRecall: c.autoRecall !== false,
        autoRecallTopK: String(c.autoRecallTopK ?? 3),
        autoRecallMaxChars: String(c.autoRecallMaxChars ?? 900),
        showCostEstimate: c.showCostEstimate === true,
        costCacheReadPerM: String(c.costCacheReadPerM ?? 0.04),
        costCacheMissPerM: String(c.costCacheMissPerM ?? 2),
        costOutputPerM: String(c.costOutputPerM ?? 8),
        degradationGuard: c.degradationGuard === true,
        degradationTriggerRatio: String(c.degradationTriggerRatio ?? 0.6),
        degradationMinTurns: String(c.degradationMinTurns ?? 15),
        degradationUsageFloor: String(c.degradationUsageFloor ?? 0.5),
        retainRecentTokens: String(c.retainRecentTokens ?? 0),
        windowTokens: formatWindowTokens(windows),
        pruneEntityAware: c.pruneEntityAware !== false,
        autoSkeletonNotes: c.autoSkeletonNotes === true,
        contextTaxWarnPercent: String(c.contextTaxWarnPercent ?? 25),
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
          throw new Error('「按服务商单独设时机」每行要写成“服务商: 比例”，例如 “kiro-vision: 0.75”：' + line)
        const provider = match[1].trim()
        const ratio = Number(match[2].trim())
        if (provider === '' || !Number.isFinite(ratio))
          throw new Error('「按服务商单独设时机」这一行不对（要写成“服务商: 比例”）：' + line)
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
          throw new Error('「按具体模型单独设时机」每行要写成“服务商/模型: 比例”，例如 “deepseek/deepseek-chat: 0.7”：' + line)
        const route = match[1].trim()
        const ratio = Number(match[2].trim())
        if (!/^[^/\s]+\/\S+$/.test(route) || !Number.isFinite(ratio))
          throw new Error('「按具体模型单独设时机」这一行不对（要写成“服务商/模型: 比例”）：' + line)
        result[route] = ratio
      }
      return result
    }

    /** windowTokens 对象 → 每行 `key: 整数` 的文本。 */
    function formatWindowTokens(windows) {
      if (windows === null || typeof windows !== 'object' || Array.isArray(windows))
        return ''
      return Object.entries(windows).map(([key, value]) => `${key}: ${value}`).join('\n')
    }

    /** 每行 `provider/model|provider|default: 整数` → windowTokens 对象。 */
    function parseWindowTokens(text) {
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
          throw new Error('「上下文窗口覆盖」每行要写成“服务商/模型: token 数”或“default: token 数”：' + line)
        const key = match[1].trim()
        const value = Number(match[2].trim())
        if (key === '' || !Number.isFinite(value) || !Number.isInteger(value))
          throw new Error('「上下文窗口覆盖」这一行不对（键 + 整数 token）：' + line)
        result[key] = value
      }
      return result
    }

    function settingsNumber(draft, key) {
      const raw = String(draft[key] ?? '').trim()
      const value = Number(raw)
      if (raw === '' || !Number.isFinite(value)) {
        const label = SETTINGS_HELP[key]?.label ?? key
        throw new Error('「' + label + '」必须是数字')
      }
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
        thresholdRatio: settingsNumber(draft, 'thresholdRatio'),
        minAddedTokens: settingsNumber(draft, 'minAddedTokens'),
        fallbackBufferTokens: settingsNumber(draft, 'fallbackBufferTokens'),
        maxToolOutputTokens: settingsNumber(draft, 'maxToolOutputTokens'),
        autoContinue: Boolean(draft.autoContinue),
        continueOnTruncation: Boolean(draft.continueOnTruncation),
        maxTruncatedContinues: settingsNumber(draft, 'maxTruncatedContinues'),
        maxConsecutiveRecoveries: settingsNumber(draft, 'maxConsecutiveRecoveries'),
        requireNotes: Boolean(draft.requireNotes),
        inlineNotes: Boolean(draft.inlineNotes),
        keepCurrentTurn: Boolean(draft.keepCurrentTurn),
        pinnedConstraints: rules,
        maxNotesTokens: settingsNumber(draft, 'maxNotesTokens'),
        providerThresholds: parseProviderThresholds(draft.providerThresholds),
        routeThresholds: parseRouteThresholds(draft.routeThresholds),
        thresholdTokens: settingsNumber(draft, 'thresholdTokens'),
        notesDir: notesDir === '' ? null : notesDir,
        pruneToolResults: Boolean(draft.pruneToolResults),
        pruneToolResultsObserve: Boolean(draft.pruneToolResultsObserve),
        pruneStaged: Boolean(draft.pruneStaged),
        pruneToolResultMinChars: settingsNumber(draft, 'pruneToolResultMinChars'),
        pruneToolResultKeepRecent: settingsNumber(draft, 'pruneToolResultKeepRecent'),
        crossSessionJournal: Boolean(draft.crossSessionJournal),
        autoRecall: Boolean(draft.autoRecall),
        autoRecallTopK: settingsNumber(draft, 'autoRecallTopK'),
        autoRecallMaxChars: settingsNumber(draft, 'autoRecallMaxChars'),
        showCostEstimate: Boolean(draft.showCostEstimate),
        costCacheReadPerM: settingsNumber(draft, 'costCacheReadPerM'),
        costCacheMissPerM: settingsNumber(draft, 'costCacheMissPerM'),
        costOutputPerM: settingsNumber(draft, 'costOutputPerM'),
        degradationGuard: Boolean(draft.degradationGuard),
        degradationTriggerRatio: settingsNumber(draft, 'degradationTriggerRatio'),
        degradationMinTurns: settingsNumber(draft, 'degradationMinTurns'),
        degradationUsageFloor: settingsNumber(draft, 'degradationUsageFloor'),
        retainRecentTokens: settingsNumber(draft, 'retainRecentTokens'),
        windowTokens: parseWindowTokens(draft.windowTokens),
        pruneEntityAware: Boolean(draft.pruneEntityAware),
        autoSkeletonNotes: Boolean(draft.autoSkeletonNotes),
        contextTaxWarnPercent: settingsNumber(draft, 'contextTaxWarnPercent'),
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

    function SettingsToggle({ checked, disabled, label, onChange }) {
      return h('input', {
        type: 'checkbox',
        className: 'dls-set-switch',
        checked: Boolean(checked),
        disabled: Boolean(disabled),
        'aria-label': label,
        onChange: (event) => onChange(event.target.checked),
      })
    }

    /**
     * 设置项外壳：标题旁一个「?」小按钮，点击才展开通俗说明。
     * 说明默认全部折叠，页面只保留「标题 + 配置键 + 控件」，避免被长文案撑高。
     * 每个设置项独立控制展开，键盘可操作（button + aria-expanded）。
     */
    function SettingsRow({ helpKey, help, children, below, controlStyle }) {
      const [open, setOpen] = useState(false)
      const meta = help ?? SETTINGS_HELP[helpKey] ?? { label: helpKey, what: '', tip: '' }
      const panelId = 'dls-set-help-' + helpKey
      const hasControl = children !== undefined && children !== null
      return h('div', { className: 'dls-set-item', 'data-setting': helpKey },
        h('div', { className: 'dls-set-row' },
          h('div', { className: 'dls-set-row-label' },
            h('div', { className: 'dls-set-title-line' },
              h('span', { className: 'dls-set-label' }, meta.label),
              h('button', {
                type: 'button',
                className: 'dls-set-help-btn',
                'aria-label': '查看「' + meta.label + '」的说明',
                'aria-expanded': open ? 'true' : 'false',
                'aria-controls': open ? panelId : undefined,
                title: '点一下看通俗说明',
                onClick: () => setOpen((value) => !value),
              }, '?'),
            ),
            h('div', { className: 'dls-set-key' }, helpKey),
          ),
          hasControl ? h('div', { className: 'dls-set-row-control', style: controlStyle }, children) : null,
        ),
        open ? h('div', { className: 'dls-set-help', id: panelId, role: 'note' },
          meta.what ? h('p', null, h('strong', null, '这是做什么的：'), meta.what) : null,
          meta.impact ? h('p', null, h('strong', null, '关掉会怎样：'), meta.impact) : null,
          meta.tip ? h('p', null, h('strong', null, '怎么调：'), meta.tip) : null,
        ) : null,
        below ?? null,
      )
    }

    /** 比例数字 → 直观的百分比（同时保留配置里的原始小数）。 */
    function formatRatioPercent(value) {
      const number = Number(value)
      if (!Number.isFinite(number)) return String(value ?? '—')
      return String(Math.round(number * 1000) / 10) + '%（' + String(number) + '）'
    }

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
        setMessage({ kind: 'info', text: '正在保存…' })
        const result = await postSettings({ patch })
        setSaving(false)
        if (result.error) {
          setMessage({ kind: 'err', text: result.error })
          return
        }
        setMessage({ kind: 'ok', text: '已保存，马上生效。正在重新加载，几秒后会自动刷新当前设置。' })
        scheduleReload()
      }, [data, draft, saving, scheduleReload])

      const onReset = useCallback(async () => {
        if (saving || data === null)
          return
        if (!resetArmed) {
          setResetArmed(true)
          setMessage({ kind: 'info', text: '再点一次「确认恢复默认」，会清空你的自定义设置，恢复成初始值。' })
          return
        }
        setResetArmed(false)
        setSaving(true)
        setMessage({ kind: 'info', text: '正在恢复默认设置…' })
        const result = await postSettings({ reset: true })
        setSaving(false)
        if (result.error) {
          setMessage({ kind: 'err', text: result.error })
          return
        }
        setMessage({ kind: 'ok', text: '已恢复默认设置，马上生效。正在重新加载，几秒后会自动刷新当前设置。' })
        scheduleReload()
      }, [data, resetArmed, saving, scheduleReload])

      const header = h('div', { className: 'dls-set-head' },
        h('div', null,
          h('h2', null, '长卷 LongScroll 设置'),
          h('div', { className: 'dls-set-sub' }, '保存后马上生效，不用重启 · 聊天快满时自动开新窗口，帮你接着聊'),
        ),
        h('div', { className: 'dls-set-actions' },
          h('button', { type: 'button', className: 'dls-set-btn', onClick: reload, disabled: saving }, '刷新状态'),
        ),
      )

      if (phase === 'loading' && data === null) {
        return h('div', { className: 'dls-set' }, header, h('div', { className: 'dls-set-note' }, '正在读取当前设置…'))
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
          ? '长卷已经关闭：自动换窗、提醒、工作笔记和输入框旁的白猫按钮等都不会工作；已保存的笔记和旧记录还在。打开上面的「启用长卷」并保存，就能恢复。'
          : '保存后长卷会关闭：自动换窗、提醒、工作笔记和输入框旁的白猫按钮等都会停用；已保存的笔记和旧记录不会删除。之后回到这里重新打开就能恢复。')
        : null

      const toggleRow = (key) => {
        const meta = SETTINGS_HELP[key]
        return h(SettingsRow, { key, helpKey: key },
          h(SettingsToggle, {
            checked: draft[key],
            disabled,
            label: meta.label,
            onChange: (value) => update(key, value),
          }),
        )
      }

      const numberRow = (key, extra = {}) => {
        const meta = SETTINGS_HELP[key]
        return h(SettingsRow, { key, helpKey: key },
          h('input', {
            type: 'number',
            className: 'dls-set-input',
            value: draft[key],
            min: extra.min,
            max: extra.max,
            step: extra.step ?? 1,
            disabled,
            'aria-label': meta.label,
            onChange: (event) => update(key, event.target.value),
          }),
        )
      }

      const ratioMeta = SETTINGS_HELP.thresholdRatio
      const ratioNumber = Number(draft.thresholdRatio)
      const ratioPercent = Number.isFinite(ratioNumber) ? Math.round(ratioNumber * 1000) / 10 : 75
      const ratioRow = h(SettingsRow, { key: 'thresholdRatio', helpKey: 'thresholdRatio' },
        h('input', {
          type: 'range',
          min: 0.3,
          max: 0.9,
          step: 0.01,
          value: Number(draft.thresholdRatio) || 0.75,
          disabled,
          'aria-label': ratioMeta.label + '滑块',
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
          'aria-label': ratioMeta.label + '数值',
          onChange: (event) => update('thresholdRatio', event.target.value),
        }),
        h('span', { className: 'dls-set-ratio-pct', title: '用百分比看更直观' }, ratioPercent + '%'),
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
        h('h3', null, '换窗时机与次数'),
        ratioRow,
        numberRow('thresholdTokens', { min: 0, step: 1000 }),
        numberRow('minAddedTokens', { min: 0, step: 1000 }),
        numberRow('fallbackBufferTokens', { min: 1, step: 512 }),
        numberRow('maxConsecutiveRecoveries', { min: 1, max: 5, step: 1 }),
        numberRow('maxTruncatedContinues', { min: 0, max: 5, step: 1 }),
        numberRow('maxToolOutputTokens', { min: 256, step: 256 }),
        numberRow('retainRecentTokens', { min: 0, step: 500 }),
        toggleRow('degradationGuard'),
        numberRow('degradationTriggerRatio', { min: 0.05, max: 0.95, step: 0.05 }),
        numberRow('degradationMinTurns', { min: 0, max: 1000, step: 1 }),
        numberRow('degradationUsageFloor', { min: 0, max: 0.95, step: 0.05 }),
      )

      const pruneCard = h('div', { className: 'dls-set-card' },
        h('h3', null, '旧的长输出自动精简'),
        toggleRow('pruneToolResults'),
        toggleRow('pruneStaged'),
        toggleRow('pruneToolResultsObserve'),
        toggleRow('pruneEntityAware'),
        numberRow('pruneToolResultMinChars', { min: 512, step: 1000 }),
        numberRow('pruneToolResultKeepRecent', { min: 0, max: 20, step: 1 }),
        h('div', { className: 'dls-set-note' }, '只有聊天快满、准备自动换窗时才会精简；原始内容不会丢，模型可以按编号查回。'),
      )

      const rulesRow = h(SettingsRow, {
        key: 'pinnedConstraints',
        helpKey: 'pinnedConstraints',
        below: h('div', { className: 'dls-set-rules' },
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
      })

      const notesDirMeta = SETTINGS_HELP.notesDir
      const notesDirNow = String((data.config && data.config.notesDir) || data.defaults?.notesDir || '默认目录')
      const notesDirRow = h(SettingsRow, {
        key: 'notesDir',
        helpKey: 'notesDir',
        help: { ...notesDirMeta, tip: notesDirMeta.tip + ' 当前实际位置：' + notesDirNow },
      },
        h('input', {
          type: 'text',
          className: 'dls-set-input',
          style: { maxWidth: '240px' },
          value: draft.notesDir,
          disabled,
          placeholder: '留空 = 默认目录',
          'aria-label': notesDirMeta.label,
          onChange: (event) => update('notesDir', event.target.value),
        }),
      )

      const notesCard = h('div', { className: 'dls-set-card' },
        h('h3', null, '交接与笔记'),
        toggleRow('requireNotes'),
        toggleRow('inlineNotes'),
        toggleRow('crossSessionJournal'),
        toggleRow('autoRecall'),
        numberRow('autoRecallTopK', { min: 0, max: 5, step: 1 }),
        numberRow('autoRecallMaxChars', { min: 0, max: 6000, step: 100 }),
        toggleRow('autoSkeletonNotes'),
        rulesRow,
        numberRow('maxNotesTokens', { min: 100, step: 100 }),
        notesDirRow,
      )

      const costCard = h('div', { className: 'dls-set-card' },
        h('h3', null, '费用估算与上下文税'),
        toggleRow('showCostEstimate'),
        numberRow('costCacheReadPerM', { min: 0, step: 0.01 }),
        numberRow('costCacheMissPerM', { min: 0, step: 0.1 }),
        numberRow('costOutputPerM', { min: 0, step: 0.5 }),
        numberRow('contextTaxWarnPercent', { min: 0, max: 100, step: 1 }),
        h('div', { className: 'dls-set-note' }, '费用默认不显示，也从不作为账单；打开后只按上面的单价做本地估算。上下文税 = 系统提示词 + 工具定义占窗口的比例，只告警、不自动禁用任何工具。'),
      )

      const advancedCard = h('div', { className: 'dls-set-card' },
        h('h3', null, '高级（一般不用改）'),
        h(SettingsRow, { key: 'windowTokens', helpKey: 'windowTokens', controlStyle: { flex: '1 1 300px', maxWidth: '460px' } },
          h('textarea', {
            value: draft.windowTokens,
            disabled,
            rows: 3,
            spellCheck: false,
            placeholder: 'deepseek/deepseek-v4-pro: 272000\ndefault: 200000',
            'aria-label': SETTINGS_HELP.windowTokens.label,
            onChange: (event) => update('windowTokens', event.target.value),
          }),
        ),
        h(SettingsRow, { key: 'routeThresholds', helpKey: 'routeThresholds', controlStyle: { flex: '1 1 300px', maxWidth: '460px' } },
          h('textarea', {
            value: draft.routeThresholds,
            disabled,
            rows: 3,
            spellCheck: false,
            placeholder: 'deepseek/deepseek-chat: 0.7',
            'aria-label': SETTINGS_HELP.routeThresholds.label,
            onChange: (event) => update('routeThresholds', event.target.value),
          }),
        ),
        h(SettingsRow, { key: 'providerThresholds', helpKey: 'providerThresholds', controlStyle: { flex: '1 1 300px', maxWidth: '460px' } },
          h('textarea', {
            value: draft.providerThresholds,
            disabled,
            rows: 3,
            spellCheck: false,
            placeholder: 'kiro-vision: 0.75',
            'aria-label': SETTINGS_HELP.providerThresholds.label,
            onChange: (event) => update('providerThresholds', event.target.value),
          }),
        ),
        h('div', { className: 'dls-set-kv' },
          h('dt', null, '版本'), h('dd', null, 'v' + String(state.version ?? '?')),
          h('dt', null, '运行状态'), h('dd', null, state.disabled === true ? '已停用（长卷已关闭）' : state.engineMounted === false ? ('尚未就绪' + (state.slotHolder ? '（被 ' + String(state.slotHolder) + ' 占用）' : '')) : '正常'),
          h('dt', null, '累计换窗'), h('dd', null, String(state.rolloverCount ?? 0) + ' 次' + (state.lastRolloverAt ? ' · 最近 ' + String(state.lastRolloverAt) : '')),
          h('dt', null, '当前换窗时机'), h('dd', null,
            '默认 ' + formatRatioPercent((state.effectiveThresholds && state.effectiveThresholds.default) ?? draft.thresholdRatio)
            + '；单独设置：' + (Object.keys(state.effectiveThresholds ?? {}).filter((key) => key !== 'default').map((key) => key + '=' + formatRatioPercent(state.effectiveThresholds[key])).join('、') || '无')
            + (Number(draft.thresholdTokens) > 0 ? '；固定上限 ' + String(draft.thresholdTokens) + ' token' : '')),
          h('dt', null, '换窗记录文件'), h('dd', null, String(state.ledgerFile ?? '—')),
        ),
      )

      return h('div', { className: 'dls-set' },
        header,
        h('div', { className: 'dls-set-statusline' },
          h('span', { className: 'dls-set-chip' }, 'v' + String(state.version ?? '?')),
          h('span', { className: 'dls-set-chip' }, state.disabled === true ? '长卷：已停用' : state.engineMounted === false ? (state.slotHolder ? '长卷：被其它压缩工具占用' : '长卷：尚未就绪') : '长卷：正常'),
          h('span', { className: 'dls-set-chip' }, '累计换窗 ' + String(state.rolloverCount ?? 0) + ' 次'),
          h('span', { className: 'dls-set-chip' }, '自动换窗：' + (draft.auto ? '开' : '关')),
        ),
        writable ? null : h('div', { className: 'dls-set-msg err' }, String(data.reason ?? '当前 profile 不支持从界面保存配置。')),
        disabledNotice,
        message === null ? null : h('div', { className: 'dls-set-msg ' + (message.kind === 'ok' ? 'ok' : message.kind === 'err' ? 'err' : 'info'), role: 'status' }, message.text),
        baseCard,
        thresholdCard,
        pruneCard,
        notesCard,
        costCard,
        advancedCard,
        h('div', { className: 'dls-set-actions dls-set-actions-bottom' },
          h('button', { type: 'button', className: 'dls-set-btn primary', disabled, onClick: onSave }, saving ? '保存中…' : '保存'),
          h('button', { type: 'button', className: 'dls-set-btn danger', disabled, onClick: onReset }, resetArmed ? '再点一次，确认恢复默认' : '恢复默认'),
          h('span', { className: 'dls-set-note' }, '保存后马上生效，不用重启。填错的内容会被拦下，并在上方说明原因。'),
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
            yield ctx.slots.register({
              name: 'conversation.input.right',
              id: 'dsh-longscroll-hud',
              order: 89,
              inject: (sessionId) => ({ sessionId }),
            }, (slotProps) => h(ContextHud, slotProps))
          })
        } catch (error) {
          console.error('[dsh-longscroll] button slot registration failed', error)
          return () => {}
        }
      }, 'dsh-longscroll: composer button')
      // 保持「裸 /longscroll 一次回车/一键执行」：宿主命令一旦声明 input hint
      //（为了支持 /longscroll status 等带参数子命令），DSH UI 会把不带参数的
      // /longscroll 当成待补参数的 claim，需要再按一次回车。用 commandUi 的
      // bare-command 装饰把裸命令直接送进远端执行，带参数子命令仍走 claim。
      if (typeof ctx.inject === 'function') {
        try {
          ctx.inject(['commandUi', 'sessions'], (scope) => {
            try {
              scope.effect(() => scope.commandUi.decorate({
                name: 'longscroll',
                available: () => true,
                ui: {
                  kind: 'action',
                  run: (session) => {
                    try {
                      const live = scope.sessions?.binding?.(session?.sessionId)?.session
                      if (live !== undefined && typeof live.command === 'function') {
                        const pending = live.command('/longscroll')
                        if (pending !== undefined && pending !== null && typeof pending.catch === 'function') pending.catch(() => {})
                      }
                    } catch (error) {
                      try { console.warn('[dsh-longscroll] bare /longscroll command failed', error) } catch {}
                    }
                  },
                },
              }), 'dsh-longscroll: bare command decoration')
            } catch (error) {
              console.warn('[dsh-longscroll] command decoration registration failed', error)
            }
          })
        } catch (error) {
          console.warn('[dsh-longscroll] command decoration setup failed', error)
        }
      }
      // 「在新会话继续」：可选注入客户端会话/工作区服务；缺服务时 HUD 按钮给出复制回退提示。
      if (typeof ctx.inject === 'function') {
        try {
          ctx.inject(['sessions', 'workspaces', 'uiWorkspace'], (scope) => {
            const sessions = scope.sessions ?? (typeof scope.get === 'function' ? scope.get('sessions') : undefined)
            const workspaces = scope.workspaces ?? (typeof scope.get === 'function' ? scope.get('workspaces') : undefined)
            const uiWorkspace = scope.uiWorkspace ?? (typeof scope.get === 'function' ? scope.get('uiWorkspace') : undefined)
            if (!sessions || typeof sessions.create !== 'function' || !uiWorkspace || typeof uiWorkspace.openSession !== 'function')
              return
            const create = async ({ fromSessionId, markdown }) => {
              let current = null
              try { current = sessions.list?.getSnapshot?.()?.byId?.[fromSessionId] ?? null } catch { current = null }
              let workspace = null
              try {
                const items = workspaces?.list?.getSnapshot?.()?.items ?? []
                workspace = Array.isArray(items)
                  ? items.find((item) => Array.isArray(item?.sessionIds) && item.sessionIds.includes(fromSessionId)) ?? null
                  : null
              } catch { workspace = null }
              const cwd = typeof current?.cwd === 'string' && current.cwd !== '' ? current.cwd : (typeof workspace?.path === 'string' ? workspace.path : undefined)
              const preset = current?.projectionValues?.agentPreset ?? current?.agentPreset ?? workspace?.agentPreset
              const options = {}
              const workspaceId = workspace?.workspaceId ?? workspace?.id
              if (typeof workspaceId === 'string' && workspaceId !== '')
                options.workspaceId = workspaceId
              else if (typeof cwd === 'string' && cwd !== '')
                options.cwd = cwd
              if (typeof preset === 'string' && preset !== '')
                options.agentPreset = preset
              const targetId = await sessions.create(options)
              let response
              try {
                response = await fetch('/dsh-longscroll/resume', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ fromSessionId, targetSessionId: targetId, markdown }),
                })
              } catch (error) {
                throw new Error('保存交接单失败：' + (error && error.message ? error.message : String(error)))
              }
              let body = null
              try { body = await response.json() } catch { body = null }
              if (!response.ok || body === null || body.ok !== true)
                throw new Error('保存交接单失败：' + (body && body.reason ? body.reason : 'HTTP ' + response.status))
              try { sessions.retain?.(targetId) } catch { /* navigation retains on its own */ }
              uiWorkspace.openSession(targetId)
              return targetId
            }
            resumeBridge.create = create
            if (typeof scope.effect === 'function') {
              scope.effect(() => () => {
                if (resumeBridge.create === create)
                  resumeBridge.create = null
              }, 'dsh-longscroll: resume bridge')
            }
          })
        } catch (error) {
          console.warn('[dsh-longscroll] resume bridge setup failed', error)
        }
      }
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
    module.exports.fetchHandover = fetchHandover
    module.exports.copyToClipboard = copyToClipboard
    module.exports.HUD_POLL_MS = HUD_POLL_MS
    module.exports.hudSummary = hudSummary
    module.exports.hudDetails = hudDetails
    module.exports.hudView = hudView
    module.exports.hudPruningLabel = hudPruningLabel
    module.exports.SETTINGS_ROUTE = SETTINGS_ROUTE
    module.exports.settingsDraftFromConfig = settingsDraftFromConfig
    module.exports.formatProviderThresholds = formatProviderThresholds
    module.exports.parseProviderThresholds = parseProviderThresholds
    module.exports.formatRouteThresholds = formatRouteThresholds
    module.exports.parseRouteThresholds = parseRouteThresholds
    module.exports.formatWindowTokens = formatWindowTokens
    module.exports.parseWindowTokens = parseWindowTokens
    module.exports.formatHudCost = formatHudCost
    module.exports.buildSettingsPatch = buildSettingsPatch
    module.exports.fetchSettingsState = fetchSettingsState
    module.exports.postSettings = postSettings
    module.exports.formatRatioPercent = formatRatioPercent
    module.exports.SETTINGS_HELP = SETTINGS_HELP
    return module.exports
  },
})
