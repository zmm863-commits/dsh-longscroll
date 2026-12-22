/**
 * 引擎自动生成文本的强制脱敏（v1.0.0）。
 *
 * 引擎自动生成、会随新窗口或回执自动传播的文本（当前是交接锚点的 Task /
 * Last action 两行）在写入前必须经过 {@link redactText}。个人与企业信息不得
 * 通过没有人工介入的自动面传播。
 *
 * 范围边界（刻意为之）：逐字归档（ctx_history）不脱敏——本机会话的无损回查
 * 是产品核心契约。本模块只覆盖自动生成的表面，且刻意不设配置开关（强制执行）；
 * 下面的模式集合是固定的。
 *
 * 脱敏绝不回显命中内容：日志与状态只记录计数与类别。
 *
 * @module dsh-longscroll/redact
 */
/**
 * 模式集合（以中文语境为先）。形态刻意保守：每个模式都要求近乎确定的形状
 * （手机号 / 邮箱 / 身份证形状、明确的企业后缀）——误伤普通散文比偶尔漏检
 * 更糟，因为锚点本身承担定向价值。
 */
const PATTERNS = [
  // 中国大陆手机号：数字边界，避免长数字或版本号被截断。
  { label: '手机号', re: /(?<![\dA-Za-z])1[3-9]\d{9}(?![\dA-Za-z])/g },
  // 邮箱地址。
  { label: '邮箱', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g },
  // 18 位身份证形状（带出生日期结构），有边界保护。
  { label: '证件号', re: /(?<![\dXx])\d{6}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:[0-2]\d|3[01])\d{3}[\dXx](?![\dXx])/g },
  // 常见 API key / token 形状（只匹配确定前缀与足够长度，避免误伤普通单词）。
  { label: '密钥', re: /\bsk-[A-Za-z0-9_-]{16,}\b/g },
  { label: '密钥', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { label: '密钥', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { label: '密钥', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { label: '密钥', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { label: '密钥', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g },
  // 中文企业后缀及其前面的名称串。
  { label: '企业名', re: /[\u4e00-\u9fa5A-Za-z0-9·]{2,24}(?:有限公司|股份有限公司|集团有限公司|控股集团|集团公司)/g },
  // 英文企业后缀。尾部守卫用先行断言而不是 \b：'Inc.' 以非单词字符结尾，
  // \b 在后面的空格前会失效。
  { label: '企业名', re: /\b[A-Z][A-Za-z0-9&.'\u2019\- ]{0,48}?\s*(?:Inc\.|LLC|Ltd\.|GmbH|Corp\.|PLC)(?![a-zA-Z])/g },
]

/**
 * 脱敏所有已知模式。幂等，对任何输入都不抛：脱敏层出错时原样返回输入，
 * 而不是写出一个损坏的锚点（换窗事务不能因为这一层失败）。
 */
export function redactText(input) {
  let text = input
  let redactions = 0
  const labels = new Set()
  try {
    for (const { label, re } of PATTERNS) {
      text = text.replace(re, () => {
        redactions += 1
        labels.add(label)
        return `【已脱敏:${label}】`
      })
    }
  } catch {
    return { text: input, redactions: 0, labels: [] }
  }
  return { text, redactions, labels: [...labels] }
}
