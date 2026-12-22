import test from 'node:test'
import assert from 'node:assert/strict'
import { measureBudget, prepareBudget, resolveCompletionReserve, resolveModelTarget, wrapUpAdvice } from '../lib/budget.js'

function agentWith({ header, options } = {}) {
  return {
    session: { id: 'session-1', requestHeader: () => header },
    options,
  }
}

test('resolveModelTarget prefers the latest request header over agent options', () => {
  assert.deepEqual(resolveModelTarget(agentWith({ header: { config: { provider: 'azure', model: 'gpt-x' } }, options: { provider: 'deepseek', model: 'flash' } })), { provider: 'azure', model: 'gpt-x' })
  assert.deepEqual(resolveModelTarget(agentWith({ options: { provider: 'deepseek', model: 'flash' } })), { provider: 'deepseek', model: 'flash' })
  assert.throws(() => resolveModelTarget(agentWith({})), /cannot resolve the routed model for session session-1/)
})

test('resolveCompletionReserve prefers header, then options, then adapter default', () => {
  assert.equal(resolveCompletionReserve(agentWith({ header: { config: { maxTokens: 128000 } }, options: { maxTokens: 384000 } }), 1000), 128000)
  assert.equal(resolveCompletionReserve(agentWith({ options: { maxTokens: 384000 } }), 1000), 384000)
  assert.equal(resolveCompletionReserve(agentWith({ header: { config: {} } }), 1000), 1000)
  assert.equal(resolveCompletionReserve(agentWith({}), 0), 0)
})

test('measureBudget uses header route, computes usable window and remaining', async () => {
  const ctx = {
    tokenMeter: { measure: (session) => ({ totalTokens: 500, baseline: { kind: 'replay' } }) },
    llm: { resolveModelInfo: async (provider, model) => ({ context: { contextWindow: provider === 'p' ? 1000 : 2000 }, defaultMaxTokens: 50, model }) },
  }
  const agent = agentWith({ header: { config: { provider: 'p', model: 'm', maxTokens: 100 } }, options: {} })
  const budget = await measureBudget(ctx, agent)
  assert.deepEqual(budget, {
    totalTokens: 500,
    contextWindow: 1000,
    declaredWindow: 1000,
    windowSource: 'host',
    remaining: 500,
    baselineKind: 'replay',
    provider: 'p',
    model: 'm',
    completionReserve: 100,
    usableWindow: 900,
  })
})

test('measureBudget throws when the model has no context window', async () => {
  const ctx = {
    tokenMeter: { measure: () => ({ totalTokens: 1, baseline: { kind: 'x' } }) },
    llm: { resolveModelInfo: async () => ({ context: {} }) },
  }
  await assert.rejects(() => measureBudget(ctx, agentWith({ options: { provider: 'p', model: 'm' } })), /no context window configured for model p\/m/)
})

test('prepareBudget returns a synchronous reader with the resolved window', async () => {
  const ctx = {
    tokenMeter: { measure: () => ({ totalTokens: 600, baseline: { kind: 'live' } }) },
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: 2000 }, defaultMaxTokens: 0 }) },
  }
  const read = await prepareBudget(ctx, agentWith({ header: { config: { provider: 'p', model: 'm', maxTokens: 200 } } }))
  const budget = read()
  assert.equal(budget.totalTokens, 600)
  assert.equal(budget.remaining, 1400)
  assert.equal(budget.usableWindow, 1800)
  assert.equal(budget.baselineKind, 'live')
})

test('wrapUpAdvice fires only inside the remaining buffer', () => {
  assert.equal(wrapUpAdvice(9000, 8192), null)
  assert.ok(wrapUpAdvice(8192, 8192).includes('ctx_notes'))
  assert.ok(wrapUpAdvice(10, 8192).includes('ctx_notes'))
})
