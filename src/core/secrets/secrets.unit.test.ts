import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { inspect } from 'node:util'
import test, { describe } from 'node:test'

import { Env } from '@/core/env'
import { CustomError } from '@/core/error'
import { container } from '@/core/injection'
import { Secret } from './Secret'
import { SecretNotOpenedError, Secrets } from './Secrets'

const newKey = () => randomBytes(32).toString('base64')

function secretsWith(vars: Record<string, string>): Secrets {
  const env = {
    requireString: (name: string, options?: { default?: string }) =>
      vars[name] ?? options?.default ?? '',
  } as unknown as Env
  return new Secrets(env)
}

describe('Secret', () => {
  const password = new Secret('hunter2')

  test('nothing prints it: logs, JSON, templates, inspect', () => {
    assert.equal(String(password), '[secret]')
    assert.equal(`${password}`, '[secret]')
    assert.equal(JSON.stringify({ password }), '{"password":"[secret]"}')
    assert.equal(inspect({ password }), '{ password: Secret([secret]) }')
    assert.deepEqual(Object.keys(password), [])
  })

  test('reveal() gives the value, and equals compares without revealing', () => {
    assert.equal(password.reveal(), 'hunter2')
    assert.ok(password.equals('hunter2'))
    assert.ok(password.equals(new Secret('hunter2')))
    assert.ok(!password.equals('hunter3'))
  })
})

describe('Secrets', () => {
  const key = newKey()
  const secrets = secretsWith({ WABOT_SECRETS_KEY: key })

  test('seals into a string that opens to a Secret', () => {
    const sealed = secrets.seal('smtp-password')
    assert.doesNotMatch(sealed, /smtp-password/)
    assert.notEqual(secrets.seal('smtp-password'), sealed, 'a new IV each time')
    const opened = secrets.open(sealed)
    assert.ok(opened instanceof Secret)
    assert.equal(opened.reveal(), 'smtp-password')
    assert.equal(secrets.open(secrets.seal(new Secret('again'))).reveal(), 'again')
  })

  test('a changed value, another key or another context does not open', () => {
    const sealed = secrets.seal('x', { context: 'sender:1' })
    assert.equal(secrets.open(sealed, { context: 'sender:1' }).reveal(), 'x')
    assert.throws(() => secrets.open(sealed, { context: 'sender:2' }), /does not open/)
    assert.throws(() => secrets.open(sealed), /does not open/)
    const parts = sealed.split('.')
    parts[4] = parts[4]!.slice(0, -2) + (parts[4]!.endsWith('AA') ? 'AB' : 'AA')
    assert.throws(() => secrets.open(parts.join('.'), { context: 'sender:1' }), /does not open/)
    assert.throws(() => secretsWith({ WABOT_SECRETS_KEY: newKey() }).open(sealed), /not configured/)
    assert.throws(() => secrets.open('plain text'), /Not a sealed secret/)
    assert.throws(
      () => secrets.open(sealed),
      (err: unknown) => err instanceof SecretNotOpenedError && err.code === 'SECRET_CHANGED',
    )
  })

  test('the tag must come whole: a short one is easier to guess', () => {
    const parts = secrets.seal('x').split('.')
    for (const bytes of [4, 8, 12, 15]) {
      const tag = Buffer.from(parts[3], 'base64url').subarray(0, bytes).toString('base64url')
      assert.throws(
        () => secrets.open([...parts.slice(0, 3), tag, parts[4]].join('.')),
        /does not open/,
      )
    }
    assert.equal(secrets.open(parts.join('.')).reveal(), 'x')
  })

  test('rotation: the old key keeps opening, and reseal moves values to the new one', () => {
    const before = secrets.seal('rotate me')
    const rotated = secretsWith({ WABOT_SECRETS_KEY: newKey(), WABOT_SECRETS_KEYS: key })
    assert.equal(rotated.open(before).reveal(), 'rotate me')
    assert.equal(rotated.isStale(before), true)
    const after = rotated.reseal(before)
    assert.equal(rotated.isStale(after), false)
    assert.equal(rotated.open(after).reveal(), 'rotate me')
    assert.throws(() => secrets.open(after), /not configured/, 'the old key alone cannot open it')
  })

  test('signs links for one purpose; any configured key verifies', () => {
    const signature = secrets.sign('unsubscribe', 'contact-7')
    assert.ok(secrets.verify('unsubscribe', 'contact-7', signature))
    assert.ok(!secrets.verify('unsubscribe', 'contact-8', signature))
    assert.ok(!secrets.verify('confirm', 'contact-7', signature))
    const rotated = secretsWith({ WABOT_SECRETS_KEY: newKey(), WABOT_SECRETS_KEYS: key })
    assert.ok(rotated.verify('unsubscribe', 'contact-7', signature))
  })

  test('without a valid key: a 503 that tells people what to set', () => {
    const missing = secretsWith({})
    assert.equal(missing.ready, false)
    assert.throws(
      () => missing.seal('x'),
      (err: unknown) =>
        err instanceof CustomError &&
        err.httpCode === 503 &&
        /openssl rand -base64 32/.test(String((err as any).humanMessage)),
    )
    assert.throws(() => secretsWith({ WABOT_SECRETS_KEY: 'short' }).assertReady(), /32 bytes/)
    assert.equal(secrets.ready, true)
  })
})

test('Secrets resolves from the container', () => {
  assert.ok(container.resolve(Secrets) instanceof Secrets)
})
