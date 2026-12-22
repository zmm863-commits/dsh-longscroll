/**
 * 自动骨架笔记（1.11.0，可选，零模型调用）。
 *
 * 当 ctx_notes 缺失或过时时，仍可能留下一个空交接——模型在新窗口不知道从哪写起。
 * 本模块把已经存在的机械事实整理成一份结构化草稿（目标 / 现场 / 死路 / 下一步 /
 * 约束），明确标注「机器草稿、未经核对、不是 ctx_notes」。它绝不写入 ctx_notes
 * 通道，也不参与 readiness 的「笔记新鲜」计分；下一窗口可据此直接写正式笔记。
 * @module dsh-longscroll/skeleton
 */
import { redactText } from './redact.js'

/** 骨架草稿的硬字符上限。 */
export const SKELETON_MAX_CHARS = 1400

function clip(value, max) {
  const clean = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (clean === '' || max <= 0)
    return ''
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function safeLine(value, max) {
  if (typeof value !== 'string' || value.trim() === '')
    return ''
  return clip(redactText(value).text, max)
}

/**
 * 生成一份有界的机器骨架草稿；没有可用字段时返回空串。
 * @param {{task?: string, userAsk?: string, lastReply?: string, facts?: string, failures?: string[],
 *          nextStep?: string, constraints?: string[], pinned?: string[], recent?: string,
 *          notesState?: 'absent'|'stale'|'fresh'|'unknown'}} input
 * @returns {{text: string, chars: number, notesState: string}}
 */
export function buildAutoSkeletonNotes(input = {}) {
  try {
    const notesState = typeof input.notesState === 'string' ? input.notesState : 'unknown'
    const goalParts = [safeLine(input.task, 160), safeLine(input.userAsk, 220)].filter(Boolean)
    const stateParts = [safeLine(input.facts, 260), safeLine(input.lastReply, 220), safeLine(input.recent, 120)].filter(Boolean)
    const failures = (Array.isArray(input.failures) ? input.failures : []).map((line) => safeLine(line, 120)).filter(Boolean).slice(0, 3)
    const constraints = (Array.isArray(input.constraints) ? input.constraints : []).map((line) => safeLine(line, 120)).filter(Boolean).slice(0, 4)
    const pinned = (Array.isArray(input.pinned) ? input.pinned : []).map((line) => safeLine(line, 120)).filter(Boolean).slice(0, 3)
    const nextStep = safeLine(input.nextStep, 160)
    const hasContent = goalParts.length > 0 || stateParts.length > 0 || failures.length > 0 || nextStep !== '' || constraints.length > 0 || pinned.length > 0
    if (!hasContent)
      return { text: '', chars: 0, notesState }
    const lines = [
      `AUTO-SKELETON (machine draft — NOT ctx_notes and NOT verified; notes were ${notesState}; check files/tests before trusting, then write real ctx_notes):`,
    ]
    if (goalParts.length > 0)
      lines.push(`- Goal & latest request: ${goalParts.join(' | ')}`)
    if (stateParts.length > 0)
      lines.push(`- State & files: ${stateParts.join(' | ')}`)
    if (failures.length > 0)
      lines.push(`- Dead ends (recent failed tools, verify): ${failures.join(' | ')}`)
    if (nextStep !== '')
      lines.push(`- Next step (mechanical, verify): ${nextStep}`)
    if (constraints.length > 0 || pinned.length > 0)
      lines.push(`- Constraints: ${[constraints.join(' | '), pinned.length > 0 ? `pinned: ${pinned.join(' | ')}` : ''].filter(Boolean).join(' | ')}`)
    let text = lines.join('\n')
    if (text.length > SKELETON_MAX_CHARS) {
      const cut = SKELETON_MAX_CHARS - 1
      const lineCut = text.lastIndexOf('\n', cut)
      text = `${text.slice(0, lineCut > SKELETON_MAX_CHARS * 0.5 ? lineCut : cut)}…`
    }
    return { text, chars: text.length, notesState }
  } catch {
    return { text: '', chars: 0, notesState: 'unknown' }
  }
}

/** 可用性探针计价用的最坏骨架文本。 */
export function skeletonWorstCaseText(maxChars = SKELETON_MAX_CHARS) {
  const cap = Number.isInteger(maxChars) ? Math.max(0, Math.min(SKELETON_MAX_CHARS, maxChars)) : SKELETON_MAX_CHARS
  return cap > 0 ? '汉'.repeat(cap) : ''
}
