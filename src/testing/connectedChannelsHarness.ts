import { randomBytes, randomUUID } from 'node:crypto'

// Registers the in-memory queries of ConnectedChannelRepository.
import '@/addon/connected-channel'
import { InMemoryLocker } from '@/addon/lock'
import { Env } from '@/core/env'
import { IConstructor } from '@/core/generics'
import { container, Container } from '@/core/injection'
import { Locker } from '@/core/lock'
import { Secret, Secrets } from '@/core/secrets'
import {
  ChatAdapter,
  ChatRepository,
  IChatAdapter,
  IChatConnection,
  IChatMessage,
  IFunctionCall,
} from '@/feature/chat-bot'
import { handleChatMessage } from '@/feature/chat-controller/runChatTurn'
import {
  ChannelRejectedError,
  ConnectableMetadataStore,
  ConnectedChannel,
  ConnectedChannelRepository,
  ConnectedChannels,
  IChannelKind,
  IChannelKindBase,
  IConnectableKind,
  isVoiceKind,
  IVoiceChannelKind,
} from '@/feature/connected-channel'
import { ActiveChannels } from '@/feature/connected-channel/ActiveChannels'
import { CallReceiver } from '@/feature/connected-channel/CallReceiver'
import { ChannelReceiver } from '@/feature/connected-channel/ChannelReceiver'
import { WebSocketRoutes } from '@/feature/http'
import { RepositoryAdapterRegistry } from '@/feature/repository'
import { ICallVoiceRef } from '@/feature/mindset'
import {
  CallRecorder,
  CallVoices,
  handleVoiceCall,
  ICallRecordingOptions,
  IRealtimeVoiceEngine,
  IRealtimeVoiceSessionConfig,
  RealtimeVoiceEngine,
} from '@/feature/voice-call'

import { IChatBotTurn } from './chatBotHarness'
import { humanMessage } from './fixtures'
import { MockChatAdapter } from './MockChatAdapter'
import { useMemoryRepositories } from './repositories'
import { TestChatRepository } from './TestChatMemory'

export interface IConnectedChannelsHarnessOptions<A extends IChatAdapter> {
  /** The `@chatController` or `@voiceController` with the `@connectable` methods. */
  controller: IConstructor<any>
  /** LLM adapter; defaults to a fresh MockChatAdapter. */
  adapter?: A
  /** Extra DI registrations: [token, instance]. */
  register?: [any, any][]
}

/** A call that a connected channel took. */
export interface ITestCall {
  /** What the model was opened with: its instructions, tools and voice. `undefined` if none was. */
  session: IRealtimeVoiceSessionConfig | undefined
  /** The voice of another provider that would say its answers, if the mindset asks for one. */
  voice: ICallVoiceRef | undefined
  /** What the bot was asked to say first. */
  greeting: string | undefined
  /** How it would be recorded: `answer(call, { record })`. `undefined` if it would not. */
  record: ICallRecordingOptions | undefined
}

/** One of the things to choose from, like a number of an account. */
export interface ITestChoice {
  value: string
  label?: string
  /** What answers there today: connecting it asks for `replaceCurrent`. */
  inUse?: string
}

export interface ITestSentMessage {
  /** The id of the connected channel. */
  channelId: string
  to: IChatConnection
  message: IChatMessage
}

/**
 * Users connecting channels to a `@connectable`, without the providers: the
 * kinds that the controller offers ask for and validate the same, but no
 * request leaves the test. Each credential is another bot or number, and the
 * same one twice is the same.
 *
 * ```typescript
 * const harness = createConnectedChannelsHarness({ controller: SupportController })
 * const channel = await harness.channels.connect({ to: 'support', kind: 'telegram', ... })
 * harness.adapter.reply('Hi!')
 * const turn = await harness.receive(channel, 'hello')
 * ```
 */
export class ConnectedChannelsHarness<A extends IChatAdapter = MockChatAdapter> {
  readonly adapter: A
  /** The real service. Give it to the app's code: `register: [[ConnectedChannels, harness.channels]]`. */
  readonly channels: ConnectedChannels
  readonly repository: ConnectedChannelRepository
  readonly chatRepository = new TestChatRepository()
  /** Everything sent through the channels, replies included. */
  readonly sent: ITestSentMessage[] = []

  private connectables = new ConnectableMetadataStore()
  private receiver: ChannelReceiver
  private calls: CallReceiver
  private accounts = new Map<string, string>()
  /** The account of the channel being configured: new credentials are of the same one. */
  private configuring: string | undefined
  private refusal: string | undefined
  private offered: ITestChoice[] = []

  constructor(options: IConnectedChannelsHarnessOptions<A>) {
    this.adapter = options.adapter ?? (new MockChatAdapter() as IChatAdapter as A)

    const offered = container
      .resolve(ConnectableMetadataStore)
      .getAll()
      .filter(({ controllerConstructor }) => controllerConstructor === options.controller)
    if (offered.length === 0) {
      throw new Error(`ConnectedChannelsHarness: ${options.controller.name} has no @connectable`)
    }
    for (const connectable of offered) {
      const channels = connectable.channels.map((kind) => this.withoutProvider(kind))
      this.connectables.save({ ...connectable, channels })
    }

    if (!container.resolve(RepositoryAdapterRegistry).hasDefault()) useMemoryRepositories()
    this.repository = container.resolve(ConnectedChannelRepository)

    const variables: Record<string, string> = {
      WABOT_PUBLIC_URL: 'https://app.test',
      WABOT_SECRETS_KEY: randomBytes(32).toString('base64'),
    }
    const env = {
      requireString: (name: string, given?: { default?: string }) =>
        variables[name] ?? given?.default ?? '',
    } as unknown as Env
    const secrets = new Secrets(env)
    const locker = new InMemoryLocker()
    const active = new ActiveChannels(this.repository, secrets, locker)
    const routes = container.resolve(WebSocketRoutes)
    this.calls = new CallReceiver(this.repository, this.connectables, active, routes)
    this.receiver = new ChannelReceiver(this.repository, this.connectables, active, env, this.calls)
    this.channels = new ConnectedChannels(
      this.repository,
      this.connectables,
      active,
      this.receiver,
      secrets,
      locker,
    )
    const configure = this.channels.configure.bind(this.channels)
    this.channels.configure = async (id, changes) => {
      this.configuring = (await this.repository.findOrThrow(id)).externalId
      try {
        return await configure(id, changes)
      } finally {
        this.configuring = undefined
      }
    }

    const child = container.createChildContainer()
    child.register(Container, { useValue: child })
    child.registerInstance(Locker, locker)
    child.registerInstance(ConnectedChannels, this.channels)
    child.registerInstance(ChatRepository, this.chatRepository as unknown as ChatRepository)
    child.registerInstance(ChatAdapter, this.adapter as unknown as ChatAdapter)
    for (const [token, instance] of options.register ?? []) {
      child.registerInstance(token, instance)
    }
    this.receiver.baseContainer = child
    this.calls.baseContainer = child
  }

  /** The provider does not accept the next thing it is asked: to connect, or to send. */
  refuse(reason = 'The provider does not accept the credentials'): void {
    this.refusal = reason
  }

  /** What the account has to choose from: what `channels.choices(...)` gives. */
  offer(choices: ITestChoice[]): void {
    this.offered = choices
  }

  /**
   * A person writes to a connected channel. Nothing happens if it is paused.
   * `from` is who: each one has a conversation of their own.
   */
  async receive(
    channel: ConnectedChannel | string,
    message: string | IChatMessage,
    options: { from?: string } = {},
  ): Promise<IChatBotTurn> {
    const id = typeof channel === 'string' ? channel : channel.id
    const stored = await this.repository.findOrThrow(id)
    if (stored.status === 'paused') return { replies: [], toolCalls: [], items: [] }

    const connection: IChatConnection = {
      id: options.from ?? 'test-person',
      chatType: 'PRIVATE',
      channelName: 'TestChannel',
    }
    const kind = this.connectables.getKind(stored.to, stored.kind)!
    if (isVoiceKind(kind)) throw new Error(`${stored.name} is for calls: use call()`)
    const turn = await this.receiver.prepare(stored, kind, {
      connection,
      message: humanMessage(message),
    })
    if (!turn) return { replies: [], toolCalls: [], items: [] }

    const sentBefore = this.sent.length
    const itemsBefore = (await this.history(stored, connection)).length
    await handleChatMessage(turn.target, turn.message)
    const items = (await this.history(stored, connection)).slice(itemsBefore)
    return {
      replies: this.sent
        .slice(sentBefore)
        .filter(({ channelId, to }) => channelId === id && to.id === connection.id)
        .map(({ message }) => message),
      toolCalls: items
        .filter((item) => item.type === 'functionCall')
        .map((item) => item.functionCall as IFunctionCall),
      items,
    }
  }

  /**
   * A person calls a connected channel. It says what the model that would talk
   * to them is opened with: no model runs. `undefined` if the channel is paused.
   * Rejects if it has a behavior without a published version.
   */
  async call(
    channel: ConnectedChannel | string,
    options: { from?: string } = {},
  ): Promise<ITestCall | undefined> {
    const id = typeof channel === 'string' ? channel : channel.id
    const stored = await this.repository.findOrThrow(id)
    if (stored.status === 'paused') return undefined

    const call: ITestCall = {
      session: undefined,
      voice: undefined,
      greeting: undefined,
      record: undefined,
    }
    const closed: (() => void)[] = []
    const [target, incoming] = await this.calls.prepare(stored, {
      connection: {
        callId: randomUUID(),
        from: options.from ?? '+15550000001',
        to: stored.label,
        direction: 'inbound',
        channelName: 'TestChannel',
      },
      media: {
        format: 'g711_ulaw',
        onAudio: () => {},
        onDtmf: () => {},
        onClose: (listener) => void closed.push(listener),
        play: () => {},
        clear: () => {},
        hangup: () => closed.splice(0).forEach((listener) => listener()),
      },
    })
    target.container = target.container.createChildContainer()
    target.container.registerInstance(
      RealtimeVoiceEngine,
      silentEngine(call) as RealtimeVoiceEngine,
    )
    target.container.registerInstance(CallVoices, silentVoices(call) as CallVoices)
    target.container.registerInstance(CallRecorder, silentRecorder(call) as CallRecorder)
    try {
      await handleVoiceCall(target, incoming)
    } finally {
      incoming.media.hangup()
    }
    return call
  }

  private async history(channel: ConnectedChannel, connection: IChatConnection) {
    const chat = await this.chatRepository.findByConnection({
      ...connection,
      channelId: channel.id,
    })
    const memory = chat && (await this.chatRepository.findMemory(chat.id))
    return memory ? memory.allData() : []
  }

  private withoutProvider(kind: IConnectableKind): IConnectableKind {
    const answer = () => {
      const { refusal } = this
      this.refusal = undefined
      if (refusal !== undefined) throw new ChannelRejectedError(refusal)
    }
    const { choices } = kind
    /** The number itself is the account: with other credentials it is the same one. */
    const accountOf = ({ value, label = value, inUse }: ITestChoice) => ({
      externalId: `${kind.kind}:${value}`,
      label,
      ...(inUse && { inUse: { by: inUse, restore: {} } }),
    })
    const base: IChannelKindBase = {
      kind: kind.kind,
      title: kind.title,
      config: kind.config,
      fixed: kind.fixed,
      verify: async (config) => {
        answer()
        if (choices) {
          const value = String((config as Record<string, unknown>)[choices.field])
          return accountOf(this.offered.find((choice) => choice.value === value) ?? { value })
        }
        const given = Object.entries(config).map(([name, value]) => [
          name,
          value instanceof Secret ? value.reveal() : value,
        ])
        const credentials = JSON.stringify([kind.kind, given])
        const externalId = this.configuring ?? this.accounts.get(credentials) ?? randomUUID()
        this.accounts.set(credentials, externalId)
        return { externalId, label: `${kind.title} (test)` }
      },
      choices: choices && {
        field: choices.field,
        list: async () => {
          answer()
          return this.offered.map((choice) => ({ value: choice.value, ...accountOf(choice) }))
        },
      },
      activate: async () => answer(),
    }
    if (isVoiceKind(kind)) {
      const calls: Omit<IVoiceChannelKind, keyof IChannelKindBase> = {
        answer: () => ({ contentType: 'text/plain', body: '' }),
        decline: () => ({ contentType: 'text/plain', body: '' }),
        connect: () => Promise.reject(new Error('Use call() of the harness')),
      }
      return { ...base, ...calls }
    }
    const messages: Omit<IChannelKind, keyof IChannelKindBase> = {
      receive: () => [],
      send: async (channel, to, message) => {
        answer()
        this.sent.push({ channelId: channel.id, to, message })
      },
    }
    return { ...base, ...messages }
  }
}

/** Notes what it is opened with, and never says nor hears anything. */
function silentEngine(call: ITestCall): IRealtimeVoiceEngine {
  return {
    open: async (config) => {
      call.session = config
      return {
        appendAudio: () => {},
        submitToolResult: () => {},
        createResponse: (instructions) => void (call.greeting = instructions),
        cancelResponse: () => {},
        sendUserText: () => {},
        close: () => {},
        onAudio: () => {},
        onText: () => {},
        onResponseDone: () => {},
        onSpeechStarted: () => {},
        onFunctionCall: () => {},
        onClose: () => {},
        onError: () => {},
      }
    },
  }
}

/** Notes the voice that is asked for, and never says anything. */
function silentVoices(call: ITestCall): Pick<CallVoices, 'open'> {
  return {
    open: async (voice) => {
      call.voice = voice
      return { async *say() {} }
    },
  }
}

/** Notes how it is asked to record, and records nothing. */
function silentRecorder(call: ITestCall): Pick<CallRecorder, 'record'> {
  return {
    record: ({ media }, options) => {
      call.record = options
      return media
    },
  }
}

export function createConnectedChannelsHarness<A extends IChatAdapter = MockChatAdapter>(
  options: IConnectedChannelsHarnessOptions<A>,
): ConnectedChannelsHarness<A> {
  return new ConnectedChannelsHarness(options)
}
