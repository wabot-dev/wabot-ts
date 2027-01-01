import { randomBytes } from 'node:crypto'
import { CustomError } from '@/core/error'
import { singleton } from '@/core/injection'
import { Secret, Secrets } from '@/core/secrets'
import { IProviderKeyKind, ProviderKeyRejectedError } from './IProviderKeyKind'
import { IProviderKeyData, ProviderKey } from './ProviderKey'
import { ProviderKeyKindStore } from './ProviderKeyKindStore'
import { ProviderKeyring, sealContext } from './ProviderKeyring'
import { ProviderKeyRepository } from './ProviderKeyRepository'

/** A provider whose keys a user can bring. */
export interface IProviderKeyOption {
  provider: string
  title: string
}

export interface IConnectProviderKeyReq {
  /** The `@mindset` or `@agent` class with the `userKeys`. */
  to: Function
  provider: string
  key: Secret | string
  /** Links to the app's own data. Find the keys by it with `ProviderKeyRepository`. */
  metadata?: Record<string, string>
}

/**
 * The keys of the providers that users bring at run time, of the ones that the
 * app offers with `userKeys`. A model uses one with `keyId`, in `models()`.
 *
 * It knows nothing about users: check that the person may do it, and that the
 * key is theirs (its `metadata`), before calling it.
 */
@singleton()
export class ProviderKeys {
  constructor(
    private repository: ProviderKeyRepository,
    private kinds: ProviderKeyKindStore,
    private keyring: ProviderKeyring,
    private secrets: Secrets,
  ) {}

  /** The providers whose keys can be brought to a mindset or an agent. */
  options(to: Function): IProviderKeyOption[] {
    const kinds = this.kinds.get(to)
    if (!kinds) throw new Error(`${to.name} has no userKeys`)
    return kinds.map(({ provider, title }) => ({ provider, title }))
  }

  /**
   * Check the key with the provider and store it, sealed. Throws, storing
   * nothing, if it is not offered or is no key (400), the provider refuses it
   * (422) or does not answer (502).
   */
  async connect(req: IConnectProviderKeyReq): Promise<ProviderKey> {
    const given = await this.check(req.to, req.provider, req.key)
    const key = new ProviderKey({
      provider: req.provider,
      ...given,
      status: 'active',
      metadata: req.metadata ?? {},
    })
    await this.repository.create(key)
    return key
  }

  /** Another key in the place of this one, checked like a new one. Whoever uses it does not change. */
  async replace(id: string, req: { to: Function; key: Secret | string }): Promise<ProviderKey> {
    const { provider } = await this.repository.findOrThrow(id)
    const given = await this.check(req.to, provider, req.key)
    return this.keyring.update(id, (stored) => stored.setKey(given))
  }

  /** Forget the key. The models that use it stop answering. */
  async remove(id: string): Promise<void> {
    await this.repository.delete(await this.repository.findOrThrow(id))
  }

  private async check(
    to: Function,
    provider: string,
    given: Secret | string,
  ): Promise<Pick<IProviderKeyData, 'context' | 'sealedKey' | 'hint'>> {
    const kind = this.kinds.get(to)?.find((kind) => kind.provider === provider)
    if (!kind) {
      throw new CustomError({
        httpCode: 400,
        code: 'PROVIDER_KEY_NOT_OFFERED',
        message: `Keys of '${provider}' cannot be brought to ${to.name}`,
      })
    }
    this.secrets.assertReady()
    const key = (given instanceof Secret ? given.reveal() : given).trim()
    // It goes in a header: anything else fails there, with the key in the error.
    if (!/^[\x21-\x7e]{8,1000}$/.test(key)) {
      throw new CustomError({
        httpCode: 400,
        code: 'PROVIDER_KEY_INVALID',
        message: `This is not a key of ${kind.title}: copy it again, whole and without spaces`,
      })
    }
    await verify(kind, new Secret(key))
    const context = randomBytes(24).toString('base64url')
    return {
      context,
      sealedKey: this.secrets.seal(key, { context: sealContext(context) }),
      hint: key.slice(-4),
    }
  }
}

async function verify(kind: IProviderKeyKind, key: Secret): Promise<void> {
  try {
    await kind.verify(key)
  } catch (error) {
    if (error instanceof ProviderKeyRejectedError) throw error
    throw new CustomError({
      httpCode: 502,
      code: 'PROVIDER_KEY_NOT_VERIFIED',
      message: `Could not check the key with ${kind.title}: ${error instanceof Error ? error.message : error}`,
      humanMessage: `${kind.title} did not answer. Try again in a moment.`,
      cause: error instanceof Error ? error : undefined,
    })
  }
}
