import assert from 'node:assert/strict'
import test from 'node:test'
import { OutboundCallIntents } from './OutboundCallIntents'

test('an intent is taken once, and forgotten after a day', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const intents = new OutboundCallIntents()
  const answered = intents.create({ greeting: 'Hola' })
  const unanswered = intents.create({ greeting: 'Hola' })
  assert.deepEqual(intents.take(answered), { greeting: 'Hola' })
  assert.equal(intents.take(answered), undefined)

  t.mock.timers.tick(23 * 60 * 60 * 1000)
  const later = intents.create({ voice: 'marin' })
  t.mock.timers.tick(2 * 60 * 60 * 1000)
  const last = intents.create({})
  assert.equal(intents.take(unanswered), undefined)
  assert.deepEqual(intents.take(later), { voice: 'marin' })
  assert.deepEqual(intents.take(last), {})
})
