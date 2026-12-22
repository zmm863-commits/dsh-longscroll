// 类型声明的消费者冒烟测试（仅类型检查，不进入发布包）。
import { apply, inject, name } from 'dsh-longscroll'
import type { LongscrollConfig } from 'dsh-longscroll'
import { apply as applyEngine, inject as engineInject, name as engineName } from 'dsh-longscroll/engine'
import {
  COMMAND,
  COPY,
  SETTINGS_ROUTE,
  SETTINGS_HELP,
  buildSettingsPatch,
  buttonTitle,
  fetchWindowState,
  formatRatioPercent,
  isInert,
  readDraft,
  runRollover,
  settingsDraftFromConfig,
} from 'dsh-longscroll/client'
import type { LongscrollSettingHelp } from 'dsh-longscroll/client'

const config: LongscrollConfig = {
  enabled: true,
  auto: true,
  thresholdRatio: 0.75,
  minAddedTokens: 100000,
  fallbackBufferTokens: 8192,
  maxToolOutputTokens: 8192,
  notesDir: '/tmp/notes',
  providerThresholds: { 'kiro-vision': 0.75 },
  routeThresholds: { 'deepseek/deepseek-chat': 0.7 },
  thresholdTokens: 0,
  autoContinue: true,
  continueOnTruncation: false,
  maxTruncatedContinues: 2,
  maxConsecutiveRecoveries: 2,
  retainRatio: 0.1,
  requireNotes: false,
  inlineNotes: false,
  keepCurrentTurn: true,
  pinnedConstraints: ['不要改动配置文件'],
  maxNotesTokens: 4000,
  pruneStaged: true,
  crossSessionJournal: true,
  autoRecall: true,
  autoRecallTopK: 3,
  autoRecallMaxChars: 900,
  showCostEstimate: false,
  costCacheReadPerM: 0.04,
  costCacheMissPerM: 2,
  costOutputPerM: 8,
  degradationGuard: false,
  degradationTriggerRatio: 0.6,
  degradationMinTurns: 15,
  degradationUsageFloor: 0.5,
  retainRecentTokens: 0,
  windowTokens: { 'deepseek/deepseek-v4-pro': 272000, default: 200000 },
  pruneEntityAware: true,
  autoSkeletonNotes: false,
  contextTaxWarnPercent: 25,
}

// 未知键必须在类型层面被拒绝：与运行时 fail-loud 校验一致。
// @ts-expect-error 未知配置键
const bad: LongscrollConfig = { notAKey: true }

apply({ logger: { info: () => {}, warn: () => {}, error: () => {} } }, config)
applyEngine({}, { auto: false, keepCurrentTurn: false })

const title: string = buttonTitle({ ok: true, engineMounted: true, windowNo: 2, archivable: true })
const titleFromUnknown: string = buttonTitle(null)
const inert: boolean = isInert(false, { ok: true, engineMounted: false, slotHolder: 'x' })
const draft: string = readDraft({ input: { draft: 'abc' } })
const command: string = COMMAND
const copy: string = COPY.title
runRollover('draft', { setDraft: (_value: string) => {}, submit: () => {} })
const pending: Promise<{ ok?: boolean } | null> = fetchWindowState('session-1')

const settingsRoute: string = SETTINGS_ROUTE
const settingsDraft = settingsDraftFromConfig({ thresholdRatio: 0.75, keepCurrentTurn: true })
const settingsPatch: Record<string, unknown> = buildSettingsPatch(settingsDraft)
const ratioLabel: string = formatRatioPercent(0.75)
const helpEntry: LongscrollSettingHelp | undefined = SETTINGS_HELP.enabled
void [name, inject, engineName, engineInject, title, titleFromUnknown, inert, draft, command, copy, pending, bad, settingsRoute, settingsPatch, ratioLabel, helpEntry]
