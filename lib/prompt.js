/**
 * 向 system-prompt/assemble 的返回值追加一段系统提示文本。
 *
 * DSH 0.3.0-rc.2 的组装结果形状是 `{ sections, contexts, variables }`：
 * sections 是 `{ name, order, text, interpolate?, ... }` 的数组，由宿主渲染成
 * system/message。旧版本/测试使用 `{ system: string }` 或 `{ developer: string }`，
 * 这里同时兼容，保证历史行为与当前宿主都能注入。
 *
 * 追加的新 section 使用唯一 name 与 `interpolate:false`（正文里的 `{{...}}`
 * 不会被当作模板变量）；若已有同名 section 则附到其末尾。任何不认识的形状
 * 返回 null，让调用方走日志降级。
 * @param {object|null|undefined} assembly
 * @param {{name: string, text: string}} input
 * @returns {object|null}
 */
export function appendPromptText(assembly, { name, text } = {}) {
  if (assembly === null || assembly === undefined || typeof assembly !== 'object')
    return null
  if (typeof text !== 'string' || text === '')
    return null
  if (typeof assembly.system === 'string')
    return { ...assembly, system: `${assembly.system}\n\n${text}` }
  if (typeof assembly.developer === 'string')
    return { ...assembly, developer: `${assembly.developer}\n\n${text}` }
  if (!Array.isArray(assembly.sections))
    return null
  const sectionName = typeof name === 'string' && name !== '' ? name : 'longscroll'
  const sections = assembly.sections.slice()
  const index = sections.findIndex((section) => section !== null && typeof section === 'object' && section.name === sectionName)
  if (index >= 0) {
    const existing = sections[index]
    const previous = typeof existing.text === 'string' ? existing.text : ''
    sections[index] = {
      ...existing,
      text: previous === '' ? text : `${previous}\n\n${text}`,
      interpolate: false,
    }
    return { ...assembly, sections }
  }
  let maxOrder = 0
  for (const section of sections) {
    if (section !== null && typeof section === 'object' && Number.isFinite(section.order) && section.order > maxOrder)
      maxOrder = section.order
  }
  sections.push({ name: sectionName, order: maxOrder + 1, text, interpolate: false })
  return { ...assembly, sections }
}
