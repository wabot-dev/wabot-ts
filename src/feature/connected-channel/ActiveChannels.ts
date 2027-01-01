import { CustomError } from '@/core/error'
import { singleton } from '@/core/injection'
import { Locker } from '@/core/lock'
import { Logger } from '@/core/logger'
import { Secret, SecretNotOpenedError, Secrets } from '@/core/secrets'
import { modelInfo, validateModel } from '@/core/validation'
import { IChatConnection, IChatMessage } from '@/feature/chat-bot'
import { ConnectedChannel, IConnectedChannelData } from './ConnectedChannel'
import { ConnectedChannelRepository } from './ConnectedChannelRepository'
import {
  ChannelRejectedError,
  IActiveChannel,
  IChannelKind,
  IConnectableKind,
  IInboundMessage,
} from './IChannelKind'

/** `receivesAt` of the channels that receive without a webhook, in development. */
export const POLLING = 'polling'

export const CONNECTED_CHANNELS_ROUTE = '/_channels'

const logger = new Logger('wabot:connected-channels')

/**
 * Between what is stored of a channel and what its kind works with: validates,
 * seals and opens the configuration, and keeps the status.
 *
 * @internal
 */
@singleton()
export class ActiveChannels {
  constructor(
    private repository: ConnectedChannelRepository,
    private secrets: Secrets,
    private locker: Locker,
  ) {}

  /**
   * What a user gives, checked and completed with what the app sets. Throws a
   * 400. `without` is a field that is not known yet.
   */
  validate(kind: IConnectableKind, given: object, without?: string): object {
    const info = modelInfo(kind.config)
    const properties = Object.entries(info.properties).filter(([name]) => name !== without)
    const { value, error } = validateModel(
      { ...given, ...kind.fixed },
      { ...info, properties: Object.fromEntries(properties) },
    )
    if (error) {
      const fields = Object.keys(error.properties).join(', ')
      throw new CustomError({
        httpCode: 400,
        code: 'CHANNEL_CONFIG_INVALID',
        message: `The configuration of the channel is not valid${fields && `: ${fields}`}`,
        info: error,
      })
    }
    return value
  }

  /** What to store of a validated configuration: without what the app sets, and the secrets sealed. */
  seal(
    kind: IConnectableKind,
    key: string,
    config: object,
  ): Pick<IConnectedChannelData, 'config' | 'secrets'> {
    const plain: Record<string, any> = {}
    const secrets: Record<string, string> = {}
    for (const name of userFields(kind)) {
      const value = (config as Record<string, unknown>)[name]
      if (value === undefined || value === null) continue
      if (value instanceof Secret) {
        secrets[name] = this.sealValue(key, name, value)
      } else if (hasSecret(value)) {
        // As JSON it would be stored as "[secret]", and lost.
        throw new Error(`${kind.config.name}.${name}: only a field itself can be @isSecret()`)
      } else {
        plain[name] = JSON.parse(JSON.stringify(value))
      }
    }
    return { config: plain, secrets }
  }

  sealValue(key: string, name: string, value: string | Secret): string {
    return this.secrets.seal(value, { context: sealContext(key, name) })
  }

  /** What the user gave, with the secrets that still open. */
  given(channel: ConnectedChannel): Record<string, unknown> {
    const given: Record<string, unknown> = { ...channel.config }
    for (const [name, sealed] of Object.entries(channel.sealed().secrets)) {
      const secret = this.openOrWarn(channel, name, sealed)
      if (secret) given[name] = secret
    }
    return given
  }

  /** What the channel took the place of, as its kind described it. */
  replaced(channel: ConnectedChannel): object | undefined {
    const { replaced } = channel.sealed()
    const opened = replaced && this.openOrWarn(channel, REPLACED, replaced)
    return opened ? JSON.parse(opened.reveal()) : undefined
  }

  /** `undefined` if it does not open. */
  webhookSecret(channel: ConnectedChannel): Secret | undefined {
    return this.openOrWarn(channel, WEBHOOK_SECRET, channel.sealed().webhookSecret)
  }

  private openOrWarn(channel: ConnectedChannel, name: string, sealed: string): Secret | undefined {
    try {
      return this.secrets.open(sealed, { context: sealContext(channel.key, name) })
    } catch (error) {
      if (!(error instanceof SecretNotOpenedError)) throw error
      logger.warn(`The ${name} of the channel ${channel.id} does not open: ${error.message}`)
      return undefined
    }
  }

  /** The channel as its kind takes it. Throws a `ChannelNotOpenedError` if it cannot be used. */
  open(channel: ConnectedChannel, kind: IConnectableKind): IActiveChannel {
    const { key, receivesAt } = channel
    const secret = this.webhookSecret(channel)
    if (!secret) throw new ChannelNotOpenedError()
    let config: object
    try {
      config = this.validate(kind, this.given(channel))
    } catch (error) {
      // Sealed with a key that was lost, or the app asks for more than before.
      throw new ChannelNotOpenedError(error)
    }
    return {
      id: channel.id,
      name: channel.name,
      externalId: channel.externalId,
      config,
      webhook: {
        url: `${receivesAt}${CONNECTED_CHANNELS_ROUTE}/${kind.kind}/${key}`,
        secret,
      },
    }
  }

  /** Send a message, which may answer another one, and note whether the provider refuses it. */
  async send(
    channel: ConnectedChannel,
    kind: IChannelKind,
    to: IChatConnection,
    message: IChatMessage,
    answered?: IInboundMessage,
  ): Promise<void> {
    try {
      if (answered?.reply) await answered.reply(message)
      else await kind.send(this.open(channel, kind), to, message)
    } catch (error) {
      await this.noteFailure(channel.id, error)
      throw error
    }
    await this.noteWorking(channel, { receives: answered !== undefined })
  }

  /**
   * The provider and the channel understand each other: it is not failing any
   * more. One that was not set up can send and not receive, so it goes on
   * failing until something arrives. Never rejects.
   */
  async noteWorking(channel: ConnectedChannel, { receives }: { receives: boolean }): Promise<void> {
    if (channel.status !== 'failing') return
    await this.update(channel.id, (stored) => {
      if (stored.status === 'failing' && (receives || stored.isSetUp)) stored.markSetUp()
    }).catch((error) => logger.error(`Could not update the channel ${channel.id}:`, error))
  }

  /**
   * Mark a channel in use as failing, if the error says that it cannot go on
   * and not that the provider is down. Never rejects: the error is already being told.
   */
  async noteFailure(id: string, error: unknown): Promise<void> {
    if (!(error instanceof ChannelRejectedError || error instanceof ChannelNotOpenedError)) return
    logger.error(`The channel ${id} is failing:`, error)
    await this.update(id, (stored) => {
      if (stored.status !== 'paused') stored.markFailing(reasonOf(error))
    }).catch((error) => logger.error(`Could not update the channel ${id}:`, error))
  }

  /** Change what is stored, one change at a time. */
  update(id: string, change: (channel: ConnectedChannel) => void): Promise<ConnectedChannel> {
    return this.locker.withKey(`connected-channel:${id}`).run(async () => {
      const channel = await this.repository.findOrThrow(id)
      change(channel)
      await this.repository.update(channel)
      return channel
    })
  }
}

/** What is stored of a channel cannot be used: its credentials must be given again. */
export class ChannelNotOpenedError extends CustomError {
  constructor(cause?: unknown) {
    const message = 'The stored credentials of the channel cannot be used: give them again'
    super({
      httpCode: 503,
      code: 'CHANNEL_NOT_OPENED',
      message,
      humanMessage: message,
      cause: cause instanceof Error ? cause : undefined,
    })
    this.name = 'ChannelNotOpenedError'
  }
}

/** The name the webhook's secret is sealed with: no field can be called like this. */
export const WEBHOOK_SECRET = '$webhook'
/** The same, for what it took the place of. */
export const REPLACED = '$replaced'

/** The fields of a kind that users give. */
export function userFields(kind: IConnectableKind): string[] {
  const fixed = kind.fixed ?? {}
  return Object.keys(modelInfo(kind.config).properties).filter((name) => !(name in fixed))
}

/** Why a channel fails, in words that can be shown and carry no secret. */
export function reasonOf(error: unknown): string {
  if (error instanceof CustomError && error.humanMessage) return error.humanMessage
  const message = error instanceof Error ? error.message : String(error)
  return message.slice(0, 300)
}

function sealContext(key: string, name: string): string {
  return `connected-channel:${key}:${name}`
}

function hasSecret(value: unknown): boolean {
  if (value instanceof Secret) return true
  return typeof value === 'object' && value !== null && Object.values(value).some(hasSecret)
}
