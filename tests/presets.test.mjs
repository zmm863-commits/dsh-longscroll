import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { generatePresetPatch, locateWebAppDir, transformPreset } from '../scripts/sync-presets.mjs'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT_FILE = join(REPO, 'presets', 'longscroll.patch.yml')

const DEMO_SOURCE = `# demo shipped preset
- insert:
    - id: preset-demo
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: demo
        order: 7
        plugins:
          - id: persona
            name: '@deepseek-ai/dsh-persona'
          - id: compaction
            name: cordis:group
            group: true
            isolate:
              compaction: true
            config:
              - id: compaction-basic
                name: '@deepseek-ai/dsh-compaction-basic'
              - id: command-compact
                name: '@deepseek-ai/dsh-command-compact'
              - id: tool-result-pruner
                name: '@deepseek-ai/dsh-compaction-tool-result-pruner'
`

test('transformPreset strips the insert wrapper and swaps only the compaction backend', () => {
  const out = transformPreset('demo', DEMO_SOURCE)
  assert.ok(out.startsWith('- id: preset-demo\n'))
  assert.ok(/^  name: '@deepseek-ai\/dsh-agent-preset'$/m.test(out))
  assert.ok(/- id: dsh-longscroll-engine\n\s+name: 'dsh-longscroll\/engine'\n\s+config:\n\s+auto: false/.test(out))
  assert.ok(!out.includes('compaction-basic'))
  assert.ok(/- id: command-compact\n\s+name: '@deepseek-ai\/dsh-command-compact'/.test(out))
  assert.ok(out.includes("- id: tool-result-pruner"))
  assert.ok(out.includes('id: demo'))
  assert.ok(out.includes('order: 7'))
  assert.ok(!/^- insert:/m.test(out))
})

test('transformPreset is stable and idempotent on the rewrite itself', () => {
  const once = transformPreset('demo', DEMO_SOURCE)
  assert.equal(once, transformPreset('demo', DEMO_SOURCE))
  assert.equal((once.match(/dsh-longscroll-engine/g) ?? []).length, 1)
})

test('transformPreset refuses a changed upstream layout', () => {
  assert.throws(() =>
    transformPreset('broken', "- insert:\n    - id: preset-broken\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        plugins: []\n"),
  /no "- id: compaction-basic" row/)
  assert.throws(() => transformPreset('nowrap', 'id: something\n'), /no top-level "- insert:" wrapper/)
})

test('generated preset patch covers every shipped web preset and matches the repository file', () => {
  let webAppDir
  try {
    webAppDir = locateWebAppDir()
  } catch {
    return // no installed web-app bundle in this environment; generation logic already covered above
  }
  const { text, ids } = generatePresetPatch(webAppDir)
  assert.ok(ids.includes('standard'))
  assert.ok(ids.length >= 5)
  assert.equal((text.match(/- id: preset-/g) ?? []).length, ids.length)
  assert.equal((text.match(/name: 'dsh-longscroll\/engine'/g) ?? []).length, ids.length)
  assert.equal((text.match(/dsh-compaction-basic/g) ?? []).length, 0)
  assert.equal((text.match(/auto: false/g) ?? []).length, ids.length)
  assert.match(text, /Generated from @deepseek-ai\/dsh-web-app@/)
  // 仓库里提交的生成物必须与当前安装一致；DSH 升级后请运行 node scripts/sync-presets.mjs
  assert.equal(readFileSync(OUT_FILE, 'utf8'), text)
})
