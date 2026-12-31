import { CustomError } from '@/core/error'
import { Secret } from '@/core/secrets'

/**
 * A provider whose keys users can bring (`openaiKey()`, `anthropicKey()`),
 * offered with `userKeys` in `@mindset` or `@agent`. Write your own for another
 * provider: its adapter must take the key of each request (`acceptsApiKey`).
 */
export interface IProviderKeyKind {
  /** The `provider` of its models. Stable: it is stored with each key. */
  provider: string
  /** What to call it in a list (`OpenAI`). */
  title: string
  /**
   * Check the key with the provider. Throw a {@link ProviderKeyRejectedError}
   * when it does not serve: the user gets the reason.
   */
  verify(key: Secret): Promise<void>
}

/** The provider does not accept the key (422): the message says why, to the user. */
export class ProviderKeyRejectedError extends CustomError {
  constructor(humanMessage: string, cause?: unknown) {
    super({
      httpCode: 422,
      code: 'PROVIDER_KEY_REJECTED',
      message: humanMessage,
      humanMessage,
      cause: cause instanceof Error ? cause : undefined,
    })
    this.name = 'ProviderKeyRejectedError'
  }
}
