import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { ENGINE_MODULES } from '../scripts/sync-engine-isolated.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** 收集从入口出发、经相对 import 可达的本地模块（绝对路径集合）。 */
function localGraph(entry) {
  const seen = new Set()
  const stack = [resolve(ROOT, entry)]
  while (stack.length > 0) {
    const file = stack.pop()
    if (seen.has(file))
      continue
    seen.add(file)
    const source = readFileSync(file, 'utf8')
    const re = /(?:from|import)\s*['"](\.[^'"]+)['"]/g
    let match
    while ((match = re.exec(source)) !== null) {
      const target = resolve(dirname(file), match[1])
      assert.ok(existsSync(target), `${file} imports missing module ${match[1]}`)
      stack.push(target)
    }
  }
  return seen
}

test('host and preset-engine module graphs are disjoint (future HMR upgrades stay reloadable)', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.exports['./engine'].default, './lib/engine-isolated/engine.js')
  assert.ok(pkg.files.includes('lib'), 'generated lib/engine-isolated must ship in the package')
  const host = localGraph('lib/index.js')
  const engine = localGraph('lib/engine-isolated/engine.js')
  const shared = [...host].filter((file) => engine.has(file))
  assert.deepEqual(shared, [], 'host and preset-engine graphs must not share a local module URL')
  const hostLocal = [...host].filter((file) => file.startsWith(join(ROOT, 'lib')))
  const engineLocal = [...engine].filter((file) => file.startsWith(join(ROOT, 'lib')))
  assert.ok(hostLocal.length > 5)
  assert.ok(engineLocal.length >= ENGINE_MODULES.length)
  // Preset copy must never reach back out of its directory to host modules.
  for (const file of engineLocal) {
    assert.ok(file.startsWith(join(ROOT, 'lib', 'engine-isolated')), file + ' must live in lib/engine-isolated')
    const source = readFileSync(file, 'utf8')
    assert.equal(/(?:from|import)\s*['"]\.\.\//.test(source), false, `${file} must not import parent modules`)
  }
  // Every module in the copy is generated from a registered source and synced.
  for (const name of ENGINE_MODULES)
    assert.ok(existsSync(join(ROOT, 'lib', 'engine-isolated', name)), `missing generated ${name}`)
})

test('generated isolated engine copy is in sync with lib sources', () => {
  const result = spawnSync(process.execPath, ['scripts/sync-engine-isolated.mjs', '--check'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.ok(result.stdout.includes(`up to date (${ENGINE_MODULES.length} files)`))
})

test('isolated engine entry exposes the same contract as the canonical engine source', async () => {
  const isolated = await import('../lib/engine-isolated/engine.js')
  const canonical = await import('../lib/engine.js')
  assert.equal(isolated.name, canonical.name)
  assert.deepEqual(isolated.inject, canonical.inject)
  assert.equal(typeof isolated.apply, 'function')
  assert.equal(typeof isolated.Config, typeof canonical.Config)
})
