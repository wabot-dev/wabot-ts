import assert from 'node:assert/strict'
import test from 'node:test'

import { container } from '@/core/injection'
import { DescriptionMetadataStore } from '@/core/description'
import { Secret } from '@/core/secrets'
import { isOptional, modelInfo, validateModel } from '@/core/validation'
import { buildModelSchema } from '@/feature/tool'
import { isSecret } from './@isSecret'

class Login {
  @isSecret() password!: Secret
  @isSecret() @isOptional() pin?: Secret
}

test.describe('@isSecret', () => {
  test('gives a Secret with the text as it came', () => {
    const { value } = validateModel({ password: ' s3cret ' }, modelInfo(Login))
    assert.ok(value?.password instanceof Secret)
    assert.equal(value.password.reveal(), ' s3cret ')
    assert.equal(value.pin, undefined)
    assert.ok(!JSON.stringify(value).includes('s3cret'))
  })

  test('takes a Secret as it is', () => {
    const password = new Secret('x')
    assert.equal(validateModel({ password }, modelInfo(Login)).value?.password, password)
  })

  test('refuses anything else without repeating it', () => {
    for (const password of ['', 123456, null, undefined, { reveal: 'x' }]) {
      const { error } = validateModel({ password }, modelInfo(Login))
      assert.ok(error, String(password))
      assert.ok(!JSON.stringify(error).includes('123456'))
    }
  })

  test('is a password in JSON Schema', () => {
    const { properties, required } = buildModelSchema(modelInfo(Login), {
      descriptionStore: container.resolve(DescriptionMetadataStore),
    })
    assert.deepEqual(properties.password, { type: 'string', format: 'password' })
    assert.deepEqual(required, ['password'])
  })
})
