import { randomBytes } from 'node:crypto'

// Registers the in-memory queries of ProviderKeyRepository.
import '@/addon/provider-key'
import { InMemoryLocker } from '@/addon/lock'
import { Env } from '@/core/env'
import { container } from '@/core/injection'
import { Secrets } from '@/core/secrets'
import {
  IProviderKeyKind,
  ProviderKeyKindStore,
  ProviderKeyRejectedError,
  ProviderKeyRepository,
  ProviderKeys,
} from '@/feature/provider-key'
import { ProviderKeyring } from '@/feature/provider-key/ProviderKeyring'
import { RepositoryAdapterRegistry } from '@/feature/repository'

import { useMemoryRepositories } from './repositories'

/**
 * Users bringing their keys to a `@mindset` or an `@agent` with `userKeys`,
 * without the providers: every key is accepted, unless `refuse()` says
 * otherwise, and no request leaves the test.
 *
 * ```typescript
 * const harness = createProviderKeysHarness()
 * const page = new SettingsController(harness.keys, ...)
 * harness.refuse('It was revoked')
 * ```
 */
export class ProviderKeysHarness {
  /** The real service. Give it to the app's code: `register: [[ProviderKeys, harness.keys]]`. */
  readonly keys: ProviderKeys
  readonly repository: ProviderKeyRepository
  private refusal: string | undefined

  constructor() {
    if (!container.resolve(RepositoryAdapterRegistry).hasDefault()) useMemoryRepositories()
    this.repository = container.resolve(ProviderKeyRepository)

    const masterKey = randomBytes(32).toString('base64')
    const secrets = new Secrets({
      requireString: (name: string, given?: { default?: string }) =>
        name === 'WABOT_SECRETS_KEY' ? masterKey : (given?.default ?? ''),
    } as unknown as Env)
    const offered = container.resolve(ProviderKeyKindStore)
    const kinds = {
      get: (target: Function) => offered.get(target)?.map((kind) => this.withoutProvider(kind)),
    } as ProviderKeyKindStore
    const keyring = new ProviderKeyring(this.repository, secrets, new InMemoryLocker())
    this.keys = new ProviderKeys(this.repository, kinds, keyring, secrets)
  }

  /** The provider does not accept the next key. */
  refuse(reason = 'The provider does not accept the key'): void {
    this.refusal = reason
  }

  private withoutProvider(kind: IProviderKeyKind): IProviderKeyKind {
    return {
      ...kind,
      verify: async () => {
        const { refusal } = this
        this.refusal = undefined
        if (refusal !== undefined) throw new ProviderKeyRejectedError(refusal)
      },
    }
  }
}

export function createProviderKeysHarness(): ProviderKeysHarness {
  return new ProviderKeysHarness()
}
