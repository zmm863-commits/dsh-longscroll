import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeDegeneration, normalizeDegeneration, DEGENERATION_THRESHOLDS } from '../lib/degeneration.js'

function msg(lines) {
  return { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: lines.join('\n') }] } } }
}

test('analyzeDegeneration flags repeated lines only when thresholds are met', () => {
  const unique = Array.from({ length: 12 }, (_, i) => msg(['第 ' + i + ' 行内容不同']))
  const calm = analyzeDegeneration(unique)
  assert.equal(calm.available, true)
  assert.equal(calm.level, 'none')
  assert.ok(calm.messagesScanned > 0)

  const repeated = Array.from({ length: 4 }, () => msg(['同一句反复出现', '另一句', '第三句']))
  const watch = analyzeDegeneration(repeated)
  assert.equal(watch.available, true)
  assert.ok(watch.level === 'watch' || watch.level === 'likely')
  assert.ok(watch.repeatedRatio > 0)
  assert.ok(watch.topLineCount >= DEGENERATION_THRESHOLDS.watchTopLine)
})

test('analyzeDegeneration reads reasoning blocks and degrades safely on bad input', () => {
  const event = { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: '反复推理\n反复推理\n反复推理\n反复推理\n反复推理\n反复推理\n反复推理\n反复推理' }] } } }
  const result = analyzeDegeneration([event])
  assert.equal(result.available, true)
  assert.ok(result.topLineCount >= 5)
  assert.equal(result.level, 'likely')
  const empty = analyzeDegeneration(null)
  assert.equal(empty.available, false)
  const noMessages = analyzeDegeneration([{ type: 'user/message', data: {} }])
  assert.equal(noMessages.available, false)
})

test('normalizeDegeneration strips unknown fields and clamps counts', () => {
  const view = normalizeDegeneration({ available: true, level: 'likely', messagesScanned: 3.7, topLineCount: -2, top3Ratio: 0.5, text: 'secret' })
  assert.equal(view.available, true)
  assert.equal(view.level, 'likely')
  assert.equal(view.messagesScanned, 4)
  assert.equal(view.topLineCount, 0)
  assert.equal(view.top3Ratio, 0.5)
  assert.equal('text' in view, false)
  assert.equal(normalizeDegeneration(null).available, false)
})
