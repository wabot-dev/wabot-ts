import { CustomError } from '@/core/error'
import { IConstructor } from '@/core/generics'
import { Secret } from '@/core/secrets'
import { IChatConnection, IChatMessage } from '@/feature/chat-bot'

/**
 * A kind of channel that users can connect at run time (`telegramChannel()`,
 * `kapsoChannel()`), offered with `@connectable`. Write your own for a provider
 * that the framework does not bring: it only talks to the provider, and the
 * framework stores, seals, validates, routes and answers.
 *
 * Throw a {@link ChannelRejectedError} when the provider does not accept the
 * credentials: the user gets the reason, and a channel in use becomes `failing`.
 */
export interface IChannelKind<C extends object = any> {
  /** Stable: it is stored with each channel, and is part of its webhook's URL. */
  kind: string
  /** What to call it in a list (`Telegram`). */
  title: string
  /** What the user gives, as a class with validators. `@isSecret()` fields are stored sealed. */
  config: IConstructor<C>
  /** Fields that the app sets itself. Users neither see them nor can send them. */
  fixed?: { [K in keyof C]?: unknown }
  /** Check the credentials with the provider, and say whose they are. */
  verify(config: C): Promise<IChannelAccount>
  /** Make the provider deliver to `channel.webhook`. It may be called again. */
  activate?(channel: IActiveChannel<C>): Promise<void>
  /** Undo `activate`, when the channel is removed. */
  deactivate?(channel: IActiveChannel<C>): Promise<void>
  /**
   * What a request to the webhook brings. Check first that it comes from the
   * provider, and throw a 401 if not. The provider waits for this, so leave what
   * takes long (downloading a file) for `IInboundMessage.message`.
   */
  receive(
    channel: IActiveChannel<C>,
    request: IChannelRequest,
  ): IInboundMessage[] | Promise<IInboundMessage[]>
  /**
   * Receive without a webhook, for development: only used when the app has no
   * public https address. `connect()` lasts as long as the connection.
   */
  poll?(
    channel: IActiveChannel<C>,
    receive: (messages: IInboundMessage[]) => void,
  ): { connect(): Promise<void>; disconnect(): Promise<void> }
  send(channel: IActiveChannel<C>, to: IChatConnection, message: IChatMessage): Promise<void>
}

export interface IChannelAccount {
  /** The provider's id of the bot or number: it cannot be connected twice. */
  externalId: string
  /** What the provider calls it (`@sales_bot`, `+57 300 111 2233`). */
  label: string
}

/** A connected channel with its secrets open. */
export interface IActiveChannel<C extends object = any> {
  id: string
  name: string
  externalId: string
  config: C
  webhook: {
    /** Where the provider must deliver. */
    url: string
    /** Random, one per channel: for the provider to prove that it is who calls. */
    secret: Secret
  }
}

export interface IChannelRequest {
  /** The body as it arrived, which is what signatures cover. */
  rawBody: string
  header(name: string): string | undefined
  /** The body parsed. Throws a 400 if it is not JSON. */
  json<T = any>(): T
}

export interface IInboundMessage {
  connection: Omit<IChatConnection, 'channelId'>
  /** The provider's id of the message: one that it delivers twice is handled once. */
  id?: string
  /** The message, or how to get it once the provider has its answer. `null`: nothing to handle. */
  message: IChatMessage | (() => Promise<IChatMessage | null>)
  /** How to answer this message, when `send` is not enough (a topic of a group). */
  reply?: (message: IChatMessage) => Promise<void>
}

/** The provider does not accept the credentials (422): the message says why, to the user. */
export class ChannelRejectedError extends CustomError {
  constructor(humanMessage: string, cause?: unknown) {
    super({
      httpCode: 422,
      code: 'CHANNEL_REJECTED',
      message: humanMessage,
      humanMessage,
      cause: cause instanceof Error ? cause : undefined,
    })
    this.name = 'ChannelRejectedError'
  }
}
