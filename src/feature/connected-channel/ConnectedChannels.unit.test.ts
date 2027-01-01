import '@/addon/connected-channel'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { Server } from 'node:http'
import { AddressInfo } from 'node:net'
import test, { type TestContext } from 'node:test'
import express from 'express'

import { InMemoryIdempotency } from '@/addon/idempotency'
import { InMemoryLocker } from '@/addon/lock'
import { description } from '@/core/description'
import { Env } from '@/core/env'
import { CustomError } from '@/core/error'
import { Idempotency } from '@/core/idempotency'
import { container, injectable } from '@/core/injection'
import { Secret, Secrets } from '@/core/secrets'
import { isModel, isNotEmpty, isOptional, isSecret, isString } from '@/core/validation'
import { Locker } from '@/core/lock'
import { ChatRepository } from '@/feature/chat-bot'
import {
  chatController,
  drainChatControllers,
  type IReceivedMessage,
} from '@/feature/chat-controller'
import { WebSocketRoutes } from '@/feature/http'
import { TestChatRepository, useMemoryRepositories, waitUntil } from '@/testing'
import { connectable } from './@connectable'
import { ActiveChannels } from './ActiveChannels'
import { CallReceiver } from './CallReceiver'
import { ChannelReceiver } from './ChannelReceiver'
import { ConnectableMetadataStore } from './ConnectableMetadataStore'
import { ConnectedChannel } from './ConnectedChannel'
import { ConnectedChannelRepository } from './ConnectedChannelRepository'
import { ConnectedChannels } from './ConnectedChannels'
import { CurrentChannel } from './CurrentChannel'
import {
  ChannelRejectedError,
  IActiveChannel,
  IChannelKind,
  IInboundMessage,
  IVoiceChannelKind,
} from './IChannelKind'

useMemoryRepositories()

class PigeonConfig {
  @isSecret()
  @description('The token of the pigeon')
  token!: Secret

  @isString()
  @isNotEmpty()
  @isOptional()
  greeting?: string

  @isString()
  coop!: string
}

/** A provider whose tokens are `<account>:<anything>`. */
class PigeonPost {
  calls: string[] = []
  activated: IActiveChannel<PigeonConfig>[] = []
  sent: { channel: string; to: string; text?: string }[] = []
  revoked = new Set<string>()
  down = false
  pollers = new Map<string, (messages: IInboundMessage[]) => void>()

  private check(config: PigeonConfig) {
    if (this.down) throw new Error('connect ECONNREFUSED')
    if (this.revoked.has(config.token.reveal())) throw new ChannelRejectedError('Bad token')
  }

  kind(polls = false): IChannelKind<PigeonConfig> {
    return {
      kind: polls ? 'polled-pigeon' : 'pigeon',
      title: 'Pigeon',
      config: PigeonConfig,
      fixed: { coop: 'north' },
      verify: async (config) => {
        this.calls.push('verify')
        this.check(config)
        assert.equal(config.coop, 'north')
        const account = config.token.reveal().split(':')[0]
        return { externalId: account, label: `@${account}` }
      },
      activate: async (channel) => {
        this.calls.push('activate')
        this.check(channel.config)
        this.activated.push(channel)
      },
      deactivate: async (channel) => {
        this.calls.push('deactivate')
        this.check(channel.config)
      },
      receive: (channel, request) => {
        const secret = request.header('x-pigeon-secret')
        if (!secret || !channel.webhook.secret.equals(secret)) {
          throw new CustomError({ httpCode: 401, message: 'Not a pigeon' })
        }
        return request.json<any[]>().map(({ id, from, text, photo }) => ({
          id,
          connection: { id: from, chatType: 'PRIVATE', channelName: 'PigeonChannel' },
          message: async () => {
            if (photo) await new Promise((resolve) => setTimeout(resolve, 60)) // to download it
            return { text }
          },
        }))
      },
      ...(polls
        ? {
            poll: (channel, receive) => {
              let end = () => {}
              return {
                connect: async () => {
                  this.pollers.set(channel.id, receive)
                  await new Promise<void>((resolve) => (end = resolve))
                },
                disconnect: async () => {
                  this.pollers.delete(channel.id)
                  end()
                },
              }
            },
          }
        : {}),
      send: async (channel, to, message) => {
        this.check(channel.config)
        this.sent.push({ channel: channel.id, to: to.id, text: message.text })
      },
    }
  }
}

const post = new PigeonPost()
const handled: { text?: string; channel?: string; chat?: string }[] = []

@injectable()
@chatController()
class PigeonController {
  constructor(private current: CurrentChannel) {}

  @connectable({ name: 'front-desk', channels: [post.kind(), post.kind(true)] })
  async onMessage(ctx: IReceivedMessage) {
    handled.push({ text: ctx.message.text, channel: this.current.channel?.name })
    await ctx.reply({ text: `echo ${ctx.message.text}` })
  }
}

function app(variables: Record<string, string> = {}) {
  const values: Record<string, string> = {
    WABOT_PUBLIC_URL: 'https://app.test',
    WABOT_SECRETS_KEY: key,
    ...variables,
  }
  const env = {
    requireString: (name: string, given?: { default?: string }) =>
      values[name] ?? given?.default ?? '',
  } as unknown as Env
  const connectables = container.resolve(ConnectableMetadataStore)
  const secrets = new Secrets(env)
  const locker = new InMemoryLocker()
  const active = new ActiveChannels(repository, secrets, locker)
  const routes = container.resolve(WebSocketRoutes)
  const calls = new CallReceiver(repository, connectables, active, routes)
  const receiver = new ChannelReceiver(repository, connectables, active, env, calls)
  return {
    receiver,
    channels: new ConnectedChannels(repository, connectables, active, receiver, secrets, locker),
  }
}

const key = randomBytes(32).toString('base64')
const repository = container.resolve(ConnectedChannelRepository)
const chats = new TestChatRepository()
container.registerInstance(ChatRepository, chats as unknown as ChatRepository)
container.registerInstance(Locker, new InMemoryLocker())
container.registerInstance(Idempotency, new InMemoryIdempotency())

let accounts = 0
const newAccount = () => `pigeon${++accounts}`
const pigeon = (config: object, name = 'My pigeon') => ({
  to: 'front-desk',
  kind: 'pigeon',
  name,
  config,
})

const failsWith = (code: string, httpCode: number) => (error: unknown) => {
  assert.ok(error instanceof CustomError, String(error))
  assert.deepEqual([error.code, error.httpCode], [code, httpCode])
  return true
}

/** Set up the pigeons in another way, until what it returns is called. */
function setUpWith(
  setUp: (channel: any, activate: (channel: any) => Promise<void>) => Promise<void>,
): () => void {
  const kind = container.resolve(ConnectableMetadataStore).getKind('front-desk', 'pigeon')!
  const activate = kind.activate!
  kind.activate = (channel: any) => setUp(channel, activate)
  return () => void (kind.activate = activate)
}

test.beforeEach(() => {
  post.calls.length = 0
  post.activated.length = 0
  post.sent.length = 0
  post.revoked.clear()
  post.down = false
  handled.length = 0
})

test.describe('ConnectedChannels', () => {
  const { channels } = app()

  test('offers the kinds of a @connectable, without what the app sets', () => {
    const [option] = channels.options('front-desk')
    assert.deepEqual(option, {
      kind: 'pigeon',
      title: 'Pigeon',
      schema: {
        type: 'object',
        properties: {
          token: { type: 'string', format: 'password', description: 'The token of the pigeon' },
          greeting: { type: 'string', minLength: 1 },
        },
        required: ['token'],
        additionalProperties: false,
      },
    })
    assert.throws(() => channels.options('nowhere'), /nowhere/)
  })

  test('connects, and stores no secret in the clear', async () => {
    const account = newAccount()
    const channel = await channels.connect({
      ...pigeon({ token: `${account}:s3cret`, greeting: 'coo' }),
      metadata: { team: 't1' },
    })

    assert.equal(channel.status, 'active')
    assert.equal(channel.label, `@${account}`)
    assert.equal(channel.receivesAt, 'https://app.test')
    assert.deepEqual(channel.config, { greeting: 'coo' })
    assert.deepEqual(post.calls, ['verify', 'activate'])

    const [active] = post.activated
    assert.equal(active.webhook.url, `https://app.test/_channels/pigeon/${channel.key}`)
    assert.equal(active.config.coop, 'north')

    const stored = JSON.stringify((await repository.findOrThrow(channel.id))['data'])
    assert.ok(!stored.includes('s3cret'))
    assert.ok(!stored.includes(active.webhook.secret.reveal()))
    assert.ok(!stored.includes('north'))
    const found = await repository.findByMetadata({ team: 't1' })
    assert.deepEqual(
      found.map(({ id }) => id),
      [channel.id],
    )
  })

  test('stores nothing when the configuration is not valid', async () => {
    const before = (await repository.findAll()).length
    await assert.rejects(channels.connect(pigeon({})), failsWith('CHANNEL_CONFIG_INVALID', 400))
    await assert.rejects(
      channels.connect(pigeon({ token: 'a:1', coop: 'south' })),
      failsWith('CHANNEL_CONFIG_FIXED', 400),
    )
    await assert.rejects(
      channels.connect({ ...pigeon({ token: 'a:1' }), kind: 'raven' }),
      failsWith('CHANNEL_KIND_NOT_OFFERED', 400),
    )
    assert.deepEqual(post.calls, [])

    post.revoked.add('a:1')
    await assert.rejects(channels.connect(pigeon({ token: 'a:1' })), (error: any) => {
      assert.equal(error.humanMessage, 'Bad token')
      return failsWith('CHANNEL_REJECTED', 422)(error)
    })
    post.down = true
    await assert.rejects(
      channels.connect(pigeon({ token: 'a:2' })),
      failsWith('CHANNEL_NOT_VERIFIED', 502),
    )
    assert.equal((await repository.findAll()).length, before)
  })

  test('connects an account once, also when it is asked twice at the same time', async () => {
    const account = newAccount()
    const results = await Promise.allSettled([
      channels.connect(pigeon({ token: `${account}:1` })),
      channels.connect(pigeon({ token: `${account}:2` })),
    ])
    assert.deepEqual(results.map(({ status }) => status).sort(), ['fulfilled', 'rejected'])
    const rejected = results.find((item) => item.status === 'rejected')!
    failsWith('CHANNEL_ALREADY_CONNECTED', 409)(rejected.reason)
  })

  test('asks the app for a secrets key and a public address', async () => {
    const config = { token: `${newAccount()}:1` }
    await assert.rejects(
      app({ WABOT_SECRETS_KEY: '' }).channels.connect(pigeon(config)),
      failsWith('SECRETS_KEY_MISSING', 503),
    )
    await assert.rejects(
      app({ WABOT_PUBLIC_URL: '' }).channels.connect(pigeon(config)),
      failsWith('PUBLIC_URL_MISSING', 503),
    )
    assert.deepEqual(post.calls, [])
  })

  test('comes back failing if the provider cannot be set up, and resume tries again', async () => {
    const token = `${newAccount()}:1`
    const restore = setUpWith(async () => {
      throw new Error('the coop is closed')
    })
    const channel = await channels.connect(pigeon({ token })).finally(restore)
    assert.equal(channel.status, 'failing')
    assert.match(channel.lastError!, /coop is closed/)
    assert.ok(channel.failingSince)

    const resumed = await channels.resume(channel.id)
    assert.equal(resumed.status, 'active')
    assert.equal(resumed.lastError, undefined)
    assert.equal(resumed.failingSince, undefined)
  })

  /** The provider takes a while to set up a channel: until `finish`. */
  function slowly(t: TestContext) {
    let end: (() => void) | undefined
    const restore = setUpWith(async (channel, activate) => {
      await new Promise<void>((resolve) => (end = resolve))
      end = undefined
      await activate(channel)
    })
    t.after(restore)
    return {
      restore,
      isSettingUp: () => waitUntil(async () => end !== undefined, 2000, 5),
      finish: () => end!(),
    }
  }

  test('paused while it is being set up, it stays paused', async (t) => {
    const account = newAccount()
    const { isSettingUp, finish, restore } = slowly(t)
    const connecting = channels.connect(pigeon({ token: `${account}:1` }))
    await isSettingUp()
    const stored = await repository.findOneByKindAndExternalId('pigeon', account)
    const { id } = stored!
    assert.equal((await channels.pause(id)).status, 'paused')
    finish()
    assert.equal((await connecting).status, 'paused')

    const resuming = channels.resume(id)
    await isSettingUp()
    await channels.pause(id)
    finish()
    assert.equal((await resuming).status, 'paused')

    restore()
    const resumed = await channels.resume(id)
    assert.deepEqual([resumed.status, resumed.lastError], ['active', undefined])
  })

  test('removed while it is being set up, nothing is left at the provider', async (t) => {
    const account = newAccount()
    const { isSettingUp, finish } = slowly(t)
    const connecting = channels.connect(pigeon({ token: `${account}:1` }))
    await isSettingUp()
    const { id } = (await repository.findOneByKindAndExternalId('pigeon', account))!
    const removing = channels.remove(id)
    finish()
    await Promise.all([connecting, removing])
    assert.deepEqual(post.calls, ['verify', 'activate', 'deactivate'])
    assert.equal(await repository.find(id), null)
  })

  test('one that was not set up goes on failing though it can send', async () => {
    const restore = setUpWith(async () => {
      throw new Error('the coop is closed')
    })
    const connecting = channels.connect(pigeon({ token: `${newAccount()}:1` }))
    const { id } = await connecting.finally(restore)
    const to = { id: 'ana', chatType: 'PRIVATE' as const, channelName: 'x', channelId: id }
    await channels.send(to, { text: 'hi' })
    const stored = await repository.findOrThrow(id)
    assert.deepEqual([stored.status, stored.lastError], ['failing', 'the coop is closed'])
    assert.equal((await channels.resume(id)).status, 'active')
  })

  test('configure keeps what is not given, and the account', async () => {
    const account = newAccount()
    const { id } = await channels.connect(pigeon({ token: `${account}:1`, greeting: 'coo' }))

    const changed = await channels.configure(id, { token: `${account}:2` })
    assert.deepEqual(changed.config, { greeting: 'coo' })
    assert.equal(post.activated.at(-1)!.config.token.reveal(), `${account}:2`)

    await channels.configure(id, { greeting: 'hey' })
    assert.equal(post.activated.at(-1)!.config.token.reveal(), `${account}:2`)
    assert.equal(post.activated.at(-1)!.config.greeting, 'hey')

    await assert.rejects(
      channels.configure(id, { token: `${newAccount()}:1` }),
      failsWith('CHANNEL_ACCOUNT_CHANGED', 409),
    )
  })

  test('configure works after the secrets key was lost', async () => {
    const account = newAccount()
    const { id } = await channels.connect(pigeon({ token: `${account}:1` }))
    const other = app({ WABOT_SECRETS_KEY: randomBytes(32).toString('base64') }).channels

    const failing = await other.resume(id)
    assert.equal(failing.status, 'failing')

    const changed = await other.configure(id, { token: `${account}:2` })
    assert.equal(changed.status, 'active', changed.lastError)
  })

  test('configure does not start a paused channel', async () => {
    const account = newAccount()
    const { id } = await channels.connect(pigeon({ token: `${account}:1` }))
    await channels.pause(id)
    post.calls.length = 0
    const changed = await channels.configure(id, { token: `${account}:2` })
    assert.equal(changed.status, 'paused')
    assert.deepEqual(post.calls, ['verify'])
  })

  test('removes a channel, also when its token no longer works', async () => {
    const token = `${newAccount()}:1`
    const { id } = await channels.connect(pigeon({ token }))
    post.revoked.add(token)
    await channels.remove(id)
    assert.ok(post.calls.includes('deactivate'))
    assert.equal(await repository.find(id), null)

    post.revoked.clear()
    await channels.connect(pigeon({ token }))
  })

  test('is not removed while the provider is down, unless it is forced', async () => {
    const { id } = await channels.connect(pigeon({ token: `${newAccount()}:1` }))
    post.down = true
    await assert.rejects(channels.remove(id), failsWith('CHANNEL_NOT_REMOVED', 502))
    assert.equal((await repository.findOrThrow(id)).status, 'active')
    await channels.remove(id, { force: true })
    assert.equal(await repository.find(id), null)
  })

  test('sends to a chat, and follows whether the provider accepts it', async () => {
    const token = `${newAccount()}:1`
    const { id } = await channels.connect(pigeon({ token }))
    const to = {
      id: 'ann',
      chatType: 'PRIVATE',
      channelName: 'PigeonChannel',
      channelId: id,
    } as const

    await channels.send(to, { text: 'hi' })
    assert.deepEqual(post.sent, [{ channel: id, to: 'ann', text: 'hi' }])

    post.revoked.add(token)
    await assert.rejects(channels.send(to, { text: 'hi' }), failsWith('CHANNEL_REJECTED', 422))
    const failing = await repository.findOrThrow(id)
    assert.deepEqual([failing.status, failing.lastError], ['failing', 'Bad token'])

    post.revoked.clear()
    await channels.send(to, { text: 'hi' })
    assert.equal((await repository.findOrThrow(id)).status, 'active')

    // A network failure says nothing about the credentials.
    post.down = true
    await assert.rejects(channels.send(to, { text: 'hi' }), /ECONNREFUSED/)
    assert.equal((await repository.findOrThrow(id)).status, 'active')

    await channels.pause(id)
    await assert.rejects(channels.send(to, { text: 'hi' }), failsWith('CHANNEL_PAUSED', 409))
    await assert.rejects(
      channels.send({ ...to, channelId: undefined }, { text: 'hi' }),
      /channelId/,
    )
  })
})

test.describe('the webhook of the connected channels', () => {
  const { channels, receiver } = app()
  let server: Server
  let url: string

  test.before(async () => {
    const web = express()
    receiver.mount(web)
    server = web.listen(0)
    await new Promise((resolve) => server.once('listening', resolve))
    url = `http://localhost:${(server.address() as AddressInfo).port}`
  })
  test.after(() => new Promise((resolve) => server.close(resolve)))

  const deliver = (
    channel: ConnectedChannel,
    body: unknown,
    { kind = 'pigeon', key = channel.key, secret = secretOf(channel) } = {},
  ) =>
    fetch(`${url}/_channels/${kind}/${key}`, {
      method: 'POST',
      headers: { 'x-pigeon-secret': secret },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }).then(({ status }) => status)

  const secretOf = (channel: ConnectedChannel) =>
    post.activated.find(({ id }) => id === channel.id)!.webhook.secret.reveal()

  const connect = (name?: string) => channels.connect(pigeon({ token: `${newAccount()}:1` }, name))

  test('gives each message to the method, with its channel, and answers by it', async () => {
    const [one, two] = [await connect('One'), await connect('Two')]
    const letter = { id: 'm1', from: 'ann', text: 'hello' }
    assert.equal(await deliver(one, [letter]), 200)
    // The same ids in another channel are another message and another chat.
    assert.equal(await deliver(two, [letter]), 200)
    await waitUntil(async () => post.sent.length === 2, 2000, 5)

    assert.deepEqual(handled, [
      { text: 'hello', channel: 'One' },
      { text: 'hello', channel: 'Two' },
    ])
    assert.deepEqual(post.sent, [
      { channel: one.id, to: 'ann', text: 'echo hello' },
      { channel: two.id, to: 'ann', text: 'echo hello' },
    ])
    const connection = { id: 'ann', chatType: 'PRIVATE', channelName: 'PigeonChannel' } as const
    const chatOne = await chats.findByConnection({ ...connection, channelId: one.id })
    const chatTwo = await chats.findByConnection({ ...connection, channelId: two.id })
    assert.ok(chatOne && chatTwo && chatOne.id !== chatTwo.id)
  })

  test('what arrives says that it is set up, whatever the provider answered', async () => {
    const restore = setUpWith(async (channel, activate) => {
      await activate(channel)
      throw new Error('the connection was lost')
    })
    const connecting = channels.connect(pigeon({ token: `${newAccount()}:1` }))
    const channel = await connecting.finally(restore)
    assert.equal(channel.status, 'failing')
    await deliver(channel, [{ id: 'first', from: 'ana', text: 'hola' }])
    await waitUntil(async () => (await repository.findOrThrow(channel.id)).status === 'active')
  })

  test('a question does not overtake the photo it is about', async () => {
    const channel = await connect()
    await deliver(channel, [{ id: 'm1', from: 'ann', text: 'photo', photo: true }])
    await deliver(channel, [{ id: 'm2', from: 'ann', text: 'what is it?' }])
    await deliver(channel, [{ id: 'm3', from: 'bob', text: 'hi' }]) // he does not wait for her
    await drainChatControllers()
    assert.deepEqual(
      handled.map(({ text }) => text),
      ['hi', 'photo', 'what is it?'],
    )
  })

  test('handles once a message that comes twice', async () => {
    const channel = await connect()
    const letter = { id: 'm1', from: 'ann', text: 'once' }
    assert.equal(await deliver(channel, [letter]), 200)
    assert.equal(await deliver(channel, [letter]), 200)
    await drainChatControllers()
    assert.equal(handled.length, 1)
  })

  test('refuses what does not come from the provider', async () => {
    const channel = await connect()
    const body = [{ id: 'm1', from: 'ann', text: 'x' }]
    assert.equal(await deliver(channel, body, { secret: 'guess' }), 401)
    assert.equal(await deliver(channel, body, { key: 'guess' }), 404)
    assert.equal(await deliver(channel, body, { kind: 'polled-pigeon' }), 404)
    assert.equal(await deliver(channel, '{'), 400)
    assert.equal(handled.length, 0)
  })

  test('ignores what comes while it is paused, and nothing after it is removed', async () => {
    const channel = await connect()
    const body = [{ id: 'm1', from: 'ann', text: 'x' }]
    await channels.pause(channel.id)
    assert.equal(await deliver(channel, body), 200)
    await drainChatControllers()
    assert.equal(handled.length, 0)

    await channels.resume(channel.id)
    assert.equal(await deliver(channel, body), 200)
    await drainChatControllers()
    assert.equal(handled.length, 1)

    await channels.remove(channel.id)
    assert.equal(await deliver(channel, body), 404)
  })

  test('fails, and tells it to deliver later, when the stored credentials do not open', async () => {
    const channel = await connect()
    const other = app({ WABOT_SECRETS_KEY: randomBytes(32).toString('base64') })
    await assert.rejects(
      other.receiver.receive('pigeon', channel.key, {
        rawBody: '[]',
        header: () => secretOf(channel),
        json: <T>() => [] as T,
      }),
      failsWith('CHANNEL_NOT_OPENED', 503),
    )
    const { status, lastError } = await repository.findOrThrow(channel.id)
    assert.equal(status, 'failing')
    assert.match(lastError!, /give them again/)
  })

  test('asks the provider to deliver later while the app stops', async () => {
    const stopping = app()
    const channel = await stopping.channels.connect(pigeon({ token: `${newAccount()}:1` }))
    await stopping.receiver.stop()
    await assert.rejects(
      stopping.receiver.receive('pigeon', channel.key, {
        rawBody: '[]',
        header: () => secretOf(channel),
        json: <T>() => [] as T,
      }),
      (error: any) => error.httpCode === 503,
    )
  })
})

test.describe('polling, without a public address', () => {
  test('starts and stops with the channel', async () => {
    const { channels, receiver } = app({ WABOT_PUBLIC_URL: '' })
    const channel = await channels.connect({
      ...pigeon({ token: `${newAccount()}:1` }),
      kind: 'polled-pigeon',
    })
    assert.equal(channel.receivesAt, 'polling')
    assert.deepEqual(post.calls, ['verify']) // no webhook to set up
    const letter = {
      id: 'm1',
      connection: { id: 'ann', chatType: 'PRIVATE', channelName: 'PigeonChannel' } as const,
      message: { text: 'polled' },
    }
    post.pollers.get(channel.id)!([letter])
    await waitUntil(async () => post.sent.length === 1, 2000, 5)
    assert.equal(handled[0].text, 'polled')

    await channels.pause(channel.id)
    post.pollers.get(channel.id)?.([{ ...letter, id: 'm2' }])
    await new Promise((resolve) => setTimeout(resolve, 20))
    await drainChatControllers()
    assert.equal(handled.length, 1)

    await channels.resume(channel.id)
    assert.ok(post.pollers.has(channel.id))
    await receiver.stop()
    assert.ok(!post.pollers.has(channel.id))
  })

  test('never in production', async () => {
    const { NODE_ENV } = process.env
    process.env.NODE_ENV = 'production'
    try {
      await assert.rejects(
        app({ WABOT_PUBLIC_URL: '' }).channels.connect({
          ...pigeon({ token: `${newAccount()}:1` }),
          kind: 'polled-pigeon',
        }),
        failsWith('PUBLIC_URL_MISSING', 503),
      )
    } finally {
      if (NODE_ENV === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = NODE_ENV
    }
  })
})

test.describe('@connectable', () => {
  test('refuses a repeated name or kind', () => {
    assert.throws(() => {
      class Other {
        @connectable({ name: 'front-desk', channels: [post.kind()] })
        async onMessage() {}
      }
      return Other
    }, /PigeonController\.onMessage already has that name/)
    assert.throws(() => {
      class Other {
        @connectable({ name: 'other', channels: [post.kind(), post.kind()] })
        async onMessage() {}
      }
      return Other
    }, /'pigeon' is twice/)
  })

  test('refuses calls that would not work', () => {
    const phone: IVoiceChannelKind = {
      kind: 'owl-phone',
      title: 'Owl phone',
      config: PigeonConfig,
      verify: async () => ({ externalId: '1', label: 'Owl' }),
      answer: () => ({ contentType: 'text/plain', body: '' }),
      decline: () => ({ contentType: 'text/plain', body: '' }),
      connect: () => Promise.reject(new Error('no')),
    }
    const declare = (config: object) => () => {
      class Other {
        @connectable({ name: 'calls', channels: [phone], ...config })
        async onCall() {}
      }
      return Other
    }
    const unavailable = { text: 'Later', language: 'spanish' }
    assert.throws(declare({ channels: [phone, post.kind()] }), /need a method each/)
    assert.throws(declare({ maxSeconds: 0 }), /maxSeconds must be more than 0/)
    assert.throws(declare({ unavailable }), /'spanish' is no language with its region/)
    assert.doesNotThrow(declare({ unavailable: { text: 'Later', language: 'es-419' } }))
  })

  test('refuses a secret inside another field, which could not be sealed', () => {
    class Inner {
      @isSecret() password!: Secret
    }
    class NestedConfig {
      @isModel(Inner) login!: Inner
    }
    const kind = { ...post.kind(), config: NestedConfig, fixed: {} } as IChannelKind
    const active = container.resolve(ActiveChannels)
    const config = active.validate(kind, { login: { password: 'x' } })
    assert.throws(() => active.seal(kind, 'k', config), /only a field itself can be @isSecret/)
  })
})

test('CurrentChannel is empty for a message of a fixed channel', () => {
  const current = container.resolve(CurrentChannel)
  assert.equal(current.channel, undefined)
  assert.throws(() => current.require(), /connected channel/)
  assert.ok(PigeonController)
})
