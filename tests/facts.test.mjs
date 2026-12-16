import test from 'node:test'
import assert from 'node:assert/strict'
import {
  FACT_MAX_COMMANDS,
  FACT_MAX_FILES,
  extractRecordedFacts,
  factsWorstCaseText,
  renderRecordedFacts,
} from '../lib/facts.js'

function toolCall(seq, args) {
  return { seq, type: 'tool/call', data: { name: 'tool', arguments: typeof args === 'string' ? args : JSON.stringify(args) } }
}
function toolResult(seq, text, isError = false) {
  return { seq, type: 'tool/result', data: { message: { role: 'tool', content: [{ type: 'text', text }], isError } } }
}

test('extractRecordedFacts gathers paths, command first lines, and the latest tool error', () => {
  const events = [
    toolCall(1, { file_path: '/repo/src/app.js' }),
    toolCall(2, { command: 'npm test\nrm -rf /tmp/should-not-appear' }),
    toolCall(3, { path: 'src/notes.md' }),
    toolCall(4, { cmd: 'git status' }),
    toolResult(5, 'Error: boom\nstack line', true),
    toolResult(6, 'all good', false),
    toolCall(7, { file_path: 'https://example.test/x/y' }),
    toolCall(8, { path: ['a/b.js', 'c/d.js'] }),
  ]
  const facts = extractRecordedFacts(events)
  assert.deepEqual(facts.files, ['/repo/src/app.js', 'src/notes.md', 'a/b.js', 'c/d.js'])
  assert.deepEqual(facts.commands, ['npm test', 'git status'])
  assert.equal(facts.lastError, 'Error: boom')
})

test('extractRecordedFacts keeps only the newest files and commands and dedupes paths', () => {
  const events = []
  for (let i = 0; i < 7; i += 1)
    events.push(toolCall(i + 1, { path: `/repo/file${i}.js` }))
  events.push(toolCall(20, { path: '/repo/file6.js' }))
  for (let i = 0; i < 5; i += 1)
    events.push(toolCall(30 + i, { command: `echo ${i}` }))
  const facts = extractRecordedFacts(events)
  assert.equal(facts.files.length, FACT_MAX_FILES)
  assert.deepEqual(facts.files, ['/repo/file3.js', '/repo/file4.js', '/repo/file5.js', '/repo/file6.js'])
  assert.equal(facts.commands.length, FACT_MAX_COMMANDS)
  assert.deepEqual(facts.commands, ['echo 2', 'echo 3', 'echo 4'])
})

test('extractRecordedFacts degrades safely on malformed events and payloads', () => {
  assert.deepEqual(extractRecordedFacts(null), { files: [], commands: [], lastError: '' })
  assert.deepEqual(extractRecordedFacts('nope'), { files: [], commands: [], lastError: '' })
  assert.deepEqual(extractRecordedFacts([null, {}, { type: 'tool/call' }, { type: 'tool/call', data: { arguments: '{bad json' } }]).files, [])
  assert.equal(extractRecordedFacts([toolResult(1, '', true)]).lastError, '')
  assert.equal(extractRecordedFacts([toolCall(1, { file_path: 'x'.repeat(300) })]).files.length, 0)
})

test('renderRecordedFacts and the worst-case text cover all three fact channels', () => {
  assert.equal(renderRecordedFacts(null), '')
  assert.equal(renderRecordedFacts({ files: [], commands: [], lastError: '' }), '')
  const rendered = renderRecordedFacts({ files: ['a.js'], commands: ['npm test'], lastError: 'Error: boom' })
  assert.equal(rendered, 'files touched: a.js; commands run: npm test; last tool error: Error: boom')
  const worst = factsWorstCaseText()
  assert.ok(worst.includes('files touched: '))
  assert.ok(worst.includes('commands run: '))
  assert.ok(worst.includes('last tool error: '))
})
