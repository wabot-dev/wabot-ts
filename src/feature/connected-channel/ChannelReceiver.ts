import express, { type Express, type Request, type Response } from 'express'
import { clientError, isProduction } from '@/core/error/clientError'
import { CustomError } from '@/core/error'
import { Env } from '@/core/env'
import { container, Container, DependencyContainer, singleton } from '@/core/injection'
import { Logger } from '@/core/logger'
import { IChatMessage, isChatMessageEmpty } from '@/feature/chat-bot'
import { handleAfterAnswering, inChatOrder } from '@/feature/chat-controller/chatTurns'
import { IChannelMessage } from '@/feature/chat-controller'
import {
  IConnection,
  keepConnected,
  stopKeepingConnected,
} from '@/feature/chat-controller/keepConnected'
import { IChatTurnTarget, runChatTurn } from '@/feature/chat-controller/runChatTurn'
import { publicUrl } from '@/feature/http'
import { ActiveChannels, CONNECTED_CHANNELS_ROUTE, POLLING } from './ActiveChannels'
import { CallReceiver } from './CallReceiver'
import { ConnectableMetadataStore, IConnectableMetadata } from './ConnectableMetadataStore'
import { ConnectedChannel } from './ConnectedChannel'
import { ConnectedChannelRepository } from './ConnectedChannelRepository'
import { CurrentChannel } from './CurrentChannel'
import {
  IActiveChannel,
  IChannelAnswer,
  IChannelKind,
  IChannelRequest,
  IConnectableKind,
  IInboundMessage,
  isVoiceKind,
} from './IChannelKind'

const MAX_BODY = '4mb'

const logger = new Logger('wabot:connected-channels')

/**
 * Gets the messages of the connected channels, by one route for all of them or
 * by polling, and gives them to the method that each one is connected to.
 *
 * What a channel is and whether it is paused is read for each message, so a
 * change applies to the next one in every instance of the app.
 *
 * @internal
 */
@singleton()
export class ChannelReceiver {
  /** The container that the one of each message derives from. */
  baseContainer: DependencyContainer = container

  private pollers = new Map<string, IConnection>()
  private stopped = false

  constructor(
    private repository: ConnectedChannelRepository,
    private connectables: ConnectableMetadataStore,
    private active: ActiveChannels,
    private env: Env,
    private calls: CallReceiver,
  ) {}

  /**
   * Where a channel activated now would receive: the app's public address, or
   * `polling` in development. Throws a 503 if there is no way.
   */
  origin(kind: IConnectableKind): string {
    const url = publicUrl(this.env)
    if (url.startsWith('https://')) return url
    if (!isVoiceKind(kind) && kind.poll && !isProduction()) return POLLING
    throw new CustomError({
      httpCode: 503,
      code: 'PUBLIC_URL_MISSING',
      message: `WABOT_PUBLIC_URL must be the app's public https address for ${kind.title} to reach it`,
      humanMessage: `The app cannot connect ${kind.title} channels yet: the admin must set WABOT_PUBLIC_URL to its public https address`,
    })
  }

  mount(app: Express): void {
    this.calls.mount()
    app.post(
      `${CONNECTED_CHANNELS_ROUTE}/:kind/:key`,
      express.raw({ type: () => true, limit: MAX_BODY }),
      async (req: Request, res: Response) => {
        try {
          const { kind, key } = req.params
          const answer = await this.receive(String(kind), String(key), channelRequest(req))
          if (answer) res.type(answer.contentType).send(answer.body)
          else res.sendStatus(200)
        } catch (error) {
          const { status, error: body } = clientError(error, isProduction())
          if (status >= 500) logger.error('A webhook of a connected channel failed:', error)
          else logger.warn(`Rejected a webhook of a connected channel: ${body.message}`)
          res.status(status).json({ error: { message: body.message } })
        }
      },
    )
  }

  /** Handle a request to the webhook. It resolves as soon as the provider can be answered. */
  async receive(
    kindName: string,
    key: string,
    request: IChannelRequest,
  ): Promise<IChannelAnswer | void> {
    const channel = await this.repository.findOneByKey(key)
    const kind = channel && this.connectables.getKind(channel.to, channel.kind)
    if (!channel || !kind || kind.kind !== kindName) {
      throw new CustomError({ httpCode: 404, message: 'No channel is connected here' })
    }
    if (isVoiceKind(kind)) return this.calls.answer(channel, kind, request)
    if (this.stopped) {
      // Not a 2xx, so the provider delivers it again, to the next version of the app.
      throw new CustomError({ httpCode: 503, message: 'The app is shutting down' })
    }
    if (channel.status === 'paused') return
    let opened: IActiveChannel
    try {
      opened = this.active.open(channel, kind)
    } catch (error) {
      await this.active.noteFailure(channel.id, error)
      throw error
    }
    this.handleLater(channel, kind, await kind.receive(opened, request))
  }

  /** Start polling for a channel, which receives without a webhook. */
  async startPolling(channel: ConnectedChannel, kind: IChannelKind): Promise<void> {
    await this.stopPolling(channel.id)
    const { id } = channel
    const poll = kind.poll!(this.active.open(channel, kind), (messages) => {
      if (messages.length === 0 || this.stopped) return
      this.repository
        .find(id)
        .then((stored) => {
          if (stored && stored.status !== 'paused') this.handleLater(stored, kind, messages)
        })
        .catch((error) => logger.error(`Could not read the channel ${id}:`, error))
    })
    const connection: IConnection = {
      connect: async () => {
        try {
          await poll.connect()
        } catch (error) {
          await this.active.noteFailure(id, error)
          throw error
        }
      },
      disconnect: () => poll.disconnect(),
    }
    this.pollers.set(id, connection)
    keepConnected(connection, `${kind.title} ${channel.label} (connected channel ${id})`)
  }

  async stopPolling(id: string): Promise<void> {
    const connection = this.pollers.get(id)
    if (!connection) return
    this.pollers.delete(id)
    await stopKeepingConnected(connection).catch((error) => {
      logger.warn(`The channel ${id} did not stop polling cleanly:`, error)
    })
  }

  /** Take no more messages nor calls. Those already taken go on. */
  async stop(): Promise<void> {
    this.stopped = true
    this.calls.stop()
    await Promise.all([...this.pollers.keys()].map((id) => this.stopPolling(id)))
  }

  /** A message as `runChatTurn` takes it, or `null` if there is nothing to handle. */
  async prepare(
    channel: ConnectedChannel,
    kind: IChannelKind,
    inbound: IInboundMessage,
  ): Promise<{ target: IChatTurnTarget; message: IChannelMessage } | null> {
    const message =
      typeof inbound.message === 'function' ? await inbound.message() : inbound.message
    if (!message || isChatMessageEmpty(message)) return null

    const { controllerConstructor, functionName } = this.connectables.get(
      channel.to,
    ) as IConnectableMetadata
    const turnContainer = this.baseContainer.createChildContainer()
    turnContainer.register(Container, { useValue: turnContainer })
    const chatConnection = { ...inbound.connection, channelId: channel.id }

    return {
      target: {
        controllerConstructor,
        functionName,
        container: turnContainer,
        channelId: channel.id,
      },
      message: {
        chatConnection,
        // With the channel's id: a provider's ids may only be unique for each bot.
        idempotencyKey: inbound.id && `connected-channel:${channel.id}:${inbound.id}`,
        injectInstances: [[CurrentChannel, CurrentChannel.of(channel)]],
        message,
        reply: (reply: IChatMessage) =>
          this.active.send(channel, kind, chatConnection, reply, inbound.reply),
      },
    }
  }

  private handleLater(
    channel: ConnectedChannel,
    kind: IChannelKind,
    messages: IInboundMessage[],
  ): void {
    if (messages.length === 0) return
    handleAfterAnswering(async () => {
      const turns = messages.map((inbound) =>
        inChatOrder(`${channel.id}:${inbound.connection.id}`, () =>
          this.handle(channel, kind, inbound),
        ),
      )
      await Promise.all(turns)
    }).catch((error) => logger.error(`The channel ${channel.id} failed:`, error))
  }

  private async handle(
    channel: ConnectedChannel,
    kind: IChannelKind,
    inbound: IInboundMessage,
  ): Promise<void> {
    try {
      const turn = await this.prepare(channel, kind, inbound)
      if (turn) await runChatTurn(turn.target, turn.message)
    } catch (error) {
      logger.error(`Could not handle a message of the channel ${channel.id}:`, error)
    }
  }
}

function channelRequest(req: Request): IChannelRequest {
  const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : ''
  return {
    rawBody,
    header: (name) => req.header(name),
    json: () => {
      try {
        return JSON.parse(rawBody)
      } catch {
        throw new CustomError({ httpCode: 400, message: 'The body is not JSON' })
      }
    },
  }
}
