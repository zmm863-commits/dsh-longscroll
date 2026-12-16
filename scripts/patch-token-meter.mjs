#!/usr/bin/env node
/**
 * 宿主补丁：让 token meter 容忍悬空的 step/start。
 *
 * 宿主 restore/remount 可能开启新 turn（计数复位），而持久流里仍留着没有配对
 * step/end 的 step/start。meter 的 fail-loud fold 会在该会话之后每一次
 * measure() 上抛错——永久弄坏 /longscroll、预算提醒与宿主压缩（实测：
 * "step/start at seq 2787 arrived before turn 3/step 1 ended"，4 个会话受影响）。
 *
 * 本补丁把 throw 换成 console.warn 自动收尾：那个注定悬空的 step 视为已结束
 * （等价于缺失的 step/end 早该做的事）；健康流永远碰不到这个分支，行为不变。
 *
 * 幂等：已打补丁的文件跳过。每个改动文件都先备份到 <file>.bak-<timestamp>，
 * 打完的副本若 `node --check` 失败则恢复备份。每次 dsh 升级后需重跑
 * （node_modules 会被替换）。仅当每个目标都处于已打补丁或已成功打补丁时才退出 0。
 * @module dsh-longscroll/scripts/patch-token-meter
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

function resolveDshDir() {
  if (process.env.DSH_INSTALL_DIR) return process.env.DSH_INSTALL_DIR
  if (process.env.DSH_MAIN_HOME) return process.env.DSH_MAIN_HOME
  const candidates = [
    join(process.env.HOME ?? '', '.local/lib/node_modules/@deepseek-ai/dsh'),
    join(process.env.HOME ?? '', '.npm-global/lib/node_modules/@deepseek-ai/dsh'),
    join(process.env.HOME ?? '', '.dsh/node_modules/@deepseek-ai/dsh'),
  ]
  for (const candidate of candidates) if (existsSync(candidate)) return candidate
  return candidates[0]
}

const DSH = resolveDshDir()
const METER = join(DSH, 'node_modules/@deepseek-ai/dsh-token-meter')
const TARGETS = [
  join(METER, 'lib/index.js'),
  join(METER, 'lib/types/index.js'),
  join(METER, 'lib/types/measurement-projection.js'),
]
const MARK = 'auto-healed dangling step/start'
const CORE = 'token meter: step/start at seq ${event.seq} arrived before turn ${state.stepStart.turn}/step ${state.stepStart.step} ended'
const ESCAPE = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const THROW_RE = new RegExp('throw new Error\\(`' + ESCAPE(CORE) + '`\\);', 'g')
const REPLACEMENT = 'console.warn(`token meter: ' + MARK + ' (turn ${state.stepStart.turn}/step ${state.stepStart.step} had no step/end) at new step/start seq ${event.seq}`);'

const ts = new Date().toISOString().replace(/[:.]/g, '-')
let failures = 0
let patchedFiles = 0
let presentFiles = 0
for (const file of TARGETS) {
  if (!existsSync(file)) continue
  presentFiles += 1
  const src = readFileSync(file, 'utf8')
  if (src.includes(MARK)) { console.log('SKIP already patched: ' + file); continue }
  const hits = [...src.matchAll(THROW_RE)]
  if (hits.length === 0) { console.log('SKIP no invariant site: ' + file); continue }
  if (hits.length !== 1) { console.error('FAIL expected exactly 1 invariant site in ' + file + ', found ' + hits.length); failures++; continue }
  copyFileSync(file, file + '.bak-' + ts)
  writeFileSync(file, src.replace(THROW_RE, () => REPLACEMENT))
  try {
    execFileSync(process.execPath, ['--check', file])
  } catch (error) {
    copyFileSync(file + '.bak-' + ts, file)
    console.error('FAIL syntax check failed, backup restored: ' + file + '\n' + String(error))
    failures++
    continue
  }
  patchedFiles += 1
  console.log('PATCHED (backup .bak-' + ts + '): ' + file)
}
if (presentFiles === 0) {
  console.error('FAIL token-meter package not found under ' + METER + ' — set DSH_INSTALL_DIR')
  failures++
}
process.exit(failures === 0 ? 0 : 1)
