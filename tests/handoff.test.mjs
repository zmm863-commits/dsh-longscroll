import test from 'node:test'
import assert from 'node:assert/strict'
import {
  FAILURE_CHARS,
  HANDOFF_LEDGER_SECTIONS,
  NEXT_STEP_CHARS,
  computeHandoffReadiness,
  deriveNextStep,
  extractRecentFailures,
  readinessWorstCase,
  renderReadinessLine,
} from '../lib/handoff.js'

const errorResult = (text) => ({ type: 'tool/result', data: { message: { isError: true, content: [{ type: 'text', text }] } } })

test('extractRecentFailures keeps the newest bounded, unique first lines of failed tool results', () => {
  const events = [
    errorResult('first line\nsecond line'),
    errorResult('first line\nsecond line'),
    { type: 'tool/result', data: { message: { isError: false, content: [{ type: 'text', text: 'ok' }] } } },
    errorResult('   \nsecond failure'),
    errorResult('third failure'),
  ]
  assert.deepEqual(extractRecentFailures(events), ['second failure', 'third failure'])
  assert.deepEqual(extractRecentFailures(events, { max: 1 }), ['third failure'])
  assert.deepEqual(extractRecentFailures(null), [])
  assert.deepEqual(extractRecentFailures([{ type: 'tool/result', data: { message: { isError: true, content: 'not-an-array' } } }]), [])
  const long = extractRecentFailures([errorResult('x'.repeat(500))])
  assert.equal(long[0].length, FAILURE_CHARS)
  assert.ok(long[0].endsWith('…'))
})

test('deriveNextStep extracts explicit next-step wording only and clips it', () => {
  assert.equal(deriveNextStep('根因已定位；下一步：跑全量测试并验证 HMR。'), '下一步：跑全量测试并验证 HMR')
  assert.equal(deriveNextStep('Done. Next run npm test.'), 'Next run npm test')
  assert.equal(deriveNextStep('Then verify the staging panel.'), 'Then verify the staging panel')
  assert.equal(deriveNextStep('TODO: update the README'), 'TODO: update the README')
  assert.equal(deriveNextStep('所有修改已完成，测试也已通过。'), '')
  assert.equal(deriveNextStep(''), '')
  assert.equal(deriveNextStep(null), '')
  const clipped = deriveNextStep('next ' + '汉'.repeat(200))
  assert.equal(clipped.length, NEXT_STEP_CHARS)
  assert.ok(clipped.endsWith('…'))
})

test('computeHandoffReadiness scores notes freshness plus five mechanical signals', () => {
  const full = computeHandoffReadiness({
    notesPresent: true,
    notesStale: false,
    context: { task: 'T', userAsk: 'fix', lastReply: 'done; next: test' },
    constraints: ['必须跑测试'],
    failures: ['failed line'],
    factsText: 'files touched: a.js',
    nextStep: 'next: test',
  })
  assert.equal(full.level, 'READY')
  assert.equal(full.score, 7)
  assert.equal(full.max, 7)
  assert.equal(full.notes, 'fresh')
  assert.deepEqual(full.signals, { goal: true, latestRequest: true, lastReply: true, nextStep: true, facts: true })

  const stale = computeHandoffReadiness({
    notesPresent: true,
    notesStale: true,
    context: { task: 'T', userAsk: 'fix', lastReply: 'done' },
    constraints: [],
    failures: [],
    factsText: '',
    nextStep: '',
  })
  assert.equal(stale.level, 'PARTIAL')
  assert.equal(stale.score, 4)
  assert.equal(stale.notes, 'stale')

  const absent = computeHandoffReadiness({ notesPresent: false, context: { task: 'T' } })
  assert.equal(absent.level, 'WEAK')
  assert.equal(absent.notes, 'absent')

  const noNotesButRich = computeHandoffReadiness({
    notesPresent: false,
    context: { task: 'T', userAsk: 'fix', lastReply: 'done' },
    factsText: 'f',
    nextStep: 'next',
  })
  assert.equal(noNotesButRich.level, 'PARTIAL')
  assert.equal(noNotesButRich.score, 5)

  const count = computeHandoffReadiness({ notesPresent: true, context: {}, failures: [], failureCount: 3 })
  assert.equal(count.failures, 3)
  assert.equal(count.signals.facts, true)
})

test('readiness rendering and worst-case line stay explicit and bounded', () => {
  assert.deepEqual(HANDOFF_LEDGER_SECTIONS, ['Goal & constraints', 'Attempts & dead ends', 'State & files', 'Next step & open questions'])
  const line = renderReadinessLine(computeHandoffReadiness({
    notesPresent: true,
    notesStale: true,
    context: { task: 'T', userAsk: 'U', lastReply: 'R' },
    constraints: ['a', 'b'],
    failures: ['f1'],
    nextStep: 'N',
  }))
  assert.equal(line, 'Handoff readiness: PARTIAL 6/7 — notes=stale; goal=yes; latest-request=yes; last-reply=yes; next-step=yes; constraints=2; failures=1.')
  const worst = renderReadinessLine(readinessWorstCase())
  assert.equal(worst, 'Handoff readiness: PARTIAL 5/7 — notes=absent; goal=yes; latest-request=yes; last-reply=yes; next-step=yes; constraints=3; failures=2.')
  assert.equal(renderReadinessLine(undefined).startsWith('Handoff readiness: WEAK'), true)
})
