#!/usr/bin/env node
/**
 * sync-presets.mjs — 从本机安装的 @deepseek-ai/dsh-web-app 生成
 * presets/longscroll.patch.yml：按 Loader 行 id 重述每个 shipped preset，只把
 * 其 compaction 组里的摘要式后端替换为 `dsh-longscroll/engine`（auto:false）。
 *
 * 用法：
 *   node scripts/sync-presets.mjs            生成/覆盖 presets/longscroll.patch.yml
 *   node scripts/sync-presets.mjs --check    只校验生成物与当前安装一致（不一致退出 1）
 *   DSH_WEB_APP_DIR=/path/to/dsh-web-app node scripts/sync-presets.mjs
 *
 * DSH 升级后请重新运行本脚本；若生成物与安装的 preset 插件集合不一致，不要
 * 直接安装（旧快照会钉住旧 preset 组合）。生成器只做文本级重写，保留 shipped
 * 文件里的注释与 !!js 表达式，不引入 YAML 解析依赖。
 */
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..')
const OUT_FILE = join(REPO, 'presets', 'longscroll.patch.yml')
const ENGINE_ROW_NAME = 'dsh-longscroll/engine'
const ENGINE_ROW_ID = 'dsh-longscroll-engine'
const CHECK = process.argv.includes('--check')

/** 找到已安装的 dsh-web-app 包目录（含 presets/*.patch.yml）。 */
export function locateWebAppDir() {
  const candidates = []
  if (process.env.DSH_WEB_APP_DIR)
    candidates.push(process.env.DSH_WEB_APP_DIR)
  const req = createRequire(import.meta.url)
  try {
    candidates.push(dirname(req.resolve('@deepseek-ai/dsh-web-app/package.json')))
  } catch { /* optional */ }
  try {
    // 从已解析到的宿主包位置推同级的 dsh-web-app（plugin 自身不必直接依赖它）。
    const compaction = req.resolve('@deepseek-ai/dsh-compaction-basic/package.json')
    candidates.push(join(dirname(compaction), '..', 'dsh-web-app'))
  } catch { /* optional */ }
  // 仓库开发态：node_modules/@deepseek-ai/dsh-web-app 可能是符号链接。
  candidates.push(join(REPO, 'node_modules', '@deepseek-ai', 'dsh-web-app'))
  for (const dir of candidates) {
    if (existsSync(join(dir, 'presets', 'standard.patch.yml')))
      return dir
  }
  throw new Error('sync-presets: cannot locate the installed @deepseek-ai/dsh-web-app package; set DSH_WEB_APP_DIR to its directory')
}

/**
 * 文本级把一个 shipped preset 补丁（`- insert:` 包裹的单条 preset 声明）
 * 重写成顶层覆盖行，并把 compaction 组里的摘要式后端换成我们的 engine-only 行。
 * @param {string} id - preset id
 * @param {string} source - shipped presets/<id>.patch.yml 原文
 * @returns {string} 去掉 insert 包装后的覆盖声明（末尾无多余空行）
 */
export function transformPreset(id, source) {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const wrapperIdx = lines.findIndex((line) => /^- insert:\s*$/.test(line))
  if (wrapperIdx === -1)
    throw new Error(`sync-presets: ${id}: shipped preset patch has no top-level "- insert:" wrapper — regenerate this script for the installed DSH`)
  const after = lines.slice(wrapperIdx + 1)
  const firstIdx = after.findIndex((line) => line.trim() !== '' && !line.trim().startsWith('#'))
  if (firstIdx === -1)
    throw new Error(`sync-presets: ${id}: shipped preset patch has no declaration row`)
  const first = /^(\s+)- id: preset-/.exec(after[firstIdx])
  if (!first)
    throw new Error(`sync-presets: ${id}: unexpected first row after insert: ${after[firstIdx]}`)
  const baseIndent = first[1].length
  const dedented = after.map((line) => {
    if (line.trim() === '')
      return ''
    const match = /^(\s*)/.exec(line)
    return match[1].length >= baseIndent ? line.slice(baseIndent) : line
  })
  // 定位 compaction-basic 行（只应出现一次）
  const basicIdx = dedented.findIndex((line) => /^(\s*)- id: compaction-basic\s*$/.test(line))
  if (basicIdx === -1)
    throw new Error(`sync-presets: ${id}: no "- id: compaction-basic" row found — preset layout changed; update sync-presets.mjs`)
  // shipped preset 用 createRequire(baseUrl) 定位 @deepseek-ai/dsh-agent-preset 的 skills 目录；
  // 一旦 preset 声明被搬到 profile / 插件包的补丁层，baseUrl 就不再落在能解析该包的位置。
  // 改成从 dsh 进程入口（realpath(process.argv[1])）解析，失败才回退 baseUrl——同一台机器、
  // 任何安装布局（npm 全局 / 桌面打包）都不用改快照里的绝对路径。
  const SKILLS_NEEDLE = "createRequire(baseUrl).resolve('@deepseek-ai/dsh-agent-preset/package.json')"
  const ROBUST_SKILLS_EXPR = "(() => { const m = process.getBuiltinModule('node:module'); const fs = process.getBuiltinModule('node:fs'); const p = process.getBuiltinModule('node:path'); let base = baseUrl; try { base = fs.realpathSync(process.argv[1]) } catch {} return p.join(p.dirname(m.createRequire(base).resolve('@deepseek-ai/dsh-agent-preset/package.json')), 'skills') })()"
  for (let i = 0; i < dedented.length; i += 1) {
    if (!dedented[i].includes(SKILLS_NEEDLE))
      continue
    dedented[i] = dedented[i].replace(/process\.getBuiltinModule\('node:path'\)\.join\(.*resolve\('@deepseek-ai\/dsh-agent-preset\/package\.json'\)\), 'skills'\)/, ROBUST_SKILLS_EXPR)
    if (dedented[i].includes(SKILLS_NEEDLE))
      throw new Error(`sync-presets: ${id}: could not rewrite the baseUrl-based skills path expression (line ${i})`)
  }
  const rowMatch = /^(\s*)- id: compaction-basic\s*$/.exec(dedented[basicIdx])
  const rowIndent = rowMatch[1]
  const nameIdx = dedented.findIndex((line, index) => index > basicIdx && new RegExp(`^${rowIndent}\\s+name:\\s*['"]?@deepseek-ai/dsh-compaction-basic['"]?\\s*$`).test(line))
  if (nameIdx === -1)
    throw new Error(`sync-presets: ${id}: compaction-basic row has no expected name line — preset layout changed`)
  const nameMatch = /^(\s*)name:.*$/.exec(dedented[nameIdx])
  const nameIndent = nameMatch[1]
  dedented[basicIdx] = `${rowIndent}- id: ${ENGINE_ROW_ID}`
  dedented[nameIdx] = `${nameIndent}name: '${ENGINE_ROW_NAME}'`
  dedented.splice(nameIdx + 1, 0, `${nameIndent}config:`, `${nameIndent}  auto: false`)
  // 确认其他 preset 文件不会重复插入：compaction-basic 只允许一个。
  const remaining = dedented.filter((line) => /^\s*- id: compaction-basic\s*$/.test(line))
  if (remaining.length > 0)
    throw new Error(`sync-presets: ${id}: more than one compaction-basic row remains after rewrite`)
  if (!dedented.some((line) => new RegExp(`^\\s*- id: ${ENGINE_ROW_ID}\\s*$`).test(line)))
    throw new Error(`sync-presets: ${id}: engine row was not inserted`)
  let out = dedented.join('\n').replace(/\n+$/, '')
  // 覆盖声明的第一行必须是 preset 行 id：确认原来的 name 字段仍存在。
  if (!/^- id: preset-/.test(out))
    out = out.replace(/^\s+/, '')
  return out
}

/** 生成完整补丁文本（标准在首位，其余按字母序）。 */
export function generatePresetPatch(webAppDir) {
  const presetsDir = join(webAppDir, 'presets')
  const ids = readdirSync(presetsDir)
    .filter((name) => name.endsWith('.patch.yml'))
    .map((name) => name.slice(0, -'.patch.yml'.length))
  if (!ids.includes('standard'))
    throw new Error('sync-presets: installed dsh-web-app has no standard preset — unsupported DSH layout')
  ids.sort((a, b) => (a === 'standard' ? -1 : b === 'standard' ? 1 : a.localeCompare(b)))
  const pkg = JSON.parse(readFileSync(join(webAppDir, 'package.json'), 'utf8'))
  const header = [
    '# 长卷 LongScroll — web preset 压缩后端接管（GENERATED by scripts/sync-presets.mjs; do not edit by hand）',
    '#',
    '# Why: every Agent preset isolates its own `compaction` service, so a host-level row',
    '# cannot reach those sessions and the shipped summarizing backend would compact with',
    '# an LLM before the host engine fires. Per DSH\'s supported preset override mechanism,',
    '# this file restates each shipped preset by its Loader row id and replaces only the',
    '# compaction group backend with `dsh-longscroll/engine` (engine-only, auto:false).',
    '# The host dsh-longscroll instance stays the single auto pressure/overflow driver.',
    '#',
    `# Generated from @deepseek-ai/dsh-web-app@${pkg.version} presets: ${ids.join(', ')}`,
    '# Regenerate after a DSH upgrade: node scripts/sync-presets.mjs   (verify: --check)',
    '',
  ].join('\n')
  const blocks = ids.map((id) => {
    const source = readFileSync(join(presetsDir, `${id}.patch.yml`), 'utf8')
    return transformPreset(id, source)
  })
  return { text: `${header}${blocks.join('\n\n')}\n`, ids }
}

function main() {
  const webAppDir = locateWebAppDir()
  const { text, ids } = generatePresetPatch(webAppDir)
  if (CHECK) {
    const existing = existsSync(OUT_FILE) ? readFileSync(OUT_FILE, 'utf8') : ''
    if (existing !== text) {
      console.error(`sync-presets: ${OUT_FILE} is out of date with the installed dsh-web-app presets (${ids.join(', ')}). Run: node scripts/sync-presets.mjs`)
      process.exit(1)
    }
    console.log(`sync-presets: up to date — ${ids.length} presets (${ids.join(', ')}), built from ${webAppDir}`)
    return
  }
  mkdirSync(dirname(OUT_FILE), { recursive: true })
  writeFileSync(OUT_FILE, text, 'utf8')
  console.log(`sync-presets: wrote ${OUT_FILE} — ${ids.length} presets (${ids.join(', ')}) from ${webAppDir} (${text.length} chars)`)
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main()
