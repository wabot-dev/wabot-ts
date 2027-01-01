import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import test, { after, afterEach, before, describe } from 'node:test'

import { Env } from '@/core/env'
import { container } from '@/core/injection'
import {
  chatController,
  ControllerMetadataStore,
  type IReceivedMessage,
} from '@/feature/chat-controller'
import { HttpServerProvider } from '@/feature/http'
import { waitUntil } from '@/testing'
import { whatsApp } from './@whatsApp'
import { IWhatsAppChannelMessage } from './IWhatsAppChannelMessage'
import { WhatsAppChannel } from './WhatsAppChannel'
import { WhatsappChannelConfig } from './WhatsAppChannelConfig'

const received = (phoneNumberId: string, text = 'hola') => ({
  id: 'WABA',
  changes: [
    {
      field: 'messages',
      value: {
        messaging_product: 'whatsapp',
        metadata: { display_phone_number: '15550783881', phone_number_id: phoneNumberId },
        contacts: [{ profile: { name: 'Ana' }, wa_id: '573001112233' }],
        messages: [
          {
            from: '573001112233',
            id: `wamid.${text}`,
            timestamp: '1',
            type: 'text',
            text: { body: text },
          },
        ],
      },
    },
  ],
})

const delivery = (...entry: object[]) => ({ object: 'whatsapp_business_account', entry })

describe('WhatsAppChannel webhooks', () => {
  const http = container.resolve(HttpServerProvider)
  const port = process.env.PORT
  let channels: WhatsAppChannel[] = []
  const handled: { by: string; message: IWhatsAppChannelMessage }[] = []

  before(() => {
    process.env.PORT = '0'
  })
  afterEach(() => {
    for (const channel of channels) channel.disconnect()
    channels = []
    handled.length = 0
  })
  after(async () => {
    await http.close(0)
    if (port === undefined) delete process.env.PORT
    else process.env.PORT = port
  })

  function connect(phoneNumberId: string, appSecret = 'app-secret', verifyToken = 'verify-me') {
    const channel = new WhatsAppChannel(
      new WhatsappChannelConfig('+15550783881', 'token', phoneNumberId, verifyToken, appSecret),
      new Env(),
    )
    channel.listen(async (message) => {
      handled.push({ by: phoneNumberId, message })
    })
    channel.connect()
    channels.push(channel)
    return channel
  }

  async function request(path: string, init?: RequestInit): Promise<Response> {
    await waitUntil(async () => http.getHttpServer().listening)
    const { port } = http.getHttpServer().address() as AddressInfo
    return fetch(`http://127.0.0.1:${port}/whatsapp/hook${path}`, init)
  }

  async function post(body: object, secret?: string): Promise<number> {
    const raw = JSON.stringify(body)
    const signature = createHmac('sha256', secret ?? '')
      .update(raw)
      .digest('hex')
    const res = await request('', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(secret ? { 'X-Hub-Signature-256': `sha256=${signature}` } : {}),
      },
      body: raw,
    })
    return res.status
  }

  const texts = () => handled.map(({ by, message }) => `${by}: ${message.message.text}`)

  test('Meta can register the webhook only with the verify token', async () => {
    connect('N1')
    const verify = (token: string) =>
      request(`?hub.mode=subscribe&hub.challenge=1158201444&hub.verify_token=${token}`)

    const accepted = await verify('verify-me')
    assert.equal(accepted.status, 200)
    assert.equal(await accepted.text(), '1158201444')
    assert.equal((await verify('wrong')).status, 403)
    assert.equal((await request('')).status, 403)
  })

  test('a signed message reaches the bot', async () => {
    connect('N1')
    assert.equal(await post(delivery(received('N1')), 'app-secret'), 200)
    await waitUntil(async () => handled.length === 1)

    const { chatConnection, idempotencyKey, message } = handled[0]!.message
    assert.deepEqual(chatConnection, {
      id: '573001112233',
      chatType: 'PRIVATE',
      channelName: 'WhatsAppChannel',
    })
    assert.equal(idempotencyKey, 'wamid.hola')
    assert.deepEqual(message, { senderId: '573001112233', senderName: 'Ana', text: 'hola' })
  })

  test('the reply goes out through the Cloud API', async (t) => {
    connect('N1')
    await post(delivery(received('N1')), 'app-secret')
    await waitUntil(async () => handled.length === 1)

    const calls: { url: string; body: any }[] = []
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(init.body as string) })
      return Response.json({})
    })
    await handled[0]!.message.reply({ text: 'buenas' })
    assert.match(calls[0]!.url, /graph\.facebook\.com\/v[\d.]+\/N1\/messages$/)
    assert.equal(calls[0]!.body.to, '573001112233')
    assert.equal(calls[0]!.body.text.body, 'buenas')
  })

  test('a message without a valid signature is rejected', async () => {
    connect('N1')
    assert.equal(await post(delivery(received('N1'))), 401)
    assert.equal(await post(delivery(received('N1')), 'another-app'), 401)
    assert.deepEqual(handled, [])
  })

  test('one delivery for several numbers: each channel takes its own', async () => {
    connect('N1')
    connect('N2')
    const body = delivery(received('N2', 'b'), received('N3', 'c'), received('N1', 'a'))
    assert.equal(await post(body, 'app-secret'), 200)

    await waitUntil(async () => handled.length === 2)
    assert.deepEqual(texts().sort(), ['N1: a', 'N2: b'])
  })

  test("a delivery signed by one Meta app does not reach another app's number", async () => {
    connect('N1', 'secret-1')
    connect('N2', 'secret-2')
    assert.equal(await post(delivery(received('N2'), received('N1')), 'secret-1'), 200)

    await waitUntil(async () => handled.length === 1)
    assert.deepEqual(texts(), ['N1: hola'])
  })

  test('with nobody connected it asks for another delivery', async () => {
    connect('N1').disconnect()
    assert.equal(await post(delivery(received('N1')), 'app-secret'), 503)
    assert.deepEqual(handled, [])
  })

  test('it does not start without the secrets that protect the webhook', () => {
    const config = new WhatsappChannelConfig('+1', 'token', 'N1')
    assert.throws(() => new WhatsAppChannel(config, new Env()), /WHATSAPP_VERIFY_TOKEN/)
  })
})

describe('@whatsApp', () => {
  test('it declares the channel with its config and channelId', () => {
    @chatController()
    class WhatsAppController {
      @whatsApp({ number: '+1555', businessNumberId: 'N1', webhookPath: '/wa', channelId: 'sales' })
      async onMessage(_: IReceivedMessage) {}
    }

    const [channel] = container
      .resolve(ControllerMetadataStore)
      .getChatControllerMetadata(WhatsAppController)!.channels
    assert.equal(channel!.channelConstructor, WhatsAppChannel)
    assert.equal(channel!.channelId, 'sales')
    const config = channel!.channelConfig as WhatsappChannelConfig
    assert.equal(config.businessNumberId, 'N1')
    assert.equal(config.webhookPath, '/wa')
  })
})
