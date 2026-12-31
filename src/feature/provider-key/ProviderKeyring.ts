import { CustomError } from '@/core/error'
import { singleton } from '@/core/injection'
import { Locker } from '@/core/lock'
import { Logger } from '@/core/logger'
import { Secret, SecretNotOpenedError, Secrets } from '@/core/secrets'
import { keyProblem } from './keyProblem'
import { ProviderKey } from './ProviderKey'
import { ProviderKeyRepository } from './ProviderKeyRepository'

const logger = new Logger('wabot:provider-keys')

export interface IKeyInUse {
  provider: string
  apiKey: Secret
  /** Note a failure that comes later, once `use` is over (in the middle of a call). */
  report(error: unknown): Promise<void>
}

/**
 * Opens the key that a model asks for with `keyId`, and keeps its status.
 *
 * @internal
 */
@singleton()
export class ProviderKeyring {
  constructor(
    private repository: ProviderKeyRepository,
    private secrets: Secrets,
    private locker: Locker,
  ) {}

  /**
   * Do something with the key of a user. Throws a {@link ProviderKeyFailedError}
   * if it is the key what fails: the app's own key never takes its place.
   */
  async use<T>(
    ref: { keyId: string; provider?: string },
    run: (key: IKeyInUse) => Promise<T>,
  ): Promise<T> {
    const key = await this.repository.find(ref.keyId)
    if (!key) throw new ProviderKeyFailedError(`There is no key ${ref.keyId}: it was removed`)
    const { provider } = key
    if (ref.provider && ref.provider !== provider) {
      throw new Error(`The key ${key.id} is of '${provider}', and the model of '${ref.provider}'`)
    }

    const report = async (error: unknown) => {
      const problem = keyProblem(error)
      if (problem) await this.markFailing(key, problem, error)
    }
    const apiKey = await this.open(key)
    let result: T
    try {
      result = await run({ provider, apiKey, report })
    } catch (error) {
      const problem = keyProblem(error)
      if (!problem) throw error
      await this.markFailing(key, problem, error)
      throw new ProviderKeyFailedError(problem, error)
    }
    if (key.status === 'failing') await this.note(key, (stored) => stored.markActive())
    return result
  }

  /** Change what is stored, one change at a time. */
  update(id: string, change: (key: ProviderKey) => void): Promise<ProviderKey> {
    return this.locker.withKey(`provider-key:${id}`).run(async () => {
      const key = await this.repository.findOrThrow(id)
      change(key)
      await this.repository.update(key)
      return key
    })
  }

  private async open(key: ProviderKey): Promise<Secret> {
    const { sealedKey, context } = key.sealed()
    try {
      return this.secrets.open(sealedKey, { context: sealContext(context) })
    } catch (error) {
      if (!(error instanceof SecretNotOpenedError)) throw error
      const problem = 'The stored key cannot be used: give it again'
      await this.markFailing(key, problem, error)
      throw new ProviderKeyFailedError(problem, error)
    }
  }

  private async markFailing(key: ProviderKey, problem: string, error: unknown): Promise<void> {
    logger.warn(
      `The ${key.provider} key ${key.id} is failing: ${problem}`,
      error instanceof Error ? { message: error.message } : { error },
    )
    await this.note(key, (stored) => stored.markFailing(problem))
  }

  /** Unless it was replaced meanwhile. Never rejects: what matters is the answer or its error. */
  private async note(used: ProviderKey, change: (key: ProviderKey) => void): Promise<void> {
    try {
      await this.update(used.id, (stored) => {
        if (stored.sealed().sealedKey === used.sealed().sealedKey) change(stored)
      })
    } catch (error) {
      logger.error(`Could not update the key ${used.id}:`, error)
    }
  }
}

/** The key that a user brought cannot be used. `humanMessage` says why. */
export class ProviderKeyFailedError extends CustomError {
  constructor(humanMessage: string, cause?: unknown) {
    super({
      httpCode: 503,
      code: 'PROVIDER_KEY_FAILED',
      message: humanMessage,
      humanMessage,
      cause: cause instanceof Error ? cause : undefined,
    })
    this.name = 'ProviderKeyFailedError'
  }
}

export function sealContext(context: string): string {
  return `provider-key:${context}`
}

/**
 * The adapter for a key that a user brought. One that does not take the key of
 * each request would use the app's without a word, so it is refused.
 *
 * @internal
 */
export function adapterForKey<T extends { acceptsApiKey?: boolean }>(
  adapter: T | undefined,
  provider: string,
): T {
  if (!adapter) throw new Error(`There is no adapter for the keys of '${provider}'`)
  if (!adapter.acceptsApiKey) {
    throw new Error(
      `${adapter.constructor.name} does not take the keys of users: it must use the 'apiKey' ` +
        "of each request, and say so with 'acceptsApiKey = true'",
    )
  }
  return adapter
}
