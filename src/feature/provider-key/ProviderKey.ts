import { Entity, IEntityData } from '@/core/entity'

/**
 * - `active`: it was accepted the last time it was used.
 * - `failing`: the provider refused it; `lastError` says why. It is still tried,
 *   and is `active` again as soon as it works.
 */
export type ProviderKeyStatus = 'active' | 'failing'

export interface IProviderKeyData extends IEntityData {
  provider: string
  /** The last characters, for people to tell one key from another. */
  hint: string
  /** Random: what the key is sealed for. */
  context: string
  /** Sealed. */
  sealedKey: string
  status: ProviderKeyStatus
  lastError?: string
  failingSince?: number
  metadata?: Record<string, string>
}

/** The key of a provider that a user brought. Change it through `ProviderKeys`. */
export class ProviderKey extends Entity<IProviderKeyData> {
  get provider(): string {
    return this.data.provider
  }

  /** The last characters, for people to tell one key from another: show `…{hint}`. */
  get hint(): string {
    return this.data.hint
  }

  get status(): ProviderKeyStatus {
    return this.data.status
  }

  /** Why it is `failing`, for the user to read. */
  get lastError(): string | undefined {
    return this.data.lastError
  }

  get failingSince(): Date | undefined {
    return this.data.failingSince ? new Date(this.data.failingSince) : undefined
  }

  /** The app's links to its own data (a team). */
  get metadata(): Record<string, string> {
    return this.data.metadata ?? {}
  }

  /** @internal */
  sealed(): Pick<IProviderKeyData, 'context' | 'sealedKey'> {
    return { context: this.data.context, sealedKey: this.data.sealedKey }
  }

  /** @internal */
  setKey(given: Pick<IProviderKeyData, 'context' | 'sealedKey' | 'hint'>): void {
    Object.assign(this.data, given)
    this.markActive()
  }

  /** @internal */
  markActive(): void {
    Object.assign(this.data, { status: 'active', lastError: undefined, failingSince: undefined })
  }

  /** @internal */
  markFailing(reason: string): void {
    this.data.failingSince ??= Date.now()
    this.data.status = 'failing'
    this.data.lastError = reason
  }
}
