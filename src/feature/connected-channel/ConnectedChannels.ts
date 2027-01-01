import { randomBytes } from 'node:crypto'
import { CustomError } from '@/core/error'
import { container, singleton } from '@/core/injection'
import { DescriptionMetadataStore } from '@/core/description'
import { Locker } from '@/core/lock'
import { Logger } from '@/core/logger'
import { Secrets } from '@/core/secrets'
import { modelInfo } from '@/core/validation'
import { BehaviorMetadataStore, BehaviorRepository } from '@/feature/behavior'
import { IChatConnection, IChatMessage } from '@/feature/chat-bot'
import { buildModelSchema, IToolParameterSchema } from '@/feature/tool'
import { VoiceBotMetadataStore } from '@/feature/voice-call'
import {
  ActiveChannels,
  ChannelNotOpenedError,
  CONNECTED_CHANNELS_ROUTE,
  POLLING,
  reasonOf,
  REPLACED,
  userFields,
  WEBHOOK_SECRET,
} from './ActiveChannels'
import { ChannelReceiver } from './ChannelReceiver'
import { ConnectableMetadataStore } from './ConnectableMetadataStore'
import { ConnectedChannel } from './ConnectedChannel'
import { ConnectedChannelRepository } from './ConnectedChannelRepository'
import { ChannelRejectedError, IChannelUse, IConnectableKind, isVoiceKind } from './IChannelKind'

/** A kind of channel to offer to a user. */
export interface IChannelOption {
  kind: string
  title: string
  /** JSON Schema of the `config` to ask for. Secrets are `format: 'password'`. */
  schema: IToolParameterSchema & {
    properties: Record<string, IToolParameterSchema>
    required: string[]
  }
  /** The field to choose from a list, which `choices` gives once the others are known. */
  choose?: string
}

/** A value for the field `choose`: a number of the account. */
export interface IChannelChoice {
  value: string
  label: string
  /** It is already a connected channel, so it cannot be connected again. */
  connected: boolean
  /** What answers there today: connecting it needs `replaceCurrent`. */
  inUse?: string
}

export interface IConnectChannelReq {
  /** The `name` of the `@connectable`. */
  to: string
  kind: string
  /** What the user calls it. */
  name: string
  config: object
  /**
   * How its calls are answered (`Behaviors`), when the mindset of the
   * `@connectable` has a `behavior`. Check that it is of the same user.
   */
  behaviorId?: string
  /** Links to the app's own data. Find the channels by it with `ConnectedChannelRepository`. */
  metadata?: Record<string, string>
  /** Connect it even if it already serves something else, which comes back when it is removed. */
  replaceCurrent?: boolean
}

const logger = new Logger('wabot:connected-channels')

/**
 * The channels that users connect at run time, of the kinds that the app offers
 * with `@connectable`.
 *
 * It knows nothing about users: check that the person may do it, and that the
 * channel is theirs (its `metadata`), before calling it.
 */
@singleton()
export class ConnectedChannels {
  constructor(
    private repository: ConnectedChannelRepository,
    private connectables: ConnectableMetadataStore,
    private active: ActiveChannels,
    private receiver: ChannelReceiver,
    private secrets: Secrets,
    private locker: Locker,
  ) {}

  /** The kinds of channel that can be connected to a `@connectable`, with what each one asks for. */
  options(to: string): IChannelOption[] {
    const connectable = this.connectables.get(to)
    if (!connectable) throw new Error(`There is no @connectable({ name: '${to}' })`)
    return connectable.channels.map((kind) => ({
      kind: kind.kind,
      title: kind.title,
      schema: schemaOf(kind),
      ...(kind.choices && { choose: kind.choices.field }),
    }))
  }

  /**
   * What the field `choose` of a kind can be, for the credentials given: the
   * numbers of an account. Nothing is stored.
   */
  async choices(to: string, kindName: string, config: object): Promise<IChannelChoice[]> {
    const kind = this.offered(to, kindName)
    const { choices } = kind
    if (!choices) {
      throw new CustomError({
        httpCode: 400,
        code: 'CHANNEL_WITHOUT_CHOICES',
        message: `${kind.title} has nothing to choose from`,
      })
    }
    this.secrets.assertReady()
    const origin = this.receiver.origin(kind)
    this.refuseFixed(kind, config)
    const given = this.active.validate(kind, config, choices.field)
    const found = await this.ask(kind, () => choices.list(given))
    const stored = await this.repository.findByKindAndExternalIdIn(
      kind.kind,
      found.map(({ externalId }) => externalId),
    )
    const connected = new Set(stored.map(({ externalId }) => externalId))
    return found.map(({ value, label, externalId, inUse }) => {
      const by = elsewhere(inUse, origin)?.by
      return { value, label, connected: connected.has(externalId), ...(by && { inUse: by }) }
    })
  }

  /**
   * Check the credentials with the provider, store the channel and start
   * receiving its messages.
   *
   * Throws when it is not stored: the configuration is not valid (400), the
   * provider refuses it (422), or that bot or number is already connected or
   * serves something else (409).
   * When it is stored but the provider could not be set up, it comes back as
   * `failing`, with the reason in `lastError`: `resume` tries again.
   */
  async connect(req: IConnectChannelReq): Promise<ConnectedChannel> {
    const kind = this.offered(req.to, req.kind)
    this.secrets.assertReady()
    const origin = this.receiver.origin(kind)
    this.refuseFixed(kind, req.config)
    await this.checkBehavior(req.to, kind, req.behaviorId)
    const config = this.active.validate(kind, req.config)
    const account = await this.ask(kind, () => kind.verify(config))
    const { externalId, label } = account
    const inUse = elsewhere(account.inUse, origin)

    const key = randomBytes(24).toString('base64url')
    const channel = new ConnectedChannel({
      to: req.to,
      kind: kind.kind,
      name: req.name,
      key,
      externalId,
      label,
      ...this.active.seal(kind, key, config),
      webhookSecret: this.active.sealValue(key, WEBHOOK_SECRET, newWebhookSecret()),
      replaced: inUse && this.active.sealValue(key, REPLACED, JSON.stringify(inUse.restore)),
      // Until it is set up, in case the app stops in between. With the address,
      // so that removing it also undoes what was set up of it.
      receivesAt: origin === POLLING ? undefined : origin,
      status: 'failing',
      notSetUp: true,
      lastError: 'It was not set up',
      failingSince: Date.now(),
      behaviorId: req.behaviorId,
      metadata: req.metadata ?? {},
    })
    await this.locker.withKey(`connected-channel:${kind.kind}:${externalId}`).run(async () => {
      if (await this.repository.findOneByKindAndExternalId(kind.kind, externalId)) {
        throw new CustomError({
          httpCode: 409,
          code: 'CHANNEL_ALREADY_CONNECTED',
          message: `The ${kind.title} channel ${label} is already connected`,
        })
      }
      if (inUse && !req.replaceCurrent) {
        throw new CustomError({
          httpCode: 409,
          code: 'CHANNEL_IN_USE',
          message: `${label} already answers with ${inUse.by}: confirm to replace it (replaceCurrent)`,
          humanMessage: `${label} already answers with ${inUse.by}. Connecting it here replaces that.`,
          info: { inUse: inUse.by },
        })
      }
      await this.repository.create(channel)
    })
    return this.activate(channel.id, kind, origin)
  }

  /**
   * Change what the user gave (a new token). What is left out stays as it is.
   * It must still be the same bot or number (409 if not): another one is
   * another channel, with its own conversations.
   */
  async configure(id: string, changes: object): Promise<ConnectedChannel> {
    const channel = await this.repository.findOrThrow(id)
    const kind = this.offered(channel.to, channel.kind)
    this.secrets.assertReady()
    this.refuseFixed(kind, changes)
    const given = Object.entries(changes).filter(([, value]) => value !== undefined)
    const config = this.active.validate(kind, {
      ...this.active.given(channel),
      ...Object.fromEntries(given),
    })
    const { externalId, label } = await this.ask(kind, () => kind.verify(config))
    if (externalId !== channel.externalId) {
      throw new CustomError({
        httpCode: 409,
        code: 'CHANNEL_ACCOUNT_CHANGED',
        message: `This is ${label}, not ${channel.label}: connect it as another channel`,
      })
    }
    const sealed = this.active.seal(kind, channel.key, config)
    // Also sealed again, with the key of today: a new one if the old does not open.
    const webhookSecret = this.active.sealValue(
      channel.key,
      WEBHOOK_SECRET,
      this.active.webhookSecret(channel) ?? newWebhookSecret(),
    )
    const updated = await this.active.update(id, (stored) => {
      stored.setConfig({ ...sealed, label, webhookSecret })
    })
    if (updated.status === 'paused') return updated
    return this.activate(id, kind, this.receiver.origin(kind))
  }

  /** Answer its calls with another behavior, from the next one on. */
  async setBehavior(id: string, behaviorId: string): Promise<ConnectedChannel> {
    const channel = await this.repository.findOrThrow(id)
    await this.checkBehavior(channel.to, this.offered(channel.to, channel.kind), behaviorId)
    return this.active.update(id, (stored) => stored.setBehavior(behaviorId))
  }

  /** Stop answering. What arrives meanwhile is ignored, also after `resume`. */
  pause(id: string): Promise<ConnectedChannel> {
    return this.active.update(id, (stored) => stored.pause())
  }

  /**
   * Answer again. It also sets up the provider again, at the address that the
   * app has now: after a failure, or when the app moves to another domain.
   */
  async resume(id: string): Promise<ConnectedChannel> {
    const channel = await this.repository.findOrThrow(id)
    const kind = this.offered(channel.to, channel.kind)
    const origin = this.receiver.origin(kind)
    await this.active.update(id, (stored) => stored.unpause())
    return this.activate(id, kind, origin)
  }

  /**
   * Disconnect it and forget its credentials. Its conversations stay.
   *
   * Throws a 502 (`CHANNEL_NOT_REMOVED`) and leaves it as it was if the
   * provider does not answer: it would go on calling the app, and what the
   * number did before would be lost. With `force` it is removed all the same.
   * One whose credentials no longer work is always removed.
   */
  remove(id: string, { force = false }: { force?: boolean } = {}): Promise<void> {
    return this.settingUp(id, () => this.undo(id, force))
  }

  private async undo(id: string, force: boolean): Promise<void> {
    const channel = await this.repository.findOrThrow(id)
    const kind = this.connectables.getKind(channel.to, channel.kind)
    if (kind?.deactivate && channel.receivesAt && channel.receivesAt !== POLLING) {
      try {
        await kind.deactivate(this.active.open(channel, kind), this.active.replaced(channel))
      } catch (error) {
        // Often why it is being removed: its token no longer works.
        const isOver =
          error instanceof ChannelRejectedError || error instanceof ChannelNotOpenedError
        if (!isOver && !force) throw notRemoved(kind, error)
        logger.warn(`Could not tell the provider that the channel ${id} is removed:`, error)
      }
    }
    await this.receiver.stopPolling(id)
    await this.repository.delete(channel)
  }

  /** Write to a chat of a connected channel, without a message to answer. */
  async send(connection: IChatConnection, message: IChatMessage): Promise<void> {
    if (!connection.channelId) {
      throw new Error('ConnectedChannels.send: the connection has no channelId')
    }
    const channel = await this.repository.findOrThrow(connection.channelId)
    if (channel.status === 'paused') {
      throw new CustomError({
        httpCode: 409,
        code: 'CHANNEL_PAUSED',
        message: `The channel ${channel.name} is paused`,
      })
    }
    const kind = this.offered(channel.to, channel.kind)
    if (isVoiceKind(kind)) {
      throw new CustomError({
        httpCode: 400,
        code: 'CHANNEL_WITHOUT_MESSAGES',
        message: `The channel ${channel.name} is for calls: it cannot be written to`,
      })
    }
    await this.active.send(channel, kind, connection, message)
  }

  private offered(to: string, name: string): IConnectableKind {
    const kind = this.connectables.getKind(to, name)
    if (!kind) {
      throw new CustomError({
        httpCode: 400,
        code: 'CHANNEL_KIND_NOT_OFFERED',
        message: `Channels of the kind '${name}' cannot be connected to '${to}'`,
      })
    }
    return kind
  }

  /** Refuse one that would leave the calls without an answer. */
  private async checkBehavior(
    to: string,
    kind: IConnectableKind,
    behaviorId: string | undefined,
  ): Promise<void> {
    const refuse = (code: string, message: string) =>
      new CustomError({ httpCode: 400, code, message })
    const offered = isVoiceKind(kind) ? this.behaviorsOf(to) : []
    if (!behaviorId) {
      if (offered.length === 0 || offered.includes(undefined)) return
      throw refuse('BEHAVIOR_MISSING', `Say with which behavior '${to}' answers: behaviorId`)
    }
    const behavior = await container.resolve(BehaviorRepository).find(behaviorId)
    if (behavior && offered.includes(behavior.of)) return
    throw refuse(
      'BEHAVIOR_NOT_OFFERED',
      behavior
        ? `A behavior of '${behavior.of}' cannot answer in '${to}'`
        : `There is no behavior ${behaviorId}`,
    )
  }

  /** The names of the behaviors that the bots of a controller have; `undefined` for one without. */
  private behaviorsOf(to: string): (string | undefined)[] {
    const { controllerConstructor } = this.connectables.get(to)!
    const behaviors = container.resolve(BehaviorMetadataStore)
    return container
      .resolve(VoiceBotMetadataStore)
      .getVoiceBotsMetadata()
      .filter((bot) => bot.constructor === controllerConstructor)
      .map(({ mindsetConstructor }) => behaviors.of(mindsetConstructor)?.name)
  }

  private refuseFixed(kind: IConnectableKind, given: object): void {
    const sent = Object.keys(kind.fixed ?? {}).filter((name) => name in given)
    if (sent.length === 0) return
    throw new CustomError({
      httpCode: 400,
      code: 'CHANNEL_CONFIG_FIXED',
      message: `The app sets this itself: ${sent.join(', ')}`,
    })
  }

  /** Ask the provider something about the credentials, before storing them. */
  private async ask<T>(kind: IConnectableKind, question: () => Promise<T>): Promise<T> {
    try {
      return await question()
    } catch (error) {
      if (error instanceof ChannelRejectedError) throw error
      throw new CustomError({
        httpCode: 502,
        code: 'CHANNEL_NOT_VERIFIED',
        message: `Could not check the credentials with ${kind.title}: ${reasonOf(error)}`,
        humanMessage: `${kind.title} did not answer. Try again in a moment.`,
        cause: error instanceof Error ? error : undefined,
      })
    }
  }

  /** Set up the provider. Paused meanwhile, it stays so. */
  private activate(id: string, kind: IConnectableKind, origin: string): Promise<ConnectedChannel> {
    return this.settingUp(id, async () => {
      const channel = await this.repository.findOrThrow(id)
      await this.receiver.stopPolling(id)
      try {
        channel.markSetUp(origin) // only this copy, for its webhook's URL
        if (origin !== POLLING) await kind.activate?.(this.active.open(channel, kind))
      } catch (error) {
        logger.error(`Could not set up the channel ${id} (${kind.title} ${channel.label}):`, error)
        return this.active.update(id, (stored) => stored.markNotSetUp(reasonOf(error)))
      }
      const updated = await this.active.update(id, (stored) => stored.markSetUp(origin))
      if (origin === POLLING && !isVoiceKind(kind)) await this.receiver.startPolling(updated, kind)
      return updated
    })
  }

  /**
   * One at a time for each channel: to remove it while it is being set up would
   * leave the provider calling an address where nobody is.
   */
  private settingUp<T>(id: string, work: () => Promise<T>): Promise<T> {
    return this.locker.withKey(`connected-channel-setup:${id}`).run(work)
  }
}

function notRemoved(kind: IConnectableKind, error: unknown): CustomError {
  return new CustomError({
    httpCode: 502,
    code: 'CHANNEL_NOT_REMOVED',
    message: `Could not undo the channel in ${kind.title}: ${reasonOf(error)}`,
    humanMessage: `${kind.title} did not answer, so nothing was removed. Try again in a moment.`,
    cause: error instanceof Error ? error : undefined,
  })
}

function newWebhookSecret(): string {
  return randomBytes(32).toString('base64url')
}

/** Unless it is an address of this app: what is left of a channel that was removed. */
function elsewhere(inUse: IChannelUse | undefined, origin: string): IChannelUse | undefined {
  return inUse?.by.startsWith(`${origin}${CONNECTED_CHANNELS_ROUTE}/`) ? undefined : inUse
}

function schemaOf(kind: IConnectableKind): IChannelOption['schema'] {
  const { properties, required } = buildModelSchema(modelInfo(kind.config), {
    descriptionStore: container.resolve(DescriptionMetadataStore),
  })
  const fields = new Set(userFields(kind))
  return {
    type: 'object',
    properties: Object.fromEntries(Object.entries(properties).filter(([name]) => fields.has(name))),
    required: required.filter((name) => fields.has(name)),
    additionalProperties: false,
  }
}
