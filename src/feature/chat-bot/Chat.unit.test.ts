import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import { Chat } from './Chat'
import { IChatConnection } from './IChatConnection'

const plain: IChatConnection = { id: 'ana', channelName: 'TelegramChannel', chatType: 'PRIVATE' }
const sales: IChatConnection = { ...plain, channelId: 'sales' }
const support: IChatConnection = { ...plain, channelId: 'support' }

describe('Chat connections', () => {
  test('the same person on another channelId is another connection', () => {
    const chat = new Chat({ type: 'PRIVATE', connections: [sales] })

    assert.equal(chat.hasConnection({ ...sales }), true)
    assert.equal(chat.hasConnection(support), false)
    assert.equal(chat.hasConnection(plain), false)
    assert.equal(new Chat({ type: 'PRIVATE', connections: [plain] }).hasConnection(sales), false)
  })

  test('removeConnection removes the one of that channelId', () => {
    const chat = new Chat({ type: 'PRIVATE', connections: [plain, sales, support] })
    chat.removeConnection(sales)
    assert.deepEqual(chat.connections, [plain, support])
  })
})
