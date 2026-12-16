/**
 * new_context 工具的挂起请求：按会话记在 WeakSet 里，只有换窗真正提交时才消费。
 * 被拒或报错时请求保留，下一步继续重试（绝不静默吞掉）。
 */
export function requestRollover(pending, agent) {
  pending.add(agent.session)
  return 'Rollover requested. Finish the current step; before the next step a fresh context window is opened (the request stays armed and retries until a switch commits; archived content stays recallable via ctx_history). If you have not written ctx_notes yet, do it in this step.'
}

/** 消费一条挂起请求；每个请求恰好返回一次 true。 */
export function consumeRollover(pending, session) {
  if (!pending.has(session))
    return false
  pending.delete(session)
  return true
}
