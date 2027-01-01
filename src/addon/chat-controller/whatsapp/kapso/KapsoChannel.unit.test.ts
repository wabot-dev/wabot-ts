import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import test, { after, afterEach, before, describe } from 'node:test'

import { Env } from '@/core/env'
import { container } from '@/core/injection'
import { HttpServerProvider } from '@/feature/http'
import { waitUntil } from '@/testing'
import { KapsoChannel } from './KapsoChannel'
import { KapsoChannelConfig } from './KapsoChannelConfig'

const sign = (secret: string, body: string) =>
  createHmac('sha256', secret).update(body).digest('hex')

// The body Kapso documents: the event's name is only in the header.
const received = (phoneNumberId: string, text = 'hola') => ({
  message: {
    id: `wamid.${text}`,
    timestamp: '1',
    type: 'text',
    from: '573001112233',
    text: { body: text },
  },
  conversation: { id: 'c1', contact_name: 'Ana', phone_number_id: phoneNumberId },
  is_new_conversation: false,
  phone_number_id: phoneNumberId,
})

describe('KapsoChannel webhooks', () => {
  const http = container.resolve(HttpServerProvider)
  const port = process.env.PORT
  let channels: KapsoChannel[] = []
  const handled: string[] = []
  const keys: (string | undefined)[] = []
  let turn: () => Promise<void> = async () => {}

  before(() => {
    process.env.PORT = '0'
  })
  afterEach(() => {
    for (const channel of channels) channel.disconnect()
    channels = []
    handled.length = 0
    keys.length = 0
    turn = async () => {}
  })
  after(async () => {
    await http.close(0)
    if (port === undefined) delete process.env.PORT
    else process.env.PORT = port
  })

  function connect(phoneNumberId: string, webhookSecret?: string) {
    const channel = new KapsoChannel(
      new KapsoChannelConfig({ apiKey: 'k', phoneNumberId, webhookSecret }),
      new Env(),
    )
    channel.listen(async ({ message, idempotencyKey }) => {
      await turn()
      keys.push(idempotencyKey)
      handled.push(`${phoneNumberId}: ${message.senderName}: ${message.text}`)
    })
    channel.connect()
    channels.push(channel)
    return channel
  }

  async function post(body: object, headers: Record<string, string> = {}): Promise<number> {
    await waitUntil(async () => http.getHttpServer().listening)
    const { port } = http.getHttpServer().address() as AddressInfo
    const res = await fetch(`http://127.0.0.1:${port}/kapso/hook`, {
      method: 'POST',
      headers: { 'X-Webhook-Event': 'whatsapp.message.received', ...headers },
      body: JSON.stringify(body),
    })
    return res.status
  }

  test('two numbers on the same path: each channel gets its own messages', async () => {
    connect('N1')
    connect('N2')

    assert.equal(await post(received('N2')), 200)
    assert.equal(await post(received('N1')), 200)
    assert.deepEqual(handled, ['N2: Ana: hola', 'N1: Ana: hola'])
  })

  test('a disconnected channel handles nothing, and the other one goes on', async () => {
    const first = connect('N1')
    connect('N2')
    first.disconnect()

    assert.equal(await post(received('N1')), 404)
    assert.equal(await post(received('N2')), 200)
    assert.deepEqual(handled, ['N2: Ana: hola'])
  })

  test('with nobody connected it asks for another delivery, and connect() starts it again', async () => {
    const channel = connect('N1')
    channel.disconnect()
    assert.equal(await post(received('N1')), 503)

    channel.connect()
    assert.equal(await post(received('N1')), 200)
    assert.deepEqual(handled, ['N1: Ana: hola'])
  })

  test("each number is verified with its own channel's secret", async () => {
    connect('N1', 's1')
    connect('N2', 's2')
    const body = received('N2')
    const signedWith = (secret: string) => ({
      'X-Webhook-Signature': sign(secret, JSON.stringify(body)),
    })

    assert.equal(await post(body), 500) // unsigned
    assert.equal(await post(body, signedWith('s1')), 404) // N1's secret says nothing about N2
    assert.deepEqual(handled, [])
    assert.equal(await post(body, signedWith('s2')), 200)
    assert.deepEqual(handled, ['N2: Ana: hola'])
  })

  test('it handles each message of a buffered delivery, in order', async () => {
    connect('N1')
    const batch = {
      type: 'whatsapp.message.received',
      batch: true,
      data: [received('N1', 'uno'), received('N1', 'dos')],
      batch_info: { size: 2 },
    }

    assert.equal(await post(batch), 200)
    assert.deepEqual(handled, ['N1: Ana: uno', 'N1: Ana: dos'])
  })

  test('it answers Kapso without waiting for the bot', async () => {
    connect('N1')
    let finish!: () => void
    turn = () => new Promise((resolve) => (finish = resolve))

    assert.equal(await post(received('N1')), 200)
    assert.deepEqual(handled, []) // the bot is still thinking
    finish()
    await waitUntil(async () => handled.length === 1)
  })

  test('every delivery of a message has the same idempotency key', async () => {
    connect('N1')
    const attempt = (n: string) => post(received('N1'), { 'X-Idempotency-Key': n })
    await attempt('delivery-1')
    await attempt('delivery-2')
    await waitUntil(async () => keys.length === 2)
    assert.deepEqual(keys, ['wamid.hola', 'wamid.hola'])
  })

  test('other events are answered and ignored', async () => {
    connect('N1')
    const headers = { 'X-Webhook-Event': 'whatsapp.message.delivered' }
    assert.equal(await post(received('N1'), headers), 200)
    assert.deepEqual(handled, [])
  })
})
