import assert from 'node:assert/strict'
import test from 'node:test'
import { inChatOrder } from './chatTurns'

const settle = () => new Promise((resolve) => setImmediate(resolve))

test('each chat in order, also when a message fails', async () => {
  const done: string[] = []
  let finish = () => {}
  const slow = new Promise<void>((resolve) => (finish = resolve))
  const first = inChatOrder('a', async () => {
    await slow
    done.push('a1')
    throw new Error('failed')
  })
  const second = inChatOrder('a', async () => void done.push('a2'))
  await inChatOrder('b', async () => void done.push('b1'))
  assert.deepEqual(done, ['b1'])
  finish()
  await assert.rejects(first, /failed/)
  await second
  assert.deepEqual(done, ['b1', 'a1', 'a2'])
})

test('one that hangs does not hold its chat for ever', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  void inChatOrder('c', () => new Promise(() => {}))
  let handled = false
  void inChatOrder('c', async () => void (handled = true))
  t.mock.timers.tick(119_000)
  await settle()
  assert.equal(handled, false)
  t.mock.timers.tick(1000)
  await settle()
  assert.equal(handled, true)
})
