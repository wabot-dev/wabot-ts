import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import test, { after, afterEach, before, describe } from 'node:test'

import { Env } from '@/core/env'
import { container } from '@/core/injection'
import { drainChatControllers } from '@/feature/chat-controller'
import { HttpServerProvider } from '@/feature/http'
import { waitUntil } from '@/testing'
import { HubSpotChannel } from './HubSpotChannel'
import { HubSpotChannelConfig } from './HubSpotChannelConfig'
import type { IHubSpotConversationMessage } from './IHubSpotWebhookEvent'

const API = 'https://api.hubapi.com/conversations/v3/conversations/threads'
const PUBLIC_URL = 'https://bot.example.com'

// What HubSpot documents: the event has ids only, the message is in the API.
const newMessage = (messageId: string, extra: object = {}) => ({
  eventId: 1,
  subscriptionId: 2,
  portalId: 3,
  appId: 4,
  occurredAt: 1,
  subscriptionType: 'conversation.newMessage',
  attemptNumber: 0,
  objectId: 7,
  messageId,
  messageType: 'MESSAGE',
  ...extra,
})
const message = (
  id: string,
  extra: Partial<IHubSpotConversationMessage> = {},
): IHubSpotConversationMessage => ({
  id,
  conversationsThreadId: '7',
  type: 'MESSAGE',
  direction: 'INCOMING',
  text: `texto ${id}`,
  senders: [{ actorId: 'V-1', name: 'Ana' }],
  attachments: [],
  channelId: '1000',
  channelAccountId: '148662',
  ...extra,
})

describe('HubSpotChannel webhooks', () => {
  const http = container.resolve(HttpServerProvider)
  const env = { PORT: process.env.PORT, WABOT_PUBLIC_URL: process.env.WABOT_PUBLIC_URL }
  const realFetch = globalThis.fetch
  let channels: HubSpotChannel[] = []
  let handled: string[] = []
  let keys: (string | undefined)[] = []
  let reads: { url: string; token: string | null }[] = []
  let turn: () => Promise<void> = async () => {}
  /** HubSpot's messages by id; a number is the status of a failure. */
  let stored: Record<string, IHubSpotConversationMessage | number> = {}
  let file: () => Promise<Response> = async () => new Response(null, { status: 404 })

  before(() => {
    process.env.PORT = '0'
    process.env.WABOT_PUBLIC_URL = PUBLIC_URL
    globalThis.fetch = async (input, init) => {
      const url = String(input)
      if (url.startsWith('https://files.example.com/')) return file()
      if (!url.startsWith(API)) return realFetch(input, init)
      reads.push({ url, token: new Headers(init?.headers).get('authorization') })
      const found = stored[url.split('/').at(-1)!] ?? 404
      return typeof found === 'number'
        ? new Response('nope', { status: found })
        : Response.json(found)
    }
  })
  afterEach(async () => {
    for (const channel of channels) channel.disconnect()
    await drainChatControllers()
    channels = []
    handled = []
    keys = []
    reads = []
    stored = {}
    turn = async () => {}
  })
  after(async () => {
    globalThis.fetch = realFetch
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await http.close(0)
  })

  function connect(webhookSecret: string, accessToken = `token of ${webhookSecret}`) {
    const channel = new HubSpotChannel(
      new HubSpotChannelConfig({ accessToken, webhookSecret }),
      new Env(),
    )
    channel.listen(async ({ message, chatConnection, idempotencyKey }) => {
      await turn()
      keys.push(idempotencyKey)
      handled.push(`${webhookSecret}: ${chatConnection.id}: ${message.senderName}: ${message.text}`)
    })
    channel.connect()
    channels.push(channel)
    return channel
  }

  async function post(events: object[], secret = 's1', origin = PUBLIC_URL): Promise<number> {
    await waitUntil(async () => http.getHttpServer().listening)
    const { port } = http.getHttpServer().address() as AddressInfo
    const body = JSON.stringify(events)
    const timestamp = String(Date.now())
    const signed = `POST${origin.replace('<port>', String(port))}/hubspot/webhook${body}${timestamp}`
    const res = await realFetch(`http://127.0.0.1:${port}/hubspot/webhook`, {
      method: 'POST',
      headers: {
        'X-HubSpot-Request-Timestamp': timestamp,
        'X-HubSpot-Signature-v3': createHmac('sha256', secret).update(signed).digest('base64'),
      },
      body,
    })
    return res.status
  }

  test('it reads from HubSpot the message that the event tells about', async () => {
    connect('s1')
    stored = { m1: message('m1') }

    assert.equal(await post([newMessage('m1')]), 200)
    await drainChatControllers()
    assert.deepEqual(reads, [{ url: `${API}/7/messages/m1`, token: 'Bearer token of s1' }])
    assert.deepEqual(handled, ['s1: 7: Ana: texto m1'])
  })

  test('it accepts the signature of the public URL or of the host it was called at', async () => {
    connect('s1')
    stored = { m1: message('m1') }

    assert.equal(await post([newMessage('m1')], 's1', 'https://127.0.0.1:<port>'), 200)
    assert.equal(await post([newMessage('m1')], 's1', 'https://other.example.com'), 401)
    assert.equal(await post([newMessage('m1')], 'other secret'), 401)
    await drainChatControllers()
    assert.equal(handled.length, 1)
  })

  test('it answers HubSpot without waiting for the bot', async () => {
    connect('s1')
    stored = { m1: message('m1') }
    let finish!: () => void
    turn = () => new Promise((resolve) => (finish = resolve))

    assert.equal(await post([newMessage('m1')]), 200)
    assert.deepEqual(handled, []) // the bot is still thinking
    await waitUntil(async () => !!finish)
    finish()
    await drainChatControllers()
    assert.equal(handled.length, 1)
  })

  test('every delivery of a message has the same idempotency key', async () => {
    connect('s1')
    stored = { m1: message('m1') }
    await post([newMessage('m1')])
    await post([newMessage('m1', { attemptNumber: 1, eventId: 9 })])
    await drainChatControllers()
    assert.deepEqual(keys, ['hubspot:4:m1', 'hubspot:4:m1'])
  })

  test('only what a visitor writes reaches the bot, once and in order', async () => {
    connect('s1')
    stored = {
      m1: message('m1'),
      reply: message('reply', { direction: 'OUTGOING' }),
      m2: message('m2'),
    }
    const events = [
      { ...newMessage('m1'), subscriptionType: 'conversation.creation', messageId: undefined },
      newMessage('m1'),
      newMessage('note', { messageType: 'COMMENT' }),
      newMessage('reply'),
      newMessage('m2'),
    ]

    assert.equal(await post(events), 200)
    await drainChatControllers()
    assert.deepEqual(handled, ['s1: 7: Ana: texto m1', 's1: 7: Ana: texto m2'])
  })

  test('it asks for another delivery when a message cannot be read, and handles none', async () => {
    connect('s1')
    stored = { m1: message('m1'), m2: 500 }
    assert.equal(await post([newMessage('m1'), newMessage('m2')]), 502)
    await drainChatControllers()
    assert.deepEqual(handled, [])
  })

  test('a message that is still missing when HubSpot insists does not hold the others', async () => {
    connect('s1')
    stored = { m1: message('m1') }
    const events = (attemptNumber: number) => [
      newMessage('deleted', { attemptNumber }),
      newMessage('m1', { attemptNumber }),
    ]
    assert.equal(await post(events(0)), 502)
    assert.equal(await post(events(1)), 200)
    await drainChatControllers()
    assert.deepEqual(handled, ['s1: 7: Ana: texto m1'])
  })

  test('a shutdown also waits for the files of a message that is not with the bot yet', async () => {
    connect('s1')
    stored = {
      m1: message('m1', { attachments: [{ fileId: 'f', url: 'https://files.example.com/f' }] }),
    }
    let send!: (res: Response) => void
    file = () => new Promise((resolve) => (send = resolve))

    assert.equal(await post([newMessage('m1')]), 200)
    let drained = false
    const draining = drainChatControllers().then(() => (drained = true))
    await waitUntil(async () => !!send)
    assert.equal(drained, false)
    send(new Response('x', { headers: { 'content-type': 'image/png' } }))
    await draining
    assert.equal(handled.length, 1)
  })

  test('channels on the same path: the secret tells whose event it is', async () => {
    const first = connect('s1')
    connect('s2')
    stored = { m1: message('m1') }

    assert.equal(await post([newMessage('m1')], 's2'), 200)
    first.disconnect()
    assert.equal(await post([newMessage('m1')], 's1'), 401)
    await drainChatControllers()
    assert.deepEqual(handled, ['s2: 7: Ana: texto m1'])
  })

  test('with nobody connected it asks for another delivery, and connect() starts it again', async () => {
    const channel = connect('s1')
    stored = { m1: message('m1') }
    channel.disconnect()
    assert.equal(await post([newMessage('m1')]), 503)
    channel.connect()
    assert.equal(await post([newMessage('m1')]), 200)
    await drainChatControllers()
    assert.equal(handled.length, 1)
  })
})
