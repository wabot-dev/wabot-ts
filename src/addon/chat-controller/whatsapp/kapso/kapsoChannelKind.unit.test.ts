import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'

import { Secret } from '@/core/secrets'
import { ChannelRejectedError, IActiveChannel, IInboundMessage } from '@/feature/connected-channel'
import { kapsoChannel, KapsoConnectConfig } from './kapsoChannelKind'

const NUMBERS = 'https://api.kapso.ai/platform/v1/whatsapp/phone_numbers'

/** Kapso's API, with one number in one project. */
const kapso = {
  requests: [] as { method: string; url: string; body?: any }[],
  webhooks: [] as { id: string; url: string }[],
  async fetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
    const url = String(input)
    const method = init.method ?? 'GET'
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    kapso.requests.push({ method, url, body })
    if (new Headers(init.headers).get('x-api-key') !== 'good') {
      return Response.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (!url.startsWith(`${NUMBERS}/777`)) {
      return url.startsWith(NUMBERS)
        ? Response.json({ error: 'Not found' }, { status: 404 })
        : Response.json({ messages: [] })
    }
    if (url === `${NUMBERS}/777`) {
      return Response.json({
        data: { phone_number_id: '777', display_phone_number: '+57 300 111 2233' },
      })
    }
    if (method === 'GET') {
      const part = new URL(url).searchParams.get('url_contains') ?? ''
      return Response.json({ data: kapso.webhooks.filter((item) => item.url.includes(part)) })
    }
    if (method === 'POST') {
      kapso.webhooks.push({ id: `w${kapso.webhooks.length}`, url: body.whatsapp_webhook.url })
    }
    if (method === 'DELETE') {
      kapso.webhooks = kapso.webhooks.filter(({ id }) => !url.endsWith(`/${id}`))
      return new Response(null, { status: 204 })
    }
    return Response.json({ data: {} })
  },
}

const channel = (
  apiKey = 'good',
  url = 'https://app.test/_channels/kapso/k1',
): IActiveChannel<KapsoConnectConfig> => ({
  id: 'c1',
  name: 'Sales',
  externalId: '777',
  config: { apiKey: new Secret(apiKey), phoneNumberId: '777' },
  webhook: { url, secret: new Secret('hook') },
})

test.describe('kapsoChannel', () => {
  const kind = kapsoChannel()
  const { fetch } = globalThis
  test.before(() => {
    globalThis.fetch = kapso.fetch as typeof globalThis.fetch
  })
  test.after(() => {
    globalThis.fetch = fetch
  })
  test.beforeEach(() => {
    kapso.requests.length = 0
  })

  test('says which number it is, and refuses a wrong key or number', async () => {
    assert.deepEqual(await kind.verify(channel().config), {
      externalId: '777',
      label: '+57 300 111 2233',
    })
    const rejects = (config: KapsoConnectConfig, reason: RegExp) =>
      assert.rejects(kind.verify(config), (error) => {
        assert.ok(error instanceof ChannelRejectedError)
        assert.match(error.humanMessage!, reason)
        return true
      })
    await rejects(channel('bad').config, /API key/)
    await rejects({ apiKey: new Secret('good'), phoneNumberId: '888' }, /not in the Kapso project/)
  })

  test('creates one webhook, moves it, and removes only its own', async () => {
    kapso.webhooks = [{ id: 'other', url: 'https://elsewhere.test/' }]
    await kind.activate!(channel())
    assert.deepEqual(kapso.requests.at(-1), {
      method: 'POST',
      url: `${NUMBERS}/777/webhooks`,
      body: {
        whatsapp_webhook: {
          url: 'https://app.test/_channels/kapso/k1',
          secret_key: 'hook',
          events: ['whatsapp.message.received'],
          active: true,
          buffer_enabled: false,
          payload_version: 'v2',
        },
      },
    })

    await kind.activate!(channel('good', 'https://new.test/_channels/kapso/k1'))
    assert.equal(kapso.requests.at(-1)!.method, 'PATCH')
    assert.equal(kapso.webhooks.length, 2)

    await kind.deactivate!(channel())
    assert.deepEqual(
      kapso.webhooks.map(({ id }) => id),
      ['other'],
    )
  })

  test('does not touch the webhooks of others if Kapso does not filter them', async (t) => {
    kapso.webhooks = [{ id: 'other', url: 'https://elsewhere.test/' }]
    const fake = globalThis.fetch
    t.after(() => (globalThis.fetch = fake))
    globalThis.fetch = (url, init) => fake(String(url).replace(/url_contains=[^&]*/, ''), init)

    await kind.activate!(channel())
    assert.equal(kapso.requests.at(-1)!.method, 'POST')
    await kind.deactivate!(channel())
    assert.deepEqual(kapso.webhooks, [{ id: 'other', url: 'https://elsewhere.test/' }])
  })

  const receive = (body: object, signature?: string, event = 'whatsapp.message.received') => {
    const rawBody = JSON.stringify(body)
    const headers: Record<string, string> = {
      'x-webhook-signature':
        signature ?? createHmac('sha256', 'hook').update(rawBody).digest('hex'),
      'x-webhook-event': event,
    }
    return kind.receive(channel(), {
      rawBody,
      header: (name) => headers[name],
      json: () => body as any,
    }) as IInboundMessage[]
  }
  const text = (id: string, body: string) => ({
    message: { id, type: 'text', from: '573001112233', text: { body } },
    conversation: { contact_name: 'Ann' },
    phone_number_id: '777',
  })

  test('reads one message or a batch', () => {
    const [inbound] = receive(text('m1', 'hi'))
    assert.equal(inbound.id, 'm1')
    assert.deepEqual(inbound.connection, {
      id: '+573001112233',
      chatType: 'PRIVATE',
      channelName: 'WhatsAppByKapsoChannel',
    })
    assert.equal((inbound.message as any).text, 'hi')
    assert.equal((inbound.message as any).senderName, 'Ann')

    const batch = receive({ batch: true, data: [text('m1', 'a'), text('m2', 'b')] })
    assert.deepEqual(
      batch.map(({ id }) => id),
      ['m1', 'm2'],
    )
    assert.deepEqual(receive({}, undefined, 'whatsapp.message.sent'), [])
  })

  test('refuses what Kapso did not sign', () => {
    assert.throws(() => receive(text('m1', 'hi'), ''), /signature/)
    assert.throws(() => receive(text('m1', 'hi'), 'ab'.repeat(32)), /signature/)
  })

  test('sends, and says when the key is no longer accepted', async () => {
    const to = {
      id: '+573001112233',
      chatType: 'PRIVATE',
      channelName: 'WhatsAppByKapsoChannel',
    } as const
    await kind.send(channel(), to, { text: 'hi' })
    assert.match(kapso.requests.at(-1)!.url, /\/777\/messages$/)
    await assert.rejects(kind.send(channel('bad'), to, { text: 'hi' }), ChannelRejectedError)
  })

  test("with the app's own key, users are not asked for one", () => {
    assert.deepEqual(kapsoChannel({ apiKey: 'good' }).fixed, { apiKey: 'good' })
    assert.deepEqual(kind.fixed, {})
  })
})
