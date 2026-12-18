# LongScroll

![LongScroll](assets/banner.png)

**LongScroll · `dsh-longscroll`** — zero-model-call context window management for DeepSeek Harness: switch to a fresh window before the provider wall, archive the old one verbatim, and let the model resume from notes instead of a degraded summary.**

![Context HUD and white-cat rollover button in the composer](screenshots/button.png)

![LongScroll Settings (Settings → LongScroll)](screenshots/settings.png)

![In-window pruning readout in the HUD popover](screenshots/hud-popover.png)

![Old large-output auto-slimming card in Settings → LongScroll (question-mark help open)](screenshots/prune-settings.png)

[中文](README.md)

## What you get

- **Zero-model-call rollover** — a mechanical window switch, no summarization call, no hallucination, no latency.
- **100% lossless archive** — the previous window stays untouched in the host's durable event stream; nothing is summarized away.
- **Handoff anchor with concrete content** — the first message of the new window is more than a “window switched” notice: it carries `Task:`, `Latest user request:` (excerpt of the latest real user message), `Last action:`, and `Last assistant reply:` (excerpt of the last assistant text), mechanically clipped and sanitized, alongside user constraints, pinned rules, and mechanical facts (files touched / commands run / last tool error). Even without `ctx_notes` the next window sees what was just happening.
- **Notes freshness gate** — if `ctx_notes` predate the latest work in the window, the anchor downgrades to ⚠️ STALE plus a mechanical activity tail instead of vouching for stale state.
- **Context HUD (1.7.0)** — a compact pill beside the white-cat button shows used %, window number and notes state (no notes / stale warning). Click it for a popover with pressure band, used/threshold/forced-band numbers, auto-rollover toggles, rollover count, the latest skip/refusal reason and a **Roll over now** button. It shares the state route with the button and silently hides if the probe fails.
- **Handoff 2.0 (1.7.0)** — the anchor is now a fixed four-section ledger (`Goal & constraints`, `Attempts & dead ends`, `State & files`, `Next step & open questions`) topped by a deterministic `Handoff readiness` line (READY/PARTIAL/WEAK, score /7, notes goal request reply next-step constraint failure signals). It mechanically includes up to 2 recent failed tool results and an explicit next-step cue from the last assistant reply (no cue → omitted; never invented). Reminders share the same four-section mapping.
- **Read-only diagnostics (1.7.0)** — `/longscroll status` (current window, used/remaining, trigger/forced band, notes, rollover count), `why` (why it has or has not rolled, latest skip/refusal reason), `stats` (windows, archived events/tokens, zero-model summary count, notes segments), `notes` (notes summary + text) and `help`. Bare `/longscroll` and the cat button still execute on one Enter/click: the command declares an `input` hint for argument support and the client registers a `commandUi` bare-command decoration.
- **Window cards + search 2.0 (1.7.0)** — `ctx_history list` appends a deterministic card per archived window (latest real user ask, files, commands, last error, failed-tool count); `ctx_history search` uses local BM25 ranking (multi-term AND, length normalization, score shown) and accepts `window` / `tool` / `file` / `errors` filters alongside `limit` and `archivedOnly`.
- **HMR upgrade infrastructure (1.7.0)** — the preset compaction backend is now a generated self-contained copy under `lib/engine-isolated/` (the `./engine` export points there; `scripts/sync-engine-isolated.mjs` keeps it in sync). Host and preset-engine module graphs share no local module URL, so changing host modules no longer leaves hot reload pending on preset Loader entries. Verified in staging from 1.7.0 to a 1.7.1 probe: changing host+isolated `config.js` / `index.js` and triggering HMR refreshed both the Settings version and the shared `defaults.maxNotesTokens`, with `engineMounted: true`.
- **In-window tool-result slimming (1.8.0, optional, off by default)** — with `pruneToolResults` enabled, at the automatic rollover trigger line the host first replaces old oversized tool results (non-error, outside the newest N, above the character threshold) with deterministic structure-aware summaries, then lets the rollover engine re-measure; if usage drops below the line, the window stays open. JSON / table / log / code / plain-text summaries keep error results and the newest N results untouched; a replacement lands only when both characters and estimated tokens fall and at least 64 estimated tokens are saved. Original events stay in the durable stream; the summary's first line carries the original seq and `ctx_history read seqs=[N]`. HUD popover, `/longscroll status|stats`, `get_context_remaining` and `engine-state.json` (`pruning`) expose the counters. Clean staging 1.8.0: a 52,481-character `read` result at seq 19 became a 1,517-character structured summary at seq 22 (estimated 12,741 tokens saved); the engine re-measured below the 17,826 trigger line and kept window #1. Off by default; enable it in Settings → LongScroll → “旧的长输出自动精简” (Old large outputs auto-slimming; requires `auto: true`).
- **Working notes (`ctx_notes`)** — write / append / read / search / list, surviving compaction and rollover.
- **Verbatim recall (`ctx_history`)** — list windows, read original events by seq, full-text search archived content.
- **Budget visibility (`get_context_remaining`)** — live total / window / remaining readout for the session.
- **Model-initiated rollover (`new_context`)** — takes effect after the current step.
- **Human command `/longscroll`** — immediate lossless switch with a Chinese receipt; ✅ / ❌, never a silent lossy fallback.
- **Composer button** — a 26px circular blue-and-gold button with the plugin's white cat (same mascot as the icon and README banner) next to the send key; same path as `/longscroll`, draft-safe.
- **Three-band automatic rollover** — quiet → grace nudge → forced rollover, driven by host events; threshold 0.75 (with per-provider overrides); reminders carry current budget numbers and spell out the 7 concrete items to write into `ctx_notes` instead of just saying “roll over”.
- **Budget-equation threshold** — `threshold = min(ratio × window, usable wall − buffer)` where the usable wall is `window − completionReserve` (max_tokens).
- **Zero-output recovery** — a `max-tokens` turn with neither text nor tool call gets a lossless rollover followed by a continuation (goal resume or one continuation message).
- **Truncated same-turn continuation (1.6.0, opt-in)** — when a turn ends at `max-tokens` *after writing visible text or a tool call*, `continueOnTruncation: true` (requires `auto: true`) uses `agent/steer()` at `agent/turn-stopping` to ask the model to finish its thought in the same turn. `maxTruncatedContinues` (default 2, 0–5) caps attempts per turn; two consecutive attempts with no streaming progress stop it; user aborts, queued input, zero-output turns and subagent/automation sessions are never taken over. Real staging: a 600-token cap cut the first part of a 1,200-character answer, the steer continued it to completion, and `engine-state.json` recorded `truncatedContinues: 1`.
- **Inline notes handoff (1.6.0, opt-in)** — `inlineNotes: true` appends the current `ctx_notes` text (bounded by `maxNotesTokens`) after the mechanical anchor, so a model that never calls `ctx_notes read` still sees the notes. Default off; the pointer-only anchor stays smaller, and the availability probe prices the worst-case inline cap when enabled.
- **Exact route thresholds + absolute cap (1.6.0)** — `routeThresholds` addresses exact `provider/model` routes (precedence: route > provider > global); optional `thresholdTokens` adds an absolute token ceiling to the trigger line (0 = off). Engine, reminders, budget readout and probe all use the same resolution.
- **Queued `/longscroll` while busy (1.6.0)** — instead of failing, the command returns an immediate queued receipt and runs one lossless rollover when the session becomes idle; one queue entry per session, cancelled on plugin unload.
- **Subagent rollover verified (1.6.0)** — the host engine receives `agent/pre-step` for in-process subagent sessions; in headless staging with a very low test threshold, two subagent sessions rolled over automatically (window numbers through #18). Agent Teams members are created through the subagent path; zero-output recovery and truncation continuation skip non-human sessions (subagent messages use `agent-message`/relay sources).
- **Route truth** — window and completion reservation come from the latest real request header, so mid-session model switches are honoured.
- **Mandatory sanitization** — engine-authored anchor lines are scrubbed of phone numbers, e-mail addresses, national IDs, and company names; only counts are logged. The verbatim archive itself is intentionally not redacted.
- **Observability** — `engine-state.json` records rollover triggers, refusal reasons, budget measurements, and a per-session ledger (last 8 sessions).
- **User-constraint carry-over (1.2.0)** — the handoff anchor now carries up to 3 hard constraints mechanically extracted from archived user messages (directive keywords in Chinese/English, questions excluded, 120-character cap per line, sanitized) so the new window sees the rules before recalling.
- **Richer budget readout (1.2.0)** — `get_context_remaining` now also reports the usable input ceiling, completion reserve, rollover threshold and forced band, the live window number, engine availability, and a pace estimate (`pace: ~… tokens/step → ~… step(s)` until the threshold).
- **Optional notes gate `requireNotes` (1.2.0)** — off by default; when on, `new_context` refuses until `ctx_notes` exists and automatic pressure rollover waits until the usable wall (still fires at the wall).
- **Strict config keys (1.2.0)** — unknown config keys throw by name instead of being silently ignored.
- **Web preset takeover (1.3.0)** — every Web/Desktop Agent preset isolates its own `compaction` service; `presets/longscroll.patch.yml` swaps the summarizing backend of the five shipped presets (standard/chat/ptc/minimal/cordis) for `dsh-longscroll/engine` (engine-only, `auto:false`). Automatic pressure/overflow rollover stays on the host engine, and the preset's `/compact` also performs a zero-model switch.
- **Keep the current turn (1.3.0)** — `keepCurrentTurn` defaults to on: automatic pressure rollover archives only surface nodes before the open turn, so the user message and tool exchanges in flight stay verbatim in the new window; if the retained turn is too large to get below the threshold, it falls back to the base zero-retention selection.
- **Pinned rules `pinnedConstraints` (1.3.0)** — pin up to 8 rules (≤240 chars each) in config; every handoff anchor carries them, sanitized and priced into the worst-case template.
- **Mechanical facts appendix (1.3.0)** — when notes are missing or stale, the anchor extracts files touched / commands run / last tool error from tool activity (bounded and sanitized).
- **Concrete reminder & handoff content (1.5.0)** — tier/grace nudges state used %, remaining tokens and window size, and list the 7 handoff items (goal; decisions & constraints; changes & files; current status & last result; next steps; open questions & risks; where details live). Anchors add `Latest user request:` / `Last assistant reply:` excerpts (≤180 chars, skipping non-user sources such as runtime-context / skill-catalog / compact-checkpoint), sanitized and priced into the worst-case template, so missing notes no longer leave only a switch notice.
- **Audit ledger `rollovers.jsonl` (1.3.0)** — every committed rollover appends one JSONL line (trigger, session, window number, archived events and tokens) for scripts to consume.
- **Tool upgrades (1.3.0)** — `ctx_history list` adds archive time and provider, `search` supports `limit` (1..200, total always counted) and `archivedOnly`, plus a `windows` alias; `new_context` accepts an optional `notes` argument to write notes and request a fresh window in one call; `ctx_notes` writes are bounded by `maxNotesTokens` and over-budget writes are refused rather than silently truncated; `get_context_remaining` reports `notes: present|absent` (with the `requireNotes` gate state).
- **Visual Settings (since 1.5.0, readability pass in 1.8.0)** — **Settings → LongScroll** lets you edit all common configuration in one place (switches, threshold slider, exact route overrides, pinned-rule list, notes limits and directory). Every one of the 22 settings now has a small “?” beside its title: the explanation is folded by default and opens on click with plain-language copy (what it does, what happens if you turn it off, how to tune it), so the page is no longer stretched by long paragraphs. Save goes through DSH's official `configEditor`, writes the profile `cordis.patch.yml` and hot-reloads; includes reset-to-defaults, a read-only runtime summary (version / runtime state / rollover count / current rollover timing / rollover log file) and clear error messages.
- **Types and release self-check** — TypeScript declarations (`types/*.d.ts`, `npm run typecheck`) and `npm run preflight` (tests, preset drift, isolated-copy sync, `npm pack` dry-run, icon / README / brand checks). `.github/workflows/publish.yml` provides npm Trusted Publishing (OIDC + provenance); register this repository as a Trusted Publisher once in the npm package settings (see workflow comments). Market entries no longer take a hand-written `npm:` field — the current market spec collects the npm mapping from the registry automatically and rejects hand-written keys.

## Requirements

- DeepSeek Harness `0.3.0-rc.2` (`engines.dsh: ^0.3.0-rc.2`).
- Node.js `>=20` (`engines.node`; verified on Node 24.22.3).
- Web/Desktop profile: the plugin injects `webServer` (it registers the button state route and the settings page). On DSH 0.3.0-rc.2 a headless profile has no `webServer`, so the plugin stays `pending (waiting for service: webServer)` and does not activate; the missing-service handling inside the plugin is only defensive.
- Host services: `tokenMeter`, `llm`, `sessions`, `sessionProjections`, `agents`, `tools`, `commands`.

### Compatibility

| Platform / version | Status |
|---|---|
| DSH 0.3.0-rc.2 + Web profile | ✅ Verified (1.8.0 development): a clean staging Web run in real Chromium exercised in-window tool-result slimming (52,481-char `read` result → seq 19→22 replacement, ~12,741 estimated tokens saved, engine re-measured 11,482 < 17,826 trigger, no rollover, no `compaction/summary`), the HUD popover pruning row, `/longscroll status|stats`, and saving/hot-reloading the new key (`pruneToolResultKeepRecent` 0→3, later 3→4→3 after the Settings readability pass). The Settings page rendered all 22 settings with their help panels folded (0 open), and all 22 “?” buttons opened and closed their own panel with correct `aria-expanded` / `aria-controls`. 1.7.0 verified the HUD pill/popover, `/longscroll status|why|stats|notes` receipts, manual rollover (10 events / ~1,591 tokens), the Handoff 2.0 anchor/ledger and Settings save + hot reload; 1.6.0 verified truncated same-turn continuation (`truncatedContinues: 1`) and automatic rollover of subagent sessions (windows through #18); 1.5.0 verified automatic rollover, `keepCurrentTurn`, manual button, preset `/compact`, Settings save/reset/disable-re-enable, concrete handoff content, reminder checklist, ledger/state consistency; the main instance (`/dsh`) hot-upgraded in place from 1.6.0 to 1.8.0 (swapping the 1.8.0 package files and triggering profile HMR with a valid YAML comment: `engine-state.version=1.8.0`, `engineMounted:true`, `include:dsh-longscroll` active, no restart) |
| Other DSH versions (<0.3.0-rc.2 or later) | Not verified: `engines.dsh` pins `^0.3.0-rc.2`; after a DSH upgrade run `node scripts/sync-presets.mjs` and `npm run preflight` |
| Node.js | ✅ `>=20` (24.22.3 locally) |
| Profiles without `webServer` (e.g. headless) | ❌ Not active today: the host waits for the `webServer` injection; use a Web/Desktop profile |

## Install

From npm:

```sh
dsh plugin --profile web add dsh-longscroll
```

Or copy/link this directory into `<profile>/node_modules/dsh-longscroll` and add to the profile `cordis.patch.yml`:

```yaml
- insert:
    - id: dsh-longscroll
      name: dsh-longscroll
```

**Web preset takeover.** Each Web/Desktop Agent preset isolates its own `compaction` group, whose shipped summarizing backend (lower threshold) would otherwise compact with an LLM before the host engine fires. The bundle ships `presets/longscroll.patch.yml` (generated by `node scripts/sync-presets.mjs` from the installed `@deepseek-ai/dsh-web-app`): it restates the five shipped presets by Loader row id and swaps only their compaction backend for `dsh-longscroll/engine` (engine-only, `auto:false`). Bundle installs apply it automatically; for a manual install append it once to the profile `cordis.patch.yml`:

```sh
cat presets/longscroll.patch.yml >> <profile>/cordis.patch.yml
```

After a DSH upgrade run `node scripts/sync-presets.mjs` (verify with `--check`). Existing sessions keep their old preset revision; new sessions use the new backend.

All configuration keys are optional; defaults are production behaviour.

### Design choices and defaults

- **Keep the open turn**: `keepCurrentTurn` defaults to `true`; when the retained turn is too large to get below the threshold, the engine falls back to zero retention so in-flight work is not cut off.
- **Notes writes are bounded**: `maxNotesTokens` defaults to 4000; over-budget `ctx_notes write/append` and `new_context(notes)` are refused with merge guidance instead of being silently truncated.
- **Strict config keys**: unknown configuration keys throw by name instead of being silently ignored.
- **Slimming is opt-in**: `pruneToolResults` defaults to `false`, so the default model-visible window is unchanged; enable it per profile when you want fewer whole-window switches. It requires `auto: true` and the LongScroll engine owning compaction.
- **Preset takeover**: the five shipped presets' compaction backends are `dsh-longscroll/engine` (engine-only, `auto:false`); automatic rollover is driven by the host engine, and the preset's own `/compact` also performs a zero-model switch.
- **Paths**: state route `/dsh-longscroll/state`, settings route `/dsh-longscroll/settings`; notes, probes and the audit ledger live under `<dsh home>/dsh-longscroll/`; button class `.dls-btn`.
- **Extra surfaces**: `pinnedConstraints`, `requireNotes`, `rollovers.jsonl`, `ctx_history` cards / BM25 / filters / `limit` / time+provider, `new_context(notes)`, the HUD `hud` payload, and the threshold / forced-band / pressure-band / engine / window / pace / notes lines in `get_context_remaining`.
- **Commands and input**: `/longscroll` declares an `input` hint so DSH routes `status|why|stats|notes|help`; a client `commandUi` decoration keeps bare `/longscroll` and the cat/HUD rollover buttons single-Enter/single-click.
- **Upgrade isolation**: `lib/engine-isolated/` is the generated preset-engine copy exported as `./engine`; `check-engine` / preflight reject drift.

## Settings

Open **the account menu → Settings → LongScroll** in the sidebar. The page provides:

- **Switches**: `enabled`, `auto`, `keepCurrentTurn`, `autoContinue`, `continueOnTruncation`. Every title has a small “?” button; the plain-language explanation is folded by default and opens on click. Titles were also rewritten in everyday language (for example “Keep the current turn when rolling over”, “Auto-continue after a blank reply”, “Auto-continue a truncated reply”).
- **Rollover timing & counts**: `thresholdRatio` (slider + number, with a percentage beside it, e.g. 0.75 → 75%), `thresholdTokens` (fixed cap, 0 = off), `minAddedTokens`, `fallbackBufferTokens`, `maxConsecutiveRecoveries`, `maxTruncatedContinues` (same-turn continuation cap 0–5), `maxToolOutputTokens` (`ctx_notes` / `ctx_history` per-read cap). Their explanations are folded behind “?” too.
- **In-window tool-result slimming (1.8.0; card “旧的长输出自动精简” / Old large outputs auto-slimming)**: `pruneToolResults` (off by default), `pruneToolResultMinChars` (default 12000, ≥512), `pruneToolResultKeepRecent` (default 3, 0–20), with their explanations folded behind “?”. Applies only when `auto: true`, the LongScroll engine owns compaction, and usage reaches the automatic rollover trigger line; original content stays available by seq.
- **Handoff & notes**: `requireNotes`, `inlineNotes` (append current `ctx_notes` text to the new-window anchor), `pinnedConstraints` (up to 8 rules, ≤240 chars each, add/remove rows), `maxNotesTokens`, `notesDir`
- **Advanced (usually unchanged)**: `routeThresholds` (one exact `provider/model: ratio` per line), `providerThresholds` (one `provider: ratio` per line; empty means no overrides) and a read-only runtime summary (version / runtime state / rollover count / current rollover timing / rollover log file)
- **Actions**: “Save and apply” validates through DSH's official `configEditor`, writes the profile `cordis.patch.yml` and hot-reloads (the form refreshes automatically); “Reset to defaults” requires a second click and clears custom values; failures are shown at the top of the page with the concrete reason. Profiles without `configEditor` / plugin entry degrade to read-only with an explanation.
- **Still reachable when disabled**: turning off **Enable LongScroll** and saving stops tools, the command, automatic rollover, reminders, `new_context` and hides the composer button/HUD — but the Settings page stays available (it shows “backend: disabled” plus a notice) so you can turn it back on without editing YAML.

Editing the profile `cordis.patch.yml` directly remains equivalent.

## Usage

- `/longscroll` — archive the current window and open the next one immediately.
- `/longscroll status` / `why` / `stats` / `notes` / `help` — read-only diagnostics: current window/usage/band, why it has or has not rolled (with latest skip/refusal reasons), archive/zero-model statistics, notes summary + text, and usage. Bare `/longscroll` still rolls over on one Enter.
- Click the white-cat button in the composer — identical to `/longscroll`, preserving any unsent draft.
- HUD pill — beside the cat button; shows `used% · #window · notes-state`, and its popover explains the band/skip/refusal reasons, carries the in-window slimming readout, and offers **Roll over now**.
- Recover a pruned result — when slimming is on, old large tool results become structured summaries whose first line names the original seq; `ctx_history read seqs=[original seq]` restores it verbatim, and `ctx_history search "term" archivedOnly=true` still matches the shadowed original (the replacement stays live until a whole-window rollover).
- `get_context_remaining` — check remaining budget.
- Handoff content — new windows start with a Handoff readiness line and the four-section ledger (goal & constraints, attempts & dead ends, state & files, next step & open questions), including the latest user request, last assistant reply, recent failed tool results, constraints, pinned rules, mechanical facts and an explicit next-step cue when present.
- `ctx_notes write|append|read|search|list` — working notes that survive rollover.
- `ctx_history list|windows|read|search` — recall archived events verbatim; `list` adds a card per window; `search` uses BM25 ranking with `window` / `tool` / `file` / `errors` filters, `limit` (1..200) and `archivedOnly`, and always reports the full match total.
- `new_context` — ask for a fresh window at the next clean point; optional `notes` writes/replaces `ctx_notes` first in the same call.
- `ctx_notes` writes are bounded by `maxNotesTokens` (default 4000); over-budget writes are refused with merge guidance.
- Inspect `<dsh home>/dsh-longscroll/rollovers.jsonl` for the append-only per-rollover audit ledger.
- Inspect `<dsh home>/dsh-longscroll/engine-state.json` for runtime state.

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Master switch. |
| `auto` | `true` | Automatic rollover + reminders + `new_context`; `false` leaves only manual `/longscroll`. |
| `thresholdRatio` | `0.75` | Automatic rollover threshold (must sit below the official 0.8 engine). |
| `minAddedTokens` | `100000` | Anti-churn floor since the last switch; `0` disables. |
| `autoContinue` | `true` | Zero-output truncation recovery. |
| `continueOnTruncation` | `false` | Same-turn continuation after a partially written `max-tokens` turn (requires `auto: true`). |
| `maxTruncatedContinues` | `2` | Maximum same-turn continuation steers per turn, 0–5. |
| `maxConsecutiveRecoveries` | `2` | Consecutive recovery cap per session (1–5). |
| `providerThresholds` | `{ "kiro-vision": 0.75 }` | Per-provider ratio overrides. |
| `routeThresholds` | `{}` | Exact `provider/model` ratio overrides; higher precedence than provider and global thresholds. Keys must look like `provider/model`. |
| `thresholdTokens` | `0` | Optional absolute trigger cap; 0 disables, otherwise an integer ≥256; the trigger line takes the minimum with ratio × window and the usable wall minus buffer. |
| `fallbackBufferTokens` | `8192` | Grace band width. |
| `maxToolOutputTokens` | `8192` | Per-read token cap for `ctx_notes` / `ctx_history` (≥256); it is **not** a tool-output folding or truncation switch (the old README wording was wrong and was corrected in 1.6.0). |
| `notesDir` | `<dsh home>/dsh-longscroll/notes` | Notes directory. |
| `retainRatio` | auto `min(0.16, threshold/2)` | Validated by the base engine only; rollover does not retain a tail by ratio. |
| `requireNotes` | `false` | Notes gate: refuse `new_context` without `ctx_notes`, and delay automatic pressure rollover until the usable wall (still fires at the wall). |
| `inlineNotes` | `false` | Append current `ctx_notes` text (≤`maxNotesTokens`) to the handoff anchor; pointer-only when off. |
| `keepCurrentTurn` | `true` | Automatic pressure rollover keeps the whole open turn; if that cannot get below the threshold it falls back to the base zero-retention selection. |
| `pinnedConstraints` | `[]` | Pinned rules (max 8, ≤240 chars each) written into every anchor and sanitized. |
| `maxNotesTokens` | `4000` | Write cap (≥100) for `ctx_notes` / `new_context(notes)`; over-budget writes are refused with merge guidance. |
| `pruneToolResults` | `false` | In-window tool-result slimming switch (1.8.0, optional); requires `auto: true` and the LongScroll engine owning compaction. At the auto rollover trigger line it first slims old large tool results, then lets the engine re-measure; off by default. |
| `pruneToolResultMinChars` | `12000` | Minimum characters (integer ≥512) for one tool result to become a slimming candidate; smaller outputs are untouched. |
| `pruneToolResultKeepRecent` | `3` | Always keep the newest N tool results (0–20) untouched; `isError` results and already-slimmed results are never replaced either. |

## How it works

When context pressure rises, instead of asking a model for a summary, the plugin archives the whole previous window in the host's existing durable event stream, leaves an 8,192-token buffer so the model can write `ctx_notes`, and opens a clean window whose first message is a fixed handoff template pointing at `ctx_notes` and `ctx_history`. Zero model calls; the archive is fully recallable by seq.

The checkpoint carries a fixed marker, a deterministic `Handoff readiness` line (READY/PARTIAL/WEAK, score /7, notes/goal/request/reply/next-step/constraint/failure signals) and a four-section ledger — `Goal & constraints`, `Attempts & dead ends`, `State & files`, `Next step & open questions` — containing `Task:`, `Latest user request:`, `Last action:`, `Last assistant reply:`, constraints/pinned rules/mechanical facts, up to two recent failed tool results and an explicit next-step cue from the last reply when one exists (all hard-capped, sanitized, worst-case priced), plus an honest statement about whether notes exist and a staleness warning with a mechanical tool-activity tail when notes are older than the latest content.

The trigger line is `min(ratio × window, usable wall − buffer, thresholdTokens if > 0)`, with ratio resolved as `routeThresholds["provider/model"]` > `providerThresholds[provider]` > `thresholdRatio`. With `inlineNotes: true`, the current notes text is appended verbatim (bounded by `maxNotesTokens`) and priced into the worst-case probe. A partially written `max-tokens` turn can be continued in the same turn when `continueOnTruncation` is on: at `agent/turn-stopping` the watcher checks the latest finish reason, visible output, human-session origin, abort state, queue state and per-turn attempt/idle limits, then injects a `plugin:dsh-longscroll` continuation via `agent.steer()`.

### HUD, diagnostics, window cards and HMR isolation (1.7.0)

`GET /dsh-longscroll/state` now includes an optional `hud` view (budget, notes freshness, rollover ledger). The composer renders it as a pill next to the cat button; the popover is positioned above the composer card and offers a rollover action. The same view powers `/longscroll status|why|stats|notes|help`; all diagnostics are read-only. Because DSH only routes commands with arguments when the command declares an `input` hint, `/longscroll` declares one and the client registers a `commandUi` bare-command decoration so the no-argument path stays one Enter.

`ctx_history list` derives per-window cards on demand (latest real user ask, files, commands, last error, failed-tool count); `ctx_history search` ranks matches with local BM25 over the durable event stream and supports `window`, `tool`, `file` and `errors` filters without any new index files.

For upgrades, `lib/engine-isolated/` is a generated copy of the preset engine's local module closure (12 modules); `./engine` exports from that directory, so host modules (`lib/*.js`) and preset-engine modules are disjoint URLs. `npm run check-engine` and `tests/engine-isolation.test.mjs` enforce both sync and graph disjointness. Staging hot-reload from 1.7.0 to a 1.7.1 probe refreshed the host version and shared config defaults with `engineMounted: true`; the very first upgrade from a running 1.6.0 still recommends one restart because old preset instances hold old module references.

### In-window tool-result slimming (1.8.0, optional)

With `pruneToolResults: true` (default `false`), `auto: true`, and the LongScroll engine owning compaction, the host runs the slimming manager (`lib/prune.js`) in `agent/pre-step` before the engine measures. It inspects `tool/result` nodes on `session.surface.nodes`: the newest `pruneToolResultKeepRecent` results, every `isError` result, already-slimmed results and results below `pruneToolResultMinChars` characters are skipped. The remaining candidates prioritise older turns over the current turn, then larger outputs first within a group. Slimming runs only when usage reaches the automatic rollover trigger line (`min(ratio × window, usable wall − buffer, thresholdTokens)`), aims to bring estimated usage below `trigger − min(fallbackBufferTokens, trigger × 0.2)`, and then lets the engine re-measure; if usage is still above the line, the engine performs its normal whole-window rollover.

Each replacement follows DSH's real `compaction/prune` protocol: append the shadow-price event (`shadowedRange`, `shadowedSeqs`, `shadowedTokenCount`), then append a new `tool/result` with `surfaceOp: { op: 'replace', startSeq, endSeq }` and `sourceEventSeqs: [original seq]`. The original event stays in the durable stream, so `ctx_history read seqs=[original seq]` restores it verbatim; `ctx_history`'s `archivedSeqs()` also includes prune-shadowed seqs, so `archivedOnly=true` searches keep finding the original. The replacement text starts with `[longscroll] pruned tool output`, names the original seq and character count and gives `ctx_history read seqs=[N]`.

Summaries are deterministic and model-free:

- **JSON**: key list, priority keys (error/status/message/path/…), scalar values, array lengths and first-item preview.
- **Tables**: Markdown pipe / TSV / CSV, keeping the header, columns, row count, up to the first 5 rows and trailing rows, with an omitted-row count; `failed` rows join the priority failure-line set.
- **Logs / tests / builds**: error, failure and stack lines plus summary lines such as `Test Files`, `Tests`, `passed/failed`, `error TS`, `npm ERR!`, `PASS/FAIL`, then head/tail samples.
- **Code / file reads**: declaration/symbol skeleton (function/class/interface/type/const/let/var/def/struct/impl/import/export, including line-numbered read output) plus head/tail lines; plain text keeps error/failure lines and head/tail.
- Non-text blocks (for example images) are preserved in place. The recovery marker comes first. Error/failure lines are prioritised but bounded by the target character budget (30% of the original, 1200–8000 characters; no replacement when the target is not smaller than the original or the output is below the threshold); extreme error-line volumes are omitted with a count.

**Never-worse gate and fallback**: a replacement lands only if character count falls, `tokenMeter.estimateMessage` strictly falls, and at least 64 estimated tokens are saved; a target budget not smaller than the original makes the candidate skip. If appending the prune event or replacement throws, the manager logs a warning and stops the pass without throwing into the step. Slimming rewrites a model-visible prefix and can reduce prompt-cache hits — the reason it is off by default and called out in the Settings help.

### Truncation continuation and multi-agent coverage

The same-turn continuation path is separate from zero-output recovery. Zero-output `max-tokens` turns keep the “roll over first, then resume/continue” path; only partially written turns are steered. The guard checks the *latest attempt's* finish reason (the loop keeps a `max-tokens` turn reason sticky even after a later step completes, so the plugin does not steer again once the continuation finishes normally). Non-human sessions (subagent messages arrive with sources like `agent-message`), user aborts, queued input, zero-output turns and turns with another steer already in the inbox are skipped. With `continueOnTruncation` off (the default), truncated turns keep host behaviour and stop mid-text.

The host engine sees `agent/pre-step` for in-process subagent sessions; headless staging with a deliberately tiny test threshold showed both subagent sessions auto-rolling over (window numbers through #18, ledger `trigger: pressure` entries for each subagent session id). Agent Teams members are created via the subagent tools and take the same session route; a separate `team_task_*` run was not performed. The truncation watcher and zero-output watcher skip those sessions because their messages are not human-origin.

## Compatibility notes

- **Restart DSH once when upgrading 1.6.0 → 1.7.0**: a running 1.6.0 preset engine still references the old shared modules, so the first switch may need a full restart. Since 1.7.0 the host and preset-engine graphs are disjoint (`lib/engine-isolated/`); a live staging 1.7.0→1.7.1 probe hot-reloaded the host with refreshed version and shared defaults. Normal npm installs take effect on next start.
- **Upgrade to 1.8.0**: all three new keys are optional and `pruneToolResults` defaults to `false`, so default behaviour matches 1.7.0. An in-flight hot upgrade from 1.6.0 to 1.8.0 was verified in both isolated staging and the main instance (`/dsh`): replacing the plugin package files and triggering profile HMR with a valid `cordis.patch.yml` comment reloaded the host (`engine-state.version=1.8.0`, `engineMounted=true`) and, in staging, the browser Settings page (22 settings / 22 “?” buttons / 0 panels open). The main instance was not restarted; old preset-engine instances may still hold 1.6 modules, so a full restart when convenient is recommended to refresh the preset engine once. This does not affect the new Settings page, HUD, or host-side slimming/rollover.
- **`npm run check-engine` / preflight enforce isolated-copy sync**: after editing `lib/engine.js` or any of the 12 engine-closure modules, run `npm run sync-engine`; do not hand-edit `lib/engine-isolated/`.
- The `compaction` service is a single slot; this plugin takes it. On Web/Desktop each shipped preset's isolated compaction backend is replaced by the bundled preset patch (see Install); foreign summaries (if a takeover is missing) are recorded in `functioning.foreignCompactions`.
- The engine runs under `ctx.isolate('toolResultPruner')`; in-window slimming is owned by the host (`lib/prune.js`) and follows the `compaction/prune` event protocol directly instead of consulting a foreign pruner service.
- `scripts/patch-token-meter.mjs` offers an idempotent host-side fix for a token-meter replay throw; re-run after dsh upgrades if needed.
- Notes and probes live under `<dsh home>/dsh-longscroll/`; point `notesDir` elsewhere to reuse existing notes.

## Development

```sh
npm test   # node --test tests/*.test.mjs (215 tests / 26 files: engine bands, templates, Handoff 2.0, tools, host, constraints, facts, ledger, presets, stress, truncation continuation, command queueing/subcommands, client pure functions + HUD, settings, lifecycle, engine isolation, in-window tool-result slimming)
node scripts/sync-presets.mjs --check   # preset override matches the installed DSH web presets
node scripts/sync-engine-isolated.mjs --check  # isolated preset-engine copy matches lib sources
npm run typecheck                       # needs `npm install` (typescript); d.ts consumer smoke test, verified with TypeScript 5.9.3
npm run preflight                       # release self-check: tests + preset drift + engine isolation + npm pack dry-run + icon / README / third-party notice checks
```

End-to-end evidence: ① an isolated staging DSH_HOME (real provider, small thresholds, multi-step tool turns) confirmed zero-model `rollover-template` summaries, `keepCurrentTurn` keeping the open turn, and ledger/window numbering consistency across repeated rollovers; ② the main instance's fresh session ran DSH's own `/compact` and the preset's engine-only backend committed a zero-model summary (`provider:"rollover-template"`, `model:"none"`, 21 events / 12,474 tokens, anchor `[longscroll rollover] Context window #2 opened.`) with engine-state, `rollovers.jsonl` and the UI receipt matching; ③ **Settings → LongScroll** on the main instance was exercised end to end (form load, save & apply through `configEditor` with hot reload, reset to defaults, per-switch “What it does / What it affects” help, and disabling **Enable LongScroll** then reopening Settings to re-enable it; the composer button disappears while disabled and returns afterwards); ④ unit tests cover the 7-item reminder checklist with live budget numbers, `Latest user request` / `Last assistant reply` excerpts (clipping, non-user source filtering, sanitization) and worst-case template pricing; ⑤ 1.6.0 headless staging (real Agnes provider, staging-only `webServer` stub) verified truncated same-turn continuation: a 600-token-capped 1,200-character request cut the first part, `agent.steer()` finished it (`continuation.truncatedContinues=1`), and a normally completed next step did not steer again; ⑥ in the same staging run at an extreme 0.004 threshold, both `subagent` sessions were auto-rolled-over by the host engine (window numbers through #18); subagent messages use `agent-message` sources; a separate headless staging run enabled Agent Teams (through a staging-only test plugin): the Lead created a task with `team_task_create`, spawned `teammate-one` through `subagent`, and the board showed `owner: teammate-one`; that teammate Session was auto-rolled-over by the host engine (11 pressure rollovers in the ledger), with `agent-message` sources; ⑦ a cleanly started 1.6.0 staging Web profile was verified in a headless browser: the Settings page rendered 7 switches and all new fields (`continueOnTruncation`, `inlineNotes`, `maxTruncatedContinues`, `thresholdTokens`, `routeThresholds`), saving new values returned 200 and survived hot reload, and resetting returned 200 with defaults restored; README `screenshots/settings.png` is updated to the 1.6.0 panel (light theme, 1620×1400). Hot-upgrading the main instance from 1.5.0 to 1.6.0 at runtime hit an HMR mixed-module limitation (the shared `lib/config.js` stayed stale); it was rolled back to a working 1.5.0, and 1.6.0 needs a full DSH restart; ⑧ headless staging verified `inlineNotes`: after writing `ctx_notes` in a multi-turn session and triggering a rollover with a low threshold, the `compaction/summary` contained `ctx_notes (current working notes, included verbatim):` and the note text (marked STALE when a newer user message followed the notes, but still inlined); ⑨ staging Web verified busy queueing: sending `/longscroll` while a long task was running produced the “⏳ 已排队…” receipt in both the page and `command/done`, and the manual rollover ran after the turn became idle, with `trigger:"manual"` in `rollovers.jsonl` and `compaction/start/end` events logged.

1.8.0 staging evidence (2026-12-18, clean staging Web `/tmp/ls-home4`, real Chromium, provider `xiaomi-token-plan-cn / mimo-v2.6-flash`): one `read` tool call over a 78,913-byte probe file produced `tool/result seq 19` (52,481 chars), then `compaction/prune seq 21` shadowed it and a replacement `tool/result seq 22` (1,517 chars, `type: code · tool read`, first line naming original seq 19 and `ctx_history read seqs=[19]`) replaced it; the original event stayed intact and there was no `compaction/summary`. `engine-state.pruning` recorded `passes=1, resultsPruned=1, charsRemoved=50,964, tokensSavedEstimate=12,741, lastEntries(19→22)`. After slimming the engine re-measured 11,482 tokens, below the 17,826 trigger line; the HUD stayed `1% #1 无笔记` and no rollover happened. The HUD popover and `/longscroll status|stats` showed “window pruning: on · 1 tool result / 1 pass · ~12,741 tokens estimated saved”. A browser `POST /dsh-longscroll/settings {patch:{pruneToolResultKeepRecent:3}}` returned 200; after hot reload `GET` returned `keepRecent:3`, `pruneOn:true`, `version:"1.8.0"` and `pruning.enabled:true`. Updated/added real screenshots: `screenshots/button.png` (1588×276), `screenshots/settings.png` (1656×1608, v1.8.0, 22 settings with folded help), `screenshots/hud-popover.png` (1440×1100 with the pruning row) and `screenshots/prune-settings.png` (1152×732, old large-output auto-slimming card with the “?” help open). The staging run used `pruneToolResultKeepRecent=0` for the single-call probe, then saved it back to 3 through Settings. After the Settings readability pass, the same staging profile (real Chromium) rendered 22 settings with zero help panels open; all 22 “?” buttons opened their own plain-language panel and closed again with correct `aria-expanded` / `aria-controls`; changing `pruneToolResultKeepRecent` 3→4→3 through the real number input and Save button persisted across hot reload (`GET` returned 4, then 3; prune stayed on).

## License

MIT © 2026 paopaocat

Third-party license notices (BSD 3-Clause etc.) live in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
