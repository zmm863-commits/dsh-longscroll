/**
 * 节奏估算：按最近若干 step 的平均 token 消耗，回答「照这个速度还能走几步」。
 * 只用宿主持久事件与字符估算（零模型调用、零新存储）；数字带 ≈，只作导航参考。
 * @module dsh-longscroll/pace
 */
import { estimateTokens } from './config.js'
import { eventText } from './history.js'

/**
 * 估算最近 step 的平均 token 消耗。
 * @param {Array} events - 会话持久事件（snapshotEvents() 的结果）
 * @param {{maxSteps?: number}} [options]
 * @returns {{tokensPerStep: number, steps: number} | null}
 */
export function estimateStepPace(events, { maxSteps = 20 } = {}) {
  if (!Array.isArray(events) || events.length === 0)
    return null
  const stepSums = []
  let current = 0
  let inStep = false
  try {
    for (const event of events) {
      if (event?.type === 'step/start') {
        if (inStep)
          stepSums.push(current)
        inStep = true
        current = 0
        continue
      }
      if (!inStep)
        continue
      // step/end、request/header 等管家事件投影为空串，自然不贡献 token。
      current += estimateTokens(eventText(event))
    }
    if (inStep)
      stepSums.push(current)
  } catch {
    return null
  }
  const recent = stepSums.filter((n) => n > 0).slice(-maxSteps)
  if (recent.length === 0)
    return null
  const total = recent.reduce((a, b) => a + b, 0)
  return { tokensPerStep: total / recent.length, steps: recent.length }
}
