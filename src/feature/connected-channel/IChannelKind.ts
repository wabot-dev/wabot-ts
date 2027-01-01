import { CustomError } from '@/core/error'
import { IConstructor } from '@/core/generics'
import { Secret } from '@/core/secrets'
import { IChatConnection, IChatMessage } from '@/feature/chat-bot'
import { IIncomingVoiceCall, IVoiceSocket } from '@/feature/voice-call'

/** What every kind of channel has, whether of messages or of calls. */
export interface IChannelKindBase<C extends object = any> {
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
  /** A field to choose from a list, once the others are given (the numbers of an account). */
  choices?: {
    field: string & keyof C
    /** `config` is valid, and has no `field`. */
    list(config: C): Promise<IProviderChoice[]>
  }
  /** Make the provider deliver to `channel.webhook`. It may be called again. */
  activate?(channel: IActiveChannel<C>): Promise<void>
  /**
   * Undo `activate`, when the channel is removed. `restore` is what `verify`
   * gave in `inUse`, when it was connected in the place of something else.
   */
  deactivate?(channel: IActiveChannel<C>, restore?: any): Promise<void>
}

/**
 * A kind of channel that users can connect at run time (`telegramChannel()`,
 * `kapsoChannel()`), offered with `@connectable`. Write your own for a provider
 * that the framework does not bring: it only talks to the provider, and the
 * framework stores, seals, validates, routes and answers.
 *
 * Throw a {@link ChannelRejectedError} when the provider does not accept the
 * credentials: the user gets the reason, and a channel in use becomes `failing`.
 */
export interface IChannelKind<C extends object = any> extends IChannelKindBase<C> {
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
  /** What it does today, if it already serves something else. */
  inUse?: IChannelUse
}

export interface IChannelUse {
  /** What answers there, for the user to recognize it. */
  by: string
  /** What `deactivate` needs to leave it as it was. It is stored sealed. */
  restore: object
}

/** One of the values that a field can have, as the provider knows it. */
export interface IProviderChoice {
  value: string
  label: string
  /** As in {@link IChannelAccount}. */
  externalId: string
  inUse?: IChannelUse
}

/**
 * A kind of channel by which calls come (`twilioVoiceChannel()`), for a
 * `@connectable` of a `@voiceController`. The provider asks the webhook what to
 * do with each call, and then sends its audio by a WebSocket.
 *
 * As in {@link IChannelKind}, throw a {@link ChannelRejectedError} when the
 * credentials are the problem.
 */
export interface IVoiceChannelKind<C extends object = any> extends IChannelKindBase<C> {
  /**
   * The provider announces a call. Check that it is the provider who asks, and
   * answer that it opens the audio at `channel.audioUrl`.
   */
  answer(
    channel: IActiveVoiceChannel<C>,
    request: IChannelRequest,
  ): IChannelAnswer | Promise<IChannelAnswer>
  /** What to answer when nobody can take the call: say `message`, or do not pick up without it. */
  decline(message?: IUnavailableMessage): IChannelAnswer
  /**
   * The audio of a call, once it is known which one it is. Reject it if it is
   * not of a call that `answer` took: anyone can open a WebSocket.
   */
  connect(channel: IActiveVoiceChannel<C>, socket: IVoiceSocket): Promise<IIncomingVoiceCall>
}

export type IConnectableKind = IChannelKind | IVoiceChannelKind

export function isVoiceKind(kind: IConnectableKind): kind is IVoiceChannelKind {
  return 'answer' in kind
}

/** What the caller hears when nobody can take the call. */
export interface IUnavailableMessage {
  text: string
  /** The language of the text, for the voice that reads it: `es-MX`, `en-US`. */
  language: string
}

/** What a webhook answers to the provider. */
export interface IChannelAnswer {
  contentType: string
  body: string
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

export interface IActiveVoiceChannel<C extends object = any> extends IActiveChannel<C> {
  /** Where the provider must open the WebSocket of a call (`wss://...`). */
  audioUrl: string
  /** What to tell the caller if the call fails after it was answered. */
  unavailable?: IUnavailableMessage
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
