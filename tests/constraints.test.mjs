import test from 'node:test'
import assert from 'node:assert/strict'
import { extractConstraints, MAX_CONSTRAINTS, MAX_CONSTRAINT_CHARS } from '../lib/constraints.js'
import { estimateStepPace } from '../lib/pace.js'
import { estimateTokens } from '../lib/config.js'

function userMessage(seq, text) {
  return { seq, type: 'user/message', data: { content: [{ type: 'text', text }] } }
}
function assistantMessage(seq, text) {
  return { seq, type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } }
}

test('extractConstraints picks directive lines and returns them old → new', () => {
  const events = [
    userMessage(1, '请记住：不要修改 package.json\n今天天气不错'),
    userMessage(2, '必须运行测试后再提交'),
    userMessage(3, '能不能帮我看看这个？\nAlways keep the API stable.'),
  ]
  const out = extractConstraints(events)
  assert.deepEqual(out.lines, ['请记住：不要修改 package.json', '必须运行测试后再提交', 'Always keep the API stable.'])
  assert.equal(out.scannedMessages, 3)
})

test('extractConstraints ignores non-user user/message sources (reminders, catalogs, checkpoints)', () => {
  const events = [
    { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '不要改 package.json' }] } },
    { seq: 2, type: 'user/message', data: { source: { kind: 'skill-catalog' }, content: [{ type: 'text', text: 'You must always follow the skill catalog' }] } },
    { seq: 3, type: 'user/message', data: { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'The current session always must use the workspace' }] } },
    { seq: 4, type: 'user/message', data: { source: { kind: 'compact-checkpoint' }, content: [{ type: 'text', text: 'must continue from this checkpoint' }] } },
  ]
  assert.deepEqual(extractConstraints(events).lines, ['不要改 package.json'])
})

test('extractConstraints keeps only the newest MAX_CONSTRAINTS and dedupes', () => {
  const events = [
    userMessage(1, '必须运行测试后再提交'),
    userMessage(2, '不要动 README'),
    userMessage(3, '不要动 README'),
    userMessage(4, '禁止强制推送'),
    userMessage(5, '务必更新 CHANGELOG'),
  ]
  const out = extractConstraints(events)
  assert.equal(out.lines.length, MAX_CONSTRAINTS)
  assert.deepEqual(out.lines, ['不要动 README', '禁止强制推送', '务必更新 CHANGELOG'])
  // The newest occurrence wins; the old duplicate is dropped, leaving the recent trio.
  const many = extractConstraints(events, { max: 10 })
  assert.deepEqual(many.lines, ['必须运行测试后再提交', '不要动 README', '禁止强制推送', '务必更新 CHANGELOG'])
})

test('extractConstraints clips long directive lines and skips questions/non-directives', () => {
  const long = `必须 ${'很长的说明'.repeat(40)}`
  const out = extractConstraints([userMessage(1, long), userMessage(2, 'never do that?'), userMessage(3, 'hello world')])
  assert.equal(out.lines.length, 1)
  assert.equal(out.lines[0].length, MAX_CONSTRAINT_CHARS)
  assert.ok(out.lines[0].endsWith('…'))
})

test('extractConstraints degrades safely on malformed events', () => {
  assert.deepEqual(extractConstraints(null), { lines: [], scannedMessages: 0 })
  assert.deepEqual(extractConstraints([null, { type: 'user/message' }, { type: 'user/message', data: { content: 'text' } }]).lines, [])
  assert.deepEqual(extractConstraints([userMessage(1, 'ok'), userMessage(2, '')]).lines, [])
})

test('estimateStepPace averages the last steps by event-text token estimate', () => {
  const events = [
    { type: 'system/message', data: {} },
    { type: 'step/start' },
    userMessage(1, 'aaaa'),
    assistantMessage(2, 'bbbb'),
    { type: 'step/end' },
    { type: 'step/start' },
    userMessage(3, 'cccccccc'),
    { type: 'step/end' },
  ]
  const pace = estimateStepPace(events)
  assert.equal(pace.steps, 2)
  assert.equal(pace.tokensPerStep, 2)
  assert.equal(estimateTokens('aaaa') + estimateTokens('bbbb'), 2)
})

test('estimateStepPace returns null without steps or with only empty steps', () => {
  assert.equal(estimateStepPace(null), null)
  assert.equal(estimateStepPace([]), null)
  assert.equal(estimateStepPace([userMessage(1, 'no step markers here')]), null)
  assert.equal(estimateStepPace([{ type: 'step/start' }, { type: 'step/end' }]), null)
})
