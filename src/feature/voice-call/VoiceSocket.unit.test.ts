import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import type { WebSocket } from 'ws'
import { VoiceSocket } from './VoiceSocket'

class FakeWebSocket extends EventEmitter {
  closedWith: (number | undefined)[] = []
  close(code?: number) {
    this.closedWith.push(code)
  }
  terminate() {}
}

test('a message that makes the listener fail ends its connection, and not the app', () => {
  const ws = new FakeWebSocket()
  const got: unknown[] = []
  new VoiceSocket(ws as unknown as WebSocket).onMessage((message) => {
    got.push(message)
    if (message === 'bad') throw new Error('unexpected')
  })
  ws.emit('message', Buffer.from('good'), false)
  assert.doesNotThrow(() => ws.emit('message', Buffer.from('bad'), false))
  ws.emit('message', Buffer.from('more'), false)
  assert.deepEqual(got, ['good', 'bad'])
  assert.deepEqual(ws.closedWith, [1011])
})
