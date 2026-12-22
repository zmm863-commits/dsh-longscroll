import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SKELETON_MAX_CHARS,
  buildAutoSkeletonNotes,
  skeletonWorstCaseText,
} from '../lib/skeleton.js'

test('buildAutoSkeletonNotes renders a clearly marked machine draft with bounded fields', () => {
  const built = buildAutoSkeletonNotes({
    task: '修复登录',
    userAsk: '请修一下登录失败的问题',
    facts: 'files touched: src/login.js; commands run: npm test',
    lastReply: '登录已修复，测试通过',
    failures: ['AssertionError: expected 200 got 500', 'second failure', 'third', 'fourth'],
    nextStep: '下一步：回归测试',
    constraints: ['不要改数据库'],
    pinned: ['提交前先跑测试'],
    recent: 'bash@10:00',
    notesState: 'absent',
  })
  assert.ok(built.text.startsWith('AUTO-SKELETON (machine draft — NOT ctx_notes and NOT verified'))
  assert.ok(built.text.includes('notes were absent'))
  assert.ok(built.text.includes('Goal & latest request: 修复登录 | 请修一下登录失败的问题'))
  assert.ok(built.text.includes('State & files:'))
  assert.ok(built.text.includes('Dead ends'))
  assert.ok(built.text.includes('Next step'))
  assert.ok(built.text.includes('Constraints: 不要改数据库 | pinned: 提交前先跑测试'))
  assert.ok(!built.text.includes('fourth'), 'failure list is capped at 3')
  assert.equal(built.notesState, 'absent')
  assert.ok(built.chars <= SKELETON_MAX_CHARS)
})

test('buildAutoSkeletonNotes degrades to empty without content and caps huge output', () => {
  assert.deepEqual(buildAutoSkeletonNotes({}), { text: '', chars: 0, notesState: 'unknown' })
  assert.equal(buildAutoSkeletonNotes(null).text, '')
  const huge = buildAutoSkeletonNotes({
    task: '汉'.repeat(5000),
    userAsk: '汉'.repeat(5000),
    facts: '汉'.repeat(5000),
    failures: ['汉'.repeat(5000), 'x', 'y'],
    nextStep: '汉'.repeat(5000),
  })
  assert.ok(huge.text.length <= SKELETON_MAX_CHARS)
  assert.ok(huge.text.startsWith('AUTO-SKELETON'))
  assert.ok(huge.text.endsWith('…'))
})

test('buildAutoSkeletonNotes redacts personal/secret shapes and ignores malformed fields', () => {
  const built = buildAutoSkeletonNotes({ userAsk: '联系 13800138000 或 test@example.com', failures: 'not-an-array', constraints: [null, 'ok rule'] })
  assert.ok(built.text.includes('【已脱敏:手机号】'))
  assert.ok(built.text.includes('【已脱敏:邮箱】'))
  assert.ok(!built.text.includes('13800138000'))
  assert.ok(built.text.includes('ok rule'))
})

test('skeletonWorstCaseText returns a bounded heavy filler', () => {
  assert.equal(skeletonWorstCaseText(0), '')
  assert.equal(skeletonWorstCaseText().length, SKELETON_MAX_CHARS)
  assert.equal(skeletonWorstCaseText(99999).length, SKELETON_MAX_CHARS)
})
