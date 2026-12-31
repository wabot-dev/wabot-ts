import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import test, { after, afterEach, before, describe } from 'node:test'

import { Env } from '@/core/env'
import { container } from '@/core/injection'
import { drainChatControllers } from '@/feature/chat-controller'
import { HttpServerProvider } from '@/feature/http'
import { waitUntil } from '@/testing'
import { WasenderChannel } from './WasenderChannel'
import { WasenderChannelConfig } from './WasenderChannelConfig'

// The body WaSender documents: `messages` is one message, not a list.
const received = (id: string, text = 'hola') => ({
  event: 'messages.received',
  timestamp: 1,
  data: {
    messages: {
      key: {
        id,
        fromMe: false,
        remoteJid: '573001112233@s.whatsapp.net',
        cleanedSenderPn: '573001112233',
      },
      pushName: 'Ana',
      messageBody: text,
      message: { conversation: text },
    },
  },
})

describe('WasenderChannel webhooks', () => {
  const http = container.resolve(HttpServerProvider)
  const port = process.env.PORT
  let channels: WasenderChannel[] = []
  let handled: string[] = []
  let keys: (string | undefined)[] = []
  let turn: () => Promise<void> = async () => {}

  before(() => {
    process.env.PORT = '0'
  })
  afterEach(async () => {
    for (const channel of channels) channel.disconnect()
    await drainChatControllers()
    channels = []
    handled = []
    keys = []
    turn = async () => {}
  })
  after(async () => {
    await http.close(0)
    if (port === undefined) delete process.env.PORT
    else process.env.PORT = port
  })

  function connect(phoneNumber: string, webhookSecret: string) {
    const channel = new WasenderChannel(
      new WasenderChannelConfig({ apiKey: 'k', phoneNumber, webhookSecret }),
      new Env(),
    )
    channel.listen(async ({ message, chatConnection, idempotencyKey }) => {
      await turn()
      keys.push(idempotencyKey)
      handled.push(`${phoneNumber}: ${chatConnection.id}: ${message.senderName}: ${message.text}`)
    })
    channel.connect()
    channels.push(channel)
    return channel
  }

  async function post(body: object, secret?: string): Promise<number> {
    await waitUntil(async () => http.getHttpServer().listening)
    const { port } = http.getHttpServer().address() as AddressInfo
    const res = await fetch(`http://127.0.0.1:${port}/wasender/hook`, {
      method: 'POST',
      headers: secret ? { 'X-Webhook-Signature': secret } : {},
      body: JSON.stringify(body),
    })
    return res.status
  }

  test('it answers WaSender without waiting for the bot', async () => {
    connect('+1', 's1')
    let finish!: () => void
    turn = () => new Promise((resolve) => (finish = resolve))

    assert.equal(await post(received('A'), 's1'), 200)
    assert.deepEqual(handled, []) // the bot is still thinking
    finish()
    await drainChatControllers()
    assert.deepEqual(handled, ['+1: +573001112233: Ana: hola'])
  })

  test('sessions on the same path: the secret tells whose message it is', async () => {
    connect('+1', 's1')
    connect('+2', 's2')

    assert.equal(await post(received('A', 'uno'), 's2'), 200)
    assert.equal(await post(received('B', 'dos'), 's1'), 200)
    await drainChatControllers()
    assert.deepEqual(handled, ['+2: +573001112233: Ana: uno', '+1: +573001112233: Ana: dos'])
  })

  test('the idempotency key is the same in every delivery, and differs between sessions', async () => {
    connect('+1', 's1')
    connect('+2', 's2')
    for (const secret of ['s1', 's1', 's2']) await post(received('A'), secret)
    await drainChatControllers()
    assert.deepEqual(keys, [
      'wasender:+1:573001112233@s.whatsapp.net:A',
      'wasender:+1:573001112233@s.whatsapp.net:A',
      'wasender:+2:573001112233@s.whatsapp.net:A',
    ])
  })

  test('it rejects what does not carry the secret', async () => {
    connect('+1', 's1')
    assert.equal(await post(received('A')), 401)
    assert.equal(await post(received('A'), 'other'), 401)
    await drainChatControllers()
    assert.deepEqual(handled, [])
  })

  test('a disconnected channel handles nothing, and connect() starts it again', async () => {
    const channel = connect('+1', 's1')
    channel.disconnect()
    assert.equal(await post(received('A'), 's1'), 503)
    channel.connect()
    assert.equal(await post(received('A'), 's1'), 200)
    await drainChatControllers()
    assert.equal(handled.length, 1)
  })

  test('other events are answered and ignored', async () => {
    connect('+1', 's1')
    assert.equal(await post({ event: 'session.status', data: {} }, 's1'), 200)
    assert.deepEqual(handled, [])
  })
})
