#!/usr/bin/env node
/**
 * 发布前自检（只读；不会发布、不会改动工作区）。
 *
 * 覆盖：包元数据/导出/类型/图标/README 图片与本地引用、CHANGELOG 与文档、
 * JS 语法、preset 生成物漂移、全量单测、npm pack 干跑包内容与体积，以及
 * 不可本地验证的发布手工步骤提醒。
 *
 * 用法：
 *   node scripts/preflight.mjs              # 全量
 *   node scripts/preflight.mjs --skip-tests # 跳过单测（调试时用）
 *   node scripts/preflight.mjs --json       # 机器可读输出
 * 退出码：0 = 无失败项（允许有警告）；1 = 有失败项。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = new Set(process.argv.slice(2))
const SKIP_TESTS = argv.has('--skip-tests')
const SKIP_PACK = argv.has('--skip-pack')
const JSON_OUT = argv.has('--json')

const checks = []
function add(id, title, status, detail) {
  checks.push({ id, title, status, detail })
}
function pass(id, title, detail) {
  add(id, title, 'pass', detail)
}
function fail(id, title, detail) {
  add(id, title, 'fail', detail)
}
function warn(id, title, detail) {
  add(id, title, 'warn', detail)
}
function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8')
}
function exists(rel) {
  return existsSync(join(ROOT, rel))
}
function pngDimensions(rel) {
  const buf = readFileSync(join(ROOT, rel))
  if (buf.length < 24 || buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a')
    return null
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: buf.length }
}
function makeCheckEnv() {
  const env = { ...process.env }
  delete env.DSH_HOME
  return env
}

let pkg
try {
  pkg = JSON.parse(read('package.json'))
} catch (error) {
  fail('package-meta', 'package.json 可解析', String(error))
  report()
  process.exit(1)
}

// ── 1. 包元数据 ───────────────────────────────────────────────────────────
{
  const problems = []
  if (pkg.name !== 'dsh-longscroll') problems.push(`name=${String(pkg.name)}`)
  if (!/^\d+\.\d+\.\d+$/.test(String(pkg.version))) problems.push(`version=${String(pkg.version)}`)
  if (pkg.license !== 'MIT') problems.push(`license=${String(pkg.license)}`)
  if (pkg.type !== 'module') problems.push(`type=${String(pkg.type)}`)
  if (!exists('LICENSE')) problems.push('缺少 LICENSE')
  if (!pkg.description || !pkg.description.includes('长卷')) problems.push('description 缺少中文品牌名')
  if (problems.length > 0) fail('package-meta', '包元数据', problems.join('；'))
  else pass('package-meta', '包元数据', `${pkg.name}@${pkg.version} · ${pkg.license} · ${pkg.type}`)
}

// ── 2. 导出 / 类型 / 必需文件 ──────────────────────────────────────────────
{
  const problems = []
  const missing = []
  const requiredFiles = [
    'lib/index.js',
    'lib/engine.js',
    'lib/engine-isolated/engine.js',
    'lib/client.js',
    'cordis.patch.yml',
    'presets/longscroll.patch.yml',
    'icon.png',
    'assets/banner.png',
    'assets/button-cat.png',
    'screenshots/button.png',
    'locale/zh.json',
    'locale/en.json',
    'README.md',
    'README.en.md',
    'CHANGELOG.md',
    'THIRD-PARTY-NOTICES.md',
    'types/index.d.ts',
    'types/engine.d.ts',
    'types/client.d.ts',
    'scripts/sync-presets.mjs',
    'scripts/sync-engine-isolated.mjs',
    'scripts/preflight.mjs',
  ]
  for (const file of requiredFiles) if (!exists(file)) missing.push(file)
  if (missing.length > 0) problems.push('缺少文件：' + missing.join(', '))

  if (!exists(pkg.main ?? '')) problems.push(`main 不存在：${String(pkg.main)}`)
  if (!pkg.types || !exists(pkg.types)) problems.push(`types 不存在：${String(pkg.types)}`)
  const exportsList = []
  for (const [key, value] of Object.entries(pkg.exports ?? {})) {
    const candidates = typeof value === 'string' ? [value] : Object.values(value ?? {})
    for (const target of candidates) {
      if (typeof target !== 'string') continue
      if (target.includes('*')) continue
      if (!exists(target)) problems.push(`exports["${key}"] 指向不存在：${target}`)
    }
    exportsList.push(key)
  }
  if (!exportsList.includes('.')) problems.push('exports 缺少 "."')
  if (!exportsList.includes('./engine')) problems.push('exports 缺少 "./engine"')
  if (!exportsList.includes('./client')) problems.push('exports 缺少 "./client"')
  if (!exportsList.includes('./icon')) problems.push('exports 缺少 "./icon"')

  const bundle = pkg.dsh?.bundle?.patch
  const patches = Array.isArray(bundle) ? bundle : (typeof bundle === 'string' ? [bundle] : [])
  if (patches.length === 0) problems.push('dsh.bundle.patch 缺失')
  for (const patch of patches) {
    if (!exists(patch)) problems.push(`bundle patch 不存在：${patch}`)
  }
  if (!patches.some((patch) => patch.endsWith('presets/longscroll.patch.yml')))
    problems.push('dsh.bundle.patch 未包含 presets/longscroll.patch.yml（preset 接管不会随包生效）')
  if (!Array.isArray(pkg.dsh?.client?.inject) || !pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-conversation'))
    problems.push('dsh.client.inject 缺少 @deepseek-ai/dsh-client-ui-conversation')
  if (!pkg.engines?.dsh) problems.push('engines.dsh 缺失')
  if (!pkg.files?.includes('types')) problems.push('files 未包含 types')
  if (!pkg.files?.includes('presets')) problems.push('files 未包含 presets')
  if (!pkg.files?.includes('scripts')) problems.push('files 未包含 scripts')
  if (!pkg.files?.includes('THIRD-PARTY-NOTICES.md')) problems.push('files 未包含 THIRD-PARTY-NOTICES.md（第三方许可声明必须随包发布）')
  if (pkg.files?.includes('docs')) problems.push('files 不应包含内部 docs/ 目录')
  if (pkg.repository?.type !== 'git' || !pkg.repository?.url) problems.push('repository 未配置')
  if (!pkg.homepage) problems.push('homepage 未配置')

  if (problems.length > 0) fail('package-layout', '导出 / 类型 / bundle 配置', problems.join('；'))
  else pass('package-layout', '导出 / 类型 / bundle 配置', `exports: ${exportsList.join(' ')} · ${requiredFiles.length} 个必需文件齐全`)
}

// ── 3. 图标与 banner ───────────────────────────────────────────────────────
{
  const problems = []
  const icon = pngDimensions('icon.png')
  if (!icon) problems.push('icon.png 不是可解析 PNG')
  else {
    if (icon.width !== 256 || icon.height !== 256) problems.push(`icon.png 应为 256×256，实际 ${icon.width}×${icon.height}`)
    if (icon.bytes > 262144) problems.push(`icon.png 超过 256 KiB（${icon.bytes} 字节）`)
  }
  const banner = pngDimensions('assets/banner.png')
  if (!banner) problems.push('assets/banner.png 不是可解析 PNG')
  else if (banner.bytes > 1_048_576) problems.push(`assets/banner.png 超过 1 MiB（${banner.bytes} 字节）`)
  if (exists('assets/banner.svg')) problems.push('旧资产 assets/banner.svg 仍存在')
  if (exists('assets/vortex.jpg')) problems.push('旧资产 assets/vortex.jpg 仍存在')
  if (!exists('assets/button-cat.png')) problems.push('缺少 assets/button-cat.png（换窗按钮白猫图）')
  else {
    const cat = pngDimensions('assets/button-cat.png')
    if (!cat) problems.push('assets/button-cat.png 不是可解析 PNG')
    else {
      if (cat.width !== 64 || cat.height !== 64) problems.push(`assets/button-cat.png 应为 64×64，实际 ${cat.width}×${cat.height}`)
      if (cat.bytes > 65536) problems.push(`assets/button-cat.png 超过 64 KiB（${cat.bytes} 字节）`)
    }
  }
  if (problems.length > 0) fail('brand-assets', '图标与 banner', problems.join('；'))
  else pass('brand-assets', '图标与 banner', `icon ${icon.width}×${icon.height} ${icon.bytes}B · banner ${banner.width}×${banner.height} ${banner.bytes}B · 按钮白猫 64×64`)
}

// ── 4. README 本地引用 / 旧表述 / locale ────────────────────────────────────
{
  const problems = []
  for (const readme of ['README.md', 'README.en.md']) {
    if (!exists(readme)) {
      problems.push(`缺少 ${readme}`)
      continue
    }
    const text = read(readme)
    if (!text.includes('assets/banner.png')) problems.push(`${readme} 未引用 assets/banner.png`)
    if (text.includes('banner.svg')) problems.push(`${readme} 仍引用已删除的 banner.svg`)
    if (/琥珀金涡流|amber-gold vortex|dls-vortex-spin/.test(text)) problems.push(`${readme} 仍描述旧的琥珀金涡流按钮`)
    const images = [...text.matchAll(/!\[[^\]]*\]\(<?([^)>\s]+)>?\)/g)].map((match) => match[1])
    for (const image of images) {
      if (/^https?:\/\//i.test(image) || image.startsWith('data:')) continue
      if (!exists(image)) problems.push(`${readme} 引用的图片不存在：${image}`)
    }
    const links = [...text.matchAll(/\]\(<?([^)>\s#]+)>?\)/g)].map((match) => match[1])
    for (const link of links) {
      if (/^https?:\/\/|^mailto:|^#/i.test(link)) continue
      if (link.includes('<') || link.includes('>') || link.startsWith('sk-ant')) continue
      if (!exists(link)) problems.push(`${readme} 链接的本地文件不存在：${link}`)
    }
  }
  for (const localeFile of ['locale/zh.json', 'locale/en.json']) {
    try {
      const locale = JSON.parse(read(localeFile))
      if (!locale || typeof locale !== 'object') problems.push(`${localeFile} 不是 JSON 对象`)
      else if (localeFile === 'locale/zh.json' && !JSON.stringify(locale).includes('长卷'))
        problems.push('locale/zh.json 缺少「长卷」品牌名')
    } catch (error) {
      problems.push(`${localeFile} 解析失败：${String(error)}`)
    }
  }
  if (problems.length > 0) fail('readme-links', 'README 引用与 locale', problems.join('；'))
  else pass('readme-links', 'README 引用与 locale', '中英 README 图片/本地链接均存在，banner.png 生效，locale 可解析')
}

// ── 4b. 对外品牌独立化与第三方许可声明 ────────────────────────────────────────
{
  const OLD_BRAND = ['dsh', ['s', 'm', 'a', 'r', 't'].join(''), 'compact'].join('-')
  const OLD_CMD = '/' + ['s', 'm', 'a', 'r', 't'].join('') + '-compact'
  const banned = [
    OLD_BRAND,
    OLD_CMD,
    '\u4e0a\u6e38',
    '\u539f\u63d2\u4ef6',
    '\u590d\u523b',
    '\u793e\u533a\u96c6\u5927\u6210',
    '\u5bf9\u6bd4\u62a5\u544a',
    'upstream',
    'docs/',
    'internal-docs/',
  ]
  const targets = ['README.md', 'README.en.md', 'CHANGELOG.md', 'package.json', 'locale/zh.json', 'locale/en.json']
  const hits = []
  for (const file of targets) {
    if (!exists(file)) continue
    const text = read(file)
    for (const term of banned) {
      if (text.includes(term)) hits.push(`${file} 含「${term}」`)
    }
  }
  const noticeProblems = []
  if (!exists('THIRD-PARTY-NOTICES.md')) noticeProblems.push('缺少 THIRD-PARTY-NOTICES.md')
  else {
    const notice = read('THIRD-PARTY-NOTICES.md')
    if (!notice.includes('BSD 3-Clause')) noticeProblems.push('第三方许可声明缺少 BSD 3-Clause 标识')
    if (!notice.includes('Redistribution and use in source and binary forms')) noticeProblems.push('第三方许可声明缺少 BSD 3-Clause 许可全文')
    if (!notice.includes('Copyright (c)')) noticeProblems.push('第三方许可声明缺少版权行')
    if (!notice.includes(['s', 'm', 'a', 'r', 't'].join(''))) noticeProblems.push('第三方许可声明未标明来源项目')
  }
  const problems = [...hits, ...noticeProblems]
  if (problems.length > 0) fail('brand', '对外品牌独立化与第三方许可声明', problems.join('；'))
  else pass('brand', '对外品牌独立化与第三方许可声明', '对外文件无旧品牌/旧命令/内部文档引用；THIRD-PARTY-NOTICES.md 含 BSD 3-Clause 许可全文')
}

// ── 5. CHANGELOG 与本周期文档（内部文档目录不随包/不进公开仓库） ──────────────
{
  const problems = []
  const changelog = exists('CHANGELOG.md') ? read('CHANGELOG.md') : ''
  if (!changelog.includes(`## ${pkg.version}`)) problems.push(`CHANGELOG 缺少 "## ${pkg.version}" 条目`)
  const internalDocsDir = process.env.LONGSCROLL_INTERNAL_DOCS || join(ROOT, 'internal-docs')
  let docs = []
  let docsAvailable = false
  try {
    docs = readdirSync(internalDocsDir)
    docsAvailable = true
  } catch { /* public clone: internal docs are intentionally absent */ }
  const cycleDocs = docs.filter((name) => name.startsWith(`开发周期-${pkg.version}-`) && name.endsWith('.md'))
  const releaseNotes = docs.filter((name) => name === `发布说明-${pkg.version}.md`)
  if (docsAvailable) {
    if (cycleDocs.length === 0) problems.push(`内部文档缺少 开发周期-${pkg.version}-*.md`)
    if (releaseNotes.length === 0) problems.push(`内部文档缺少 发布说明-${pkg.version}.md`)
  }
  if (problems.length > 0) fail('changelog-docs', 'CHANGELOG 与周期/发布文档', problems.join('；'))
  else if (!docsAvailable) warn('changelog-docs', 'CHANGELOG 与周期/发布文档', `CHANGELOG 含 ${pkg.version}；内部文档目录不可用（公开克隆跳过周期/发布文档检查）`)
  else pass('changelog-docs', 'CHANGELOG 与周期/发布文档', `CHANGELOG 含 ${pkg.version}；${cycleDocs[0]}；${releaseNotes[0]}`)
}

// ── 6. 类型声明基本形状 ─────────────────────────────────────────────────────
{
  const problems = []
  for (const [file, expected] of [
    ['types/index.d.ts', "name: 'dsh-longscroll'"],
    ['types/engine.d.ts', "name: 'dsh-longscroll-engine'"],
    ['types/client.d.ts', 'buttonTitle'],
  ]) {
    if (!exists(file)) {
      problems.push(`缺少 ${file}`)
      continue
    }
    const text = read(file)
    if (text.length < 100) problems.push(`${file} 过短`)
    if (!text.includes('export declare')) problems.push(`${file} 缺少 export declare`)
    if (!text.includes(expected)) problems.push(`${file} 缺少 ${expected}`)
  }
  if (problems.length > 0) fail('types-shape', '类型声明', problems.join('；'))
  else pass('types-shape', '类型声明', 'types/index.d.ts · engine.d.ts · client.d.ts 形状完整')
}

// ── 7. JS 语法检查 ──────────────────────────────────────────────────────────
{
  const files = []
  for (const dir of ['lib', 'scripts']) {
    try {
      for (const name of readdirSync(join(ROOT, dir))) {
        if (name.endsWith('.js') || name.endsWith('.mjs')) files.push(`${dir}/${name}`)
      }
    } catch { /* handled by existence checks elsewhere */ }
  }
  const failures = []
  for (const file of files.sort()) {
    const result = spawnSync(process.execPath, ['--check', file], { cwd: ROOT, encoding: 'utf8', env: makeCheckEnv() })
    if (result.status !== 0) failures.push(`${file}: ${(result.stderr || result.stdout || '').trim().split('\n')[0]}`)
  }
  if (failures.length > 0) fail('syntax', 'JS 语法检查', failures.join('；'))
  else pass('syntax', 'JS 语法检查', `${files.length} 个 lib/scripts 文件通过 node --check`)
}

// ── 8. preset 生成物漂移 ─────────────────────────────────────────────────────
{
  const result = spawnSync(process.execPath, ['scripts/sync-presets.mjs', '--check'], { cwd: ROOT, encoding: 'utf8', env: makeCheckEnv(), timeout: 30000 })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
  if (result.status !== 0) fail('presets', 'preset 生成物与当前 DSH 一致', output.slice(0, 500))
  else pass('presets', 'preset 生成物与当前 DSH 一致', output.split('\n')[0])
}

// ── 8b. preset 引擎隔离副本同步（HMR 修复的生成物）──────────────────────────
{
  const result = spawnSync(process.execPath, ['scripts/sync-engine-isolated.mjs', '--check'], { cwd: ROOT, encoding: 'utf8', env: makeCheckEnv(), timeout: 30000 })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
  if (result.status !== 0) fail('engine-isolation', 'preset 引擎隔离副本与 lib 源文件一致', output.slice(0, 500))
  else pass('engine-isolation', 'preset 引擎隔离副本与 lib 源文件一致', output.split('\n')[0])
}

// ── 9. 全量单测 ─────────────────────────────────────────────────────────────
if (SKIP_TESTS) {
  warn('tests', '全量单测', '已按 --skip-tests 跳过')
} else {
  let files = []
  try {
    files = readdirSync(join(ROOT, 'tests')).filter((name) => name.endsWith('.test.mjs')).sort().map((name) => join('tests', name))
  } catch { /* handled below */ }
  if (files.length === 0) {
    fail('tests', '全量单测', 'tests/ 下没有 *.test.mjs')
  } else {
    const result = spawnSync(process.execPath, ['--test', ...files], { cwd: ROOT, encoding: 'utf8', env: makeCheckEnv(), timeout: 180000 })
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
    const pick = (label) => {
      const match = new RegExp(`(?:ℹ|#) ${label} (\\d+)`).exec(output)
      return match ? Number(match[1]) : null
    }
    const total = pick('tests')
    const passed = pick('pass')
    const failed = pick('fail')
    if (result.status !== 0)
      fail('tests', '全量单测', `失败：${failed ?? '?'} / ${total ?? '?'}（${files.length} 个测试文件）`)
    else
      pass('tests', '全量单测', `${passed ?? total ?? '?'} 项通过 · ${files.length} 个测试文件`)
  }
}

// ── 10. npm pack 干跑：发布包内容与体积 ──────────────────────────────────────
if (SKIP_PACK) {
  warn('pack', 'npm pack 发布包', '已按 --skip-pack 跳过')
} else {
  const result = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: makeCheckEnv(),
    timeout: 90000,
  })
  if (result.error || result.status !== 0) {
    fail('pack', 'npm pack 发布包', (result.error?.message ?? `${result.stderr ?? result.stdout ?? ''}`).trim().slice(0, 400))
  } else {
    let info
    try {
      const stdout = result.stdout ?? ''
      const start = stdout.indexOf('[')
      info = JSON.parse(stdout.slice(start))[0]
    } catch (error) {
      info = null
      fail('pack', 'npm pack 发布包', `无法解析 npm pack --json 输出：${String(error)}`)
    }
    if (info) {
      const paths = new Set((info.files ?? []).map((entry) => entry.path))
      const required = [
        'package.json',
        'lib/index.js',
        'lib/engine.js',
        'lib/engine-isolated/engine.js',
        'lib/client.js',
        'cordis.patch.yml',
        'presets/longscroll.patch.yml',
        'icon.png',
        'assets/banner.png',
        'types/index.d.ts',
        'types/engine.d.ts',
        'types/client.d.ts',
        'README.md',
        'README.en.md',
        'CHANGELOG.md',
        'THIRD-PARTY-NOTICES.md',
        'LICENSE',
        'locale/zh.json',
        'locale/en.json',
        'scripts/sync-presets.mjs',
        'scripts/sync-engine-isolated.mjs',
        'scripts/preflight.mjs',
        'screenshots/button.png',
      ]
      const missing = required.filter((path) => !paths.has(path))
      const forbidden = [...paths].filter((path) =>
        path.startsWith('.git/') ||
        path.startsWith('node_modules/') ||
        path.startsWith('tests/') ||
        path.startsWith('docs/') ||
        path.startsWith('internal-docs/') ||
        path.endsWith('.env') ||
        path.endsWith('.test.mjs') ||
        path.endsWith('.tgz'))
      const problems = []
      if (info.version !== pkg.version) problems.push(`发布包版本 ${info.version} ≠ package.json ${pkg.version}`)
      if (missing.length > 0) problems.push('包内缺少：' + missing.join(', '))
      if (forbidden.length > 0) problems.push('包内出现不应发布的内容：' + forbidden.join(', '))
      const size = (info.size ?? 0) / 1024
      const unpacked = (info.unpackedSize ?? 0) / 1024
      const detail = `${info.entryCount ?? paths.size} 个文件 · packed ${size.toFixed(1)} KB · unpacked ${unpacked.toFixed(1)} KB`
      if (problems.length > 0) fail('pack', 'npm pack 发布包', `${problems.join('；')}（${detail}）`)
      else pass('pack', 'npm pack 发布包', detail)
    }
  }
}

// ── 11. 工作树状态（提醒） ────────────────────────────────────────────────────
{
  const result = spawnSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' })
  if (result.status !== 0) {
    warn('git', '工作树状态', '无法读取 git status（非 git 工作区？）')
  } else if ((result.stdout ?? '').trim() === '') {
    pass('git', '工作树状态', '工作树干净')
  } else {
    const count = (result.stdout ?? '').trim().split('\n').length
    warn('git', '工作树状态', `有 ${count} 项未提交改动——发布前先提交并打 v${pkg.version} tag`)
  }
}

// ── 12. 发布手工步骤提醒 ─────────────────────────────────────────────────────
{
  warn('publish-manual', '发布手工步骤（本地不可验证）', [
    `确认 npm 登录与包名可用；npm publish（产物 ${pkg.name}-${pkg.version}.tgz 由 pack 生成）`,
    '创建/推送 GitHub 与 Gitee 仓库（homepage/repository 与 internal-docs/发布说明 中的地址一致）',
    `创建 v${pkg.version} Release 标签并附更新说明与截图（发布物必须带 Release tag）`,
    `发布后在全新 profile 验证 dsh plugin --profile web add ${pkg.name}@${pkg.version}、按钮、/compact、/longscroll 与 engine-state`,
  ].join('；'))
}

// ── 输出 ─────────────────────────────────────────────────────────────────────
function report() {
  const totals = {
    pass: checks.filter((check) => check.status === 'pass').length,
    warn: checks.filter((check) => check.status === 'warn').length,
    fail: checks.filter((check) => check.status === 'fail').length,
  }
  if (JSON_OUT) {
    process.stdout.write(`${JSON.stringify({ ok: totals.fail === 0, package: `${pkg.name}@${pkg.version}`, checks, totals, at: new Date().toISOString() }, null, 2)}\n`)
    return
  }
  const icons = { pass: '✓', warn: '!', fail: '✖' }
  console.log(`长卷 LongScroll 发布前自检 · ${pkg.name}@${pkg.version}`)
  for (const check of checks) {
    console.log(`${icons[check.status]} ${check.title} — ${check.detail}`)
  }
  console.log(`\n结果：${totals.pass} 通过 · ${totals.warn} 警告 · ${totals.fail} 失败`)
}

report()
process.exit(checks.some((check) => check.status === 'fail') ? 1 : 0)
