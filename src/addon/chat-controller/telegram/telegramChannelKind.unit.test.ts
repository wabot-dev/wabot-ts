import assert from 'node:assert/strict'
import { createServer, Server } from 'node:http'
import { AddressInfo } from 'node:net'
import test from 'node:test'
import { inspect } from 'node:util'

import { errorToPlainObject } from '@/core/error'
import { Secret } from '@/core/secrets'
import { ChannelRejectedError, IActiveChannel, IInboundMessage } from '@/feature/connected-channel'
import { waitUntil } from '@/testing'
import { telegramChannel, TelegramConnectConfig } from './telegramChannelKind'

const TOKEN = '123456:ABC-DEF'
const URL_PATH = 'https://app.test/_channels/telegram/k1'

/** Telegram's Bot API, for one bot. */
const telegram = {
  calls: [] as { method: string; body: any }[],
  refused: [] as string[],
  /** What it does instead of answering. */
  trouble: undefined as 'cut' | 'busy' | undefined,
  webhookUrl: '',
  updates: [] as any[],
  answer(method: string, body: any): unknown {
    switch (method) {
      case 'getMe':
        return { id: 123456, is_bot: true, first_name: 'Sales', username: 'sales_bot' }
      case 'getWebhookInfo':
        return { url: this.webhookUrl }
      case 'getFile':
        return { file_id: body.file_id, file_unique_id: 'u', file_path: 'photos/a.jpg' }
      case 'getUpdates':
        return this.updates.splice(0)
      case 'sendMessage':
        return { message_id: 1, date: 0, chat: { id: 1, type: 'private' } }
      default:
        return true
    }
  },
}

test.describe('telegramChannel', () => {
  let server: Server
  let kind: ReturnType<typeof telegramChannel>

  test.before(async () => {
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      if (req.url === `/file/bot${TOKEN}/photos/a.jpg`) return res.end('a photo')
      const [, token, method] = /^\/bot([^/]+)\/(\w+)$/.exec(req.url!) ?? []
      res.setHeader('content-type', 'application/json')
      if (token !== TOKEN) {
        telegram.refused.push(method)
        res.statusCode = 401
        return res.end(JSON.stringify({ ok: false, error_code: 401, description: 'Unauthorized' }))
      }
      if (telegram.trouble === 'cut') return req.socket.destroy()
      if (telegram.trouble === 'busy') {
        res.statusCode = 429
        return res.end(JSON.stringify({ ok: false, error_code: 429, description: 'Too Many' }))
      }
      const text = Buffer.concat(chunks).toString()
      const body = text ? JSON.parse(text) : {}
      if (method !== 'getUpdates') telegram.calls.push({ method, body })
      else await new Promise((resolve) => setTimeout(resolve, 5))
      res.end(JSON.stringify({ ok: true, result: telegram.answer(method, body) }))
    }).listen(0)
    await new Promise((resolve) => server.once('listening', resolve))
    kind = telegramChannel({
      apiRoot: `http://localhost:${(server.address() as AddressInfo).port}`,
    })
  })
  test.after(() => {
    server.closeAllConnections()
    server.close()
  })
  test.beforeEach(() => {
    telegram.calls.length = 0
    telegram.trouble = undefined
  })

  const configOf = (token: string): TelegramConnectConfig => ({ botToken: new Secret(token) })
  const channel = (token = TOKEN): IActiveChannel<TelegramConnectConfig> => ({
    id: 'c1',
    name: 'Sales',
    externalId: '123456',
    config: configOf(token),
    webhook: { url: URL_PATH, secret: new Secret('hook') },
  })
  const receive = (update: unknown, secret = 'hook') =>
    kind.receive(channel(), {
      rawBody: JSON.stringify(update),
      header: (name) => (name === 'x-telegram-bot-api-secret-token' ? secret : undefined),
      json: () => update as any,
    }) as IInboundMessage[]
  const read = async ({ message }: IInboundMessage) =>
    typeof message === 'function' ? await message() : message

  test('says whose the token is, and refuses a wrong one', async () => {
    assert.deepEqual(await kind.verify(configOf(TOKEN)), {
      externalId: '123456',
      label: '@sales_bot',
    })
    await assert.rejects(kind.verify(configOf('123456:revoked')), ChannelRejectedError)
    // One that is no token would change the URL of the request.
    await assert.rejects(kind.verify(configOf('../x')), ChannelRejectedError)
  })

  test('sets the webhook, and removes only its own', async () => {
    await kind.activate!(channel())
    assert.deepEqual(telegram.calls, [
      {
        method: 'setWebhook',
        body: { url: URL_PATH, secret_token: 'hook', allowed_updates: ['message'] },
      },
    ])

    telegram.webhookUrl = 'https://elsewhere.test/'
    await kind.deactivate!(channel())
    assert.ok(!telegram.calls.some(({ method }) => method === 'deleteWebhook'))

    telegram.webhookUrl = URL_PATH
    await kind.deactivate!(channel())
    assert.ok(telegram.calls.some(({ method }) => method === 'deleteWebhook'))
  })

  test('its errors carry neither the token nor the secret, which would be logged', async () => {
    for (const trouble of ['cut', 'busy'] as const) {
      telegram.trouble = trouble
      const error = await kind.activate!(channel()).then(
        () => undefined,
        (e) => e,
      )
      assert.match(error.message, /setWebhook/)
      const logged =
        inspect(errorToPlainObject(error), { depth: 10 }) + inspect(error, { depth: 10 })
      assert.doesNotMatch(logged, /ABC-DEF|'hook'|_channels/)
    }
  })

  test('reads a message, and downloads its photo only when it is asked for', async () => {
    const [inbound] = receive({
      update_id: 7,
      message: {
        message_id: 1,
        chat: { id: 55, type: 'private' },
        from: { id: 9, first_name: 'Ann' },
        caption: 'look',
        photo: [{ file_id: 'f', file_unique_id: 'u', width: 1, height: 1 }],
      },
    })
    assert.equal(inbound.id, '7')
    assert.deepEqual(inbound.connection, {
      id: '55',
      chatType: 'PRIVATE',
      channelName: 'TelegramChannel',
    })
    assert.deepEqual(telegram.calls, [])

    const message = (await read(inbound))!
    assert.deepEqual([message.text, message.senderName, message.senderId], ['look', 'Ann', '9'])
    assert.equal(
      message.images![0].base64Url,
      `data:image/jpeg;base64,${Buffer.from('a photo').toString('base64')}`,
    )
  })

  test('refuses a request without the secret, and skips other updates', () => {
    assert.throws(() => receive({ update_id: 1 }, 'guess'), /secret token/)
    assert.deepEqual(receive({ update_id: 1, edited_message: {} }), [])
  })

  test('answers in the topic of the message, as HTML', async () => {
    const [inbound] = receive({
      update_id: 8,
      message: {
        message_id: 1,
        chat: { id: -100, type: 'supergroup' },
        message_thread_id: 3,
        is_topic_message: true,
        text: 'hi',
      },
    })
    assert.equal(inbound.connection.chatType, 'GROUP')
    await inbound.reply!({ text: '**yes**' })
    assert.deepEqual(telegram.calls.at(-1)!.body, {
      chat_id: '-100',
      text: '<b>yes</b>',
      parse_mode: 'HTML',
      message_thread_id: 3,
    })

    const to = { ...inbound.connection, channelId: 'c1' }
    await kind.send(channel(), to, { text: 'news' })
    assert.equal(telegram.calls.at(-1)!.body.message_thread_id, undefined)
    await assert.rejects(kind.send(channel('1:x'), to, { text: 'news' }), ChannelRejectedError)
  })

  test('polls until it is told to stop', async () => {
    const received: IInboundMessage[] = []
    telegram.updates.push({
      update_id: 9,
      message: { message_id: 1, date: 0, chat: { id: 55, type: 'private' }, text: 'polled' },
    })
    const poll = kind.poll!(channel(), (messages) => received.push(...messages))
    const connected = poll.connect()
    await waitUntil(async () => received.length === 1, 3000, 5)
    assert.equal((await read(received[0]))!.text, 'polled')
    await poll.disconnect()
    await connected

    telegram.refused.length = 0
    const refused = kind.poll!(channel('1:x'), () => {})
    await assert.rejects(refused.connect(), ChannelRejectedError)
    // grammY asks two things at once, and would retry one that is cut off.
    await waitUntil(async () => telegram.refused.length === 2, 3000, 5)
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
})
