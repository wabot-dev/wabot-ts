import assert from 'node:assert/strict'
import test, { after, afterEach, before, beforeEach, describe } from 'node:test'

import { InMemoryLocker } from '@/addon/lock'
import { container, injectable } from '@/core/injection'
import { Locker } from '@/core/lock'
import { Chat, ChatRepository } from '@/feature/chat-bot'
import { waitUntil } from '@/testing'
import { TestChatRepository } from '@/testing/TestChatMemory'
import { drainChatControllers } from './chatTurns'
import { IChannelMessage } from './IChannelMessage'
import { IChatChannel } from './IChatChannel'
import type { IReceivedMessage } from './IReceivedMessage'
import { chatController, ControllerMetadataStore } from './metadata'
import { runChatControllers, stopChatControllers } from './runChatControllers'

class FakeChannelConfig {
  /** One result per connect(); the last one repeats. */
  constructor(readonly results: (() => void | Promise<void>)[]) {}
}

@injectable()
class FakeChannel implements IChatChannel {
  connects = 0
  disconnects = 0
  receive!: (message: IChannelMessage) => Promise<void>

  constructor(private config: FakeChannelConfig) {}

  listen(callback: (message: IChannelMessage) => Promise<void>): void {
    this.receive = callback
  }

  connect(): void | Promise<void> {
    const { results } = this.config
    return results[Math.min(this.connects++, results.length - 1)]!()
  }

  disconnect(): void | Promise<void> {
    this.disconnects++
  }

  say(id = 'ana'): Promise<void> {
    return this.receive({
      chatConnection: { id, channelName: 'FakeChannel', chatType: 'PRIVATE' },
      message: { text: 'hola' },
      reply: async () => {},
    })
  }
}

function fake(channelId?: string, ...results: (() => void | Promise<void>)[]) {
  return function (target: object, propertyKey: string) {
    container.resolve(ControllerMetadataStore).saveChannelMetadata({
      channelConstructor: FakeChannel,
      functionName: propertyKey,
      controllerConstructor: target.constructor as any,
      channelConfig: new FakeChannelConfig(results.length ? results : [() => {}]),
      channelId,
    })
  }
}

const chatIds: string[] = []
const unauthorized = async () => {
  throw new Error('401: Unauthorized')
}
const open = () => new Promise<void>(() => {}) // lasts as long as the connection

@chatController()
class TwoBotsController {
  constructor(private chat: Chat) {}

  @fake('sales')
  @fake('support')
  @fake()
  async onMessage(_: IReceivedMessage) {
    chatIds.push(this.chat.id)
  }
}

@chatController()
class BrokenChannelController {
  constructor(private chat: Chat) {}

  @fake(undefined, unauthorized)
  @fake()
  async onMessage(_: IReceivedMessage) {
    chatIds.push(this.chat.id)
  }
}

const finishTurn: (() => void)[] = []

@chatController()
class SlowController {
  @fake()
  async onMessage(_: IReceivedMessage) {
    await new Promise<void>((resolve) => finishTurn.push(resolve))
    chatIds.push('answered')
  }
}

@chatController()
class RecoveringController {
  @fake(undefined, unauthorized, unauthorized, open)
  async onMessage(_: IReceivedMessage) {}
}

@chatController()
class MisconfiguredController {
  @fake(undefined, () => {
    throw new Error('FAKE_TOKEN is required')
  })
  async onMessage(_: IReceivedMessage) {}
}

describe('runChatControllers', () => {
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => unhandled.push(reason)
  let channels: FakeChannel[] = []
  const run = (controller: any) =>
    (channels = runChatControllers([controller]) as unknown as FakeChannel[])

  before(() => {
    process.on('unhandledRejection', onUnhandled)
    container.register(Locker, { useToken: InMemoryLocker })
    container.registerInstance(
      ChatRepository,
      new TestChatRepository() as unknown as ChatRepository,
    )
  })
  after(() => {
    process.off('unhandledRejection', onUnhandled)
    container.clearInstances()
  })
  beforeEach(() => {
    chatIds.length = 0
    unhandled.length = 0
  })
  afterEach(() => stopChatControllers(channels))

  test('someone who writes to two channels with a channelId has a chat in each', async () => {
    const [plain, support, sales] = run(TwoBotsController)
    for (const channel of [plain, support, sales, plain, support, sales]) await channel!.say()

    assert.equal(new Set(chatIds.slice(0, 3)).size, 3)
    assert.deepEqual(chatIds.slice(3), chatIds.slice(0, 3)) // and comes back to each
  })

  test('a channel that cannot connect stops neither the process nor the others', async () => {
    const [healthy, broken] = run(BrokenChannelController)
    await new Promise((resolve) => setImmediate(resolve))

    assert.equal(broken!.connects, 1)
    assert.deepEqual(unhandled, [])
    await healthy!.say()
    assert.equal(chatIds.length, 1)
  })

  test('it connects again, waiting longer after each failure', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
    const settle = () => new Promise((resolve) => setImmediate(resolve))
    const [channel] = run(RecoveringController)

    await settle()
    t.mock.timers.tick(4_999)
    assert.equal(channel!.connects, 1)
    t.mock.timers.tick(1)
    assert.equal(channel!.connects, 2)

    await settle()
    t.mock.timers.tick(9_999)
    assert.equal(channel!.connects, 2)
    t.mock.timers.tick(1)
    assert.equal(channel!.connects, 3)

    await settle()
    t.mock.timers.tick(60 * 60_000)
    assert.equal(channel!.connects, 3) // connected: nothing left to retry
    assert.deepEqual(unhandled, [])
  })

  test('a disconnected channel is not connected again', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
    const [, broken] = run(BrokenChannelController)
    await new Promise((resolve) => setImmediate(resolve))
    await stopChatControllers(channels)
    t.mock.timers.tick(60 * 60_000)

    assert.equal(broken!.connects, 1)
    assert.equal(broken!.disconnects, 1)
  })

  test('a channel that fails to disconnect does not stop the others', async () => {
    const [first, second] = run(BrokenChannelController)
    first!.disconnect = unauthorized
    await stopChatControllers(channels)

    assert.equal(second!.disconnects, 1)
    await waitUntil(async () => true)
    assert.deepEqual(unhandled, [])
  })

  test('draining waits for the messages being handled, and those that follow', async () => {
    const [channel] = run(SlowController)
    const delivery = (async () => {
      await channel!.say('ana')
      await channel!.say('luis') // the next message of the same delivery
    })()
    let drained = false
    const draining = drainChatControllers().then(() => (drained = true))

    for (const turn of [0, 1]) {
      await waitUntil(async () => finishTurn.length === turn + 1)
      assert.equal(drained, false)
      finishTurn[turn]!()
    }
    await delivery
    await draining
    assert.equal(chatIds.length, 2)
    await drainChatControllers() // nothing left: returns at once
  })

  test('what connect() throws at startup is a configuration error, and is thrown', () => {
    channels = []
    assert.throws(() => runChatControllers([MisconfiguredController]), /FAKE_TOKEN is required/)
  })
})
