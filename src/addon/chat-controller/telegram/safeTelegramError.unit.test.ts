import assert from 'node:assert/strict'
import test from 'node:test'
import { inspect } from 'node:util'
import { Api } from 'grammy'
import { errorToPlainObject } from '@/core/error'
import { safeTelegramError } from './safeTelegramError'

test('an error of Telegram does not carry the token, which would be logged', async () => {
  const api = new Api('123456:ABC-DEF', { apiRoot: 'http://127.0.0.1:1' })
  const error = await api.sendMessage(1, 'hi').catch((e) => e)
  const logged = (e: unknown) => inspect(errorToPlainObject(e as Error), { depth: 10 })
  assert.match(logged(error), /ABC-DEF/)
  const safe = safeTelegramError(error) as Error
  assert.match(safe.message, /sendMessage/)
  assert.doesNotMatch(logged(safe) + inspect(safe, { depth: 10 }), /ABC-DEF/)
})
