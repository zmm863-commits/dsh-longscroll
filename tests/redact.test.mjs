import test from 'node:test'
import assert from 'node:assert/strict'
import { redactText } from '../lib/redact.js'

test('redactText masks phone, email, ID and company names', () => {
  const phone = redactText('call 13800138000 now')
  assert.equal(phone.text, 'call 【已脱敏:手机号】 now')
  assert.equal(phone.redactions, 1)
  assert.deepEqual(phone.labels, ['手机号'])

  const email = redactText('mail me at someone@example.com today')
  assert.ok(email.text.includes('【已脱敏:邮箱】'))
  assert.equal(email.redactions, 1)

  const id = redactText('证件 110101199003071234 已核验')
  assert.ok(id.text.includes('【已脱敏:证件号】'))
  assert.equal(id.labels.includes('证件号'), true)

  const company = redactText('来自泡泡猫科技有限公司的反馈')
  assert.ok(company.text.includes('【已脱敏:企业名】'))
  assert.equal(company.labels.includes('企业名'), true)

  const enCompany = redactText('Acme Widgets Inc. shipped')
  assert.ok(enCompany.text.includes('【已脱敏:企业名】'))
})

test('redactText leaves ordinary prose alone and is idempotent', () => {
  const plain = 'build 2026-12-15 finished at 10:00 UTC; v1.2.3'
  const result = redactText(plain)
  assert.equal(result.text, plain)
  assert.equal(result.redactions, 0)
  assert.deepEqual(result.labels, [])

  const first = redactText('ping 13912345678')
  const second = redactText(first.text)
  assert.equal(second.text, first.text)
  assert.equal(second.redactions, 0)
})

test('redactText counts multiple redactions and labels each category once', () => {
  const result = redactText('a@b.co 13800138000 13900139000')
  assert.equal(result.redactions, 3)
  assert.deepEqual([...result.labels].sort(), ['手机号', '邮箱'])
})
