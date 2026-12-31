import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import { type AddressInfo } from 'node:net'
import { once } from 'node:events'
import { WebSocket } from 'ws'

import { InMemoryIdempotency } from '@/addon/idempotency/InMemoryIdempotency'
import { telegramChannel } from '@/addon/chat-controller/telegram'
import { twilioVoiceChannel } from '@/addon/voice-call/twilio'
import { webVoice } from '@/addon/voice-call/web'
import { description } from '@/core/description'
import { CustomError } from '@/core/error'
import { Idempotency } from '@/core/idempotency'
import { container, injectable } from '@/core/injection'
import { Logger } from '@/core/logger'
import { isNotEmpty, maxLength } from '@/core/validation'
import { Behaviors, behaviorTests, checkBehaviors, CurrentBehavior } from '@/feature/behavior'
import { ChatBot, chatBot } from '@/feature/chat-bot'
import { chatController } from '@/feature/chat-controller'
import {
  connectable,
  type ConnectedChannel,
  CurrentChannel,
  IChannelRequest,
} from '@/feature/connected-channel'
import { HttpServerProvider } from '@/feature/http'
import { type IMindset, mindset } from '@/feature/mindset'
import { tools } from '@/feature/tool'
import {
  type IRealtimeFunctionCall,
  type IVoiceCall,
  RealtimeVoiceEngine,
  runVoiceControllers,
  stopVoiceControllers,
  VoiceBot,
  voiceBot,
  voiceController,
} from '@/feature/voice-call'
import { createBehaviorTestHarness, createConnectedChannelsHarness } from '@/testing'
import { CallReceiver } from './CallReceiver'

class Greeting {
  @isNotEmpty()
  @maxLength(40)
  @description('Name')
  name!: string
}

const cases = [{ name: 'greets', caller: 'Eva', expect: 'It greets.' }]

let ran = 0

@tools()
class HoursTools {
  @description('Hours')
  async getHours() {
    ran++
    return 'real'
  }
}

@injectable()
class VoiceMindset implements IMindset {
  constructor(private behavior: CurrentBehavior<Greeting>) {}
  async describe() {
    const { name } = await this.behavior.values()
    return {
      identity: { name, language: 'english' },
      context: '',
      skills: '',
      limits: '',
      workflow: '',
    }
  }
  async models() {
    return { realtime: [{ provider: 'x', model: 'm' }], llm: [{ model: 'j' }] }
  }
}

@mindset({
  tools: [HoursTools],
  behavior: {
    name: 'greeting',
    values: Greeting,
    tests: behaviorTests({
      cases,
      simulate: [[HoursTools, { getHours: async () => 'simulated' }]],
    }),
  },
})
class GreetingMindset extends VoiceMindset {}

@mindset({
  behavior: { name: 'other-greeting', values: Greeting, tests: behaviorTests({ cases }) },
})
class OtherMindset extends VoiceMindset {}

const calls: { test: boolean; version?: number; channel?: string; call: IVoiceCall }[] = []

@voiceController()
class PhoneController {
  constructor(
    @voiceBot(GreetingMindset) private bot: VoiceBot,
    private behavior: CurrentBehavior<Greeting>,
    private channel: CurrentChannel,
  ) {}

  @webVoice({ path: '/voice/behavior' })
  @connectable({ name: 'behavior-phone', channels: [twilioVoiceChannel()] })
  async onCall(call: IVoiceCall) {
    const { isTest, version } = this.behavior
    calls.push({ test: isTest, version, channel: this.channel.channel?.id, call })
    await this.bot.answer(call)
  }
}

@voiceController()
class OtherController {
  constructor(@voiceBot(OtherMindset) private bot: VoiceBot) {}
  async onCall(call: IVoiceCall) {
    await this.bot.answer(call)
  }
}

const harness = createConnectedChannelsHarness({ controller: PhoneController })
const agents = createBehaviorTestHarness({ mindset: GreetingMindset })
const code = (expected: string) => (error: unknown) =>
  error instanceof CustomError && error.code === expected
let numbers = 0
const connect = (behaviorId?: string) =>
  harness.channels.connect({
    to: 'behavior-phone',
    kind: 'twilio',
    name: 'Main',
    config: {
      accountSid: `AC${'a'.repeat(32)}`,
      authToken: 'x'.repeat(32),
      number: `+1555000${1000 + numbers++}`,
    },
    behaviorId,
  })
const nameOf = async (channel: ConnectedChannel) =>
  /your name is (\w+)/.exec((await harness.call(channel))!.session!.instructions)![1]

test.describe('a channel with a behavior', () => {
  test('answers with the version that is published', async () => {
    const { id } = await agents.publish({ values: { name: 'Lola' } })
    const channel = await connect(id)
    assert.equal(channel.behaviorId, id)
    assert.equal(await nameOf(channel), 'Lola')

    await agents.behaviors.save(id, { values: { name: 'Eva' } })
    assert.equal(await nameOf(channel), 'Lola', 'the draft answers nobody')
    await agents.behaviors.testNow(id, 2)
    await agents.behaviors.publish(id, 2)
    assert.equal(await nameOf(channel), 'Eva')
    assert.deepEqual(
      calls.splice(0).map(({ version, test, channel }) => [version, test, channel]),
      [1, 1, 2].map((version) => [version, false, channel.id]),
    )
    await agents.behaviors.restore(id, 1)
    assert.equal(await nameOf(channel), 'Lola')

    const other = await agents.publish({ values: { name: 'Ana' } })
    await harness.channels.setBehavior(channel.id, other.id)
    assert.equal(await nameOf(channel), 'Ana')
  })

  test('is not connected with one that could not answer it', async () => {
    await assert.rejects(connect(), code('BEHAVIOR_MISSING'))
    await assert.rejects(connect('nothing'), code('BEHAVIOR_NOT_OFFERED'))
    const others = createBehaviorTestHarness({ mindset: OtherMindset })
    const { id } = await others.publish({ values: { name: 'Lola' } })
    await assert.rejects(connect(id), code('BEHAVIOR_NOT_OFFERED'))
    const mine = await agents.publish({ values: { name: 'Lola' } })
    const channel = await connect(mine.id)
    await assert.rejects(harness.channels.setBehavior(channel.id, id), code('BEHAVIOR_NOT_OFFERED'))
  })

  test('says that nobody can answer until there is a version published', async () => {
    const { id } = await agents.behaviors.create({ of: GreetingMindset, values: { name: 'Lola' } })
    const channel = await connect(id)
    await assert.rejects(harness.call(channel), code('BEHAVIOR_NOT_PUBLISHED'))

    const receiver = (harness as any).calls as CallReceiver
    const kind = twilioVoiceChannel()
    const answer = () =>
      receiver.answer(
        channel,
        { ...kind, answer: () => ({ contentType: 'x', body: 'yes' }), decline: () => declined },
        {} as IChannelRequest,
      )
    const declined = { contentType: 'x', body: 'no' }
    assert.equal((await answer()).body, 'no')
    const stored = await harness.repository.findOrThrow(channel.id)
    assert.equal(stored.status, 'active', 'nothing is wrong with the number')
    await agents.behaviors.testNow(id, 1)
    await agents.behaviors.publish(id, 1)
    const opened = receiver as any
    opened.open = () => ({})
    assert.equal((await answer()).body, 'yes')
  })
})

test('from a page, somebody talks to a draft, and no real tool runs', async (t) => {
  process.env.WABOT_SECRETS_KEY = randomBytes(32).toString('base64')
  container.registerInstance(Idempotency, new InMemoryIdempotency())
  const sessions: { instructions: string; call: (call: IRealtimeFunctionCall) => void }[] = []
  const results: string[] = []
  container.registerInstance(RealtimeVoiceEngine, {
    open: async ({ instructions }: { instructions: string }) => {
      const session = {
        instructions,
        call: (_: IRealtimeFunctionCall) => {},
        submitToolResult: (_: string, result: string) => void results.push(result),
        onFunctionCall: (listener: (call: IRealtimeFunctionCall) => void) => {
          session.call = listener
        },
        ...Object.fromEntries(
          'appendAudio createResponse cancelResponse sendUserText close onAudio onSpeechStarted onClose onError'
            .split(' ')
            .map((name) => [name, () => {}]),
        ),
      }
      sessions.push(session)
      return session
    },
  } as any)
  const provider = container.resolve(HttpServerProvider)
  provider.deferListen() // on a free port instead
  const channels = runVoiceControllers([PhoneController])
  const server = provider.getHttpServer()
  await once(server.listen(0), 'listening')
  const { port } = server.address() as AddressInfo
  process.env.WABOT_PUBLIC_URL = `http://127.0.0.1:${port}`
  t.after(() => {
    stopVoiceControllers(channels)
    server.closeAllConnections()
    server.close()
  })
  const talk = async (url: string) => {
    calls.length = sessions.length = results.length = 0
    const ws = new WebSocket(url)
    await once(ws, 'message')
    while (sessions.length === 0) await new Promise((resolve) => setTimeout(resolve, 5))
    await new Promise((resolve) => setTimeout(resolve, 10))
    sessions[0].call({ callId: '1', name: 'getHours', arguments: '{}' })
    while (results.length === 0) await new Promise((resolve) => setTimeout(resolve, 5))
    ws.close()
  }

  const { behaviors } = agents
  const metadata = { teamId: 't1' }
  const { id } = await agents.publish({ values: { name: 'Lola' }, metadata })
  await behaviors.save(id, { values: { name: 'Eva' } })
  const link = await behaviors.testCall(id, 2, { maxSeconds: 30 })
  assert.equal(link.maxSeconds, 30)
  assert.match(link.url, /\/voice\/behavior\?/)
  await talk(link.url)
  assert.match(sessions[0].instructions, /your name is Eva/)
  assert.deepEqual(results, ['simulated'])
  assert.equal(ran, 0)
  assert.deepEqual([calls[0].test, calls[0].version, calls[0].channel], [true, 2, undefined])
  assert.deepEqual(calls[0].call.connection.metadata, metadata)
  assert.equal(calls[0].call.connection.from, 'test')

  await assert.rejects(behaviors.testCall(id, 7), code('BEHAVIOR_VERSION_NOT_FOUND'))

  // And as the number of a channel: the version that is published, for real.
  const { WebVoiceCalls } = await import('@/addon/voice-call/web')
  const web = container.resolve(WebVoiceCalls)
  const channel = await connect(id)
  await talk((await web.create({ caller: 'u1', channelId: channel.id })).url)
  assert.match(sessions[0].instructions, /your name is Lola/)
  assert.deepEqual(results, ['real'])
  assert.equal(calls[0].channel, channel.id)

  // What comes in a request cannot ask for a draft.
  const body = { behavior: { id, version: 2 }, channelId: channel.id }
  await talk((await web.create({ caller: 'u1', ...body })).url)
  assert.match(sessions[0].instructions, /your name is Lola/)

  const draft = await behaviors.create({ of: GreetingMindset, values: { name: 'x' } })
  const silent = await connect(draft.id)
  await assert.rejects(
    web.create({ caller: 'u1', channelId: silent.id }),
    code('BEHAVIOR_NOT_PUBLISHED'),
  )
})

test.describe('checkBehaviors', () => {
  const declared = (behavior: object, extra: object = {}) => {
    @mindset({ ...extra, behavior: behavior as any })
    class Declared extends VoiceMindset {}
    return Declared
  }

  test('finds what is wrong before a user does', async () => {
    const stop = await checkBehaviors()
    assert.equal(typeof stop, 'function')
    await stop!()

    const good = { values: Greeting, tests: behaviorTests({ cases }) }
    const { BehaviorMetadataStore } = await import('@/feature/behavior')
    const store = (container.resolve(BehaviorMetadataStore) as any).behaviors as Map<any, any>
    const wrong = async (make: () => Function, expected: RegExp) => {
      const target = make()
      await assert.rejects(checkBehaviors(), expected)
      store.delete(target)
    }
    await wrong(() => declared({ ...good, name: 'greeting' }), /Two mindsets/)
    await wrong(() => declared({ ...good, name: 'a', values: class Empty {} }), /no validators/)
    const kase = { ...cases[0], calls: ['nothing'] }
    const tests = behaviorTests({ cases: [kase] })
    await wrong(() => declared({ ...good, name: 'b', tests }), /names 'nothing'/)
    await wrong(() => {
      const target = declared({ ...good, name: 'c' })
      @chatController()
      class Chats {
        constructor(@chatBot(target) private bot: ChatBot) {}
        @connectable({ name: 'behavior-chats', channels: [telegramChannel()] })
        async onMessage() {}
      }
      void Chats
      return target
    }, /@chatBot cannot use it/)
    await checkBehaviors()
  })

  test('warns of what no version could pass, without reading a behavior', async (t) => {
    @mindset({
      optionalTools: [HoursTools],
      behavior: {
        name: 'optional-only',
        values: Greeting,
        tests: behaviorTests({ cases: [{ name: 'asks', caller: 'Eva', calls: ['getHours'] }] }),
      },
    })
    class Strict implements IMindset {
      async describe(): Promise<never> {
        throw new Error('there are no values yet')
      }
      async models(): Promise<never> {
        throw new Error('there are no values yet')
      }
    }
    void Strict
    const warn = t.mock.method(Logger.prototype, 'warn', () => {})
    await checkBehaviors()
    const said = warn.mock.calls.map(({ arguments: [text] }) => String(text))
    assert.ok(said.some((text) => /Every case of 'optional-only'/.test(text)))
    assert.ok(said.some((text) => /'optional-only'.*HoursTools\.getHours/.test(text)))
    assert.ok(!said.some((text) => /Every case of 'greeting'/.test(text)))
  })
})

test.describe('createBehaviorTestHarness', () => {
  test('without models, everything passes but what must fail', async () => {
    const harness = createBehaviorTestHarness({ mindset: GreetingMindset })
    const tried = { values: { name: 'Lola' } }
    assert.equal((await harness.assertPasses(tried)).status, 'passed')
    harness.fail('greets', 'It did not greet.')
    await assert.rejects(harness.assertPasses(tried), /greets: failed\n  It did not greet\./)
    await assert.rejects(harness.publish(tried), code('BEHAVIOR_NOT_PASSED'))
    assert.throws(
      () => createBehaviorTestHarness({ mindset: GreetingMindset, adapter: {} as any }),
      /engine and adapter/,
    )
    assert.ok(harness.behaviors instanceof Behaviors)
  })
})

void OtherController
