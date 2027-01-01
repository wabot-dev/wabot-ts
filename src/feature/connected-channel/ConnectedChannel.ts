import { Entity, IEntityData } from '@/core/entity'

/**
 * - `active`: it receives and answers.
 * - `paused`: what it receives is ignored.
 * - `failing`: the provider refused it; `lastError` says why.
 */
export type ConnectedChannelStatus = 'active' | 'paused' | 'failing'

export interface IConnectedChannelData extends IEntityData {
  to: string
  kind: string
  name: string
  /** Random. It is in the webhook's URL, and what the secrets are sealed for. */
  key: string
  externalId: string
  label: string
  /** What the user gave and is no secret. */
  config: Record<string, any>
  /** What the user gave and is a secret, sealed. */
  secrets: Record<string, string>
  /** Sealed. */
  webhookSecret: string
  /** What the number did before, to leave it so when the channel is removed. Sealed. */
  replaced?: string
  status: ConnectedChannelStatus
  /** The app's address it was activated with, or `polling`. */
  receivesAt?: string
  /** The provider was not set up to the end: it may not send anything to the app. */
  notSetUp?: boolean
  lastError?: string
  failingSince?: number
  behaviorId?: string
  metadata?: Record<string, string>
}

/** A channel that a user connected. Change it through `ConnectedChannels`. */
export class ConnectedChannel extends Entity<IConnectedChannelData> {
  /** The `name` of the `@connectable` it is connected to. */
  get to(): string {
    return this.data.to
  }

  get kind(): string {
    return this.data.kind
  }

  /** What the user calls it. */
  get name(): string {
    return this.data.name
  }

  get key(): string {
    return this.data.key
  }

  /** The provider's id of the bot or number. */
  get externalId(): string {
    return this.data.externalId
  }

  /** What the provider calls it (`@sales_bot`). */
  get label(): string {
    return this.data.label
  }

  /** What the user gave, without the secrets: to show it in a page. */
  get config(): Record<string, any> {
    return this.data.config
  }

  get status(): ConnectedChannelStatus {
    return this.data.status
  }

  get receivesAt(): string | undefined {
    return this.data.receivesAt
  }

  /** Why it is `failing`, for the user to read. */
  get lastError(): string | undefined {
    return this.data.lastError
  }

  get failingSince(): Date | undefined {
    return this.data.failingSince ? new Date(this.data.failingSince) : undefined
  }

  /** The behavior that its calls are answered with: see `Behaviors`. */
  get behaviorId(): string | undefined {
    return this.data.behaviorId
  }

  /** The app's links to its own data (a team, an assistant). */
  get metadata(): Record<string, string> {
    return this.data.metadata ?? {}
  }

  rename(name: string): void {
    this.data.name = name
  }

  setMetadata(metadata: Record<string, string>): void {
    this.data.metadata = metadata
  }

  /** @internal */
  setBehavior(behaviorId: string): void {
    this.data.behaviorId = behaviorId
  }

  /** @internal */
  setConfig(
    given: Pick<IConnectedChannelData, 'config' | 'secrets' | 'webhookSecret' | 'label'>,
  ): void {
    Object.assign(this.data, given)
  }

  /** @internal */
  sealed(): Pick<IConnectedChannelData, 'secrets' | 'webhookSecret' | 'replaced'> {
    const { secrets, webhookSecret, replaced } = this.data
    return { secrets, webhookSecret, replaced }
  }

  /** @internal */
  pause(): void {
    this.data.status = 'paused'
  }

  /** @internal To set it up again. */
  unpause(): void {
    if (this.data.status !== 'paused') return
    this.data.status = 'failing'
    this.markNotSetUp()
  }

  /** @internal */
  get isSetUp(): boolean {
    return !this.data.notSetUp
  }

  /** @internal The provider sends to the app, at this address. What is paused stays so. */
  markSetUp(receivesAt = this.data.receivesAt): void {
    Object.assign(this.data, { receivesAt, notSetUp: undefined })
    if (this.data.status === 'paused') return
    Object.assign(this.data, { status: 'active', lastError: undefined, failingSince: undefined })
  }

  /** @internal What is paused stays so. */
  markNotSetUp(reason = 'It was not set up'): void {
    this.data.notSetUp = true
    if (this.data.status !== 'paused') this.markFailing(reason)
  }

  /** @internal */
  markFailing(reason: string): void {
    this.data.failingSince ??= Date.now()
    this.data.status = 'failing'
    this.data.lastError = reason
  }
}
