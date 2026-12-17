# LongScroll

![LongScroll](assets/banner.png)

**LongScroll · `dsh-longscroll`** — zero-model-call context window management for DeepSeek Harness: switch to a fresh window before the provider wall, archive the old one verbatim, and let the model resume from notes instead of a degraded summary.**

![Rollover button in the composer](screenshots/button.png)

![LongScroll Settings (Settings → LongScroll)](screenshots/settings.png)

[中文](README.md)

## What you get

- **Zero-model-call rollover** — a mechanical window switch, no summarization call, no hallucination, no latency.
- **100% lossless archive** — the previous window stays untouched in the host's durable event stream; nothing is summarized away.
- **Handoff anchor with concrete content** — the first message of the new window is more than a “window switched” notice: it carries `Task:`, `Latest user request:` (excerpt of the latest real user message), `Last action:`, and `Last assistant reply:` (excerpt of the last assistant text), mechanically clipped and sanitized, alongside user constraints, pinned rules, and mechanical facts (files touched / commands run / last tool error). Even without `ctx_notes` the next window sees what was just happening.
- **Notes freshness gate** — if `ctx_notes` predate the latest work in the window, the anchor downgrades to ⚠️ STALE plus a mechanical activity tail instead of vouching for stale state.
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
- **Visual Settings (since 1.5.0)** — **Settings → LongScroll** lets you edit all common configuration in one place (switches, threshold slider, exact route overrides, pinned-rule list, notes limits and directory). Each of the seven switches shows two lines of help — **What it does** and **What it affects** (when it applies, what stops when disabled, what the trade-off is, how to recover). Save goes through DSH's official `configEditor`, writes the profile `cordis.patch.yml` and hot-reloads; includes reset-to-defaults, a read-only runtime summary (version / compaction backend / rollover count / effective thresholds / audit ledger path) and clear error messages.
- **Types and release self-check** — TypeScript declarations (`types/*.d.ts`, `npm run typecheck`) and `npm run preflight` (tests, preset drift, `npm pack` dry-run, icon / README / brand checks).

## Requirements

- DeepSeek Harness `0.3.0-rc.2` (`engines.dsh: ^0.3.0-rc.2`).
- Node.js `>=20` (`engines.node`; verified on Node 24.22.3).
- Web/Desktop profile: the plugin injects `webServer` (it registers the button state route and the settings page). On DSH 0.3.0-rc.2 a headless profile has no `webServer`, so the plugin stays `pending (waiting for service: webServer)` and does not activate; the missing-service handling inside the plugin is only defensive.
- Host services: `tokenMeter`, `llm`, `sessions`, `sessionProjections`, `agents`, `tools`, `commands`.

### Compatibility

| Platform / version | Status |
|---|---|
| DSH 0.3.0-rc.2 + Web profile | ✅ Verified (1.6.0 development): isolated staging exercised truncated same-turn continuation for real (600-token cap → steer → completed text, `truncatedContinues: 1`) and automatic rollover of subagent sessions (windows through #18); 1.5.0 verified automatic rollover, `keepCurrentTurn`, manual button, preset `/compact`, Settings save/reset/disable-re-enable, per-switch purpose/impact help, concrete handoff content and reminder checklist, ledger/state consistency |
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
- **Preset takeover**: the five shipped presets' compaction backends are `dsh-longscroll/engine` (engine-only, `auto:false`); automatic rollover is driven by the host engine, and the preset's own `/compact` also performs a zero-model switch.
- **Paths**: state route `/dsh-longscroll/state`, settings route `/dsh-longscroll/settings`; notes, probes and the audit ledger live under `<dsh home>/dsh-longscroll/`; button class `.dls-btn`.
- **Extra surfaces**: `pinnedConstraints`, `requireNotes`, `rollovers.jsonl`, `ctx_history` `windows` / `limit` / time+provider, `new_context(notes)`, and the threshold / forced-band / engine / window / pace / notes lines in `get_context_remaining`.

## Settings

Open **the account menu → Settings → LongScroll** in the sidebar. The page provides:

- **Switches**: `enabled`, `auto`, `keepCurrentTurn`, `autoContinue`, `continueOnTruncation` — each row directly shows **What it does** (purpose and when it applies) and **What it affects** (what stops or costs extra when disabled, and how to recover).
- **Thresholds & reminders**: `thresholdRatio` (slider + number), `thresholdTokens` (absolute cap, 0 = off), `minAddedTokens`, `fallbackBufferTokens`, `maxConsecutiveRecoveries`, `maxTruncatedContinues` (same-turn continuation cap 0–5), `maxToolOutputTokens` (`ctx_notes` / `ctx_history` per-read cap)
- **Handoff & notes**: `requireNotes`, `inlineNotes` (append current `ctx_notes` text to the new-window anchor), `pinnedConstraints` (up to 8 rules, ≤240 chars each, add/remove rows), `maxNotesTokens`, `notesDir`
- **Advanced**: `routeThresholds` (one exact `provider/model: ratio` per line), `providerThresholds` (one `provider: ratio` per line; empty means no overrides) and a read-only runtime summary (version / compaction backend / rollover count / effective thresholds / audit ledger path)
- **Actions**: “Save and apply” validates through DSH's official `configEditor`, writes the profile `cordis.patch.yml` and hot-reloads (the form refreshes automatically); “Reset to defaults” requires a second click and clears custom values; failures are shown at the top of the page with the concrete reason. Profiles without `configEditor` / plugin entry degrade to read-only with an explanation.
- **Still reachable when disabled**: turning off **Enable LongScroll** and saving stops tools, the command, automatic rollover, reminders, `new_context` and hides the composer button — but the Settings page stays available (it shows “backend: disabled” plus a notice) so you can turn it back on without editing YAML.

Editing the profile `cordis.patch.yml` directly remains equivalent.

## Usage

- `/longscroll` — archive the current window and open the next one immediately.
- Click the white-cat button in the composer — identical to `/longscroll`, preserving any unsent draft.
- `get_context_remaining` — check remaining budget.
- Handoff content — new windows start with the latest user request and last assistant reply excerpts in addition to `ctx_notes` and the lossless archive.
- `ctx_notes write|append|read|search|list` — working notes that survive rollover.
- `ctx_history list|windows|read|search` — recall archived events verbatim; `search` takes `limit` (1..200) and `archivedOnly`, and always reports the full match total.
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

## How it works

When context pressure rises, instead of asking a model for a summary, the plugin archives the whole previous window in the host's existing durable event stream, leaves an 8,192-token buffer so the model can write `ctx_notes`, and opens a clean window whose first message is a fixed handoff template pointing at `ctx_notes` and `ctx_history`. Zero model calls; the archive is fully recallable by seq.

The checkpoint carries a fixed marker, concrete orientation lines — `Task:`, `Latest user request:`, `Last action:`, and `Last assistant reply:` (hard-capped, skipping non-user sources, sanitized, worst-case priced) — plus constraints/pinned rules/mechanical facts, an honest statement about whether notes exist, and a staleness warning with a mechanical tool-activity tail when notes are older than the latest content.

The trigger line is `min(ratio × window, usable wall − buffer, thresholdTokens if > 0)`, with ratio resolved as `routeThresholds["provider/model"]` > `providerThresholds[provider]` > `thresholdRatio`. With `inlineNotes: true`, the current notes text is appended verbatim (bounded by `maxNotesTokens`) and priced into the worst-case probe. A partially written `max-tokens` turn can be continued in the same turn when `continueOnTruncation` is on: at `agent/turn-stopping` the watcher checks the latest finish reason, visible output, human-session origin, abort state, queue state and per-turn attempt/idle limits, then injects a `plugin:dsh-longscroll` continuation via `agent.steer()`.

### Truncation continuation and multi-agent coverage

The same-turn continuation path is separate from zero-output recovery. Zero-output `max-tokens` turns keep the “roll over first, then resume/continue” path; only partially written turns are steered. The guard checks the *latest attempt's* finish reason (the loop keeps a `max-tokens` turn reason sticky even after a later step completes, so the plugin does not steer again once the continuation finishes normally). Non-human sessions (subagent messages arrive with sources like `agent-message`), user aborts, queued input, zero-output turns and turns with another steer already in the inbox are skipped. With `continueOnTruncation` off (the default), truncated turns keep host behaviour and stop mid-text.

The host engine sees `agent/pre-step` for in-process subagent sessions; headless staging with a deliberately tiny test threshold showed both subagent sessions auto-rolling over (window numbers through #18, ledger `trigger: pressure` entries for each subagent session id). Agent Teams members are created via the subagent tools and take the same session route; a separate `team_task_*` run was not performed. The truncation watcher and zero-output watcher skip those sessions because their messages are not human-origin.

## Compatibility notes

- **Restart DSH after upgrading 1.5.0 → 1.6.0**: live hot reload/file replacement only refreshed part of the module graph in testing; the preset-engine-shared `lib/config.js` stayed at the old version, so saves with new keys were rejected by the old validator. A fresh start/restart loads 1.6.0 correctly (verified in clean staging and headless runs). Restart DSH once after upgrading.
- The `compaction` service is a single slot; this plugin takes it. On Web/Desktop each shipped preset's isolated compaction backend is replaced by the bundled preset patch (see Install); foreign summaries (if a takeover is missing) are recorded in `functioning.foreignCompactions`.
- The engine runs under `ctx.isolate('toolResultPruner')`.
- `scripts/patch-token-meter.mjs` offers an idempotent host-side fix for a token-meter replay throw; re-run after dsh upgrades if needed.
- Notes and probes live under `<dsh home>/dsh-longscroll/`; point `notesDir` elsewhere to reuse existing notes.

## Development

```sh
npm test   # node --test tests/*.test.mjs (182 tests / 22 files: engine bands, templates, tools, host, constraints, facts, ledger, presets, stress, truncation continuation, command queueing, client pure functions, settings, lifecycle)
node scripts/sync-presets.mjs --check   # preset override matches the installed DSH web presets
npm run typecheck                       # needs `npm install` (typescript); d.ts consumer smoke test, verified with TypeScript 5.9.3
npm run preflight                       # release self-check: tests + preset drift + npm pack dry-run + icon / README / third-party notice checks
```

End-to-end evidence: ① an isolated staging DSH_HOME (real provider, small thresholds, multi-step tool turns) confirmed zero-model `rollover-template` summaries, `keepCurrentTurn` keeping the open turn, and ledger/window numbering consistency across repeated rollovers; ② the main instance's fresh session ran DSH's own `/compact` and the preset's engine-only backend committed a zero-model summary (`provider:"rollover-template"`, `model:"none"`, 21 events / 12,474 tokens, anchor `[longscroll rollover] Context window #2 opened.`) with engine-state, `rollovers.jsonl` and the UI receipt matching; ③ **Settings → LongScroll** on the main instance was exercised end to end (form load, save & apply through `configEditor` with hot reload, reset to defaults, per-switch “What it does / What it affects” help, and disabling **Enable LongScroll** then reopening Settings to re-enable it; the composer button disappears while disabled and returns afterwards); ④ unit tests cover the 7-item reminder checklist with live budget numbers, `Latest user request` / `Last assistant reply` excerpts (clipping, non-user source filtering, sanitization) and worst-case template pricing; ⑤ 1.6.0 headless staging (real Agnes provider, staging-only `webServer` stub) verified truncated same-turn continuation: a 600-token-capped 1,200-character request cut the first part, `agent.steer()` finished it (`continuation.truncatedContinues=1`), and a normally completed next step did not steer again; ⑥ in the same staging run at an extreme 0.004 threshold, both `subagent` sessions were auto-rolled-over by the host engine (window numbers through #18); subagent messages use `agent-message` sources; a separate headless staging run enabled Agent Teams (through a staging-only test plugin): the Lead created a task with `team_task_create`, spawned `teammate-one` through `subagent`, and the board showed `owner: teammate-one`; that teammate Session was auto-rolled-over by the host engine (11 pressure rollovers in the ledger), with `agent-message` sources; ⑦ a cleanly started 1.6.0 staging Web profile was verified in a headless browser: the Settings page rendered 7 switches and all new fields (`continueOnTruncation`, `inlineNotes`, `maxTruncatedContinues`, `thresholdTokens`, `routeThresholds`), saving new values returned 200 and survived hot reload, and resetting returned 200 with defaults restored; README `screenshots/settings.png` is updated to the 1.6.0 panel (light theme, 1620×1400). Hot-upgrading the main instance from 1.5.0 to 1.6.0 at runtime hit an HMR mixed-module limitation (the shared `lib/config.js` stayed stale); it was rolled back to a working 1.5.0, and 1.6.0 needs a full DSH restart; ⑧ headless staging verified `inlineNotes`: after writing `ctx_notes` in a multi-turn session and triggering a rollover with a low threshold, the `compaction/summary` contained `ctx_notes (current working notes, included verbatim):` and the note text (marked STALE when a newer user message followed the notes, but still inlined); ⑨ staging Web verified busy queueing: sending `/longscroll` while a long task was running produced the “⏳ 已排队…” receipt in both the page and `command/done`, and the manual rollover ran after the turn became idle, with `trigger:"manual"` in `rollovers.jsonl` and `compaction/start/end` events logged.

## License

MIT © 2026 paopaocat

Third-party license notices (BSD 3-Clause etc.) live in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
